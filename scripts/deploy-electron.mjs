/**
 * 把 dist/MySSH-electron 部署到工作区外的固定位置，并更新桌面快捷方式。
 *
 * 为什么要部署：这台机器上从 D:\deepseek-harness\... 里直接运行 Electron
 * 会立刻崩溃（同一份二进制复制到 %LOCALAPPDATA% 下就正常），所以运行副本
 * 放在 %LOCALAPPDATA%\MySSH-app。
 *
 * 用法：node scripts/deploy-electron.mjs [--no-shortcut]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'dist', 'MySSH-electron');
const DEST = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'MySSH-app');
const SKIP_SHORTCUT = process.argv.includes('--no-shortcut');

function log(msg) {
  console.log(`[deploy] ${msg}`);
}

if (!fs.existsSync(path.join(SRC, 'MySSH.exe'))) {
  // dist 目录可能为了省空间被删掉了，直接现场打包一次
  log('dist 不存在，先打包…');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-electron.mjs')], { stdio: 'inherit' });
}

log(`source: ${SRC}`);
log(`dest:   ${DEST}`);

/*
 * --keep-running：不杀进程，只覆盖 resources/app 里的代码。
 *
 * 用途：手头有 SSH 任务在跑，不能中断。Electron 的 JS 是启动时读进内存的，
 * 覆盖磁盘上的文件不会影响正在运行的实例 —— 新代码要等下次启动才生效。
 */
const KEEP_RUNNING = process.argv.includes('--keep-running');

if (!KEEP_RUNNING) {
  // 运行中的实例会锁住文件，先让它退出
  try {
    execFileSync('taskkill', ['/IM', 'MySSH.exe', '/F'], { stdio: 'ignore' });
  } catch {
    /* 没在跑 */
  }
} else {
  log('--keep-running：不结束进程，只更新 resources/app');
}

/*
 * Windows 下文件可能还被残留进程占用，删不掉就会导致“部署了但没生效”。
 * 这里最多重试 10 次，每次间隔 500ms，并给出明确报错。
 */
function retry(label, fn, attempts = 10, delayMs = 500) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      return fn();
    } catch (err) {
      if (i === attempts - 1) throw new Error(`${label} 失败（已重试 ${attempts} 次）：${err.message}`);
      const until = Date.now() + delayMs;
      while (Date.now() < until) {
        /* 忙等：同步脚本，等文件锁释放 */
      }
    }
  }
  return undefined;
}

if (KEEP_RUNNING) {
  /*
   * 只更新代码目录。逐文件复制而不是整目录替换：
   * 整目录删掉会被运行中的进程锁住（app.asar / dll 之类）。
   */
  const from = path.join(SRC, 'resources', 'app');
  const to = path.join(DEST, 'resources', 'app');
  if (!fs.existsSync(from)) {
    log(`找不到 ${from}，先完整部署一次`);
    process.exit(1);
  }
  retry('更新代码目录', () => {
    fs.mkdirSync(to, { recursive: true });
    fs.cpSync(from, to, { recursive: true, force: true });
  });
  log(`updated ${path.relative(DEST, to)}`);
} else {
  retry('删除旧部署目录', () => fs.rmSync(DEST, { recursive: true, force: true }));
  retry('复制新构建', () => fs.cpSync(SRC, DEST, { recursive: true }));
}
const files = fs.readdirSync(DEST, { withFileTypes: true }).length;
log(`copied ${files} entries`);

if (!SKIP_SHORTCUT && !KEEP_RUNNING) {
  const desktop = path.join(os.homedir(), 'Desktop');
  const lnk = path.join(desktop, 'MySSH.lnk');
  // 直接指向 exe：部署目录已验证可以运行，避免 .cmd 的黑色控制台窗口
  const target = path.join(DEST, 'MySSH.exe');
  const ps = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$s = $ws.CreateShortcut('${lnk}')`,
    `$s.TargetPath = '${target}'`,
    `$s.WorkingDirectory = '${DEST}'`,
    `$s.IconLocation = '${path.join(DEST, 'MySSH.exe')},0'`,
    "$s.Description = 'MySSH - SSH 终端'",
    '$s.Save()',
  ].join('; ');
  try {
    execFileSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' });
    log(`shortcut: ${lnk} -> ${target}`);
  } catch (err) {
    log(`shortcut failed: ${err.message}`);
  }
}

log('done');
