'use strict';
/**
 * MySSH — Electron main process.
 *
 * Everything runs in ONE process: this file creates the window, serves the UI
 * over a custom `app://` protocol, and hosts the SSH/SFTP/agent backend
 * in-process (see server/electron-bridge.js). There is no HTTP server, no
 * WebSocket port and no child node.exe, so startup is a window creation.
 *
 *   app://myssh/            -> public/index.html
 *   app://myssh/app/app.js  -> public/app/app.js
 *   app://myssh/api/...     -> the API handlers from server/api.js
 *   /ws, /ws/pane, /ws/agents -> IPC bridge to the same socket handlers
 */
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');

const electron = require('electron');

/*
 * ELECTRON_RUN_AS_NODE=1 (set by some CI shells and DSH sessions) makes the
 * Electron binary start as plain Node. In that mode require('electron') is the
 * npm shim, i.e. a string path, and every app.* call is undefined. The switch
 * is read before any JavaScript runs, so the only fix is to unset it in the
 * parent environment; fail loudly with that instruction instead of a confusing
 * TypeError.
 */
if (!electron || typeof electron !== 'object' || typeof electron.app !== 'object') {
  console.error(
    '[myssh] This process is not running as Electron.\n' +
      '        Most likely ELECTRON_RUN_AS_NODE=1 is set in the environment.\n' +
      '        Unset it (set ELECTRON_RUN_AS_NODE= / Remove-Item Env:ELECTRON_RUN_AS_NODE)\n' +
      '        and launch again.'
  );
  process.exit(1);
}

const { app, BrowserWindow, protocol, ipcMain, shell, Menu, webContents, dialog, session, clipboard } = electron;

const protocolModule = require('./protocol.js');
const { WsRegistry } = require('./ws-bridge.js');

/*
 * Keep sessions/known_hosts/logs outside the install folder so they survive
 * rebuilds and read-only installs (Program Files). server/store.js reads this.
 */
process.env.MYSSH_DATA_DIR = path.join(app.getPath('userData'), 'data');

/* One-time migration from older builds that stored data inside resources\app\data. */
(function migrateLegacyData() {
  const target = process.env.MYSSH_DATA_DIR;
  const legacy = path.join(__dirname, 'data');
  const marker = path.join(target, 'sessions.json');
  try {
    if (fs.existsSync(marker) || !fs.existsSync(legacy)) return;
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(legacy, target, { recursive: true });
    console.log('[myssh] migrated legacy data from', legacy, 'to', target);
  } catch (error) {
    console.error('[myssh] legacy data migration failed:', error.message);
  }
})();

const APP_DIR = __dirname;
const ENTRY_URL = `${protocolModule.ORIGIN}/`;
const WINDOW_TITLE = 'MySSH';

/** One registry for every bridged socket; keyed by renderer-allocated id. */
const registry = new WsRegistry();

let mainWindow = null;

/* ------------------------------------------------------------------ */
/* logging (helps when the packaged app has no console)                */
/* ------------------------------------------------------------------ */

