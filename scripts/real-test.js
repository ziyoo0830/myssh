/**
 * 真实主机回归测试：用 %APPDATA%\MySSH\data 里保存的会话（y3138@192.168.18.128）
 * 跑一遍连接、命令、ZMODEM 上传/取消/下载。
 *
 * 运行：node scripts/real-test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import puppeteer from 'puppeteer-core';

process.env.MYSSH_DATA_DIR = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'MySSH', 'data');

const { startServer } = await import('../server/index.js');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 52899;
const OUT = path.join(process.cwd(), 'screenshots');
const DOWNLOADS = path.join(process.env.TEMP || os.tmpdir(), 'myssh-real-downloads');
const HOST_HINT = 'y3138';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pageErrors = [];
const results = [];
function check(ok, label, extra) {
  results.push({ ok, label, extra });
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? ` — ${extra}` : ''}`);
}

async function main() {
  fs.rmSync(DOWNLOADS, { recursive: true, force: true });
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });

  const app = startServer({ port: PORT });
  await once(app, 'listening');

  const browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => pageErrors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push('console: ' + m.text());
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS });

  console.log('[1/6] 加载界面并找到真实会话…');
  // 关掉首次「开启桌面通知」引导，避免弹窗挡住测试
  await page.evaluateOnNewDocument(() => {
    try { localStorage.setItem('myssh.agentIntroShown', '1'); } catch { /* ignore */ }
  });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('#welcome .welcome-session', { timeout: 15000 });
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('#welcome .welcome-session')].map((r) => r.textContent.trim())
  );
  const hasHost = rows.some((r) => r.includes(HOST_HINT));
  check(hasHost, '会话列表里有真实主机', rows.join(' | '));
  if (!hasHost) throw new Error('没有找到 ' + HOST_HINT + ' 会话');

  const termText = () =>
    page.evaluate(() => {
      const rowsEl = document.querySelectorAll('.pane .xterm-rows > div');
      return [...rowsEl].map((r) => r.textContent).join('\n');
    });

  console.log('[2/6] 双击连接…');
  await page.evaluate((hint) => {
    const row = [...document.querySelectorAll('#welcome .welcome-session')].find((r) => r.textContent.includes(hint));
    row.click();
  }, HOST_HINT);

  await page.waitForSelector('.pane .xterm-screen', { timeout: 20000 });
  let connected = false;
  for (let i = 0; i < 60; i += 1) {
    const text = await termText();
    if (text.includes('y3138@') || text.includes('debian')) {
      connected = true;
      break;
    }
    await sleep(500);
  }
  check(connected, 'SSH 连接建立');
  await sleep(1200);

  const chrome = await page.evaluate(() => ({
    tabbar: Boolean(document.querySelector('#tabbar')),
    paneHost: (document.querySelector('.pane .pane-host') || {}).textContent || '',
    // 顶部不再显示 MySSH 与会话状态（窗口按钮只在桌面版出现）
    bareTop: !document.querySelector('.panel-title') && !document.querySelector('#sessionTitle'),
  }));
  check(!chrome.tabbar, '单个会话不再占用标签栏（空间给终端）');
  check(chrome.paneHost.includes('192.168.18.128'), '窗格工具条显示当前连接', chrome.paneHost);
  check(chrome.bareTop, '面板顶部不再显示 MySSH 与会话状态');

  await page.screenshot({ path: path.join(OUT, '80-real-connected.png') });

  const type = async (text) => {
    await page.click('.pane .xterm-screen');
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  const waitFor = async (needle, ms = 12000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if ((await termText()).includes(needle)) return true;
      await sleep(250);
    }
    return false;
  };

  console.log('[3/6] 执行命令…');
  await type('echo REAL-OK-$((6*7))');
  check(await waitFor('REAL-OK-42'), '命令输出正确');

  await type('pwd; whoami');
  const info = await termText();
  check(info.includes('y3138'), 'whoami 正常', info.split('\n').slice(-4).join(' / '));

  console.log('[4/6] rz 上传：头部不能漏到终端…');
  const before = await termText();
  await type('rz');
  let barShown = false;
  for (let i = 0; i < 40; i += 1) {
    barShown = await page.evaluate(() => {
      const bar = document.querySelector('.pane .zmodem-dialog');
      return Boolean(bar && bar.textContent.includes('上传'));
    });
    if (barShown) break;
    await sleep(250);
  }
  check(barShown, 'rz 触发上传提示条');
  await sleep(1500);

  const afterDetect = await termText();
  const garbage = afterDetect.slice(before.length).match(/\*\*\S{0,12}/g) || [];
  check(garbage.length === 0, '终端没有 ZMODEM 头部乱码', garbage.join(' '));
  await page.screenshot({ path: path.join(OUT, '81-real-rz.png') });

  console.log('[5/6] 取消 rz 后要回到 shell…');
  await sleep(6000); // 超过 zmodem.js 5s 保活，走真实用户路径
  await page.click('.pane .zm-cancel');
  await sleep(1200);
  await type("printf 'CANCEL-OK\\n'");
  check(await waitFor('CANCEL-OK'), '取消后终端恢复、shell 可用');
  await page.screenshot({ path: path.join(OUT, '82-real-cancel.png') });

  console.log('[5b/6] rz 完整上传：发完要干净收尾…');
  const uploadSource = path.join(process.env.TEMP || os.tmpdir(), 'myssh-upload-src.txt');
  fs.writeFileSync(uploadSource, Buffer.alloc(6 * 1024 * 1024, 65));
  await type('rm -f ~/myssh-up.txt; rz');
  let upBar = false;
  for (let i = 0; i < 40; i += 1) {
    upBar = await page.evaluate(() => {
      const bar = document.querySelector('.pane .zmodem-dialog');
      return Boolean(bar && bar.textContent.includes('上传'));
    });
    if (upBar) break;
    await sleep(250);
  }
  check(upBar, 'rz 再次触发上传提示条');
  const upInput = await page.$('.pane .zm-file-input');
  await upInput.uploadFile(uploadSource);
  let sawProgress = false;
  for (let i = 0; i < 80; i += 1) {
    if (await page.$('.zmodem-dialog .zd-bar')) {
      sawProgress = true;
      break;
    }
    await sleep(80);
  }
  check(sawProgress, '传输过程中显示进度条');
  await sleep(7000);
  await type('ls -l ~/myssh-up.txt');
  await sleep(1500);
  const afterUpload = await termText();
  check(afterUpload.includes('myssh-up.txt') && afterUpload.includes('y3138'), '上传完成且回到 shell');
  check(!/\*\*\S{0,12}/.test(afterUpload.slice(afterUpload.lastIndexOf('myssh-up.txt; rz'))), '上传后终端无头部乱码');
  check(!/double free|tcache|已中止/.test(afterUpload), '上传过程无 lrzsz 崩溃');
  await page.screenshot({ path: path.join(OUT, '84-real-upload.png') });

  console.log('[6/6] sz 下载…');
  await type('echo hello-real-zmodem > /tmp/myssh-real.txt && sz /tmp/myssh-real.txt');
  let downloaded = null;
  for (let i = 0; i < 80; i += 1) {
    const names = fs.readdirSync(DOWNLOADS).filter((f) => !f.endsWith('.crdownload'));
    if (names.length) {
      downloaded = path.join(DOWNLOADS, names[0]);
      break;
    }
    await sleep(250);
  }
  check(Boolean(downloaded), 'ZMODEM 下载文件落盘', downloaded || '');
  if (downloaded) {
    check(fs.readFileSync(downloaded, 'utf8').includes('hello-real-zmodem'), '下载内容正确');
  }
  await sleep(800);
  const afterDownload = await termText();
  check(!/\*\*\S{0,12}/.test(afterDownload.slice(afterDownload.indexOf('hello-real-zmodem'))), '下载后终端无残留乱码');

  check(pageErrors.length === 0, '页面无 JavaScript 错误', pageErrors.slice(0, 3).join(' | '));
  await page.screenshot({ path: path.join(OUT, '83-real-final.png') });

  await browser.close();
  app.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log('失败：');
    for (const f of failed) console.log('  - ' + f.label + (f.extra ? ` (${f.extra})` : ''));
  }
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('测试异常:', err);
  if (pageErrors.length) console.error('页面错误:', pageErrors.slice(0, 5));
  process.exit(1);
});
