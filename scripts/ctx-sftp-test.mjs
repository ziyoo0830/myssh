/**
 * 右键菜单里「SFTP窗口」的 UI 级验证：真实点击右键 → 菜单出现 → 点该项 → 面板打开。
 * 用法：node scripts/ctx-sftp-test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'MySSH-app',
  'MySSH.exe'
);
const PORT = Number(process.env.CDP_PORT || 9334);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const fails = [];
const check = (name, ok, extra = '') => {
  if (ok) {
    passed += 1;
    console.log(`  \u2713 ${name}${extra ? ` \u2014 ${extra}` : ''}`);
  } else {
    fails.push(name);
    console.log(`  \u2717 ${name}${extra ? ` \u2014 ${extra}` : ''}`);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-ctx-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const realData = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
const seed = fs.existsSync(realData)
  ? JSON.parse(fs.readFileSync(realData, 'utf8'))
  : { version: 1, folders: [], sessions: [] };
seed.sessions = seed.sessions || [];
fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify(seed, null, 2));

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${tmp}`], {
  env: childEnv,
  stdio: 'ignore',
  windowsHide: false,
});

async function waitForCdp(timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(400);
  }
  return false;
}

if (!(await waitForCdp())) {
  console.error('CDP 没起来，MySSH 可能已经在运行（单实例锁）');
  child.kill();
  process.exit(1);
}
await sleep(1500);

let browser;
try {
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
  const pages = await browser.pages();
  const page = pages.find((p) => p.url().startsWith('app://')) || pages[0];
  await page.bringToFront();
  await sleep(1500);

  // 先连一个会话，SFTP 才有意义
  await page.waitForSelector('#welcome .welcome-session', { timeout: 30000 });
  await page.evaluate(() => document.querySelector('#welcome .welcome-session').click());
  await sleep(4000);

  const paneCount = await page.$$eval('.pane', (els) => els.length);
  check('终端窗格已就绪', paneCount >= 1, `${paneCount} 个`);

  // 右键窗格
  const box = await page.$eval('.pane .term-host, .pane', (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.click(box.x, box.y, { button: 'right' });
  await sleep(500);
  let items = await page.$$eval('#contextMenu .menu-item', (els) => els.map((e) => e.textContent.trim()));
  if (!items.length) {
    // xterm 可能吞掉真实右键，直接在窗格上派发 contextmenu（等价于用户右键）
    await page.evaluate(
      ({ x, y }) => {
        const el = document.querySelector('.pane .term-host') || document.querySelector('.pane');
        el.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            button: 2,
          })
        );
      },
      { x: box.x, y: box.y }
    );
    await sleep(600);
    items = await page.$$eval('#contextMenu .menu-item', (els) => els.map((e) => e.textContent.trim()));
  }
  check('右键菜单弹出', items.length > 0, `${items.length} 项`);
  check('菜单里有「SFTP窗口」', items.includes('SFTP窗口'), JSON.stringify(items.slice(0, 6)));

  // 点「SFTP窗口」
  const clicked = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('#contextMenu .menu-item')];
    const hit = nodes.find((n) => n.textContent.trim() === 'SFTP窗口');
    if (hit) {
      hit.click();
      return true;
    }
    return false;
  });
  check('点中「SFTP窗口」', clicked);
  await sleep(1500);

  const sftpOpen = await page.evaluate(() => {
    const heads = [...document.querySelectorAll('.sftp-head')];
    const visible = heads.filter((h) => h.offsetParent !== null);
    return { total: heads.length, visible: visible.length, title: visible.length > 0 };
  });
  check(
    'SFTP 面板打开',
    sftpOpen.visible > 0 || sftpOpen.title,
    `panels=${sftpOpen.total} visible=${sftpOpen.visible}`
  );

  const errs = await page.evaluate(() => window.__dshPageErrors || []);
  check('没有页面错误', errs.length === 0, JSON.stringify(errs).slice(0, 120));
} finally {
  if (browser) await browser.disconnect();
  child.kill();
  await sleep(800);
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
