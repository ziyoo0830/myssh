'use strict';
/**
 * MySSH — Electron preload.
 *
 * Runs before the page script with `contextIsolation: false` so it can replace
 * `window.WebSocket` directly. Two jobs:
 *
 *   1. Route the UI's three socket endpoints (/ws/pane, /ws/agents, /ws) over
 *      IPC to the SSH backend living in the main process.
 *   2. Leave every other WebSocket URL untouched.
 *
 * The bridge is strictly optional: if the IPC channel is unavailable (opened in
 * a plain browser tab, IPC disabled, preload run standalone) the native
 * WebSocket stays in place and nothing throws.
 */
(function installMySshPreload() {
  'use strict';

  let ipcRenderer = null;
  try {
    // `require` exists here because contextIsolation is off and sandbox is off.
    const electron = require('electron');
    ipcRenderer = electron && electron.ipcRenderer ? electron.ipcRenderer : null;
  } catch {
    ipcRenderer = null;
  }

  if (!ipcRenderer || typeof ipcRenderer.invoke !== 'function') return;

  const NativeWebSocket = window.WebSocket;
  if (typeof NativeWebSocket !== 'function') return;

  const BRIDGED_PATHS = new Set(['/ws', '/ws/', '/ws/pane', '/ws/agents']);

  const CONNECTING = 0;
  const OPEN = 1;
  const CLOSING = 2;
  const CLOSED = 3;

  /** Live bridged sockets, so IPC frames can find their instance. */
  const sockets = new Map();

  function nextSocketId() {
    try {
      return `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    } catch {
      return 'ws_anonymous';
    }
  }

  /** FIFO with a parked waiter; keeps frame ordering without busy polling. */
  class AsyncQueue {
    constructor() {
      this.items = [];
      this.waiters = [];
      this.stopped = false;
    }

    push(item) {
      if (this.stopped) return;
      this.items.push(item);
      this._wake();
    }

    _wake() {
      while (this.waiters.length && this.items.length) {
        const resolve = this.waiters.shift();
        resolve(this.items.shift());
      }
    }

    next() {
      if (this.items.length) return Promise.resolve(this.items.shift());
      if (this.stopped) return new Promise(() => {});
      return new Promise((resolve) => {
        this.waiters.push(resolve);
      });
    }

    stop() {
      this.stopped = true;
      this.items.length = 0;
      this.waiters.length = 0;
    }
  }

  function makeMessageEvent(type, extra) {
    try {
      return new MessageEvent(type, extra);
    } catch {
      const fallback = { type, data: extra && extra.data };
      return fallback;
    }
  }

  function makeCloseEvent(code, reason, wasClean) {
    try {
      return new CloseEvent('close', { code, reason, wasClean });
    } catch {
      return { type: 'close', code, reason, wasClean };
    }
  }

  function makeErrorEvent() {
    try {
      return new Event('error');
    } catch {
      return { type: 'error' };
    }
  }

  /**
   * Minimal WebSocket replacement for the three MySSH endpoints: the usual
   * readyState constants, send/close, EventTarget methods and on* properties.
   */
  class BridgedWebSocket {
    static get CONNECTING() {
      return CONNECTING;
    }

    static get OPEN() {
      return OPEN;
    }

    static get CLOSING() {
      return CLOSING;
    }

    static get CLOSED() {
      return CLOSED;
    }

    constructor(url, protocols) {
      this.url = String(url);
      this.protocol = '';
      this.extensions = '';
      this.binaryType = 'blob';
      this.bufferedAmount = 0;
      this.readyState = CONNECTING;
      this._id = nextSocketId();
      this._protocols = protocols === undefined ? [] : protocols;
      this._listeners = { open: [], message: [], close: [], error: [] };
      this._properties = { open: null, message: null, close: null, error: null };
      this._outbox = new AsyncQueue();
      this._inbox = [];
      this._flushing = false;
      this._loop = null;

      sockets.set(this._id, this);
      try {
        this._loop = this._pump();
      } catch (err) {
        this._fail(err && err.message ? err.message : 'bridge unavailable');
      }
    }

    get onopen() {
      return this._properties.open;
    }

    set onopen(value) {
      this._properties.open = typeof value === 'function' ? value : null;
    }

    get onmessage() {
      return this._properties.message;
    }

    set onmessage(value) {
      this._properties.message = typeof value === 'function' ? value : null;
    }

    get onclose() {
      return this._properties.close;
    }

    set onclose(value) {
      this._properties.close = typeof value === 'function' ? value : null;
    }

    get onerror() {
      return this._properties.error;
    }

    set onerror(value) {
      this._properties.error = typeof value === 'function' ? value : null;
    }

    addEventListener(type, handler) {
      if (typeof handler !== 'function') return;
      const list = this._listeners[type];
      if (list) list.push(handler);
    }

    removeEventListener(type, handler) {
      const list = this._listeners[type];
      if (!list) return;
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    }

    dispatchEvent(event) {
      const type = event && event.type;
      if (!type) return false;
      const list = this._listeners[type] || [];
      for (const handler of [...list]) {
        try {
          handler.call(this, event);
        } catch (err) {
          console.error('[myssh] websocket listener failed:', err && err.message ? err.message : err);
        }
      }
      const property = this._properties[type];
      if (property) {
        try {
          property.call(this, event);
        } catch (err) {
          console.error('[myssh] websocket handler failed:', err && err.message ? err.message : err);
        }
      }
      return true;
    }

    send(data) {
      if (this.readyState === CONNECTING) {
        throw new Error("Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.");
      }
      if (this.readyState !== OPEN) return;
      let payload;
      if (typeof data === 'string') payload = data;
      else if (data instanceof ArrayBuffer) payload = new TextDecoder().decode(data);
      else if (ArrayBuffer.isView(data)) payload = new TextDecoder().decode(data);
      else payload = String(data);
      this._outbox.push(payload);
    }

    close(code, reason) {
      if (this.readyState === CLOSED || this.readyState === CLOSING) return;
      const wasOpen = this.readyState === OPEN;
      const finalCode = typeof code === 'number' ? code : 1000;
      const finalReason = reason === undefined ? '' : String(reason);
      this.readyState = CLOSING;
      try {
        const pending = ipcRenderer.invoke('myssh:ws-close', this._id);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch {
        /* channel already gone */
      }
      this._finish(finalCode, finalReason, wasOpen);
    }

    _emitOpen() {
      this.readyState = OPEN;
      this.dispatchEvent(makeMessageEvent('open'));
      this._flushInbox();
    }

    _enqueueInbox(text) {
      if (this.readyState === CLOSED) return;
      this._inbox.push(text);
      this._flushInbox();
    }

    _flushInbox() {
      if (this._flushing || this.readyState !== OPEN) return;
      this._flushing = true;
      try {
        while (this._inbox.length && this.readyState === OPEN) {
          const text = this._inbox.shift();
          this.dispatchEvent(makeMessageEvent('message', { data: text }));
        }
      } finally {
        this._flushing = false;
      }
    }

    _finish(code, reason, wasClean) {
      if (this.readyState === CLOSED) return;
      this.readyState = CLOSED;
      sockets.delete(this._id);
      this._outbox.stop();
      this._inbox.length = 0;
      this.dispatchEvent(makeCloseEvent(typeof code === 'number' ? code : 1000, reason === undefined ? '' : String(reason), Boolean(wasClean)));
    }

    _fail(message) {
      try {
        console.error('[myssh] websocket bridge failed:', message);
      } catch {
        /* ignore */
      }
      this.readyState = CLOSING;
      this.dispatchEvent(makeErrorEvent());
      this._finish(1006, message || 'bridge unavailable', false);
    }

    /** Connect, then drain outbound frames in order. */
    async _pump() {
      // Let the constructing script finish (assign onopen/onmessage) before the
      // main process starts pushing frames; the browser WebSocket behaves the
      // same way because its open event is always asynchronous.
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 20);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
      try {
        const result = await ipcRenderer.invoke('myssh:ws-open', this.url, this._id);
        if (!result || result.ok !== true) {
          this._fail(result && result.error ? result.error : 'socket could not be opened');
          return;
        }
      } catch (err) {
        this._fail(err && err.message ? err.message : 'IPC unavailable');
        return;
      }

      this._emitOpen();

      while (this.readyState === OPEN) {
        const payload = await this._outbox.next();
        if (this.readyState !== OPEN) break;
        try {
          const result = await ipcRenderer.invoke('myssh:ws-send', this._id, payload);
          if (result && result.ok === false && result.error) {
            console.error('[myssh] websocket send rejected:', result.error);
          }
        } catch {
          /* the close handler owns the user-visible state */
        }
      }
    }
  }

  BridgedWebSocket.native = NativeWebSocket;

  window.WebSocket = BridgedWebSocket;

  ipcRenderer.on('myssh:ws-message', (_event, payload) => {
    if (!payload || typeof payload.id !== 'string') return;
    const socket = sockets.get(payload.id);
    if (!socket) return;
    socket._enqueueInbox(String(payload.data === undefined ? '' : payload.data));
  });

  ipcRenderer.on('myssh:ws-close', (_event, payload) => {
    if (!payload || typeof payload.id !== 'string') return;
    const socket = sockets.get(payload.id);
    if (!socket) return;
    socket._finish(payload.code, payload.reason, true);
  });

  window.__mysshBridge = { active: true, native: NativeWebSocket, BridgedWebSocket, sockets };

  /*
   * Window controls for the frameless window: the UI renders the sidebar
   * buttons and calls these. Kept on a separate global so the WebSocket shim
   * stays usable on its own.
   */
  window.__mysshWindow = {
    active: true,
    minimize: () => ipcRenderer.invoke('myssh:window-minimize'),
    toggleMaximize: () => ipcRenderer.invoke('myssh:window-toggle-maximize'),
    close: () => ipcRenderer.invoke('myssh:window-close'),
    state: () => ipcRenderer.invoke('myssh:window-state'),
    onChange: (handler) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('myssh:window-state', listener);
      return () => ipcRenderer.removeListener('myssh:window-state', listener);
    },
  };

  /*
   * rz 的文件选择走原生对话框：网页 file input 需要用户手势才能打开，
   * 而 ZMODEM 检测不是手势。返回的字节在渲染进程里重新包成 File 交给 zmodem.js。
   */
  window.__mysshShell = {
    active: true,
    open: (kind) => ipcRenderer.invoke('myssh:open-shell', kind),
  };

  window.__mysshFiles = {
    active: true,
    pick: () => ipcRenderer.invoke('myssh:pick-files'),
  };

  /*
   * 智能粘贴：主进程能拿到「资源管理器里复制的文件」，渲染进程拿到路径后
   * 走 SFTP 传到 /tmp。readChunk 用于大文件分块读取。
   */
  window.__mysshClip = {
    active: true,
    read: () => ipcRenderer.invoke('myssh:clipboard'),
    /* 写剪贴板：网页 API 在非聚焦文档下会抛错，这里走主进程兜底 */
    write: (text) => ipcRenderer.invoke('myssh:clipboard-write', text),
    readChunk: (filePath, offset, length) =>
      ipcRenderer.invoke('myssh:read-file-chunk', filePath, offset, length),
  };

  /*
   * 渲染层可读的运行标志。
   *
   * noCanvas：单进程模式下 canvas 渲染会崩（它需要独立 GPU 进程），
   *           所以那种情况下强制退回 DOM 渲染器。
   */
  try {
    const argv = process.argv || [];
    window.__mysshFlags = {
      noCanvas: argv.includes('myssh-no-canvas') || argv.includes('--myssh-no-canvas'),
    };
  } catch {
    window.__mysshFlags = { noCanvas: false };
  }

  // Drop the ambient Node.js `require` the page could otherwise reach; the UI
  // does not need it and leaving it exposed widens the attack surface.
  try {
    window.require = undefined;
  } catch {
    /* ignore */
  }
})();
