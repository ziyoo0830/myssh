'use strict';
/**
 * MySSH — in-process WebSocket replacement (main process).
 *
 * The React UI opens sockets to /ws/pane, /ws/agents and /ws. In the desktop
 * build there is no WebSocket port, so preload.js replaces `window.WebSocket`
 * for exactly those paths with a shim that forwards frames over IPC.
 *
 * This module owns the main-process half:
 *   - finds server/electron-bridge.js (the adapter over the existing handlers),
 *   - keeps one fake socket per renderer socket id,
 *   - pumps IPC messages in and pushes handler output back to the renderer.
 *
 * Non-bridged URLs are never routed here; the preload shim leaves those to the
 * native WebSocket implementation.
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FALLBACK_BRIDGED_PATHS = new Set(['/ws', '/ws/', '/ws/pane', '/ws/agents']);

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

/** `server/` is a sibling of the shell in the portable layout, a parent in dev. */
function locateBridge(appDir) {
  return firstExistingFile([
    path.join(appDir, 'server', 'electron-bridge.js'),
    path.join(appDir, '..', 'server', 'electron-bridge.js'),
  ]);
}

/**
 * True when the preload shim should intercept this URL.
 * Accepts ws:, wss: and the app: scheme used by the desktop shell.
 */
function isBridgedUrl(rawUrl, bridgedPaths = FALLBACK_BRIDGED_PATHS) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    return false;
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:' && url.protocol !== 'app:') return false;
  return bridgedPaths.has(url.pathname);
}

let bridgePromise = null;

/** Import server/electron-bridge.js exactly once. */
function loadBridge(appDir) {
  if (bridgePromise) return bridgePromise;
  const entry = locateBridge(appDir);
  bridgePromise = (async () => {
    if (!entry) throw new Error('server/electron-bridge.js not found next to the desktop shell');
    return import(pathToFileURL(entry).href);
  })().catch((err) => {
    bridgePromise = null;
    throw err;
  });
  return bridgePromise;
}

/**
 * Registry of live bridged sockets.
 *
 * `id` is allocated by the renderer shim, so a page reload can never collide
 * with a stale entry; `webContentsId` lets us tear everything down when a
 * window closes.
 */
class WsRegistry {
  constructor() {
    this.sockets = new Map(); // id -> { socket, webContentsId }
  }

  /**
   * Open a bridged socket for the renderer.
   *
   * @param {string} id               renderer-allocated socket id
   * @param {string} url              the URL the UI passed to new WebSocket()
   * @param {number} webContentsId    sender, used to push frames back
   * @param {object} options          { appDir, send(id, channel, payload) }
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  async open(id, url, webContentsId, options = {}) {
    const appDir = options.appDir || __dirname;
    const send = typeof options.send === 'function' ? options.send : () => {};

    if (this.sockets.has(id)) {
      return { ok: false, error: 'socket id already open' };
    }

    let bridge;
    try {
      bridge = await loadBridge(appDir);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }

    if (!bridge.isBridgedUrl(url)) {
      return { ok: false, error: `unsupported socket path: ${url}` };
    }

    let socket;
    try {
      socket = bridge.openBridgedSocket(url, {
        onSend: (text) => {
          try {
            send(webContentsId, 'myssh:ws-message', { id, data: text });
          } catch (err) {
            console.error('[myssh] ws message delivery failed:', err && err.message ? err.message : err);
          }
        },
        onClose: () => {
          this.sockets.delete(id);
          try {
            send(webContentsId, 'myssh:ws-close', { id, code: socket.closeCode, reason: socket.closeReason });
          } catch {
            /* renderer already gone */
          }
        },
      });
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }

    this.sockets.set(id, { socket, webContentsId });
    return { ok: true };
  }

  /** Renderer -> handler frame. */
  deliver(id, data) {
    const entry = this.sockets.get(id);
    if (!entry) return { ok: false, error: 'unknown socket id' };
    try {
      entry.socket.deliver(data);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
    return { ok: true };
  }

  /** Renderer asked to close the socket. */
  close(id) {
    const entry = this.sockets.get(id);
    if (!entry) return { ok: false, error: 'unknown socket id' };
    this.sockets.delete(id);
    try {
      entry.socket.close(1000, 'client closed');
    } catch {
      /* already gone */
    }
    return { ok: true };
  }

  /** Tear down every socket owned by a window (window closed / reloaded). */
  closeForWebContents(webContentsId) {
    for (const [id, entry] of [...this.sockets]) {
      if (entry.webContentsId !== webContentsId) continue;
      this.sockets.delete(id);
      try {
        entry.socket.terminate();
      } catch {
        /* already gone */
      }
    }
  }

  /** Tear down everything (app shutdown). */
  closeAll() {
    for (const [id, entry] of [...this.sockets]) {
      this.sockets.delete(id);
      try {
        entry.socket.terminate();
      } catch {
        /* already gone */
      }
    }
  }

  get size() {
    return this.sockets.size;
  }
}

module.exports = {
  FALLBACK_BRIDGED_PATHS,
  isBridgedUrl,
  locateBridge,
  loadBridge,
  WsRegistry,
};
