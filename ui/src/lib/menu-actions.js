import {
  getState,
  getTerminal,
  openDialog,
  persistSessions,
  toast,
  activateTab,
  closeTab,
  closeAllTabs,
  closeOtherTabs,
  setSettings,
  openSession,
  findSession,
  setSidePanel,
  updateTab,
  updatePane,
  activePane,
  splitPane,
  closePane,
  closeActivePane,
  setTheme,
  toggleMenuCollapsed,
  toggleFloatTerminal,
  prompt,
  saveQuickCommand,
} from '../store.js';
import { toggleSftp } from './sftp.js';
import { COLOR_SCHEMES, getAllSchemes, importThemeFromText } from './themes.js';

const FONT_MIN = 8;
const FONT_MAX = 40;

function activeTab(s = getState()) {
  return s.tabs.find((t) => t.id === s.activeTabId) || null;
}

function activePaneObj(s = getState()) {
  return activePane();
}

function selectedSession(s = getState()) {
  if (s.selectedKind !== 'session') return null;
  return findSession(s.selectedId);
}

function terminalFor(pane) {
  return pane ? getTerminal(pane.id) : null;
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    if (document.documentElement.requestFullscreen) {
      const result = document.documentElement.requestFullscreen();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }
  } else if (document.exitFullscreen) {
    document.exitFullscreen();
  }
}

function applyFontSize(size) {
  const s = getState();
  const pane = activePaneObj(s);
  let next = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(Number(size) || s.settings.fontSize)));
  const terminal = terminalFor(pane);
  let handled = false;
  if (terminal && typeof terminal.setFontSize === 'function') {
    const applied = terminal.setFontSize(next);
    handled = true;
    if (typeof applied === 'number' && Number.isFinite(applied)) {
      next = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(applied)));
    }
  }
  // The terminal instance already writes session.fontSize via updateTab(); only
  // patch the store ourselves when there is no live terminal to do it.
  const current = activePaneObj(getState());
  if (!handled && current) {
    updatePane(current.id, { session: { ...current.session, fontSize: next } });
  }
  setSettings({ fontSize: next });
}

function applyScheme(id) {
  if (!getAllSchemes()[id]) return;
  const s = getState();
  const pane = activePaneObj(s);
  const terminal = terminalFor(pane);
  let handled = false;
  if (terminal && typeof terminal.setScheme === 'function') {
    terminal.setScheme(id);
    handled = true;
  }
  const current = activePaneObj(getState());
  if (!handled && current) {
    updatePane(current.id, { session: { ...current.session, colorScheme: id } });
  }
  setSettings({ scheme: id });
}

function cycleTab(delta) {
  const s = getState();
  if (s.tabs.length < 2) return;
  const index = s.tabs.findIndex((t) => t.id === s.activeTabId);
  if (index < 0) {
    activateTab(s.tabs[0].id);
    return;
  }
  const next = (index + delta + s.tabs.length) % s.tabs.length;
  activateTab(s.tabs[next].id);
}

function showProperties() {
  const s = getState();
  const pane = activePaneObj(s);
  const session = selectedSession(s) || (pane && pane.session);
  if (session) {
    openDialog('properties', { session });
    return;
  }
  toast('请选择会话或打开标签页');
}

function uploadToSftp() {
  const s = getState();
  if (!s.tabs.length) {
    toggleSftp(); // reports "please connect first"
    return;
  }
  if (!s.sftp.open) toggleSftp();
  // The SFTP panel mounts in the same React commit; give it a tick to render
  // its hidden <input type="file"> before opening the picker.
  setTimeout(() => {
    const input =
      document.querySelector('#sftpPanel input[type="file"]') || document.getElementById('sftpFileInput');
    if (input) input.click();
    else toast('SFTP 面板尚未就绪，请稍后重试');
  }, 250);
}

/** 当前窗格没有可用终端时的统一提示 */
function requireTerminal(ctx, message = '终端尚未就绪，请稍后再试') {
  toast(ctx.pane ? message : '当前没有活动窗格');
}

