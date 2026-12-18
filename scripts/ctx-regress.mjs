/**
 * 右键菜单回归：SFTP窗口 / 复制 / 复制上下文 / 粘贴 / 关闭窗格。
 * 带详细诊断，失败时打印面板与终端状态。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9341;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-rg-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const realData = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
const seed = fs.existsSync(realData)
  ? JSON.parse(fs.readFileSync(realData, 'utf8'))
  : { version: 1, folders: [], sessions: [] };
fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify(seed, null, 2));

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${tmp}`], { env, stdio: 'ignore' });
for (let i = 0; i < 75; i += 1) {
  try {
    if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break;
  } catch {}
  await sleep(400);
}
await sleep(2000);

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
const pages = await browser.pages();
const page = pages.find((p) => p.url().startsWith('app://')) || pages[0];
await page.bringToFront();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));

await page.waitForSelector('#welcome .welcome-session', { timeout: 30000 });
await page.evaluate(() => {
  const items = [...document.querySelectorAll('#welcome .welcome-session')];
  (items.find((e) => /y3138|192\.168/.test(e.textContent)) || items[0]).click();
});
await sleep(8000);

// 先分屏成两个窗格，验证「在非活动窗格右键」
await page.keyboard.down('Control');
await page.keyboard.down('Shift');
await page.keyboard.press('KeyD');
await page.keyboard.up('Shift');
await page.keyboard.up('Control');
await sleep(4000);

const paneInfo = await page.evaluate(() =>
  [...document.querySelectorAll('.pane')].map((p) => ({ focused: p.classList.contains('focused') }))
);
console.log('窗格:', JSON.stringify(paneInfo));

// 在「第一个」窗格右键（非活动）
const rightClicked = await page.evaluate(() => {
  const panes = [...document.querySelectorAll('.pane')];
  const target = panes[0];
  const r = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 70, clientY: r.y + 70, button: 2 })
  );
  return { focused: target.classList.contains('focused'), count: panes.length };
});
await sleep(500);
console.log('右键目标:', JSON.stringify(rightClicked));

const menu = await page.$$eval('#contextMenu .menu-item', (e) => e.map((n) => n.textContent.trim()));
check('右键菜单出现', menu.length > 0, `${menu.length} 项`);

// ---- SFTP 窗口 ----
await page.evaluate(() => {
  [...document.querySelectorAll('#contextMenu .menu-item')]
    .find((n) => n.textContent.trim() === 'SFTP窗口')
    ?.click();
});
let sftp = null;
for (let i = 0; i < 15; i += 1) {
  await sleep(1000);
  sftp = await page.evaluate(() => {
    const p = document.querySelector('#sftpPanel:not([hidden])');
    return p
      ? { rows: p.querySelectorAll('.sftp-row').length, status: (p.querySelector('.sftp-status') || {}).textContent || '' }
      : null;
  });
  if (sftp && sftp.rows > 0) break;
}
check('SFTP 窗口（非活动窗格右键）能列出目录', Boolean(sftp) && sftp.rows > 0, sftp ? `rows=${sftp.rows} "${sftp.status}"` : '面板未出现');

// ---- 剪贴板 ----
const clipOk = await page.evaluate(async () => {
  try {
    await navigator.clipboard.writeText('__PROBE__');
    return (await navigator.clipboard.readText()) === '__PROBE__';
  } catch (e) {
    return 'ERR:' + e.message;
  }
});
check('剪贴板读写可用', clipOk === true, String(clipOk).slice(0, 70));

// ---- 复制上下文 ----
const openMenu = async () => {
  await page.evaluate(() => {
    const el = document.querySelector('.pane .term-host') || document.querySelector('.pane');
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 70, clientY: r.y + 70, button: 2 }));
  });
  await sleep(400);
};
await openMenu();
await page.evaluate(() => {
  [...document.querySelectorAll('#contextMenu .menu-item')].find((n) => n.textContent.trim() === '复制上下文')?.click();
});
await sleep(1000);
const clipCtx = await page.evaluate(async () => {
  try {
    return await navigator.clipboard.readText();
  } catch {
    return '';
  }
});
check('复制上下文写入剪贴板', clipCtx.length > 20 && clipCtx !== '__PROBE__', `${clipCtx.length} 字符`);

// ---- 粘贴 ----
await openMenu();
await page.evaluate(() => {
  [...document.querySelectorAll('#contextMenu .menu-item')].find((n) => n.textContent.trim() === '粘贴')?.click();
});
await sleep(1500);
const pasteState = await page.evaluate(() => {
  const t = document.querySelector('.xterm-rows');
  return { hasText: Boolean(t && t.innerText.trim().length), snippet: (t ? t.innerText : '').replace(/\s+/g, ' ').slice(-60) };
});
check('粘贴有反应', pasteState.hasText, `尾部="${pasteState.snippet}"`);

// ---- 关闭窗格 ----
const before = await page.$$eval('.pane', (e) => e.length);
await openMenu();
await page.evaluate(() => {
  [...document.querySelectorAll('#contextMenu .menu-item')].find((n) => n.textContent.trim() === '关闭窗格')?.click();
});
await sleep(2000);
const after = await page.$$eval('.pane', (e) => e.length);
check('关闭窗格生效', after === before - 1, `${before}→${after}`);

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(800);
console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
