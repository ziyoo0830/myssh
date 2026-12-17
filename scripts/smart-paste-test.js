/**
 * 智能粘贴测试（Ctrl+V）：
 *   1) 普通文字 → 直接粘进终端
 *   2) 大段文字 → 存成服务器 /tmp/paste-*.txt，终端里给出路径
 *   3) 剪贴板是文件 → 分块上传到 /tmp，终端里给出路径
 *
 * 浏览器模式下没有 __mysshClip，这里注入一个假的来驱动同一条代码路径。
 */
import puppeteer from 'puppeteer-core';
import { startDemoServer } from './demo-server.js';
import { startServer } from '../server/index.js';

const DEMO_PORT = 2222;
const APP_PORT = 53103;
const once = (emitter, event) => new Promise((r) => emitter.once(event, r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    fails.push(name);
    console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

const demo = startDemoServer({ port: DEMO_PORT, quiet: true });
const app = startServer({ port: APP_PORT });
await Promise.all([once(demo, 'listening'), once(app, 'listening')]);

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: true,
  args: ['--no-sandbox'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1100, height: 780 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

  // 关掉首次「开启桌面通知」引导，避免弹窗挡住测试
  await page.evaluateOnNewDocument(() => {
    try { localStorage.setItem('myssh.agentIntroShown', '1'); } catch { /* ignore */ }
  });
await page.goto(`http://127.0.0.1:${APP_PORT}/`, { waitUntil: 'networkidle0' });
await page.waitForSelector('#welcome .welcome-session');
await page.evaluate(() => document.querySelector('#welcome .welcome-session').click());
await page.waitForSelector('.pane .xterm-screen', { timeout: 20000 });
await sleep(3000);

const termText = () =>
  page.evaluate(() => [...document.querySelectorAll('.pane .xterm-rows > div')].map((r) => r.textContent).join('\n'));

// 注入假剪贴板：clipState 由测试控制
await page.evaluate(() => {
  window.__clipTest = { text: '', files: [], chunk: null };
  window.__mysshClip = {
    active: true,
    read: async () => ({ text: window.__clipTest.text, files: window.__clipTest.files }),
    readChunk: async (_path, offset) => window.__clipTest.chunk(offset),
  };
});

console.log('[1] 普通文字直接粘贴');
await page.evaluate(() => {
  window.__clipTest.text = 'echo SHORT-PASTE';
  document.activeElement && document.activeElement.blur();
});
await page.keyboard.down('Control');
await page.keyboard.press('KeyV');
await page.keyboard.up('Control');
await sleep(1200);
await page.keyboard.press('Enter');
await sleep(1500);
const t1 = await termText();
check('文字已粘进终端', t1.includes('echo SHORT-PASTE'));

console.log('[2] 大段文字写到 /tmp');
const bigText = Array.from({ length: 120 }, (_, i) => `line-${i} 这是一段很长的文字`).join('\n');
await page.evaluate((text) => {
  window.__clipTest.text = text;
  document.activeElement && document.activeElement.blur();
}, bigText);
await page.keyboard.down('Control');
await page.keyboard.press('KeyV');
await page.keyboard.up('Control');
await sleep(2500);
const t2 = await termText();
check('提示已保存到 /tmp', /已把 120 行文字保存到服务器 \/tmp\/paste-/.test(t2), (t2.match(/\[已把[^\]]*\]/) || [''])[0]);
check('屏幕留下 # 注释行', /# \/tmp\/paste-\w+\.txt/.test(t2));
check('自动回车后回到提示符', /\$\s*$|❯|>\s*$/.test(t2.trim().split('\n').filter(Boolean).pop() || ''));
check('没有把 120 行刷进终端', !t2.includes('line-119'));

console.log('[3] 剪贴板文件上传到 /tmp');
await page.evaluate(() => {
  const payload = new TextEncoder().encode('hello from clipboard file\n'.repeat(500));
  window.__clipTest.text = '';
  window.__clipTest.files = [{ path: 'C:\\fake\\clip.txt', name: 'clip.txt', size: payload.length }];
  window.__clipTest.chunk = (offset) => {
    const slice = payload.subarray(offset, offset + 4096);
    let binary = '';
    for (let i = 0; i < slice.length; i += 1) binary += String.fromCharCode(slice[i]);
    return Promise.resolve({ ok: true, data: btoa(binary), read: slice.length, eof: offset + slice.length >= payload.length });
  };
  document.activeElement && document.activeElement.blur();
});
await page.keyboard.down('Control');
await page.keyboard.press('KeyV');
await page.keyboard.up('Control');
await sleep(3000);
const t3 = await termText();
check('提示已上传到 /tmp', /\[已上传到服务器\] \/tmp\/clip\.txt/.test(t3), (t3.match(/\[已上传[^\]]*\]/) || [''])[0]);
check('屏幕留下 # 注释行', /# \/tmp\/clip\.txt/.test(t3));

const list = await page.evaluate(async () => {
  const t = window.__mysshTerminalForTest;
  return null;
});

console.log('[4] 直接回车不应执行路径');
await page.keyboard.press('Enter');
await sleep(1500);
const t4 = await termText();
check('回车后没有报 command not found', !/command not found|Permission denied|No such file/.test(t4));

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (errors.length) console.log('页面错误:', errors.slice(0, 2));
if (fails.length) {
  console.log('失败项:', fails.join(', '));
}
await browser.close();
app.close();
demo.close();
process.exit(fails.length ? 1 : 0);