/** 调用终端上的某个方法（不存在就忽略） */
function callTerminal(ctx, method, ...args) {
  const { terminal } = ctx;
  if (terminal && typeof terminal[method] === 'function') {
    terminal[method](...args);
    return true;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 会话 / 标签页                                                       */
/* ------------------------------------------------------------------ */

const SESSION_ACTIONS = {
  'new-session': () => openDialog('properties', { session: null }),

  'quick-connect': (ctx) => {
    const prefill = selectedSession(ctx.s);
    openDialog('quick-connect', {
      prefill: prefill
        ? { host: prefill.host, port: prefill.port, username: prefill.username, auth: prefill.auth }
        : {},
    });
  },

  'save-sessions': () => persistSessions().then(() => toast('会话列表已保存')),

  'close-tab': (ctx) => {
    if (ctx.s.activeTabId) closeTab(ctx.s.activeTabId);
  },

  'close-pane': () => closeActivePane(),
  'close-all-tabs': () => closeAllTabs(),
  'close-other-tabs': () => closeOtherTabs(),

  exit: () => {
    closeAllTabs();
    toast('所有会话已断开。可以直接关闭浏览器标签页。');
    try {
      window.close();
    } catch {
      /* 浏览器可能拒绝关闭非脚本打开的标签页 */
    }
  },

  connect: (ctx) => {
    const session = selectedSession(ctx.s);
    if (!session) {
      toast('请先在会话管理器中选择一个会话');
      return;
    }
    openSession({
      ...session,
      fontSize: session.fontSize || getState().settings.fontSize,
      colorScheme: session.colorScheme || getState().settings.scheme,
    });
  },

  disconnect: (ctx) => {
    if (!callTerminal(ctx, 'disconnect')) requireTerminal(ctx);
  },

  reconnect: (ctx) => {
    if (!callTerminal(ctx, 'reconnect')) requireTerminal(ctx);
  },

  'next-tab': () => cycleTab(1),
  'prev-tab': () => cycleTab(-1),
};

/* ------------------------------------------------------------------ */
/* 窗格布局                                                            */
/* ------------------------------------------------------------------ */

const LAYOUT_ACTIONS = {
  'split-right': (ctx) => {
    if (ctx.pane) splitPane(ctx.pane.id, 'row');
    else toast('请先打开一个窗格');
  },

  'split-down': (ctx) => {
    if (ctx.pane) splitPane(ctx.pane.id, 'column');
    else toast('请先打开一个窗格');
  },
};

/* ------------------------------------------------------------------ */
/* 终端操作                                                            */
/* ------------------------------------------------------------------ */

const TERMINAL_ACTIONS = {
  copy: (ctx) => callTerminal(ctx, 'copySelection'),
  paste: (ctx) => callTerminal(ctx, 'pasteClipboard'),
  'select-all': (ctx) => callTerminal(ctx, 'selectAll'),
  find: (ctx) => callTerminal(ctx, 'toggleFind', true),
  clear: (ctx) => callTerminal(ctx, 'clear'),
  'reset-terminal': (ctx) => callTerminal(ctx, 'resetTerminal'),

  log: (ctx) => {
    if (callTerminal(ctx, 'toggleLog')) return;
    toast(ctx.pane ? '终端尚未就绪，请稍后再试' : '请先连接一个会话');
  },

  'run-script': (ctx) => {
    if (!ctx.terminal) {
      toast('请先打开一个会话');
      return;
    }
    // 脚本就是一个文本文件，逐行发送到当前会话
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = '.txt,.sh,.scr,.cmd,.log,text/plain';
    picker.addEventListener('change', async () => {
      const file = picker.files && picker.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        if (typeof ctx.terminal.runScript === 'function') {
          ctx.terminal.runScript(text);
          toast(`开始执行脚本：${file.name}`);
        }
      } catch (err) {
        toast('读取脚本失败：' + (err && err.message ? err.message : err));
      }
    });
    picker.click();
  },

  'stop-script': (ctx) => {
    callTerminal(ctx, 'stopScript');
    toast('已停止脚本');
  },

  'add-quick-command': async (ctx) => {
    const cmd = await prompt({
      title: '添加快速命令',
      label: '命令',
      placeholder: '例如：git status',
      value: '',
      okLabel: '保存',
    });
    if (!cmd || !cmd.trim()) return;
    saveQuickCommand(cmd.trim());
    toast(`已保存快速命令：${cmd.trim().slice(0, 40)}`);
  },

  'float-terminal': () => {
    toggleFloatTerminal();
  },
};

/* ------------------------------------------------------------------ */
/* 外观与视图                                                          */
/* ------------------------------------------------------------------ */

const VIEW_ACTIONS = {
  'toggle-toolbar': () => setSettings({ showToolbar: !getState().settings.showToolbar }),
  'toggle-status': () => setSettings({ showStatus: !getState().settings.showStatus }),
  'toggle-menu': () => toggleMenuCollapsed(),

  'theme-light': () => setTheme('light'),
  'theme-dark': () => setTheme('dark'),
  'theme-system': () => setTheme('system'),
  'theme-crt': () => setTheme('crt'),

  'cycle-theme': () => {
    const current = getState().settings.theme || 'system';
    setTheme(current === 'system' ? 'light' : current === 'light' ? 'dark' : 'system');
  },

  'font-larger': (ctx) => applyFontSize(paneFontBase(ctx) + 1),
  'font-smaller': (ctx) => applyFontSize(paneFontBase(ctx) - 1),
  'font-reset': () => applyFontSize(14),

  fullscreen: () => toggleFullscreen(),

  'import-theme': () => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = '.json,.ini,.conf,.txt,text/plain,application/json';
    picker.addEventListener('change', async () => {
      const file = picker.files && picker.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const result = importThemeFromText(text, file.name.replace(/\.[^.]+$/, ''));
        toast(`已导入主题：${result.label}`);
        applyScheme(result.id);
      } catch (err) {
        toast('主题导入失败：' + (err && err.message ? err.message : err));
      }
    });
    picker.click();
  },
};

