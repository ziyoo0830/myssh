/**
 * 验证窗格右上角 X 的行为：
 *   - 只有一个窗格时点 X → 整个程序退出
 *   - 多个窗格时点 X     → 只关掉当前窗格，程序继续
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const EXE = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'MySSH.exe');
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

function makeEnv() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-px-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const realData = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
  fs.copyFileSync(realData, path.join(dataDir, 'sessions.json'));
  return tmp;
}

async function launch(port, tmp) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(EXE, [`--remote-debugging-port=${port}`, `--user-data-dir=${tmp}`], {
    env,
    stdio: 'ignore',
  });
  let exited = false;
  let code = null;
  child.on('exit', (c) => {
    exited = true;
    code = c;
  });
  for (let i = 0; i < 75; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break;
    } catch {}
    await sleep(400);
  }
  await sleep(2500);
  const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null });
  const pages = await browser.pages();
  const page = pages.find((p) => p.url().startsWith('app://')) || pages[0];
  await page.bringToFront();
  // 关掉首次启动介绍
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
  return { child, page, browser, isExited: () => exited, exitCode: () => code };
}

/** 点窗格右上角的 X，并处理可能出现的确认框 */
async function clickPaneClose(page) {
  const clicked = await page
    .evaluate(() => {
      const btn = document.querySelector('[data-pane-action="close"]');
      if (!btn) return false;
      btn.click();
      return true;
    })
    .catch(() => false);
  await sleep(700);
  // 确认框：点「关闭」
  const confirmed = await page
    .evaluate(() => {
      const d = document.querySelector('.dialog');
      if (!d) return 'no-dialog';
      const btn = [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === '关闭');
      if (btn) {
        btn.click();
        return 'confirmed';
      }
      return 'no-confirm-btn';
    })
    .catch((e) => 'page-gone:' + e.message.slice(0, 20));
  return { clicked, confirmed };
}

/* ================= 场景 1：只有一个窗格 ================= */
console.log('── 场景 1：只有一个 SSH 窗格 ──');
{
  const tmp = makeEnv();
  const { child, page, browser, isExited, exitCode } = await launch(9366, tmp);
  await page.waitForSelector('.welcome-session', { timeout: 30000 });
  await page.evaluate(() => {
    const items = [...document.querySelectorAll('.welcome-session')];
    (items.find((e) => /y3138|192\.168/.test(e.textContent)) || items[0]).click();
  });
  await sleep(8000);

  const before = await page.evaluate(() => ({
    panes: document.querySelectorAll('.pane').length,
    closeBtns: document.querySelectorAll('[data-pane-action="close"]').length,
  }));
  console.log('  连接后:', JSON.stringify(before));
  check('有一个窗格', before.panes === 1, `${before.panes} 个`);
  check('窗格有 X 按钮', before.closeBtns === 1, `${before.closeBtns} 个`);

  const r = await clickPaneClose(page);
  console.log('  点击结果:', JSON.stringify(r));

  for (let i = 0; i < 40; i += 1) {
    if (isExited()) break;
    await sleep(500);
  }
  check('单窗格点 X → 程序退出', isExited(), isExited() ? `退出码 ${exitCode()}` : '仍在运行');

  if (!isExited()) {
    try {
      const after = await page.evaluate(() => ({
        panes: document.querySelectorAll('.pane').length,
        welcome: Boolean(document.querySelector('#welcome')),
        closeBtns: document.querySelectorAll('[data-pane-action="close"]').length,
      }));
      console.log('  未退出时的界面:', JSON.stringify(after));
    } catch (e) {
      console.log('  页面已不可读（可能已关闭）:', e.message.slice(0, 40));
    }
  }
  try {
    await browser.disconnect();
  } catch {}
  if (!isExited()) child.kill();
  await sleep(1200);
}

/* ================= 场景 2：多个窗格 ================= */
console.log('\n── 场景 2：两个窗格，点其中一个的 X ──');
{
  const tmp = makeEnv();
  const { child, page, browser, isExited } = await launch(9367, tmp);
  await page.waitForSelector('.welcome-session', { timeout: 30000 });
  await page.evaluate(() => {
    const items = [...document.querySelectorAll('.welcome-session')];
    (items.find((e) => /y3138|192\.168/.test(e.textContent)) || items[0]).click();
  });
  await sleep(8000);

  // 分屏
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyD');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await sleep(5000);

  const before = await page.evaluate(() => ({
    panes: document.querySelectorAll('.pane').length,
    closeBtns: document.querySelectorAll('[data-pane-action="close"]').length,
  }));
  console.log('  分屏后:', JSON.stringify(before));
  check('分成两个窗格', before.panes === 2, `${before.panes} 个`);

  const r = await clickPaneClose(page);
  console.log('  点击结果:', JSON.stringify(r));
  await sleep(3000);

  const after = await page.evaluate(() => ({
    panes: document.querySelectorAll('.pane').length,
  })).catch(() => null);

  check('多窗格点 X → 只关掉当前窗格', after && after.panes === 1, after ? `${before.panes} → ${after.panes}` : '页面不可读');
  check('多窗格点 X → 程序不退出', !isExited(), isExited() ? '进程已退出（错误）' : '仍在运行');

  try {
    await browser.disconnect();
  } catch {}
  if (!isExited()) child.kill();
  await sleep(1200);
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) console.log('失败：' + fails.join('、'));
