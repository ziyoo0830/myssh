/**
 * 验证 Ctrl+K 按服务器显示全部 agent（而不是只显示当前窗格那个）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9396;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-focus-'));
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

await page.keyboard.down('Control');
await page.keyboard.press('KeyK');
await page.keyboard.up('Control');
await sleep(9000);

const panel = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return null;
  const title = (d.querySelector('.dialog-title, .dlg-title') || {}).textContent || '';
  const tip = (d.querySelector('.hermes-notify-tip') || {}).textContent || '';
  const rows = [...d.querySelectorAll('.hermes-row')].map((r) => ({
    name: (r.querySelector('.hermes-name') || {}).textContent || '',
    state: (r.querySelector('.hermes-state') || {}).textContent || '',
    current: r.classList.contains('current'),
  }));
  return { title: title.trim(), tip: tip.trim(), rows };
});

console.log('标题:', panel ? panel.title : '(无面板)');
console.log('提示:', panel ? panel.tip.slice(0, 80) : '');
console.log('行:');
for (const r of panel ? panel.rows : []) {
  console.log(`  ${r.current ? '▶' : ' '} ${r.name.padEnd(18)} ${r.state}`);
}

check('面板打开', Boolean(panel));
check('按服务器显示全部 agent（4 个）', panel && panel.rows.length === 4, panel ? `${panel.rows.length} 个` : '0');
check('能看到 agent3', panel && panel.rows.some((r) => r.name === 'hermes-agent3'));
check('能看到 agent4', panel && panel.rows.some((r) => r.name === 'hermes-agent4'));
check('能看到 hermes-hermes', panel && panel.rows.some((r) => r.name === 'hermes-hermes'));
check('当前窗格那个被高亮', panel && panel.rows.filter((r) => r.current).length === 1, panel ? `${panel.rows.filter((r) => r.current).length} 个高亮` : '');
check('提示不再是「只看当前窗格」', panel && !panel.tip.includes('只看当前窗格'), panel ? panel.tip.slice(0, 40) : '');

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(500);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
