#!/usr/bin/env node
/**
 * Build the single-process MySSH Electron app.
 *
 * Output: dist/MySSH-electron/
 *   MySSH.exe                 Electron runtime (electron.exe renamed)
 *   *.dll, locales/, ...      the rest of Electron's dist folder
 *   resources/app/            desktop-electron/* (main.js, preload.js, ...)
 *   resources/app/server/     MySSH SSH backend (runs inside the main process)
 *   resources/app/public/     built React frontend
 *   resources/app/node_modules/  runtime deps of the server
 *
 * There is no node.exe, no start-backend.cmd and no HTTP server: the SSH
 * backend is imported by resources/app/desktop-electron/main.js.
 *
 * Run from the project root:
 *   node scripts/build-electron.mjs
 *   node scripts/build-electron.mjs --check    # verify inputs only
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DESKTOP = path.join(ROOT, 'desktop-electron');
const OUT = path.join(ROOT, 'dist', 'MySSH-electron');
const APP_DIR = path.join(OUT, 'resources', 'app');

const CHECK_ONLY = process.argv.includes('--check');

/**
 * Runtime dependencies the backend needs. Keep in sync with
 * zmodem.js 加载时需要 crc-32，必须一起打进运行时依赖。
 * ssh2 pulls asn1 / bcrypt-pbkdf / safer-buffer / tweetnacl.
 */
const RUNTIME_MODULES = [
  'ssh2',
  'asn1',
  'bcrypt-pbkdf',
  'safer-buffer',
  'tweetnacl',
  'ws',
  'zmodem.js',
  'crc-32',
];

/** Shell files copied into resources/app/desktop-electron/. */
const SHELL_FILES = ['main.js', 'preload.js', 'protocol.js', 'ws-bridge.js', 'package.json'];
/** 打包时保留的 Chromium 语言包（其余 50 多个用不到，共 40+ MB）。 */
const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak', 'zh-TW.pak']);

const REQUIRED_PUBLIC_FILES = [
  'index.html',
  path.join('app', 'app.js'),
  path.join('app', 'app.css'),
  path.join('vendor', 'zmodem.js'),
];

const ICON_CANDIDATES = [
  path.join(ROOT, 'desktop', 'resources', 'icons', 'appIcon.png'),
  path.join(ROOT, 'public', 'app', 'icon.png'),
];

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

function log(message) {
  console.log(`[build-electron] ${message}`);
}

