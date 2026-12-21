/**
 * 验证 Canvas 渲染器是否生效。
 *
 * DOM 渲染器：每个字符/样式生成真实 DOM 节点，屏幕区是大量 <div>
 * Canvas 渲染器：屏幕区只有 <canvas>，DOM 节点数骤降
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9430;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-canvas-'));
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
await sleep(10000);

const info = await page.evaluate(() => {
  const screen = document.querySelector('.xterm-screen');
  const host = document.querySelector('.term-host');
  return {
    hasScreen: Boolean(screen),
    canvases: document.querySelectorAll('.xterm-screen canvas, .xterm canvas').length,
    screenChildren: screen ? screen.children.length : 0,
    screenChildTags: screen ? [...screen.children].map((c) => c.tagName.toLowerCase()) : [],
    // 整个终端区域的 DOM 节点数
    totalNodes: host ? host.querySelectorAll('*').length : 0,
    rows: document.querySelectorAll('.xterm-rows > div').length,
  };
});

console.log('终端 DOM 结构:', JSON.stringify(info, null, 1));

check('终端已渲染', info.hasScreen);
check('使用了 canvas 渲染', info.canvases > 0, `找到 ${info.canvases} 个 canvas`);
check('DOM 节点数很少（canvas 的特征）', info.totalNodes < 200, `${info.totalNodes} 个节点`);
check('没有逐行 DOM 节点', info.rows === 0, `${info.rows} 个 .xterm-rows > div`);

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(500);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
