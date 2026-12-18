/**
 * 在真实界面上验证 4 种 agent 状态显示是否正确。
 * 需要先跑 scripts/state-fixtures.mjs setup 建立 fixture。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9370;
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

const EXPECT = {
  'hermes-agent8': '工作中',
  'hermes-agent9': '等待输入',
  'hermes-agent10': '异常',
  'hermes-agent11': '空闲',
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-ui-'));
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

// 关掉首次启动介绍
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

// 先连接一个会话（Ctrl+K 要求当前窗格已连接）
await page.waitForSelector('.welcome-session', { timeout: 30000 });
await page.evaluate(() => {
  const items = [...document.querySelectorAll('.welcome-session')];
  (items.find((e) => /y3138|192\.168/.test(e.textContent)) || items[0]).click();
});
await sleep(9000);
console.log('已连接会话');

// 打开 Ctrl+K
await page.keyboard.down('Control');
await page.keyboard.press('KeyK');
await page.keyboard.up('Control');
await sleep(10000);

// 切到「全部主机」，否则面板只显示当前窗格的 agent
const switched = await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.hermes-host')].find((b) => /全部主机/.test(b.textContent));
  if (btn) {
    btn.click();
    return true;
  }
  return false;
});
console.log('切到全部主机:', switched);
await sleep(9000);

// 读面板内容
const rows = await page.evaluate(() => {
  return [...document.querySelectorAll('.hermes-row')].map((r) => {
    const name = (r.querySelector('.hermes-name') || {}).textContent || '';
    const state = (r.querySelector('.hermes-state') || {}).textContent || '';
    const dot = r.querySelector('.hermes-dot');
    return {
      name: name.trim(),
      state: state.trim(),
      dotClass: dot ? dot.className : '',
      rowClass: r.className,
    };
  });
});

console.log('面板内容:');
for (const r of rows) console.log(`  ${r.name.padEnd(20)} state="${r.state}"`);

console.log('\n=== 状态显示校验 ===');
for (const [agent, expectState] of Object.entries(EXPECT)) {
  const row = rows.find((r) => r.name === agent);
  if (!row) {
    check(`${agent} 出现在面板里`, false, '未找到');
    continue;
  }
  check(`${agent} 显示「${expectState}」`, row.state === expectState, `实际="${row.state}"`);
  // 状态点颜色类名也校验
  const stateKey = { 工作中: 'working', 等待输入: 'blocked', 异常: 'errored', 空闲: 'idle' }[expectState];
  check(`${agent} 状态点样式为 ${stateKey}`, row.dotClass.includes(stateKey), row.dotClass);
}

// 图例
const legend = await page.evaluate(() =>
  [...document.querySelectorAll('.hermes-legend-item')].map((e) => e.textContent.trim())
);
check('状态图例完整', legend.length === 5, JSON.stringify(legend));

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

try {
  await browser.disconnect();
} catch {}
child.kill();
await sleep(1000);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
