/**
 * 验证窗格 X 的确认框语义：点 X 但不确认时，程序不应退出、窗格不应关闭。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9368;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-cfm-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
fs.copyFileSync(
  path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json'),
  path.join(dataDir, 'sessions.json')
);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${tmp}`], { env, stdio: 'ignore' });
let exited = false;
child.on('exit', () => {
  exited = true;
});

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
await sleep(8000);

// 点 X 打开确认框
await page.evaluate(() => document.querySelector('[data-pane-action="close"]')?.click());
await sleep(1000);

const dlg = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return null;
  return {
    title: (d.querySelector('.dialog-title, .dlg-title') || {}).textContent || '',
    text: d.innerText.replace(/\s+/g, ' ').slice(0, 100),
    buttons: [...d.querySelectorAll('button')].map((b) => b.textContent.trim()),
  };
});
check('点 X 弹出确认框', Boolean(dlg), dlg ? dlg.text : '没弹');
console.log('  确认框:', JSON.stringify(dlg));

// 点「取消」
await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return;
  const btn = [...d.querySelectorAll('button')].find((b) => /取消|否/.test(b.textContent));
  if (btn) btn.click();
});
await sleep(2500);

const after = await page.evaluate(() => ({
  panes: document.querySelectorAll('.pane').length,
  dialogOpen: Boolean(document.querySelector('.dialog')),
})).catch(() => null);

check('取消后程序仍在运行', !exited, exited ? '已退出（错误）' : '正常');
check('取消后窗格还在', after && after.panes === 1, after ? `${after.panes} 个窗格` : '不可读');
check('取消后确认框已关闭', after && !after.dialogOpen, after ? String(after.dialogOpen) : '');

// 再点 X 并确认，应该退出
await page.evaluate(() => document.querySelector('[data-pane-action="close"]')?.click());
await sleep(900);
await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return;
  const btn = [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === '关闭');
  if (btn) btn.click();
}).catch(() => {});
for (let i = 0; i < 30; i += 1) {
  if (exited) break;
  await sleep(500);
}
check('确认后程序退出', exited, exited ? '已退出' : '仍在运行');

try {
  await browser.disconnect();
} catch {}
if (!exited) child.kill();
await sleep(1000);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
