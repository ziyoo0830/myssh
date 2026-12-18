/**
 * Ctrl+K 面板新功能验证：语义状态图例、工作目录、一键重启按钮。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9355;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-ck-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const realData = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
if (fs.existsSync(realData)) fs.copyFileSync(realData, path.join(dataDir, 'sessions.json'));
else fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify({ version: 1, folders: [], sessions: [] }));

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

await page.waitForSelector('.welcome-session', { timeout: 30000 });
await page.evaluate(() => {
  const items = [...document.querySelectorAll('.welcome-session')];
  (items.find((e) => /y3138|192\.168/.test(e.textContent)) || items[0]).click();
});
await sleep(8000);

// 首次启动会弹「通知介绍」，先关掉它，否则会盖住 Ctrl+K 面板
await page.evaluate(() => {
  for (const d of document.querySelectorAll('.dialog')) {
    const btn = d.querySelector('.dlg-close') ||
      [...d.querySelectorAll('button')].find((b) => /关闭|完成|知道了|取消/.test(b.textContent));
    if (btn) btn.click();
  }
});
await sleep(1500);

// 打开 Ctrl+K
await page.keyboard.down('Control');
await page.keyboard.press('KeyK');
await page.keyboard.up('Control');
await sleep(6000);

const panel = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return null;
  return { text: d.innerText.replace(/\s+/g, ' ').slice(0, 300), hasLegend: Boolean(d.querySelector('.hermes-legend')) };
});
check('Ctrl+K 面板打开', Boolean(panel), panel ? panel.text.slice(0, 80) : '未打开');
check('有状态图例', panel && panel.hasLegend, '');

const legend = await page.evaluate(() =>
  [...document.querySelectorAll('.hermes-legend-item')].map((e) => e.textContent.trim())
);
check('图例包含 5 种语义状态', legend.length === 5, JSON.stringify(legend));

const rows = await page.evaluate(() =>
  [...document.querySelectorAll('.hermes-row')].map((r) => ({
    name: (r.querySelector('.hermes-name') || {}).textContent || '',
    state: (r.querySelector('.hermes-state') || {}).textContent || '',
    cwd: (r.querySelector('.hermes-cwd') || {}).textContent || '',
    buttons: [...r.querySelectorAll('.hermes-actions button')].map((b) => b.textContent.trim()),
  }))
);
console.log('行:', JSON.stringify(rows, null, 1).slice(0, 500));
check('渲染了 agent 行', rows.length > 0, `${rows.length} 行`);
check('显示了工作目录', rows.some((r) => r.cwd.length > 0), rows.map((r) => r.cwd).join(','));

const running = rows.find((r) => r.state.includes('空闲') || r.state.includes('工作'));
check('运行中的 agent 有「重启」按钮', Boolean(running && running.buttons.includes('重启')), running ? JSON.stringify(running.buttons) : '无运行中 agent');

const offline = rows.find((r) => r.state.includes('未启动'));
check('未启动的 agent 也有「重启」按钮', Boolean(offline && offline.buttons.includes('重启')), offline ? JSON.stringify(offline.buttons) : '无未启动 agent');

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(800);
console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
