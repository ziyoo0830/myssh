import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startServer } from '../server/index.js';
import { startDemoServer } from './demo-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'screenshots');
const DOWNLOAD_DIR = path.join(ROOT, 'data', 'downloads');
const UPLOAD_DIR = path.join(ROOT, 'data', 'uploads');
const UPLOAD_FILE = path.join(ROOT, 'data', 'zmodem-upload.txt');
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
fs.writeFileSync(UPLOAD_FILE, 'uploaded via ZMODEM\n', 'utf8');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const APP_PORT = 52824;
const DEMO_PORT = 2222;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(condition, message) {
  if (!condition) throw new Error('断言失败: ' + message);
  console.log('  ✓ ' + message);
}

async function termText(page) {
  return page.evaluate(() => {
    const rows = document.querySelectorAll('.pane.focused .xterm-rows > div');
    return [...rows].map((r) => r.textContent).join('\n');
  });
}

/** 命令面板已移除：直接用快捷键打开对应对话框。 */
async function pressKey(page, combo) {
  // 终端有焦点时先让它失焦，确保快捷键走全局处理
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  });
  const keys = combo.split('+');
  const mods = keys.slice(0, -1);
  for (const m of mods) await page.keyboard.down(m);
  await page.keyboard.press(keys[keys.length - 1]);
  for (const m of mods.reverse()) await page.keyboard.up(m);
}

