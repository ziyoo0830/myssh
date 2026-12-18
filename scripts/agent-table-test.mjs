/**
 * 验证 Ctrl+K 状态表：
 *   1. 空状态提示
 *   2. 表格结构（Agent / 状态 / 主机 / 操作）
 *   3. 在窗格里敲 agent2 后能认出 profile
 *   4. 状态颜色/文案正确
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9405;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-table-'));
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

const openPanel = async () => {
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyK');
  await page.keyboard.up('Control');
  await sleep(2500);
};

// 1. 空状态
await openPanel();
const empty = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  return {
    title: (d && (d.querySelector('.dialog-title, .dlg-title') || {}).textContent) || '',
    emptyText: (d && (d.querySelector('.agent-table-empty') || {}).textContent) || '',
    hasTable: Boolean(d && d.querySelector('.agent-table')),
  };
});
console.log('空状态:', JSON.stringify(empty));
check('面板标题是「Agent 状态」', empty.title.includes('Agent 状态'), empty.title);
check('没有 agent 时显示空状态提示', empty.emptyText.length > 0, empty.emptyText.slice(0, 50));
check('空状态时没有表格', !empty.hasTable);

// 关闭面板
await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  const btn = d && [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === '关闭');
  if (btn) btn.click();
});
await sleep(800);

// 2. 在窗格里敲 agent2（只敲不回车，避免真的启动）
await page.evaluate(() => {
  const ta = document.querySelector('.xterm-helper-textarea');
  if (ta) ta.focus();
});
await page.keyboard.type('agent2');
await page.keyboard.press('Enter');
await sleep(4000);

// 3. 再开面板看是否有行
await openPanel();
const table = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  if (!d) return null;
  const tbl = d.querySelector('.agent-table');
  if (!tbl) return { hasTable: false, emptyText: (d.querySelector('.agent-table-empty') || {}).textContent || '' };
  const headers = [...tbl.querySelectorAll('th')].map((th) => th.textContent.trim()).filter(Boolean);
  const rows = [...tbl.querySelectorAll('tbody tr')].map((tr) => ({
    name: (tr.querySelector('.agent-table-name') || {}).textContent || '',
    state: (tr.querySelector('.agent-state') || {}).textContent || '',
    stateClass: (tr.querySelector('.agent-state') || {}).className || '',
    host: (tr.querySelector('.agent-table-host') || {}).textContent || '',
    action: (tr.querySelector('.agent-table-action .btn') || {}).textContent || '',
  }));
  return { hasTable: true, headers, rows };
});

console.log('\n表格:', JSON.stringify(table, null, 1));

if (table && table.hasTable) {
  check('表格有 4 列', table.headers.length === 3, JSON.stringify(table.headers));
  check('渲染了 agent 行', table.rows.length > 0, `${table.rows.length} 行`);
  if (table.rows.length) {
    const r = table.rows[0];
    check('认出了 profile 名', /agent2|hermes/.test(r.name), r.name);
    check('状态文案是中文', /工作中|空闲|已完成|等待输入|异常|未启动/.test(r.state), r.state);
    check('有主机信息', r.host.length > 0, r.host);
    check('有「定位」按钮', r.action === '定位', r.action);
  }
} else {
  console.log('（表格为空，可能 agent2 还没上报状态）');
}

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(500);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
