/**
 * 多窗格 / 多 clone / 按窗格 SFTP 全面测试。
 * 运行：node scripts/_multi-test.mjs
 */
import puppeteer from 'puppeteer-core';
import { startServer } from '../server/index.js';

const demo = (await import('./demo-server.js')).startDemoServer({ port: 2222, quiet: true });
const app = startServer({ port: 52979 });
await Promise.all([new Promise((r) => demo.once('listening', r)), new Promise((r) => app.once('listening', r))]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (ok, label, extra) => {
  results.push({ ok, label });
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? ` — ${extra}` : ''}`);
};

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 900 });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errs.push(m.text());
});

  // 关掉首次「开启桌面通知」引导，避免弹窗挡住测试
  await page.evaluateOnNewDocument(() => {
    try { localStorage.setItem('myssh.agentIntroShown', '1'); } catch { /* ignore */ }
  });
await page.goto('http://127.0.0.1:52979/', { waitUntil: 'networkidle0' });
// 会话面板已移除：从首页的已保存会话列表里打开
await page.waitForSelector('#welcome .welcome-session', { timeout: 15000 });
await page.evaluate(() => {
  const row =
    [...document.querySelectorAll('#welcome .welcome-session')].find((r) => r.textContent.includes('Demo')) ||
    document.querySelector('#welcome .welcome-session');
  row.click();
});
await page.waitForSelector('.pane .xterm-screen', { timeout: 20000 });
await sleep(2500);

const state = () =>
  page.evaluate(() => ({
    panes: document.querySelectorAll('.pane').length,
    terminals: document.querySelectorAll('.pane .xterm-screen').length,
    empty: document.querySelectorAll('.pane.pane-empty').length,
    sftpVisible: [...document.querySelectorAll('#sftpPanel')].filter((el) => !el.hidden).length,
  }));

const focusPane = (index) =>
  page.evaluate((i) => {
    const panes = document.querySelectorAll('.pane');
    const pane = panes[i];
    if (!pane) return;
    pane.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const screen = pane.querySelector('.xterm-screen');
    if (screen) screen.click();
  }, index);

const openMenu = async (index) => {
  await page.evaluate(() => {
    const pane = document.querySelector('.pane.focused') || document.querySelector('.pane');
    pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 200 }));
  });
  await page.waitForSelector('.menu-item', { timeout: 5000 });
  await page.evaluate((i) => {
    const items = [...document.querySelectorAll('.menu-item')];
    const item = items[i];
    if (item) item.click();
  }, index);
  await sleep(900);
};

console.log('[1] 多次 clone');
await openMenu(5);
let s = await state();
check(s.panes === 2 && s.terminals === 2 && s.empty === 0, '右 clone → 2 个终端窗格', JSON.stringify(s));

await focusPane(0);
await openMenu(7);
s = await state();
check(s.panes === 3 && s.terminals === 3, '下 clone → 3 个终端窗格', JSON.stringify(s));

await focusPane(1);
await openMenu(4);
s = await state();
check(s.panes === 4 && s.terminals === 4, '左 clone → 4 个终端窗格', JSON.stringify(s));

await focusPane(2);
await openMenu(6);
s = await state();
check(s.panes === 5 && s.terminals === 5, '上 clone → 5 个终端窗格', JSON.stringify(s));

console.log('[2] 新建空窗格 + 关闭');
await focusPane(0);
await openMenu(1);
s = await state();
check(s.panes === 6 && s.empty === 1, '新建窗格 → 出现空白窗格', JSON.stringify(s));
check(await page.evaluate(() => Boolean(document.querySelector('.pane.pane-empty .pane-empty-close'))), '空窗格有关闭按钮');

await page.evaluate(() => document.querySelector('.pane.pane-empty .pane-empty-close').click());
await sleep(800);
s = await state();
check(s.panes === 5 && s.empty === 0, '点关闭按钮 → 空窗格撤掉', JSON.stringify(s));

console.log('[3] 窗格互相独立');
await focusPane(0);
// 用 ElementHandle 点进第一个窗格的终端，确保键盘焦点在那里
const screens = await page.$$('.pane .xterm-screen');
await screens[0].click();
await sleep(400);
await page.keyboard.type('echo PANE-A-OK');
await page.keyboard.press('Enter');
await sleep(1200);
const texts = await page.evaluate(() =>
  [...document.querySelectorAll('.pane')].map((p) => (p.querySelector('.xterm-rows') || {}).textContent || '')
);
const hits = texts.filter((t) => t.includes('PANE-A-OK')).length;
check(hits === 1, '命令只在被点中的窗格执行，其余窗格没有串输出', `命中 ${hits} 个窗格`);

console.log('[4] 每个窗格独立的 SFTP');
await focusPane(0);
await openMenu(8);
s = await state();
check(s.sftpVisible === 1, '窗格 1 打开 SFTP', JSON.stringify(s));

await focusPane(1);
await openMenu(8);
s = await state();
check(s.sftpVisible === 2, '窗格 2 也打开 SFTP（两个同时存在）', JSON.stringify(s));

const hosts = await page.evaluate(() =>
  [...document.querySelectorAll('#sftpPanel')].filter((el) => !el.hidden).map((el) => (el.querySelector('#sftpHost') || {}).textContent || '')
);
check(hosts.length === 2 && hosts[0] === hosts[1], '两个 SFTP 面板都指向各自窗格的会话', hosts.join(' | '));

await focusPane(0);
await page.evaluate(() => {
  const panel = [...document.querySelectorAll('#sftpPanel')].find((el) => !el.hidden);
  const btn = panel && panel.querySelector('.sftp-close');
  if (btn) btn.click();
});
await sleep(800);
s = await state();
check(s.sftpVisible === 1, '关掉窗格 1 的 SFTP，窗格 2 的仍在', JSON.stringify(s));

check(errs.length === 0, '全程无 JavaScript 错误', errs.slice(0, 2).join(' | '));
await page.screenshot({ path: 'D:\\deepseek-harness\\default-workspace\\myssh\\screenshots\\107-multi-pane.png' });

await browser.close();
app.close();
demo.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
