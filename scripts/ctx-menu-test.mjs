/**
 * 右键菜单逐项验证：每一项点下去都要真的产生效果，不能只是菜单里有字。
 * 用法：node scripts/ctx-menu-test.mjs [--exe <path>]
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
const PORT = Number(process.env.CDP_PORT || 9335);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-ctxmenu-'));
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
      /* not up yet */
    }
    await sleep(400);
  }
  return false;
}

if (!(await waitForCdp())) {
  console.error('CDP 没起来');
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

  await page.waitForSelector('#welcome .welcome-session', { timeout: 30000 });
  await page.evaluate(() => document.querySelector('#welcome .welcome-session').click());
  await sleep(6000);

  const openMenu = async () => {
    await page.evaluate(() => {
      const el = document.querySelector('.pane .term-host') || document.querySelector('.pane');
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: r.x + 60,
          clientY: r.y + 60,
          button: 2,
        })
      );
    });
    await sleep(400);
    return page.$$eval('#contextMenu .menu-item', (els) => els.map((e) => e.textContent.trim()));
  };

  const clickItem = async (label, nth = 0) => {
    return page.evaluate(
      ({ label, nth }) => {
        const nodes = [...document.querySelectorAll('#contextMenu .menu-item')].filter(
          (n) => n.textContent.trim() === label
        );
        if (!nodes[nth]) return false;
        nodes[nth].click();
        return true;
      },
      { label, nth }
    );
  };

  const paneCount = () => page.$$eval('.pane', (els) => els.length);

  // ---------- 菜单内容 ----------
  const items = await openMenu();
  check('右键菜单弹出', items.length > 0, `${items.length} 项`);
  check('有 SFTP窗口', items.includes('SFTP窗口'));
  check('有 复制上下文', items.includes('复制上下文'));
  check('有 添加快速命令…', items.includes('添加快速命令…'));
  check('有 关闭窗格', items.includes('关闭窗格'));

  // ---------- 新建窗格 ----------
  let before = await paneCount();
  await openMenu();
  await clickItem('新建窗格', 0);
  await sleep(1200);
  let after = await paneCount();
  check('「新建窗格」真的加了一个窗格', after === before + 1, `${before} → ${after}`);

  // ---------- 复制窗格 ----------
  before = await paneCount();
  await openMenu();
  await clickItem('复制窗格', 0);
  await sleep(1200);
  after = await paneCount();
  check('「复制窗格」真的加了一个窗格', after === before + 1, `${before} → ${after}`);

  // ---------- SFTP：不只是打开，要能列出目录 ----------
  await openMenu();
  await clickItem('SFTP窗口');
  await sleep(3500);
  const sftpState = await page.evaluate(() => {
    const panel = document.querySelector('#sftpPanel');
    const open = Boolean(panel && !panel.hidden);
    const status = document.querySelector('#sftpPanel .sftp-status, #sftpPanel .sftp-foot');
    const rows = document.querySelectorAll('#sftpPanel .sftp-row, #sftpPanel li');
    const listText = panel ? panel.innerText : '';
    return {
      open,
      rows: rows.length,
      status: status ? status.textContent.trim() : '',
      text: listText.slice(0, 200),
    };
  });
  check('SFTP 面板打开', sftpState.open);
  check(
    'SFTP 列出了远程目录（不是报错）',
    sftpState.rows > 0 && !/不可用|失败|等待/.test(sftpState.status),
    `rows=${sftpState.rows} status="${sftpState.status}"`
  );

  // ---------- 复制上下文 ----------
  const copied = await page.evaluate(async () => {
    document.querySelector('#contextMenu')?.remove();
    return true;
  });
  await openMenu();
  await clickItem('复制上下文');
  await sleep(600);
  const clip = await page.evaluate(async () => {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return '__NO_CLIPBOARD__';
    }
  });
  check('「复制上下文」写入了剪贴板', copied && clip !== '__NO_CLIPBOARD__' && clip.length > 0, `${String(clip).length} 字符`);

  // ---------- 关闭窗格 ----------
  before = await paneCount();
  await openMenu();
  await clickItem('关闭窗格');
  await sleep(1200);
  after = await paneCount();
  check('「关闭窗格」真的关掉了', after === before - 1, `${before} → ${after}`);

  const errs = await page.evaluate(() => window.__dshPageErrors || []);
  check('没有页面错误', errs.length === 0, JSON.stringify(errs).slice(0, 150));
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