function fail(message) {
  console.error(`[build-electron] ERROR: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function isDir(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function assertFile(target, label) {
  if (!isFile(target)) fail(`${label} not found: ${target}`);
}

function assertDir(target, label) {
  if (!isDir(target)) fail(`${label} not found: ${target}`);
}

function copyFile(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

/** pnpm 用符号链接，解引用后成品目录才能独立拷贝。 */
function copyDir(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true, dereference: true });
}

function dirSize(target) {
  let total = 0;
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function countFiles(target) {
  let total = 0;
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) total += countFiles(full);
    else if (entry.isFile()) total += 1;
  }
  return total;
}

function formatSize(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Refuse to wipe anything that is not exactly dist/MySSH-electron. */
function assertSafeOutput() {
  const resolved = path.resolve(OUT);
  const expected = path.join(path.resolve(ROOT), 'dist', 'MySSH-electron');
  if (resolved !== expected || path.basename(resolved) !== 'MySSH-electron') {
    fail(`refusing to clean unexpected directory: ${resolved}`);
  }
}

/**
 * Remove the previous build. A MySSH.exe that is still shutting down (or an
 * antivirus scan) keeps handles open, so retry briefly instead of failing.
 */
function cleanOutput() {
  assertSafeOutput();
  log(`cleaning ${path.relative(ROOT, OUT)}`);
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    try {
      fs.rmSync(OUT, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      if (!fs.existsSync(OUT)) return;
    } catch (err) {
      if (attempt === 10) {
        fail(
          `could not remove ${path.relative(ROOT, OUT)} (${err.code || err.message}).\n` +
            'Close any running MySSH.exe window and try again.'
        );
      }
    }
    if (attempt === 1) log('output is still in use, retrying…');
    sleepSync(400);
  }
}

function sleepSync(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(ms, 50));
    } catch {
      /* fall through to the loop condition */
    }
  }
}

/* ------------------------------------------------------------------ */
/* inputs                                                              */
/* ------------------------------------------------------------------ */

function electronDistDir() {
  // The Electron package must live in desktop-electron/ (its own package dir),
  // never in the project root.
  const candidates = [
    path.join(DESKTOP, 'node_modules', 'electron', 'dist'),
    path.join(ROOT, 'node_modules', 'electron', 'dist'),
  ];
  for (const candidate of candidates) {
    const marker = process.platform === 'darwin' ? 'Electron.app' : process.platform === 'linux' ? 'electron' : 'electron.exe';
    const markerPath = path.join(candidate, marker);
    if (process.platform === 'darwin' ? isDir(markerPath) : isFile(markerPath)) return candidate;
  }
  return null;
}

function assertInputs() {
  assertDir(DESKTOP, 'desktop-electron/');

  for (const file of SHELL_FILES) {
    assertFile(path.join(DESKTOP, file), `desktop-electron/${file}`);
  }

  assertDir(path.join(ROOT, 'server'), 'server/');
  for (const file of [
    'api.js',
    'agent-providers.js',
    'agent-state.js',
    'agents.js',
    'electron-bridge.js',
    'hermes.js',
    'pane-manager.js',
    'ssh.js',
    'ssh-auth.js',
    'store.js',
  ]) {
    assertFile(path.join(ROOT, 'server', file), `server/${file}`);
  }

  assertDir(path.join(ROOT, 'public'), 'public/');
  for (const file of REQUIRED_PUBLIC_FILES) {
    assertFile(path.join(ROOT, 'public', file), `public/${file}`);
  }

  for (const moduleName of RUNTIME_MODULES) {
    assertFile(path.join(ROOT, 'node_modules', moduleName, 'package.json'), `node_modules/${moduleName}`);
  }

  const electronDist = electronDistDir();
  if (!electronDist) {
    fail(
      'Electron runtime not found. Run `npm install electron --save-dev` inside desktop-electron/ ' +
        'and make sure desktop-electron/node_modules/electron/dist/electron.exe exists.'
    );
  }
  return electronDist;
}

/* ------------------------------------------------------------------ */
/* assembly                                                            */
/* ------------------------------------------------------------------ */

function writeAppPackageJson() {
  const shellPkg = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8'));
  const appPkg = {
    name: 'myssh',
    productName: 'MySSH',
    version: shellPkg.version || '1.0.0',
    private: true,
    description: 'MySSH — single-process Electron SSH client',
    // The shell is CommonJS and dynamically imports the ESM server modules.
    type: 'commonjs',
    main: 'desktop-electron/main.js',
    engines: { node: '>=18' },
  };
  fs.writeFileSync(path.join(APP_DIR, 'package.json'), `${JSON.stringify(appPkg, null, 2)}\n`, 'utf8');
  log('wrote resources/app/package.json');
}

/**
 * server/ uses ES module syntax. The app root is CommonJS (Electron's main
 * script requires Electron synchronously), so server/ needs its own
 * package.json or Node would parse its `import` statements as CommonJS.
 */
function writeServerPackageJson() {
  const serverPkg = { name: 'myssh-server', private: true, type: 'module' };
  fs.writeFileSync(
    path.join(APP_DIR, 'server', 'package.json'),
    `${JSON.stringify(serverPkg, null, 2)}\n`,
    'utf8'
  );
  log('wrote resources/app/server/package.json (type: module)');
}

function copyIcon() {
  const icon = ICON_CANDIDATES.find((candidate) => isFile(candidate));
  if (!icon) {
    log('no app icon found (window falls back to the Electron default)');
    return null;
  }
  const destination = path.join(APP_DIR, 'resources', 'icon.png');
  copyFile(icon, destination);
  log(`icon <- ${path.relative(ROOT, icon)}`);
  return destination;
}

function copyRuntimeModules() {
  const destRoot = path.join(APP_DIR, 'node_modules');
  fs.mkdirSync(destRoot, { recursive: true });
  for (const moduleName of RUNTIME_MODULES) {
    copyDir(path.join(ROOT, 'node_modules', moduleName), path.join(destRoot, moduleName));
    log(`runtime module: ${moduleName}`);
  }
}

function copyElectronRuntime(electronDist) {
  log(`copying Electron runtime from ${path.relative(ROOT, electronDist)}`);
  for (const entry of fs.readdirSync(electronDist, { withFileTypes: true })) {
    const source = path.join(electronDist, entry.name);
    const destination = path.join(OUT, entry.name);
    /*
     * 只带中英文语言包：locales 里 55 个 .pak 占 43.7 MB，而这个应用
     * 只有中英文界面，其余的用不到。
     */
    if (entry.isDirectory() && entry.name === 'locales') {
      fs.mkdirSync(destination, { recursive: true });
      for (const pak of fs.readdirSync(source)) {
        if (!KEEP_LOCALES.has(pak)) continue;
        copyFile(path.join(source, pak), path.join(destination, pak));
      }
      log(`locales: kept ${[...KEEP_LOCALES].filter((p) => fs.existsSync(path.join(source, p))).join(', ')}`);
      continue;
    }
    if (entry.isDirectory()) {
      copyDir(source, destination);
    } else if (entry.isFile()) {
      copyFile(source, destination);
    }
  }

  return brandRuntime();
}

/** 把 Electron 运行时改成自己的名字：Windows 改名 exe，macOS 改名 .app，Linux 改名二进制。 */
function brandRuntime() {
  if (process.platform === 'win32') {
    const sourceExe = path.join(OUT, 'electron.exe');
    const targetExe = path.join(OUT, 'MySSH.exe');
    if (!isFile(sourceExe)) fail('Electron runtime did not contain electron.exe');
    fs.rmSync(targetExe, { force: true });
    fs.renameSync(sourceExe, targetExe);
    /*
     * exe 只是 electron.exe 改名而来，它的时间戳会一直是 electron 包的下载时间，
     * 看起来像"没更新过"。这里把时间刷成构建时间，方便一眼确认部署的是新版本。
     * 只是改时间戳，不动内容。
     */
    try {
      const now = new Date();
      fs.utimesSync(targetExe, now, now);
    } catch (err) {
      log(`could not touch MySSH.exe mtime: ${err && err.message ? err.message : err}`);
    }
    log('electron.exe -> MySSH.exe');
    return targetExe;
  }

  if (process.platform === 'darwin') {
    const appDir = path.join(OUT, 'MySSH.app');
    const sourceApp = path.join(OUT, 'Electron.app');
    if (!isDir(sourceApp)) fail('Electron runtime did not contain Electron.app');
    fs.rmSync(appDir, { recursive: true, force: true });
    fs.renameSync(sourceApp, appDir);
    const macosDir = path.join(appDir, 'Contents', 'MacOS');
    const src = path.join(macosDir, 'Electron');
    const dst = path.join(macosDir, 'MySSH');
    if (isFile(src)) fs.renameSync(src, dst);
    const plist = path.join(appDir, 'Contents', 'Info.plist');
    if (isFile(plist)) {
      const xml = fs
        .readFileSync(plist, 'utf8')
        .replace(/<string>Electron<\/string>/g, '<string>MySSH</string>')
        .replace(/com\.github\.Electron/g, 'com.myssh.app');
      fs.writeFileSync(plist, xml, 'utf8');
    }
    log('Electron.app -> MySSH.app');
    return dst;
  }

  const sourceExe = path.join(OUT, 'electron');
  const targetExe = path.join(OUT, 'myssh');
  if (!isFile(sourceExe)) fail('Electron runtime did not contain electron');
  fs.rmSync(targetExe, { force: true });
  fs.renameSync(sourceExe, targetExe);
  fs.chmodSync(targetExe, 0o755);
  log('electron -> myssh');
  return targetExe;
}

function writeReadme() {
  const content = [
    'MySSH 桌面版（Electron 单进程）',
    '==================================',
    '',
    '启动方式',
      '  双击 MySSH.exe。',
      '  如果双击没有反应，改用同目录的 start.cmd（出错时会留下窗口提示）。',
      '  显卡驱动或远程桌面环境下若仍起不来，试试 start-nogpu.cmd。',
    '  SSH 后端运行在 Electron 主进程内，没有本地 HTTP 服务，',
    '  不监听任何本地端口，也不需要单独的 node.exe。',
    '',
    '数据目录',
    '  resources\\app\\data\\（sessions.json、known_hosts.json、logs\\）',
    '  主进程日志：%APPDATA%\\MySSH\\logs\\main.log',
    '',
    '系统要求',
    '  Windows 10/11 x64',
    '  无需安装 Node.js 或浏览器。',
    '',
    '文件说明',
    '  MySSH.exe            Electron 运行时（含 Chromium 与 Node）',
    '  resources\\app\\       MySSH 本体：desktop-electron\\、server\\、public\\',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(OUT, 'README.txt'), content, 'utf8');
}

/**
 * Windows launcher that scrubs ELECTRON_RUN_AS_NODE first.
 *
 * That variable (set by some CI shells) makes the Electron binary start as
 * plain Node, in which case MySSH.exe exits immediately with an error. Double
 * clicking the exe works on a normal desktop, but a script is friendlier for
 * anyone launching it from a shell that inherits the variable.
 */
function writeStartCmd() {
  /*
   * 注意：批处理文件里的中文在 cmd 里极易变成乱码或被当成命令执行
   * （chcp 切换代码页还会让后续行解析错位），所以这里的提示一律用 ASCII。
   * 启动后要轮询最多约 15 秒再判定失败，Electron 冷启动本来就要好几秒。
   */
  const content = [
    '@echo off',
    'setlocal enabledelayedexpansion',
    'title MySSH',
    'set "ELECTRON_RUN_AS_NODE="',
    'cd /d "%~dp0"',
    'start "" "%~dp0MySSH.exe" %*',
    'set /a TRIES=0',
    ':wait',
    'ping -n 2 127.0.0.1 >nul',
    'tasklist /FI "IMAGENAME eq MySSH.exe" 2>nul | find /I "MySSH.exe" >nul',
    'if not errorlevel 1 goto running',
    'set /a TRIES+=1',
    'if !TRIES! lss 10 goto wait',
    'echo.',
    'echo [MySSH] Startup failed: MySSH.exe is not running.',
    'echo Please try start-nogpu.cmd in this folder.',
    'echo If that fails too, send a screenshot of this window.',
    'pause',
    ':running',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(OUT, 'start.cmd'), content, 'utf8');

  // 显卡驱动 / 远程桌面环境下 GPU 进程可能起不来，给一个关掉 GPU 的入口。
  const safe = [
    '@echo off',
    'setlocal enabledelayedexpansion',
    'title MySSH (no GPU / low memory)',
    'set "ELECTRON_RUN_AS_NODE="',
    'REM 关 GPU 加速：省约 79 MB 内存（391 -> 312 MB），代价是重绘走 CPU',
    'set "MYSSH_NO_GPU=1"',
    'cd /d "%~dp0"',
    'start "" "%~dp0MySSH.exe" --disable-gpu --disable-gpu-compositing --disable-software-rasterizer %*',
    'set /a TRIES=0',
    ':wait',
    'ping -n 2 127.0.0.1 >nul',
    'tasklist /FI "IMAGENAME eq MySSH.exe" 2>nul | find /I "MySSH.exe" >nul',
    'if not errorlevel 1 goto running',
    'set /a TRIES+=1',
    'if !TRIES! lss 10 goto wait',
    'echo.',
    'echo [MySSH] Startup failed in no-GPU mode as well.',
    'echo Send a screenshot of this window to the developer.',
    'pause',
    ':running',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(OUT, 'start-nogpu.cmd'), safe, 'utf8');

  /*
   * 低内存模式：关 GPU + 退回 DOM 渲染。
   * 比 start-nogpu 更省内存，但也更"朴素"，适合内存紧张的机器。
   */
  const lowMem = [
    '@echo off',
    'setlocal',
    'title MySSH (low memory)',
    'set "ELECTRON_RUN_AS_NODE="',
    'set "MYSSH_NO_GPU=1"',
    'set "MYSSH_NO_CANVAS=1"',
    'cd /d "%~dp0"',
    'start "" "%~dp0MySSH.exe" %*',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(OUT, 'start-low-memory.cmd'), lowMem, 'utf8');
}

function writeLinuxLauncher() {
  const content = ['#!/bin/sh', 'cd "$(dirname "$0")" && exec ./myssh "$@"', ''].join('\n');
  const target = path.join(OUT, 'myssh.sh');
  fs.writeFileSync(target, content, 'utf8');
  fs.chmodSync(target, 0o755);
}

function main() {
  if (!['win32', 'darwin', 'linux'].includes(process.platform)) {
    fail(`unsupported platform: ${process.platform}`);
  }

  log(`project: ${ROOT}`);
  const electronDist = assertInputs();
  if (CHECK_ONLY) {
    log('inputs OK (--check)');
    return;
  }

  assertSafeOutput();
  cleanOutput();
  fs.mkdirSync(OUT, { recursive: true });

  const exe = copyElectronRuntime(electronDist);

  copyDir(path.join(DESKTOP), path.join(APP_DIR, 'desktop-electron'));
  log('copied desktop-electron/');

  // The shell must not ship its dev-only Electron install or tooling.
  for (const unwanted of ['node_modules', '.tools', 'package-lock.json']) {
    const target = path.join(APP_DIR, 'desktop-electron', unwanted);
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
  }

  copyDir(path.join(ROOT, 'server'), path.join(APP_DIR, 'server'));
  log('copied server/');
  // The HTTP server entry point is not used by the desktop build, but keeping
  // the module set intact costs nothing and keeps the tree debuggable.
  const dataDir = path.join(APP_DIR, 'data');
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });

  copyDir(path.join(ROOT, 'public'), path.join(APP_DIR, 'public'));
  log('copied public/');

  copyIcon();
  copyRuntimeModules();
  writeAppPackageJson();
  writeServerPackageJson();
  writeReadme();
  if (process.platform === 'win32') writeStartCmd();
  if (process.platform === 'linux') writeLinuxLauncher();

  if (process.platform === 'win32') {
    const exeSize = fs.statSync(exe).size;
    if (exeSize < 1024 * 1024) fail(`MySSH.exe looks too small (${exeSize} bytes)`);
  }
  assertFile(path.join(APP_DIR, 'desktop-electron', 'main.js'), 'resources/app/desktop-electron/main.js');
  assertFile(path.join(APP_DIR, 'server', 'electron-bridge.js'), 'resources/app/server/electron-bridge.js');
  assertFile(path.join(APP_DIR, 'public', 'index.html'), 'resources/app/public/index.html');

  const total = dirSize(OUT);
  const files = countFiles(OUT);
  log(`done: ${files} files, ${formatSize(total)}`);
  log(`exe: ${exe}`);
  log(`folder: ${OUT}`);
  log(process.platform === 'darwin' ? 'launch: open MySSH.app' : process.platform === 'linux' ? 'launch: ./myssh.sh' : 'launch: double-click MySSH.exe');
}

try {
  main();
} catch (error) {
  if (!process.exitCode) process.exitCode = 1;
  if (error && error.message && !String(error.message).startsWith('[build-electron]')) {
    console.error(`[build-electron] ${error.message}`);
  }
}
