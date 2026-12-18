/**
 * 部署版实机验证：右键的剪贴板三项 + SFTP 窗口（含非活动窗格）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9380;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-fin-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
fs.copyFileSync(
  path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json'),
  path.join(dataDir, 'sessions.json')
);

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

const openMenu = async () => {
  await page.evaluate(() => {
    const el = document.querySelector('.pane .term-host') || document.querySelector('.pane');
    const r = el.getBoundingClientRect();
    el.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: r.x + 70,
        clientY: r.y + 70,
        button: 2,
      })
    );
  });
  await sleep(400);
};
const clickItem = (label) =>
  page.evaluate((l) => {
    const hit = [...document.querySelectorAll('#contextMenu .menu-item')].find((n) => n.textContent.trim() === l);
    if (hit) hit.click();
    return Boolean(hit);
  }, label);

// 1. 剪贴板 API
const clip = await page.evaluate(async () => {
  try {
    await navigator.clipboard.writeText('__PROBE__');
    return (await navigator.clipboard.readText()) === '__PROBE__';
  } catch (e) {
    return 'ERR:' + e.message.slice(0, 60);
  }
});
check('剪贴板读写可用', clip === true, String(clip));

// 2. 复制上下文（先往终端里写点内容，否则屏幕是空的）
await page.evaluate(() => {
  const ta = document.querySelector('.xterm-helper-textarea');
  if (ta) ta.focus();
});
await page.keyboard.type('echo MYS_COPY_TEST_LINE');
await page.keyboard.press('Enter');
await sleep(2000);

await openMenu();
await clickItem('复制上下文');
await sleep(900);
const ctx = await page.evaluate(async () => {
  try {
    return await navigator.clipboard.readText();
  } catch {
    return '';
  }
});
check('复制上下文写入剪贴板', ctx.length > 20 && ctx !== '__PROBE__', `${ctx.length} 字符`);

// 3. 粘贴
await openMenu();
await clickItem('粘贴');
await sleep(1200);
const pasteOk = await page.evaluate(() => {
  const t = document.querySelector('.xterm-rows');
  return Boolean(t && t.innerText.trim().length);
});
check('粘贴有反应', pasteOk);

// 4. SFTP 窗口（在非活动窗格上右键）
await page.keyboard.down('Control');
await page.keyboard.down('Shift');
await page.keyboard.press('KeyD');
await page.keyboard.up('Shift');
await page.keyboard.up('Control');
await sleep(5000);

const paneCount = await page.evaluate(() => document.querySelectorAll('.pane').length);
check('分屏成 2 个窗格', paneCount === 2, `${paneCount} 个`);

// 在第一个（非活动）窗格右键
await page.evaluate(() => {
  const panes = [...document.querySelectorAll('.pane')];
  const target = panes[0];
  const r = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: r.x + 60,
      clientY: r.y + 60,
      button: 2,
    })
  );
});
await sleep(400);
await clickItem('SFTP窗口');

let sftp = null;
for (let i = 0; i < 15; i += 1) {
  await sleep(1000);
  sftp = await page.evaluate(() => {
    const p = document.querySelector('#sftpPanel:not([hidden])');
    return p
      ? {
          rows: p.querySelectorAll('.sftp-row').length,
          status: (p.querySelector('.sftp-status') || {}).textContent || '',
        }
      : null;
  });
  if (sftp && sftp.rows > 0) break;
}
check('非活动窗格右键 SFTP 能列出目录', Boolean(sftp) && sftp.rows > 0, sftp ? `rows=${sftp.rows} "${sftp.status}"` : '面板未出现');

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

try {
  await browser.disconnect();
} catch {}
if (!exited) child.kill();
await sleep(1000);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