/** 字号增减的基准：当前窗格自己的字号，没有就用全局设置 */
function paneFontBase(ctx) {
  const own = ctx.pane && ctx.pane.session.fontSize;
  return Number.isFinite(own) ? own : getState().settings.fontSize;
}

/* ------------------------------------------------------------------ */
/* 面板与对话框                                                        */
/* ------------------------------------------------------------------ */

const DIALOG_ACTIONS = {
  'known-hosts': () => openDialog('known-hosts'),
  shortcuts: () => openDialog('shortcuts'),
  'dock-help': () => openDialog('dock-help'),
  settings: () => openDialog('settings'),
  about: () => openDialog('about'),
  properties: () => showProperties(),

  sftp: () => toggleSftp(),
  'sftp-upload': () => uploadToSftp(),
  'agent-center': () => setSidePanel('agents'),

  'port-forward': () => {
    const pane = activePane();
    if (!pane) {
      toast('请先打开一个会话');
      return;
    }
    openDialog('port-forward', { paneId: pane.id });
  },
};

/* ------------------------------------------------------------------ */
/* 分发                                                                */
/* ------------------------------------------------------------------ */

const HANDLERS = {
  ...SESSION_ACTIONS,
  ...LAYOUT_ACTIONS,
  ...TERMINAL_ACTIONS,
  ...VIEW_ACTIONS,
  ...DIALOG_ACTIONS,
};

/** `dock-*` 四个动作只是把后缀写进设置 */
const DOCK_ACTIONS = new Set(['dock-left', 'dock-right', 'dock-top', 'dock-bottom']);

/** 供测试 / 调试：这个动作串有没有处理器（含动态前缀） */
export function isKnownAction(action) {
  if (!action) return false;
  return (
    DOCK_ACTIONS.has(action) ||
    action.startsWith('scheme:') ||
    action.startsWith('quick-cmd:') ||
    Boolean(HANDLERS[action])
  );
}