function logFile() {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'main.log');
  } catch {
    return null;
  }
}

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    const file = logFile();
    if (file) fs.appendFileSync(file, line + '\r\n', 'utf8');
  } catch {
    /* logging must never break startup */
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function firstExistingFile(candidates) {
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** The window icon is public/app/icon.png when the frontend ships one. */
function findIcon() {
  return firstExistingFile([
    path.join(APP_DIR, 'public', 'app', 'icon.png'),
    path.join(APP_DIR, '..', 'public', 'app', 'icon.png'),
    // resources/app/resources/icon.png, written by scripts/build-electron.mjs
    path.join(APP_DIR, 'resources', 'icon.png'),
    path.join(APP_DIR, '..', 'resources', 'icon.png'),
    path.join(APP_DIR, 'icon.png'),
  ]);
}

/* ------------------------------------------------------------------ */
/* startup                                                             */
/* ------------------------------------------------------------------ */

// Must be declared before the app is ready, and before any window exists.
protocolModule.registerAppScheme(protocol);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  /*
   * 内存相关的 Chromium 开关。必须在 whenReady 之前设置。
   *
   * 两个都做成环境变量控制，默认关闭 —— 因为都有性能代价，
   * 让用户按自己机器的情况决定：
   *
   *   MYSSH_NO_GPU=1     关掉 GPU 加速，省掉 GPU 进程（约 80-100 MB），
   *                      代价是滚动和重绘走 CPU，低配机上可能变卡。
   *
   *   MYSSH_SINGLE_PROCESS=1
   *                      把渲染进程和主进程合并，省掉一个 renderer 进程，
   *                      代价是稳定性下降：页面崩了会连带整个应用退出。
   */
  const noGpu = process.env.MYSSH_NO_GPU === '1';
  const singleProcess = process.env.MYSSH_SINGLE_PROCESS === '1';

  /*
   * 默认就关掉一批用不到的 Chromium 特性。
   *
   * 这些对终端应用没有任何用处，但会各自占几 MB 常驻内存
   * （有的还会起额外的进程/线程）：
   *   MediaSessionService    媒体会话（终端不播放音视频）
   *   HardwareMediaKeyHandling 键盘媒体键
   *   GlobalMediaControls    全局媒体控制条
   *   PrintPreview           打印预览子系统
   *   OptimizationHints      页面优化提示（需要联网拉配置）
   *   InterestFeedContentSuggestions 内容推荐
   *   Translate              网页翻译
   *   BackForwardCache       前进/后退缓存（我们不用历史导航）
   *
   * 用 MYSSH_NO_TRIMMING=1 可以全部关掉这套优化（排查问题用）。
   */
  if (process.env.MYSSH_NO_TRIMMING !== '1') {
    /*
     * 注意：appendSwitch 对同一个开关是"后写覆盖先写"，
     * 所以所有要禁用的特性必须在一次调用里给全。
     */
    const offFeatures = [
      'MediaSessionService',
      'HardwareMediaKeyHandling',
      'GlobalMediaControls',
      'PrintPreview',
      'OptimizationHints',
      'InterestFeedContentSuggestions',
      'Translate',
      'BackForwardCache',
      'PaintHolding',
    ];
    app.commandLine.appendSwitch('disable-features', offFeatures.join(','));
    /* 不预读、不预热：终端应用不需要，省下后台网络和内存 */
    app.commandLine.appendSwitch('disable-background-networking');
    app.commandLine.appendSwitch('disable-component-update');
    app.commandLine.appendSwitch('disable-domain-reliability');
    log('已关闭用不到的 Chromium 特性');
  }

  if (noGpu) {
    /*
     * 关 GPU 加速的完整做法是三个开关一起用：
     *   disable-gpu          不再创建 GPU 进程
     *   disable-gpu-compositing  合成也交给 CPU
     *   disable-software-rasterizer 关掉 SwiftShader 兜底（否则会另起进程）
     */
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-compositing');
    app.commandLine.appendSwitch('disable-software-rasterizer');
    /*
     * 没有 GPU 进程后 canvas 渲染也没意义（画到位图还得 CPU 合成），
     * 直接退回 DOM 渲染器，省下 canvas 的位图内存。
     */
    app.commandLine.appendSwitch('myssh-no-canvas');
    log('GPU 加速已关闭（MYSSH_NO_GPU=1）');
  }

  /*
   * 尝试过 --single-process 合并渲染进程，实测直接崩溃：
   *   Failed to create GLES3 context / kFatalFailure
   * 即使关掉 canvas 也一样 —— 现代 Chromium 的单进程模式基本不可用。
   * 所以这里不再提供该选项，避免用户踩坑。
   */
  if (singleProcess) {
    log('注意：MYSSH_SINGLE_PROCESS 已失效（Electron 单进程模式会崩溃），已忽略');
  }

  /*
   * MYSSH_NO_CANVAS=1：退回 DOM 渲染器。
   * canvas 渲染依赖独立的 GPU 进程，和 single-process 冲突，
   * 留着这个开关方便排查和降级。
   */
  if (process.env.MYSSH_NO_CANVAS === '1') {
    app.commandLine.appendSwitch('myssh-no-canvas');
    log('canvas 渲染器已关闭（MYSSH_NO_CANVAS=1）');
  }

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(start).catch((err) => {
    log(`startup failed: ${err && err.stack ? err.stack : err}`);
    app.quit();
  });
}

async function start() {
  try {
    const installed = await protocolModule.installAppProtocol(protocol, { appDir: APP_DIR });
    log(`protocol app:// ready (public: ${installed.publicDir})`);
  } catch (err) {
    log(`protocol setup failed: ${err && err.stack ? err.stack : err}`);
  }

  registerIpc();
  /*
   * app:// 虽然是 secure context，但 Electron 默认不授予剪贴板权限，
   * 导致 navigator.clipboard.writeText/readText 抛 "Document is not focused"
   * 或被拒。这里显式放行剪贴板读写 —— 右键的「复制」「粘贴」「复制上下文」
   * 三个菜单项都依赖它，不放行的话点了没任何反应。
   */
  try {
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
      callback(permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission) => {
      return permission === 'clipboard-read' || permission === 'clipboard-sanitized-write';
    });
  } catch (err) {
    log(`clipboard permission hook failed: ${err && err.message ? err.message : err}`);
  }
  /* sz 下载：直接落到 Windows 的「下载」文件夹，不弹保存对话框 */
  try {
    session.defaultSession.on('will-download', (event, item) => {
      try {
        const target = path.join(app.getPath('downloads'), item.getFilename());
        item.setSavePath(target);
        log(`download -> ${target}`);
      } catch (err) {
        log(`download path failed: ${err && err.message ? err.message : err}`);
      }
    });
  } catch (err) {
    log(`will-download hook failed: ${err && err.message ? err.message : err}`);
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

function createWindow() {
  const icon = findIcon();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    backgroundColor: '#0f1012',
    title: WINDOW_TITLE,
    /*
     * Frameless: the OS title bar would waste a full row of height that the
     * terminal panes need. Window controls (minimize / maximize / close) are
     * drawn by the UI in the left sidebar and driven over IPC.
     * thickFrame keeps the native resize borders and the drop shadow.
     */
    frame: false,
    thickFrame: true,
    autoHideMenuBar: true,
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(APP_DIR, 'preload.js'),
      // The preload replaces window.WebSocket in place, so the page must share
      // this context. Node itself stays off for the page.
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return;
    mainWindow.maximize();
    mainWindow.show();
    log('window shown');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    log(`renderer gone: ${details && details.reason ? details.reason : 'unknown'}`);
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    log(`did-fail-load ${errorCode} ${errorDescription} (${validatedURL})`);
  });

  mainWindow.webContents.on('console-message', (...args) => {
    // Electron >= 35 passes a single event object; older versions pass
    // (event, level, message, line, sourceId).
    const first = args[0];
    let level;
    let message;
    if (first && typeof first === 'object' && 'message' in first) {
      level = first.level;
      message = first.message;
    } else {
      level = args[1];
      message = args[2];
    }
    // Only errors are worth a log line in normal use; warnings would otherwise
    // fill the file with Electron's own security notices.
    const isError = level === 3 || level === 'error';
    if (isError) log(`renderer console: ${message}`);
  });
  // The UI is a single page; anything that tries to navigate away is denied,
  // external links are handed to the system browser instead.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(protocolModule.ORIGIN + '/') || url === protocolModule.ORIGIN) return;
    event.preventDefault();
    openExternal(url);
  });

  log(`loading ${ENTRY_URL}`);
  mainWindow.loadURL(ENTRY_URL).catch((err) => {
    log(`loadURL failed: ${err && err.message ? err.message : err}`);
  });

  /* Keep the sidebar's maximize/restore glyph in sync with the real window. */
  const pushWindowState = () => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.webContents) return;
    mainWindow.webContents.send('myssh:window-state', { maximized: mainWindow.isMaximized() });
  };
  for (const name of ['maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) {
    mainWindow.on(name, pushWindowState);
  }
}

