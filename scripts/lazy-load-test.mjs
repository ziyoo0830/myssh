/**
 * 验证懒加载：
 *   - 启动时只加载主 bundle，不加载 Settings / SftpPanel 等
 *   - 打开设置面板时才按需加载对应 chunk
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9435;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-lazy-'));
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

/* 记录所有加载的 JS 文件 */
const loaded = new Set();
page.on('response', (res) => {
  const url = res.url();
  if (url.endsWith('.js')) {
    loaded.add(url.split('/').pop());
  }
});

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

const initial = [...loaded];
console.log('启动后加载的 JS:', JSON.stringify(initial));

/*
 * 注意：app.js 在 puppeteer 挂上 response 监听之前就已经加载完了，
 * 所以这里看不到它是正常的。改为验证"页面确实跑起来了"。
 */
const alive = await page.evaluate(() => Boolean(document.querySelector('.xterm-screen')));
check('主 bundle 已执行（终端渲染出来了）', alive);
check(
  '启动时没有加载 Settings chunk',
  !initial.some((f) => /^Settings-/.test(f)),
  '按需加载'
);
check(
  '启动时没有加载 SftpPanel chunk',
  !initial.some((f) => /^SftpPanel-/.test(f)),
  '按需加载'
);
check(
  '启动时没有加载 Properties chunk',
  !initial.some((f) => /^Properties-/.test(f))
);

/* 打开设置面板，验证按需加载 */
const beforeOpen = loaded.size;
await page.keyboard.down('Control');
await page.keyboard.press('Comma');
await page.keyboard.up('Control');
await sleep(3000);

const afterOpen = [...loaded];
console.log('打开设置后新增:', afterOpen.filter((f) => !initial.includes(f)));

check(
  '打开设置后加载了 Settings chunk',
  afterOpen.some((f) => /^Settings-/.test(f)),
  '懒加载生效'
);

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(500);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
