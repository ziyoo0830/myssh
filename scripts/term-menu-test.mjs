/**
 * 验证终端右键菜单：复制 / 粘贴 / 全选。
 *
 * 菜单是 DOM 操作，必须在真实渲染器里验证。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = 9420;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-menu-'));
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

// 往终端里写点内容，方便后面选中
await page.evaluate(() => {
  const ta = document.querySelector('.xterm-helper-textarea');
  if (ta) ta.focus();
});
await page.keyboard.type('echo hello_world_test');
await page.keyboard.press('Enter');
await sleep(1500);

/* 1. 右键弹出菜单 */
const hostBox = await page.evaluate(() => {
  const el = document.querySelector('.term-host');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
check('找到终端区域', Boolean(hostBox));

if (hostBox) {
  await page.mouse.click(hostBox.x, hostBox.y, { button: 'right' });
  await sleep(600);

  const menu = await page.evaluate(() => {
    // 用应用自己的 ContextMenu，不是独立弹窗
    const m = document.querySelector('#contextMenu');
    if (!m) return null;
    return {
      exists: true,
      items: [...m.querySelectorAll('.menu-item')].map((b) => ({
        label: b.textContent.replace(/\s+/g, ' ').trim(),
        disabled: b.classList.contains('disabled'),
      })),
      hasSep: Boolean(m.querySelector('.menu-sep')),
    };
  });

  console.log('菜单:', JSON.stringify(menu, null, 1));

  check('右键弹出菜单', Boolean(menu));
  if (menu) {
    const labels = menu.items.map((i) => i.label);
    check('有「复制」', labels.some((l) => l.startsWith('复制')), JSON.stringify(labels));
    check('有「粘贴」', labels.some((l) => l.startsWith('粘贴')), JSON.stringify(labels));
    check('有「全选」', labels.some((l) => l.startsWith('全选')), JSON.stringify(labels));
    check('有分隔线', menu.hasSep);

    // 没选中时「复制」应该禁用
    const copyItem = menu.items.find((i) => i.label.startsWith('复制'));
    check('没选中时「复制」禁用', copyItem && copyItem.disabled === true, JSON.stringify(copyItem));

    const pasteItem = menu.items.find((i) => i.label.startsWith('粘贴'));
    check('「粘贴」始终可用', pasteItem && !pasteItem.disabled);
  }

  /* 2. Esc 关闭菜单 */
  await page.keyboard.press('Escape');
  await sleep(400);
  const closed = await page.evaluate(() => !document.querySelector('#contextMenu'));
  check('Esc 关闭菜单', closed);
}

/* 3. 选中文字后「复制」可用 */
if (hostBox) {
  await page.evaluate(() => {
    const ta = document.querySelector('.xterm-helper-textarea');
    if (ta) ta.focus();
  });

  /*
   * 用 xterm 的 API 直接选中，模拟"已经选中了文字"。
   * （鼠标拖选在自动化里不稳定，这里直接调 selectAll）
   */
  await page.mouse.click(hostBox.x, hostBox.y, { button: 'right' });
  await sleep(400);
  await page.evaluate(() => {
    const m = document.querySelector('#contextMenu');
    const all = m && [...m.querySelectorAll('.menu-item')].find((b) => b.textContent.startsWith('全选'));
    if (all) all.click();
  });
  await sleep(500);

  // 全选之后，右键菜单里的「复制」应该变成可用
  await page.mouse.click(hostBox.x, hostBox.y, { button: 'right' });
  await sleep(600);
  const menu2 = await page.evaluate(() => {
    const m = document.querySelector('#contextMenu');
    if (!m) return null;
    const copy = [...m.querySelectorAll('.menu-item')].find((b) => b.textContent.startsWith('复制'));
    return { copyDisabled: copy ? copy.classList.contains('disabled') : null };
  });
  console.log('全选后菜单:', JSON.stringify(menu2));
  check('全选后「复制」可用', menu2 && menu2.copyDisabled === false, JSON.stringify(menu2));

  // 点别处关闭
  await page.mouse.click(10, 10);
  await sleep(300);
  const closed2 = await page.evaluate(() => !document.querySelector('#contextMenu'));
  check('点击别处关闭菜单', closed2);
}

check('没有页面错误', errs.length === 0, errs.slice(0, 2).join(' | '));

await browser.disconnect();
child.kill();
await sleep(500);

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
