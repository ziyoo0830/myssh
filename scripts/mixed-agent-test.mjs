/**
 * 验证混合方案：
 *   - 窗格里的 agent 显示精确状态（OSC）
 *   - 外部客户端的 agent 显示「运行中（外部）」
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9410;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-mix-'));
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

// 开面板，等远程扫描返回（最多 12 秒）
await page.keyboard.down('Control');
await page.keyboard.press('KeyK');
await page.keyboard.up('Control');
await sleep(12000);

const state = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return null;
  const tbl = d.querySelector('.agent-table');
  return {
    hasTable: Boolean(tbl),
    empty: (d.querySelector('.agent-table-empty') || {}).textContent || '',
    note: (d.querySelector('.agent-table-note') || {}).textContent || '',
    rows: tbl
      ? [...tbl.querySelectorAll('tbody tr')].map((tr) => ({
          name: (tr.querySelector('.agent-table-name') || {}).textContent || '',
          state: (tr.querySelector('.agent-state') || {}).textContent || '',
          stateClass: (tr.querySelector('.agent-state') || {}).className || '',
          hasLocate: Boolean(tr.querySelector('.agent-table-action .btn')),
        }))
      : [],
  };
});

console.log('面板:', JSON.stringify(state, null, 1));

check('面板打开', Boolean(state));
if (state && state.hasTable) {
  check('列出了 agent', state.rows.length > 0, `${state.rows.length} 行`);

  // 标签是「运行中 (外部)」，括号用半角
  const ext = state.rows.filter((r) => /外部/.test(r.state));
  check('有外部运行中的 agent（agent2 在别的客户端跑）', ext.length > 0, JSON.stringify(ext.map((r) => r.name)));
  if (ext.length) {
    check('外部 agent 没有「定位」按钮', ext.every((r) => !r.hasLocate));
    check('外部 agent 用半角括号', /运行中 \(外部\)/.test(ext[0].state), ext[0].state);
  }
  check('有说明文字解释外部 agent', /运行中 \(外部\)/.test(state.note), state.note.slice(0, 60));
} else if (state && state.empty) {
  check('空状态有提示', state.empty.length > 0, state.empty.slice(0, 50));
}

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(500);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
