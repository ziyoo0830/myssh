/**
 * Electron 端到端冒烟测试（不用 HTTP、不用浏览器标签页）。
 *
 * 直接启动打包后的 MySSH.exe，通过 Chromium 远程调试端口驱动真实界面：
 *   - 欢迎页 → 点第一个会话 → 终端连上
 *   - Ctrl+K 打开 Agent 状态面板
 *   - 切到「全部主机」，确认多主机总览（主机标记 / 汇总 / 失败提示）
 *
 * 用独立的 --user-data-dir，不会碰用户自己的会话与配置，
 * 也不会和正在运行的 MySSH 抢单实例锁。
 *
 * 用法：node scripts/electron-test.mjs [--exe <path>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const exeIndex = args.indexOf('--exe');
const shotIndex = args.indexOf('--shot');
const SHOT = shotIndex >= 0 ? args[shotIndex + 1] : '';
const dialogShotIndex = args.indexOf('--shot-dialog');
const DIALOG_SHOT = dialogShotIndex >= 0 ? args[dialogShotIndex + 1] : '';
const EXE =
  exeIndex >= 0
    ? args[exeIndex + 1]
    : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'MySSH-app', 'MySSH.exe');
const PORT = Number(process.env.CDP_PORT || 9333);

if (!fs.existsSync(EXE)) {
  console.error(`找不到 ${EXE}，先跑 node scripts/deploy-electron.mjs`);
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
const fails = [];
const check = (name, ok, extra = '') => {
  if (ok) {
    passed += 1;
    console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    fails.push(name);
    console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`);
  }
};

/** 关掉当前所有弹窗，避免上一个用例残留的面板挡住下一个快捷键 */
async function closeAllDialogs(page) {
  await page.evaluate(() => {
    for (const dialog of document.querySelectorAll('.dialog')) {
      const buttons = [...dialog.querySelectorAll('.btn')];
      const btn =
        buttons.find((item) => ['关闭', '取消', '完成'].includes(item.textContent.trim())) ||
        dialog.querySelector('.dlg-close');
      if (btn) btn.click();
    }
  });
  await sleep(500);
}

/* 独立的数据目录：复制真实会话（如果有），再补一台连不上的主机 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myssh-electron-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const realData = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
const seed = fs.existsSync(realData)
  ? JSON.parse(fs.readFileSync(realData, 'utf8'))
  : { version: 1, folders: [], sessions: [] };
seed.sessions = seed.sessions || [];
const dead = {
  id: 'sess_dead',
  name: 'dead@127.0.0.1:9',
  folderId: null,
  host: '127.0.0.1',
  port: 9,
  username: 'dead',
  auth: { method: 'password', password: 'x' },
  acceptNewHostKey: true,
};
if (!seed.sessions.some((s) => s.id === dead.id)) seed.sessions.push(dead);
fs.writeFileSync(path.join(dataDir, 'sessions.json'), JSON.stringify(seed, null, 2));
console.log(`[electron] user-data: ${tmp}`);

/* ELECTRON_RUN_AS_NODE 只要「存在」就会让 Electron 退化成 node，必须整个删掉 */
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;

