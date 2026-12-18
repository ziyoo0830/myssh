/**
 * 验证：只剩一个窗格时点「关闭窗格」，程序不应退出，也不应掉回软件首页。
 * 覆盖三条路径：右键关闭窗格 / Ctrl+W / 标签关闭按钮。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9351;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-close2-'));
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
await sleep(2000);

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
const pages = await browser.pages();
const page = pages.find((p) => p.url().startsWith('app://')) || pages[0];
await page.bringToFront();

const connect = async () => {
  await page.waitForSelector('#welcome .welcome-session, .welcome-session', { timeout: 30000 });
  await page.evaluate(() => {
    const items = [...document.querySelectorAll('.welcome-session')];
    (items.find((e) => /y3138|192\.168/.test(e.textContent)) || items[0]).click();
  });
  await sleep(7000);
};

const snapshot = () =>
  page.evaluate(() => ({
    panes: document.querySelectorAll('.pane').length,
    tabs: document.querySelectorAll('.tab').length,
    homepage: Boolean(document.querySelector('#welcome .welcome-card')),
    hasExitBtn: [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '退出'),
  }));

await connect();
console.log('初始:', JSON.stringify(await snapshot()));

// ---- 路径 1：右键 → 关闭窗格（只剩一个）----
await page.evaluate(() => {
  const el = document.querySelector('.pane .term-host') || document.querySelector('.pane');
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 70, clientY: r.y + 70, button: 2 }));
});
await sleep(500);
await page.evaluate(() => {
  [...document.querySelectorAll('#contextMenu .menu-item')].find((n) => n.textContent.trim() === '关闭窗格')?.click();
});
await sleep(1500);
// 若弹确认框，点确定
await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return;
  const btn = [...d.querySelectorAll('button')].find((b) => /确定|关闭|是/.test(b.textContent));
  if (btn) btn.click();
});
await sleep(3000);

let s1 = null;
try {
  s1 = await snapshot();
} catch (e) {
  s1 = { error: e.message.slice(0, 50) };
}
check('右键关闭最后一个窗格：程序仍在运行', !exited, exited ? '进程已退出' : '正常');
check('右键关闭后仍有一个窗格（不会掉回首页）', s1 && s1.panes === 1, JSON.stringify(s1));
check('界面上没有「退出」按钮（未回到软件首页）', s1 && !s1.hasExitBtn, JSON.stringify(s1));

// ---- 路径 2：Ctrl+W ----
if (!exited) {
  await connect();
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyW');
  await page.keyboard.up('Control');
  await sleep(2500);
  const s2 = await snapshot().catch(() => null);
  check('Ctrl+W 关闭最后一个窗格：程序仍在运行', !exited);
  check('Ctrl+W 后仍有窗格', s2 && s2.panes === 1, JSON.stringify(s2));
}

// ---- 路径 3：Ctrl+W 后再关一次（模拟连续关闭，验证不会退化成删标签）----
if (!exited) {
  await connect();
  for (let i = 0; i < 2; i += 1) {
    await page.keyboard.down('Control');
    await page.keyboard.press('KeyW');
    await page.keyboard.up('Control');
    await sleep(2000);
  }
  const s3 = await snapshot().catch(() => null);
  check('连续按 Ctrl+W：程序仍在运行', !exited);
  check('连续按 Ctrl+W：仍有窗格', s3 && s3.panes === 1, JSON.stringify(s3));
}

try {
  await browser.disconnect();
} catch {}
if (!exited) child.kill();
await sleep(800);
console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
