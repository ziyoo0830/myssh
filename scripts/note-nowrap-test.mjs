/**
 * 验证说明行不折行：比较元素的实际高度和单行高度。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9415;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-note-'));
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
await sleep(12000);

const note = await page.evaluate(() => {
  const el = document.querySelector('.agent-table-note');
  if (!el) return null;
  const cs = getComputedStyle(el);
  const lineHeight = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.6;
  return {
    text: el.textContent.trim(),
    height: el.getBoundingClientRect().height,
    paddingTop: parseFloat(cs.paddingTop),
    paddingBottom: parseFloat(cs.paddingBottom),
    lineHeight,
    whiteSpace: cs.whiteSpace,
    // 内容宽度 vs 容器宽度：内容更宽说明被截断或该折行
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  };
});

console.log('说明行:', JSON.stringify(note, null, 1));

check('有说明行', Boolean(note));
if (note) {
  const contentHeight = note.height - note.paddingTop - note.paddingBottom;
  // 单行高度约等于 line-height；两行会接近两倍
  const lines = Math.round(contentHeight / note.lineHeight);
  check('说明只有一行', lines === 1, `内容高 ${contentHeight.toFixed(1)}px / 行高 ${note.lineHeight}px ≈ ${lines} 行`);
  check('white-space 是 nowrap', note.whiteSpace === 'nowrap', note.whiteSpace);
  check('文字没被截断', note.scrollWidth <= note.clientWidth + 1, `scroll=${note.scrollWidth} client=${note.clientWidth}`);
  // 文案要完整：包含前后两半
  check(
    '文案完整（含后半句）',
    /只能看出在不在跑/.test(note.text) && /窗格里的上报/.test(note.text),
    `${note.text.length} 字`
  );
}

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(500);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