const child = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${tmp}`], {
  env: childEnv,
  stdio: 'ignore',
  windowsHide: false,
});

/**
 * 等调试端口 + 等 app://myssh 的 page target 出现。
 * 必须等到 target 再 connect：puppeteer 在 target 尚未创建时连上去会缓存空页面表，
 * 之后 browser.pages() 一直是空的。
 */
async function waitForCdp(timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  let version = null;
  while (Date.now() < end) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) {
        version = await res.json();
        break;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(400);
  }
  if (!version) throw new Error('Electron 没有开放调试端口');

  while (Date.now() < end) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      if (list.some((item) => item.type === 'page' && item.url.startsWith('app://myssh'))) return version;
    } catch {
      /* CDP 还没稳 */
    }
    await sleep(300);
  }
  throw new Error('等不到 app://myssh 页面（渲染进程可能没起来）');
}

let browser = null;
try {
  await waitForCdp();
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
  const page = (await browser.pages()).find((item) => item.url().startsWith('app://myssh'));
  if (!page) throw new Error('CDP 里找不到 app://myssh 页面');
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  check('界面从 app://myssh 加载（没有本地 HTTP 服务）', page.url().startsWith('app://myssh'), page.url());

  /* 关掉首次「Agent 状态会自动汇报」引导，避免它挡住面板 */
  await page.evaluate(() => {
    try {
      localStorage.setItem('myssh.agentIntroShown', '1');
    } catch {
      /* ignore */
    }
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#welcome .welcome-session', { timeout: 30000 });
  check('欢迎页列出了已保存会话', true);

  await page.evaluate(() => document.querySelector('#welcome .welcome-session').click());
  await page.waitForSelector('.pane .xterm-screen', { timeout: 30000 });
  check('会话通过主进程 IPC 连上了终端', true);
  await sleep(1500);

  await page.keyboard.down('Control');
  await page.keyboard.press('KeyK');
  await page.keyboard.up('Control');
  await page.waitForFunction(() => /Agent 状态/.test(document.body.textContent || ''), { timeout: 20000 });
  await page.waitForSelector('.hermes-row, .hermes-empty, .hermes-error', { timeout: 20000 });
  await sleep(600);
  const panel = await page.evaluate(() => ({
    title: (document.querySelector('.dialog-title') || {}).textContent || '',
    chips: [...document.querySelectorAll('.hermes-host')].map((el) => el.textContent.trim()),
  }));
  check('Ctrl+K 打开 Agent 状态面板', panel.title.includes('Agent 状态'), panel.title);
  check('面板里有主机切换条（含「全部主机」）', panel.chips.includes('全部主机'), JSON.stringify(panel.chips));

  await page.evaluate(() => {
    const chip = [...document.querySelectorAll('.hermes-host')].find((el) => el.textContent.trim() === '全部主机');
    if (chip) chip.click();
  });
  await sleep(1000);
  await page.waitForFunction(() => document.body.textContent.includes('台主机'), { timeout: 20000 });
  await sleep(1200);
  const fleet = await page.evaluate(() => ({
    title: (document.querySelector('.dialog-title') || {}).textContent || '',
    tags: [...document.querySelectorAll('.hermes-hosttag')].map((el) => el.textContent.trim()),
    summary: (document.querySelector('.hermes-summary') || {}).textContent || '',
    failures: [...document.querySelectorAll('.hermes-error')].map((el) => el.textContent.trim()),
    rows: document.querySelectorAll('.hermes-row').length,
  }));
  check('切到「全部主机」', fleet.title.includes('全部主机'), fleet.title);
  check('汇总里带主机数量', /2 台主机/.test(fleet.summary), fleet.summary);
  check(
    '连不上的主机有失败提示',
    fleet.failures.some((text) => text.includes('127.0.0.1') || text.includes('dead')),
    JSON.stringify(fleet.failures)
  );
  check(
    '每行标出 agent 所在主机',
    fleet.rows === 0 || fleet.tags.length === fleet.rows,
    `rows=${fleet.rows} tags=${fleet.tags.length}`
  );
  if (SHOT) {
    await page.screenshot({ path: path.resolve(SHOT) });
    console.log(`  截图：${path.resolve(SHOT)}`);
  }

  console.log('[smoke] 常用界面');
  await closeAllDialogs(page);

  const basePanes = await page.evaluate(() => document.querySelectorAll('.pane').length);
  check('终端窗格已渲染', basePanes >= 1, String(basePanes));

  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyD');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await sleep(1500);
  const splitPanes = await page.evaluate(() => document.querySelectorAll('.pane').length);
  check('Ctrl+Shift+D 左右分屏', splitPanes === basePanes + 1, `${basePanes} → ${splitPanes}`);

  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyS');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await sleep(1500);
  const sftpTitle = await page.evaluate(() => (document.querySelector('.sftp-title') || {}).textContent || '');
  check('Ctrl+Shift+S 打开 SFTP 面板', sftpTitle.trim() === 'SFTP', sftpTitle.trim());
  await page.evaluate(() => {
    const btn = document.querySelector('.sftp-close');
    if (btn) btn.click();
  });
  await sleep(600);

  await page.keyboard.down('Control');
  await page.keyboard.press('KeyF');
  await page.keyboard.up('Control');
  await sleep(700);
  const findOpen = await page.evaluate(() => Boolean(document.querySelector('.findbar.show')));
  check('Ctrl+F 打开查找条', findOpen, String(findOpen));
  await page.keyboard.press('Escape');
  await sleep(500);

  await page.keyboard.down('Control');
  await page.keyboard.press('Comma');
  await page.keyboard.up('Control');
  await sleep(900);
  const settingsTitle = await page.evaluate(() => (document.querySelector('.dialog-title') || {}).textContent || '');
  check('Ctrl+, 打开偏好设置', settingsTitle.includes('偏好设置'), settingsTitle);
  const themeSwitched = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.dialog button')].find((el) => el.textContent.trim() === 'TUI（终端风）');
    if (!btn) return null;
    btn.click();
    return document.documentElement.getAttribute('data-theme');
  });
  check('偏好设置里能切到 TUI 皮肤', themeSwitched === 'tui', String(themeSwitched));
  await sleep(700);
  const tuiBars = await page.evaluate(() => document.querySelectorAll('.pane-tui-bar').length);
  check('TUI 不再额外占一行状态栏', tuiBars === 0, String(tuiBars));
  /* 状态 + 时长并进右上角：idle 12s */
  const barText = await page.evaluate(() => {
    const el = document.querySelector('.pane .pane-agent-time');
    return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
  });
  check('右上角显示 状态 + 时长', /^(working|idle|blocked|done|error)\s+\d+[smh]/.test(barText), barText);

  /* 打开「注入 TUI 提示符」后新开的会话应拿到 [user@host dir]$ */
  const promptInjected = await page.evaluate(async () => {
    const label = [...document.querySelectorAll('.dialog label')].find((el) =>
      el.textContent.includes('连接时注入 TUI 提示符')
    );
    const box = label && label.querySelector('input[type="checkbox"]');
    if (!box) return 'no-toggle';
    if (!box.checked) box.click();
    return 'armed';
  });
  check('偏好设置里有「注入 TUI 提示符」开关', promptInjected === 'armed', String(promptInjected));
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.dialog button')].find((el) => el.textContent.trim() === '跟随系统');
    if (btn) btn.click();
  });
  await sleep(400);
  const barsAfter = await page.evaluate(() => document.querySelectorAll('.pane .pane-agent-time').length);
  check('切回「跟随系统」后不再显示状态文字', barsAfter === 0, String(barsAfter));
  await closeAllDialogs(page);

  await page.keyboard.down('Control');
  await page.keyboard.press('KeyN');
  await page.keyboard.up('Control');
  await sleep(900);
  const newSession = await page.evaluate(() => ({
    title: (document.querySelector('.dialog-title') || {}).textContent || '',
    tabs: document.querySelectorAll('.dialog .tabstrip').length,
    sections: [...document.querySelectorAll('.dialog .form-section')].map((el) => el.textContent.trim()),
    labels: [...document.querySelectorAll('.dialog .form-row > label')].map((el) => el.textContent.trim()),
  }));
  check('Ctrl+N 打开新建会话', newSession.title.includes('新建会话'), newSession.title);
  check('新建会话不再有页签', newSession.tabs === 0, String(newSession.tabs));
  check(
    '连接/登录/终端/外观/日志 合并到一页',
    JSON.stringify(newSession.sections) === JSON.stringify(['连接', '登录', '终端', '外观', '日志']),
    JSON.stringify(newSession.sections)
  );
  check(
    '关键字段都还在',
    ['主机名', '用户名', '颜色方案', '回滚行数'].every((label) => newSession.labels.includes(label)),
    JSON.stringify(newSession.labels)
  );
  if (DIALOG_SHOT) {
    await page.screenshot({ path: path.resolve(DIALOG_SHOT) });
    console.log(`  截图：${path.resolve(DIALOG_SHOT)}`);
  }
  await closeAllDialogs(page);

  console.log('[focus] Ctrl+K 只看当前窗格');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyK');
  await page.keyboard.up('Control');
  await sleep(2500);
  /* 「前台」= tmux attach，新窗格会绑定 hermes-agent2，Ctrl+K 应该只剩它 */
  const canAttach = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.hermes-row')].find((el) => el.textContent.includes('hermes-agent2'));
    if (!row) return false;
    return [...row.querySelectorAll('.hermes-actions .btn')].some((el) => el.textContent.trim() === '前台');
  });
  if (!canAttach) {
    console.log('  - 远端没有运行中的 agent2（tmux 会话已停），跳过窗格聚焦用例');
  } else {
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('.hermes-row')].find((el) => el.textContent.includes('hermes-agent2'));
      if (!row) return;
      const btn = [...row.querySelectorAll('.hermes-actions .btn')].find((el) => el.textContent.trim() === '前台');
      if (btn) btn.click();
    });
    await sleep(5000);
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyK');
      await page.keyboard.up('Control');
      await sleep(2500);
      const open = await page.evaluate(() => /Agent 状态/.test(document.body.textContent || ''));
      if (open) break;
    }
    const focused = await page.evaluate(() => ({
      title: (document.querySelector('.dialog-title') || {}).textContent || '',
      rows: [...document.querySelectorAll('.hermes-row .hermes-name')].map((el) => el.textContent.trim()),
      tip: [...document.querySelectorAll('.hermes-notify-tip')].map((el) => el.textContent.trim()),
      chips: document.querySelectorAll('.hermes-host').length,
    }));
    check('Ctrl+K 只列出当前窗格的 agent', focused.rows.length === 1 && focused.rows[0].includes('hermes-agent2'), JSON.stringify(focused.rows));
    check('面板标题就是当前窗格的 agent', focused.title.includes('hermes-agent2'), focused.title);
    check('当前窗格模式下不再显示主机切换条', focused.chips === 0, String(focused.chips));
    check(
      '提示「要操作别的 agent 先切窗格」',
      focused.tip.some((text) => text.includes('切到它所在的窗格')),
      JSON.stringify(focused.tip)
    );
    if (SHOT) {
      const focusShot = SHOT.replace(/\.png$/i, '-focus.png');
      await page.screenshot({ path: path.resolve(focusShot) });
      console.log(`  截图：${path.resolve(focusShot)}`);
    }
  }

  check('渲染进程没有页面错误', pageErrors.length === 0, JSON.stringify(pageErrors).slice(0, 120));
} catch (err) {
  fails.push('异常：' + (err && err.message ? err.message : String(err)));
  console.log('  ✗ 测试异常:', err && err.stack ? err.stack.split('\n')[0] : err);
} finally {
  try {
    if (browser) await browser.disconnect();
  } catch {
    /* ignore */
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  try {
    const { execFileSync } = await import('node:child_process');
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* 已经退出 */
  }
  await sleep(500);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
process.exit(fails.length ? 1 : 0);