/** 供测试：所有注册过的固定动作串 */
export function knownActionNames() {
  return Object.keys(HANDLERS);
}

/**
 * Run a legacy menu/toolbar action string (the same strings the pre-React app
 * dispatched from data-action attributes and menu definitions).
 */
export function runAction(action) {
  if (!action) return;
  const s = getState();
  const pane = activePaneObj(s);
  const ctx = { s, pane, terminal: terminalFor(pane), action };

  if (DOCK_ACTIONS.has(action)) {
    setSettings({ dock: action.slice(5) });
    return;
  }
  if (action.startsWith('scheme:')) {
    applyScheme(action.slice('scheme:'.length));
    return;
  }
  if (action.startsWith('quick-cmd:')) {
    const cmd = decodeURIComponent(action.slice('quick-cmd:'.length));
    if (callTerminal(ctx, 'sendCommand', cmd)) return;
    toast(ctx.pane ? '终端尚未就绪' : '请先打开一个会话');
    return;
  }

  const handler = HANDLERS[action];
  if (handler) handler(ctx);
}

function schemeItems(s, pane) {
  const current = (pane && pane.session.colorScheme) || s.settings.scheme;
  return Object.entries(getAllSchemes()).map(([id, scheme]) => ({
    label: scheme.label,
    icon: 'palette',
    checked: id === current,
    action: `scheme:${id}`,
  }));
}

function themeItems(s) {
  const current = s.settings.theme || 'system';
  return [
    { label: '跟随系统', icon: 'monitor', checked: current === 'system', action: 'theme-system' },
    { label: '浅色', icon: 'sun', checked: current === 'light', action: 'theme-light' },
    { label: '深色', icon: 'moon', checked: current === 'dark', action: 'theme-dark' },
    { label: 'SecureCRT', icon: 'terminal', checked: current === 'crt', action: 'theme-crt' },
  ];
}

/**
 * Menu bar definitions, mirroring the pre-React app's menuDefinitions().
 * Checked states are derived from the current store snapshot so they update
 * after toggles / scheme changes.
 */
export function menuDefinitions(s = getState()) {
  const pane = activePaneObj(s);
  return [
    {
      label: '',
      items: [
        { label: '新建会话…', icon: 'newSession', shortcut: 'Ctrl+N', action: 'new-session' },
        { label: '快速连接…', icon: 'bolt', shortcut: 'Alt+Q', action: 'quick-connect' },
        { label: '保存会话列表', icon: 'log', shortcut: 'Ctrl+S', action: 'save-sessions' },
      ],
    },
    {
      label: '',
      items: [
        { label: '复制', icon: 'copy', shortcut: 'Ctrl+Shift+C', action: 'copy' },
        { label: '粘贴', icon: 'paste', shortcut: 'Ctrl+Shift+V', action: 'paste' },
        { label: '全选', icon: 'check', action: 'select-all' },
        { sep: true },
        { label: '查找…', icon: 'search', shortcut: 'Ctrl+F', action: 'find' },
        { label: '清屏', icon: 'refresh', action: 'clear' },
        { label: '重置终端', icon: 'sync', action: 'reset-terminal' },
      ],
    },
    {
      label: '',
      items: [
        { label: '状态栏', icon: 'info', checked: s.settings.showStatus, action: 'toggle-status' },
        { sep: true },
        { label: '全屏', icon: 'monitor', shortcut: 'F11', action: 'fullscreen' },
      ],
    },
    {
      label: '',
      items: [
        { label: 'SFTP 文件传输', icon: 'sftp', shortcut: 'Ctrl+Shift+S', action: 'sftp' },
        { label: '端口转发…', icon: 'plug', action: 'port-forward' },
        { label: '浮动终端', icon: 'terminal', shortcut: 'Ctrl+Shift+F', action: 'float-terminal' },
      ],
    },
    {
      // 帮助这一级去掉，只留一个「关于」
      label: '',
      items: [
          { label: '帮助…', icon: 'info', action: 'dock-help' },
          { label: '关于 MySSH', icon: 'info', action: 'about' },
        ],
    },
  ];
}