function openExternal(url) {
  try {
    if (/^https?:/i.test(String(url))) shell.openExternal(url);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* IPC: WebSocket bridge                                               */
/* ------------------------------------------------------------------ */

function registerIpc() {
  /* Window controls — the UI draws them in the sidebar because the window is frameless. */
  const senderWindow = (event) => {
    const contents = event && event.sender ? event.sender : null;
    const win = contents && BrowserWindow.fromWebContents(contents);
    return win && !win.isDestroyed() ? win : mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  };

  ipcMain.handle('myssh:window-minimize', (event) => {
    const win = senderWindow(event);
    if (win) win.minimize();
    return { ok: Boolean(win) };
  });

  ipcMain.handle('myssh:window-toggle-maximize', (event) => {
    const win = senderWindow(event);
    if (!win) return { ok: false, maximized: false };
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return { ok: true, maximized: win.isMaximized() };
  });

  ipcMain.handle('myssh:window-close', (event) => {
    const win = senderWindow(event);
    if (win) win.close();
    return { ok: Boolean(win) };
  });

  /* 右键「新窗口」：开一个本地控制台窗口 */
  ipcMain.handle('myssh:open-shell', (_event, kind) => {
    const exe = kind === 'powershell' ? 'powershell.exe' : 'cmd.exe';
    try {
      const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      log(`open-shell ${exe}`);
      return { ok: true, exe };
    } catch (err) {
      log(`open-shell failed: ${err && err.message ? err.message : err}`);
      return { ok: false, error: err && err.message ? err.message : 'spawn failed' };
    }
  });

  ipcMain.handle('myssh:window-state', (event) => {
    const win = senderWindow(event);
    return { maximized: Boolean(win && win.isMaximized()), fullscreen: Boolean(win && win.isFullScreen()) };
  });

  /*
   * rz 检测到之后由主进程弹原生「选择文件」对话框：网页里的 file input
   * 必须由用户手势触发，而 ZMODEM 检测不算手势，只有原生对话框可靠。
   */
  ipcMain.handle('myssh:pick-files', async (event) => {
    const win = senderWindow(event);
    let result;
    try {
      result = await dialog.showOpenDialog(win || undefined, {
        title: '选择要上传的文件',
        buttonLabel: '上传',
        properties: ['openFile', 'multiSelections'],
      });
    } catch (err) {
      log(`pick-files failed: ${err && err.message ? err.message : err}`);
      return { ok: false, error: 'dialog failed' };
    }
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    const files = [];
    for (const filePath of result.filePaths) {
      try {
        const stat = fs.statSync(filePath);
        const buffer = fs.readFileSync(filePath);
        files.push({
          name: path.basename(filePath),
          size: stat.size,
          mtime: stat.mtimeMs,
          data: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
        });
      } catch (err) {
        log(`pick-files read failed ${filePath}: ${err && err.message ? err.message : err}`);
      }
    }
    log(`pick-files -> ${files.map((f) => f.name).join(', ')}`);
    return files.length ? { ok: true, files } : { ok: false, error: 'unreadable' };
  });

  /*
   * 智能粘贴（Ctrl+V）：
   *   1) 剪贴板里是「资源管理器复制的文件」→ 返回文件路径列表，由渲染进程上传到 /tmp
   *   2) 否则返回文字，由渲染进程决定直接粘贴还是存成 /tmp 下的文本文件
   * Windows 的文件拖放列表只能从系统剪贴板取，网页 API 拿不到，所以走 PowerShell。
   */
  ipcMain.handle('myssh:clipboard', async () => {
    const text = (clipboard.readText() || '').trim();
    let paths = [];
    if (process.platform === 'win32') {
      try {
        const out = execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-STA',
            '-Command',
            'Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [System.Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { $_ }',
          ],
          { encoding: 'utf8', timeout: 6000, windowsHide: true }
        );
        paths = String(out)
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
      } catch (err) {
        log(`clipboard files failed: ${err && err.message ? err.message : err}`);
      }
    }
    const files = [];
    for (const filePath of paths) {
      try {
        const stat = fs.statSync(filePath);
        if (stat.isFile()) files.push({ path: filePath, name: path.basename(filePath), size: stat.size });
      } catch {
        /* 文件已经被删掉就跳过 */
      }
    }
    // 复制文件时系统里也有路径文本，避免又粘一遍路径
    return { text: files.length ? '' : text, files };
  });

  /*
   * 写剪贴板。
   *
   * app:// 页面里 navigator.clipboard.writeText 会抛
   * "Document is not focused" —— 即使已经放行剪贴板权限，
   * Electron 对非聚焦文档仍会拒绝。右键的「复制」「复制上下文」
   * 都走这里兜底，保证一定能写进系统剪贴板。
   */
  ipcMain.handle('myssh:clipboard-write', async (_event, text) => {
    try {
      clipboard.writeText(String(text == null ? '' : text));
      return { ok: true };
    } catch (err) {
      log(`clipboard write failed: ${err && err.message ? err.message : err}`);
      return { ok: false, error: err && err.message ? err.message : 'write failed' };
    }
  });

  /* 分块读本地文件：大文件上传时渲染进程按 4MB 取，避免一次性读进内存 */
  ipcMain.handle('myssh:read-file-chunk', async (_event, filePath, offset, length) => {
    try {
      const size = Math.max(1, Math.min(Number(length) || 4 * 1024 * 1024, 8 * 1024 * 1024));
      const fd = fs.openSync(String(filePath), 'r');
      try {
        const buffer = Buffer.alloc(size);
        const read = fs.readSync(fd, buffer, 0, size, Math.max(0, Number(offset) || 0));
        return { ok: true, data: buffer.subarray(0, read).toString('base64'), read, eof: read < size };
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('myssh:ws-open', async (event, url, id) => {
    if (typeof id !== 'string' || typeof url !== 'string') {
      return { ok: false, error: 'invalid arguments' };
    }
    const webContentsId = event.sender && event.sender.id ? event.sender.id : 0;
    try {
      const result = await registry.open(id, url, webContentsId, {
        appDir: APP_DIR,
        send: (targetId, channel, payload) => {
          const contents = webContentsById(targetId);
          if (contents && !contents.isDestroyed()) contents.send(channel, payload);
        },
      });
      if (!result.ok) log(`ws-open rejected ${url}: ${result.error}`);
      return result;
    } catch (err) {
      log(`ws-open failed: ${err && err.message ? err.message : err}`);
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('myssh:ws-send', async (_event, id, data) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid socket id' };
    return registry.deliver(id, typeof data === 'string' ? data : String(data === undefined ? '' : data));
  });

  ipcMain.handle('myssh:ws-close', async (_event, id) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid socket id' };
    return registry.close(id);
  });
}

function webContentsById(id) {
  try {
    return webContents.fromId(id);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* lifecycle                                                           */
/* ------------------------------------------------------------------ */

app.on('window-all-closed', () => {
  registry.closeAll();
  app.quit();
});

app.on('before-quit', () => {
  registry.closeAll();
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('destroyed', () => {
    try {
      registry.closeForWebContents(contents.id);
    } catch {
      /* ignore */
    }
  });
});

// A single-page desktop app does not need the default menu; keep the platform
// behaviour (Alt shows it) but never render it.
Menu.setApplicationMenu(null);
