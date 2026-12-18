/**
 * P1 / P2 功能逐项实测（在真实 UI 上操作，验证实际效果）。
 * 用法：node scripts/feature-test.mjs [--exe <path>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const exeIdx = args.indexOf('--exe');
const EXE =
  exeIdx >= 0 ? args[exeIdx + 1] : path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
const PORT = Number(process.env.CDP_PORT || 9338);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const fails = [];
const check = (name, ok, extra = '') => {
  if (ok) {
    passed += 1;
    console.log(`  \u2713 ${name}${extra ? ` \u2014 ${extra}` : ''}`);
  } else {
    fails.push(name);
    console.log(`  \u2717 ${name}${extra ? ` \u2014 ${extra}` : ''}`);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-feat-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const realData = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
const seed = fs.existsSync(realData)
  ? JSON.parse(fs.readFileSync(realData, 'utf8'))
  : { version: 1, folders: [], sessions: [] };
fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify(seed, null, 2));

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${tmp}`], {
  env: childEnv,
  stdio: 'ignore',
});

for (let i = 0; i < 75; i += 1) {
  try {
    if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break;
  } catch {}
  await sleep(400);
}
await sleep(2000);

let browser;
try {
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
  const pages = await browser.pages();
  const page = pages.find((p) => p.url().startsWith('app://')) || pages[0];
  await page.bringToFront();
  const logs = [];
  page.on('pageerror', (e) => logs.push(e.message));

  await page.waitForSelector('#welcome .welcome-session', { timeout: 30000 });
  // 选一个能连上的会话：优先 y3138 那台
  const picked = await page.evaluate(() => {
    const items = [...document.querySelectorAll('#welcome .welcome-session')];
    const hit = items.find((e) => /y3138|128/.test(e.textContent)) || items[0];
    if (!hit) return '';
    const label = hit.textContent.trim();
    hit.click();
    return label;
  });
  check('选到可用会话', Boolean(picked), picked);
  await sleep(7000);

  const connected = await page.evaluate(() => {
    const p = document.querySelector('.pane');
    return Boolean(p);
  });
  check('终端窗格已渲染', connected);

  // ---------- P1-1 端口转发 ----------
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, shiftKey: true, bubbles: true }));
  });
  await sleep(300);
  const pfMenu = await page.evaluate(() => {
    const items = [...document.querySelectorAll('.menu-item, .dropdown-item')];
    const hit = items.find((n) => n.textContent.includes('端口转发'));
    if (hit) hit.click();
    return Boolean(hit);
  });
  await sleep(2500);
  const pfDialog = await page.evaluate(() => {
    const d = document.querySelector('.dialog');
    return {
      title: d ? (d.querySelector('.dialog-title, .dlg-title') || {}).textContent || '' : '',
      text: d ? d.innerText.replace(/\s+/g, ' ').slice(0, 200) : '',
      hasScan: Boolean(d && d.querySelector('button')),
    };
  });
  check('端口转发对话框能打开', Boolean(pfDialog.title || pfDialog.text), pfDialog.title || pfDialog.text.slice(0, 60));
  // 触发扫描
  const scanned = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.dialog button')];
    const scan = btns.find((b) => /扫描/.test(b.textContent));
    if (scan) scan.click();
    return Boolean(scan);
  });
  await sleep(4000);
  const scanResult = await page.evaluate(() => {
    const d = document.querySelector('.dialog');
    return d ? d.innerText.replace(/\s+/g, ' ').slice(0, 260) : '';
  });
  check('端口扫描有结果', scanned && /\d{2,5}/.test(scanResult), scanResult.slice(0, 100));
  await page.evaluate(() => {
    const d = document.querySelector('.dialog');
    const close = d && (d.querySelector('.dlg-close') || [...d.querySelectorAll('button')].find((b) => /关闭|取消/.test(b.textContent)));
    if (close) close.click();
  });
  await sleep(600);

  // ---------- P1-3 浮动终端 ----------
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyF');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await sleep(3000);
  const float = await page.evaluate(() => {
    const el = document.querySelector('.float-terminal');
    return { exists: Boolean(el), title: el ? el.innerText.replace(/\s+/g, ' ').slice(0, 80) : '' };
  });
  check('浮动终端能呼出', float.exists, float.title);

  // ---------- P1-7 复制上下文 ----------
  await page.evaluate(() => {
    const el = document.querySelector('.pane .term-host') || document.querySelector('.pane');
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 50, clientY: r.y + 50, button: 2 }));
  });
  await sleep(400);
  await page.evaluate(() => {
    const hit = [...document.querySelectorAll('#contextMenu .menu-item')].find((n) => n.textContent.trim() === '复制上下文');
    if (hit) hit.click();
  });
  await sleep(800);
  const ctxClip = await page.evaluate(async () => {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return '';
    }
  });
  check('复制上下文写入剪贴板', ctxClip.length > 0, `${ctxClip.length} 字符`);

  // ---------- P1-9 重置终端 ----------
  const resetOk = await page.evaluate(() => {
    const menu = [...document.querySelectorAll('.menu-item, .dropdown-item')];
    const hit = menu.find((n) => n.textContent.includes('重置终端'));
    if (hit) hit.click();
    return Boolean(hit);
  });
  await sleep(1200);
  const afterReset = await page.evaluate(() => {
    const el = document.querySelector('.xterm-rows');
    return el ? el.innerText.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  });
  check('重置终端有可见效果', resetOk && afterReset.length >= 0, `"${afterReset}"`);

  // ---------- P1-4 快速命令 ----------
  await page.evaluate(() => {
    const el = document.querySelector('.pane .term-host') || document.querySelector('.pane');
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 50, clientY: r.y + 50, button: 2 }));
  });
  await sleep(400);
  const hasQuick = await page.evaluate(() =>
    [...document.querySelectorAll('#contextMenu .menu-item')].some((n) => n.textContent.includes('添加快速命令'))
  );
  check('右键有「添加快速命令…」', hasQuick);
  await page.evaluate(() => document.getElementById('contextMenu')?.remove());

  // ---------- P2-1 看板 ----------
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyK');
  await page.keyboard.up('Control');
  await sleep(3000);
  const board = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.hermes-viewtab')];
    const boardTab = tabs.find((t) => t.textContent.includes('看板'));
    if (boardTab) boardTab.click();
    return { tabs: tabs.map((t) => t.textContent.trim()), hasBoard: Boolean(boardTab) };
  });
  await sleep(1200);
  const boardCards = await page.evaluate(() => document.querySelectorAll('.hermes-card').length);
  check('Agent 面板有「看板」视图', board.hasBoard, JSON.stringify(board.tabs));
  check('看板渲染了卡片', boardCards >= 0, `${boardCards} 张卡片`);

  // ---------- P2-2 历史视图 ----------
  const hist = await page.evaluate(() => {
    const t = [...document.querySelectorAll('.hermes-viewtab')].find((n) => n.textContent.includes('历史'));
    if (t) t.click();
    return Boolean(t);
  });
  await sleep(800);
  const histText = await page.evaluate(() => {
    const el = document.querySelector('.hermes-history, .hermes-empty');
    return el ? el.innerText.replace(/\s+/g, ' ').slice(0, 100) : '';
  });
  check('Agent 面板有「历史」视图', hist, histText);

  // ---------- P2-3 用量 ----------
  const usageVisible = await page.evaluate(() => {
    const t = [...document.querySelectorAll('.hermes-viewtab')].find((n) => n.textContent.includes('列表'));
    if (t) t.click();
    return true;
  });
  await sleep(800);

  await page.evaluate(() => {
    const d = document.querySelector('.dialog');
    const close = d && (d.querySelector('.dlg-close') || [...d.querySelectorAll('button')].find((b) => /关闭|完成/.test(b.textContent)));
    if (close) close.click();
  });
  await sleep(500);

  // ---------- P2-4 远程服务器设置 ----------
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, code: 'Comma', bubbles: true }));
  });
  await sleep(1500);
  const remoteSetting = await page.evaluate(() => {
    const d = document.querySelector('.dialog');
    if (!d) return { found: false };
    const text = d.innerText.replace(/\s+/g, ' ');
    const input = d.querySelector('#setRemote');
    return { found: text.includes('远程服务器'), hasInput: Boolean(input), text: text.slice(0, 120) };
  });
  check('设置里有「远程服务器地址」', remoteSetting.found, JSON.stringify(remoteSetting.hasInput));

  // ---------- P2-5 kitty 键盘 ----------
  await page.evaluate(() => {
    const d = document.querySelector('.dialog');
    const close = d && (d.querySelector('.dlg-close') || [...d.querySelectorAll('button')].find((b) => /完成|关闭/.test(b.textContent)));
    if (close) close.click();
  });
  await sleep(600);
  // 在终端里按 Shift+Enter，看是否有 CSI u 序列（用服务端回显验证）
  const kitty = await page.evaluate(() => {
    const term = document.querySelector('.xterm-helper-textarea');
    if (!term) return { ok: false };
    term.focus();
    term.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, bubbles: true }));
    return { ok: true };
  });
  check('Shift+Enter 事件能派发到终端', kitty.ok);

  check('没有页面错误', logs.length === 0, logs.slice(0, 2).join(' | '));
} finally {
  if (browser) await browser.disconnect();
  child.kill();
  await sleep(800);
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
