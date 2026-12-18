/**
 * 验证窗格右键菜单：
 *   - 原有的「新建窗格 / 复制窗格 / SFTP / 复制 / 复制上下文 / 粘贴 / 关闭窗格」都在
 *   - 新增「复制粘贴」
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9425;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const fails = [];
const check = (n, ok, extra = '') => {
  if (ok) {
    passed += 1;
    console.log(`  \u2713 ${n}${extra ? ` \u2014 ${extra}` : ''}`);
  } else {
    fails.push(n);
    console.log(`  \u2717 ${n}${extra ? ` \u2014 ${extra}` : ''}`);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-panemenu-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
fs.copyFileSync(
  path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json'),
  path.join(dataDir, 'sessions.json')
);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${tmp}`], { env, stdio: 'ignore' });
for (let i = 0; i < 75; i += 1) {
  try {
    if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break;
  } catch {}
  await sleep(400);
}
await sleep(2500);

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
const pages = await browser.pages();
const page = pages.find((p) => p.url().startsWith('app://')) || pages[0];
await page.bringToFront();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));

await sleep(2500);
await page.evaluate(() => {
  for (const d of document.querySelectorAll('.dialog')) {
    const btn =
      d.querySelector('.dlg-close') ||
      [...d.querySelectorAll('button')].find((b) => /关闭|完成|知道了/.test(b.textContent));
    if (btn) btn.click();
  }
});
await sleep(1200);

await page.waitForSelector('.welcome-session', { timeout: 30000 });
await page.evaluate(() => {
  const items = [...document.querySelectorAll('.welcome-session')];
  (items.find((e) => /y3138|192\.168/.test(e.textContent)) || items[0]).click();
});
await sleep(9000);

// 在窗格上右键
const paneBox = await page.evaluate(() => {
  const el = document.querySelector('.pane');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
check('找到窗格', Boolean(paneBox));

if (paneBox) {
  await page.mouse.click(paneBox.x, paneBox.y, { button: 'right' });
  await sleep(700);

  const menu = await page.evaluate(() => {
    const m = document.querySelector('#contextMenu');
    if (!m) return null;
    return [...m.querySelectorAll('.menu-item')].map((b) => b.textContent.replace(/\s+/g, ' ').trim());
  });

  console.log('菜单项:', JSON.stringify(menu, null, 1));
  check('右键弹出窗格菜单', Boolean(menu));

  if (menu) {
    // 原有功能必须都在
    check('有「新建窗格」×4', menu.filter((l) => l === '新建窗格').length === 4, `${menu.filter((l) => l === '新建窗格').length} 个`);
    check('有「复制窗格」×4', menu.filter((l) => l === '复制窗格').length === 4, `${menu.filter((l) => l === '复制窗格').length} 个`);
    check('有「SFTP窗口」', menu.includes('SFTP窗口'));
    check('有「复制」', menu.includes('复制'));
    check('有「复制上下文」', menu.includes('复制上下文'));
    check('有「粘贴」', menu.includes('粘贴'));
    check('有「关闭窗格」', menu.includes('关闭窗格'));

    // 新增的
    check('有新增的「复制粘贴」', menu.includes('复制粘贴'));
    check('菜单项总数 14', menu.length === 14, `${menu.length} 项`);
  }
}

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(500);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
