/**
 * 本轮借鉴项的实机验证：静默分组、提示词按钮、重启带参数。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9386;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-bor-'));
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

// 打开 Ctrl+K
await page.keyboard.down('Control');
await page.keyboard.press('KeyK');
await page.keyboard.up('Control');
await sleep(9000);

const rows = await page.evaluate(() =>
  [...document.querySelectorAll('.hermes-row')].map((r) => ({
    name: (r.querySelector('.hermes-name') || {}).textContent || '',
    state: (r.querySelector('.hermes-state') || {}).textContent || '',
    buttons: [...r.querySelectorAll('.hermes-actions button')].map((b) => b.textContent.trim()),
  }))
);
console.log('面板行:', JSON.stringify(rows.map((r) => ({ n: r.name, s: r.state }))));

const running = rows.find((r) => r.state === '空闲' || r.state === '工作中');
check('有运行中的 agent', Boolean(running), running ? running.name : '无');

if (running) {
  check('运行中行有「静默」按钮', running.buttons.includes('静默'), JSON.stringify(running.buttons));
  check('运行中行有「重启」按钮', running.buttons.includes('重启'));
  check('运行中行有「停止」按钮', running.buttons.includes('停止'));
}

// ---- 提示词（在静默之前测，保证行可见）----
if (running) {
  const click = await page.evaluate((name) => {
    const row = [...document.querySelectorAll('.hermes-row')].find(
      (r) => (r.querySelector('.hermes-name') || {}).textContent === name
    );
    if (!row) return 'row-not-found';
    const btn = [...row.querySelectorAll('.hermes-actions button')].find((b) => b.textContent.trim() === '发消息');
    if (!btn) return 'no-send-btn';
    btn.click();
    return 'clicked';
  }, running.name);
  await sleep(1600);
  const area = await page.evaluate(() => {
    const d = document.querySelector('.dialog');
    if (!d) return null;
    return {
      compose: Boolean(d.querySelector('.hermes-compose')),
      savePrompt: [...d.querySelectorAll('button')].some((b) => b.textContent.includes('存为提示词')),
      prompts: Boolean(d.querySelector('.hermes-prompts')),
    };
  });
  check('展开后有「存为提示词」按钮', area && area.savePrompt, `${click} ${JSON.stringify(area)}`);

  // 收起
  await page.evaluate((name) => {
    const row = [...document.querySelectorAll('.hermes-row')].find(
      (r) => (r.querySelector('.hermes-name') || {}).textContent === name
    );
    const btn = row && [...row.querySelectorAll('.hermes-actions button')].find((b) => b.textContent.trim() === '发消息');
    if (btn) btn.click();
  }, running.name);
  await sleep(900);
}

// ---- 静默 ----
if (running) {
  const ok = await page.evaluate((name) => {
    const row = [...document.querySelectorAll('.hermes-row')].find(
      (r) => (r.querySelector('.hermes-name') || {}).textContent === name
    );
    if (!row) return false;
    const btn = [...row.querySelectorAll('.hermes-actions button')].find((b) => b.textContent.trim() === '静默');
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  }, running.name);
  await sleep(1600);
  const groups = await page.evaluate(() =>
    [...document.querySelectorAll('.hermes-group')].map((g) => ({
      id: g.className.replace('hermes-group ', '').trim(),
      title: (g.querySelector('.hermes-group-title') || {}).textContent || '',
      count: (g.querySelector('.hermes-group-count') || {}).textContent || '0',
    }))
  );
  console.log('分组:', JSON.stringify(groups));
  check('点「静默」后有「已静默」分组', ok && groups.some((g) => g.id.includes('snoozed')), JSON.stringify(groups));
}

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

try {
  await browser.disconnect();
} catch {}
child.kill();
await sleep(1000);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