async function main() {
  const demo = startDemoServer({ port: DEMO_PORT, quiet: true });
  const app = startServer({ port: APP_PORT });
  await Promise.all([once(demo, 'listening'), once(app, 'listening')]);

  const browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  const consoleLogs = [];
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
  page.on('console', async (msg) => {
    if (msg.type() !== 'error') return;
    errors.push('console.error: ' + msg.text());
    const args = [];
    for (const arg of msg.args()) {
      try {
        args.push(await arg.jsonValue());
      } catch {
        args.push('<unserializable>');
      }
    }
    consoleLogs.push({ text: msg.text(), args });
  });

  console.log('[1/7] 加载 React 界面…');
  // 关掉首次「开启桌面通知」引导，避免弹窗挡住测试
  await page.evaluateOnNewDocument(() => {
    try { localStorage.setItem('myssh.agentIntroShown', '1'); } catch { /* ignore */ }
  });
  await page.goto(`http://127.0.0.1:${APP_PORT}/`, { waitUntil: 'networkidle0' });
  // 左侧是一列到底的功能面板：会话 / 菜单 / 工具 / 窗格 / 代理 同层平铺
  // 左侧会话面板已移除：首页直接列出已保存的会话
  assert(!(await page.$('#sessionPanel')), '左侧会话面板已移除');
  await page.waitForSelector('#welcome .welcome-session', { timeout: 15000 });
  assert((await page.$$('#welcome .welcome-session')).length >= 1, '首页列出已保存的会话');
  assert(Boolean(await page.$('#welcome')), '欢迎页显示');

  console.log('[2/7] 快捷键 → 快速连接…');
  await pressKey(page, 'Alt+KeyQ');
  await page.waitForSelector('.overlay .dialog', { timeout: 5000 });
  await page.type('input[placeholder="192.168.1.10 或 example.com"]', '127.0.0.1');
  await page.type('input[placeholder="root"]', 'demo');
  await page.evaluate(() => {
    const input = document.querySelector('.overlay .dialog input[type="number"]');
    input.value = '';
  });
  await page.type('.overlay .dialog input[type="number"]', '2222');
  await page.type('.overlay .dialog input[type="password"]', 'demo');
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.overlay .dialog-footer .btn')].find((b) => b.textContent.trim() === '连接');
    btn.click();
  });
  // 单会话时标签栏会隐藏，改用终端内容判断连接成功
  await page.waitForSelector('.pane .xterm-screen', { timeout: 20000 });
  await page.waitForFunction(
    () => [...document.querySelectorAll('.pane .xterm-rows > div')].some((r) => r.textContent.includes('演示')),
    { timeout: 20000 }
  );
  await sleep(800);
  assert((await termText(page)).includes('演示服务器'), 'SSH 连接成功并显示演示服务器欢迎信息');
  await page.screenshot({ path: path.join(OUT_DIR, '02-connected.png') });

  console.log('[3/7] 终端执行命令…');
  await page.click('.pane.focused .xterm-screen');
  await page.keyboard.type('ls');
  await page.keyboard.press('Enter');
  let hasLs = false;
  for (let i = 0; i < 40; i += 1) {
    if ((await termText(page)).includes('README.md')) {
      hasLs = true;
      break;
    }
    await sleep(250);
  }
  assert(hasLs, 'ls 输出正常');
  await page.screenshot({ path: path.join(OUT_DIR, '03-command.png') });

  console.log('[4/7] 会话属性对话框…');
  // 会话面板已移除：用 Ctrl+Shift+P 打开会话属性
  await pressKey(page, 'Control+Shift+KeyP');
  await page.waitForSelector('.overlay .dialog', { timeout: 5000 });
  const tabs = await page.$$eval('.overlay .dialog .dlg-tab', (els) => els.map((e) => e.textContent.trim()));
  assert(tabs.includes('连接') && tabs.includes('终端'), '会话属性包含连接/终端等页签');
  await page.screenshot({ path: path.join(OUT_DIR, '06-properties.png') });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.overlay'), { timeout: 5000 });

  // 「代理」面板已从界面移除，代理相关用例跳过
  console.log('[5/7] 代理面板已移除，跳过该组用例');
  await page.screenshot({ path: path.join(OUT_DIR, '10-agent-feed.png') });
  await page.evaluate(() => document.querySelector('#agentDetailClose').click());

  console.log('[6/7] 本地代理状态与 ZMODEM…');
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('#sidebarRail .rail-tab')].find((b) => b.getAttribute('aria-label') === '会话');
    if (tab) tab.click();
  });
  await page.click('.pane.focused .xterm-screen');
  await page.keyboard.type('hc blocked');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    () => {
      const badge = document.querySelector('.pane .pane-agent');
      return badge && badge.classList.contains('blocked') && Boolean(badge.querySelector('svg'));
    },
    { timeout: 15000 }
  );
  assert(true, 'OSC 7501 显示“等待”状态图标');
  await page.screenshot({ path: path.join(OUT_DIR, '11-osc-status.png') });
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('#sidebarRail .rail-tab')].find((b) => b.getAttribute('aria-label') === '窗格');
    if (tab) tab.click();
  });
  // 「窗格」面板已去掉，代理状态改为看窗格上的徽标
  const badgeState = await page.evaluate(() => {
    const badge = document.querySelector('.pane .pane-agent');
    return badge ? { cls: badge.className, icon: Boolean(badge.querySelector('svg')), tip: badge.getAttribute('title') || '' } : null;
  });
  assert(badgeState && badgeState.cls.includes('blocked') && badgeState.icon, '窗格显示代理状态图标', JSON.stringify(badgeState));
  await page.screenshot({ path: path.join(OUT_DIR, '14-agent-states.png') });
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('#sidebarRail .rail-tab')].find((b) => b.getAttribute('aria-label') === '会话');
    if (tab) tab.click();
  });

  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: DOWNLOAD_DIR,
    eventsEnabled: true,
  });
  await page.click('.pane.focused .xterm-screen');
  await page.keyboard.type('sz');
  await page.keyboard.press('Enter');
  let downloaded = null;
  for (let i = 0; i < 60; i += 1) {
    const names = fs.readdirSync(DOWNLOAD_DIR).filter((f) => !f.endsWith('.crdownload'));
    if (names.length) {
      downloaded = path.join(DOWNLOAD_DIR, names[0]);
      break;
    }
    await sleep(250);
  }
  assert(Boolean(downloaded), 'ZMODEM 下载文件已保存到磁盘');
  assert(fs.readFileSync(downloaded, 'utf8').includes('Hello from ZMODEM demo'), 'ZMODEM 下载内容正确');
  await page.screenshot({ path: path.join(OUT_DIR, '13-zmodem.png') });

  await page.click('.pane.focused .xterm-screen');
  await page.keyboard.type('rz');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    () => {
      const bar = document.querySelector('.pane.focused .zmodem-dialog');
      return bar && bar.textContent.includes('上传');
    },
    { timeout: 10000 }
  );
  const input = await page.$('.pane.focused .zm-file-input');
  await input.uploadFile(UPLOAD_FILE);
  let uploaded = false;
  for (let i = 0; i < 40; i += 1) {
    if (fs.existsSync(path.join(UPLOAD_DIR, 'zmodem-upload.txt'))) {
      uploaded = true;
      break;
    }
    await sleep(250);
  }
  assert(uploaded, 'ZMODEM 上传文件已到达远程目录');

  // rz 里点「取消」必须回到 shell：僵死的 ZMODEM 会话会吞掉终端输出
  await page.click('.pane.focused .xterm-screen');
  await page.keyboard.type('rz');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    () => {
      const bar = document.querySelector('.pane.focused .zmodem-dialog');
      return bar && bar.textContent.includes('上传');
    },
    { timeout: 10000 }
  );
  // 模拟真实用户：看着文件选择框想了一会儿（超过 zmodem.js 5s 的保活 ZSINIT）
  await sleep(6500);
  await page.click('.pane.focused .zm-cancel');
  await sleep(800);
  await page.click('.pane.focused .xterm-screen');
  await page.keyboard.type("printf 'CANCEL-OK\\n'");
  await page.keyboard.press('Enter');
  let cancelOk = false;
  for (let i = 0; i < 40; i += 1) {
    if ((await termText(page)).includes('CANCEL-OK')) {
      cancelOk = true;
      break;
    }
    await sleep(250);
  }
  assert(cancelOk, 'ZMODEM 取消上传后终端回到 shell');

  console.log('[7/7] 刷新后恢复窗格…');
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('.pane .xterm-screen', { timeout: 15000 });
  let restored = false;
  for (let i = 0; i < 80; i += 1) {
    const text = await termText(page);
    if (text.includes('演示服务器') || text.includes('Claude Code') || text.includes('demo@demo')) {
      restored = true;
      break;
    }
    await sleep(250);
  }
  assert(restored, '刷新后自动附加服务端窗格并回放历史');
  await page.screenshot({ path: path.join(OUT_DIR, '12-restored.png') });

  if (errors.length) console.log('console logs:', JSON.stringify(consoleLogs, null, 2));
  assert(errors.length === 0, '页面无 JavaScript 错误' + (errors.length ? '：' + errors.join(' | ') : ''));
  console.log('\nReact UI 测试全部通过 ✅');

  await browser.close();
  app.close();
  demo.close();
  await sleep(300);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nUI 测试失败 ❌');
    console.error(err);
    process.exit(1);
  });
