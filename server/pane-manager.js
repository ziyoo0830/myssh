import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import ssh2 from 'ssh2';
import { ensureDataDirs, LOG_DIR } from './store.js';
import { buildAuth, verifyHostKey } from './ssh-auth.js';
import { mapError } from './ssh.js';
import { createSftpOps } from './sftp-ops.js';
import { listPorts, forwardLocal, forwardRemote } from './port-forward.js';

const { Client } = ssh2;

/**
 * Per-pane replay buffer limit, measured in *stored* bytes (the base64 string
 * that is actually kept in memory, not the raw chunk length — base64 is ~4/3
 * larger than the payload, and V8 keeps one-byte strings for ASCII).
 */
export const MAX_BUFFER_BYTES = 1 * 1024 * 1024;
/** Total replay-buffer budget across every server-side pane. */
export const MAX_TOTAL_BUFFER_BYTES = 24 * 1024 * 1024;
/** Hard cap on concurrently open (not yet closed) server panes. */
export const MAX_PANES = 32;
/** 分块上传上下文：uploadId -> 写入流（避免整文件读进内存） */
const openUploads = new Map();
const panes = new Map();

function storedCost(chunk) {
  if (chunk && typeof chunk.cost === 'number') return chunk.cost;
  return chunk && chunk.b64 ? chunk.b64.length : 0;
}

/** Stored bytes currently held by one pane's replay buffer. */
export function bufferBytesOf(pane) {
  let total = 0;
  for (const chunk of pane.buffer) total += storedCost(chunk);
  return total;
}

/**
 * Drop the oldest chunks until the pane is back under `maxBytes`.
 * The newest chunk is always kept, even if it alone exceeds the limit: losing
 * the live output would be worse than briefly overshooting the budget.
 */
export function trimBuffer(pane, maxBytes = MAX_BUFFER_BYTES) {
  let dropped = 0;
  while (pane.bufferBytes > maxBytes && pane.buffer.length > 1) {
    const oldest = pane.buffer.shift();
    pane.bufferBytes -= storedCost(oldest);
    dropped += 1;
  }
  if (!Number.isFinite(pane.bufferBytes) || pane.bufferBytes < 0) pane.bufferBytes = 0;
  return dropped;
}

/**
 * Append one output chunk to a pane's replay buffer and trim it back under the
 * per-pane budget. Exported so the eviction behaviour can be unit-tested
 * without a real SSH connection.
 */
export function appendBufferChunk(pane, chunk) {
  const b64 = chunk.toString('base64');
  pane.seq = (pane.seq || 0) + 1;
  const entry = { seq: pane.seq, b64, size: chunk.length, cost: b64.length };
  pane.buffer.push(entry);
  pane.bufferBytes = (pane.bufferBytes || 0) + entry.cost;
  trimBuffer(pane, MAX_BUFFER_BYTES);
  return entry;
}

/** Stored bytes across every pane currently in the registry. */
export function totalBufferBytes() {
  let total = 0;
  for (const pane of panes.values()) total += Number(pane.bufferBytes) || 0;
  return total;
}

/**
 * Keep the whole registry under MAX_TOTAL_BUFFER_BYTES by evicting the oldest
 * chunk of the largest pane, repeatedly. Each pane always keeps its newest
 * chunk, so the guard can only reduce memory down to `panes.size` chunks.
 * Returns the number of evicted chunks.
 */
export function enforceTotalBufferLimit(maxTotal = MAX_TOTAL_BUFFER_BYTES) {
  let total = totalBufferBytes();
  let dropped = 0;
  let guard = 0;
  while (total > maxTotal && guard < 100000) {
    guard += 1;
    let largest = null;
    for (const pane of panes.values()) {
      if (pane.buffer.length <= 1) continue;
      if (!largest || pane.bufferBytes > largest.bufferBytes) largest = pane;
    }
    if (!largest) break;
    const oldest = largest.buffer.shift();
    const cost = storedCost(oldest);
    largest.bufferBytes = Math.max(0, largest.bufferBytes - cost);
    total -= cost;
    dropped += 1;
  }
  return dropped;
}

/** Number of panes that count against MAX_PANES (everything still in the map). */
export function activePaneCount() {
  return panes.size;
}

/**
 * Drop panes that are already closed and have no client attached. Their replay
 * buffer is released at the same time. Returns the number of pruned panes.
 */
export function pruneClosedPanes() {
  let pruned = 0;
  for (const pane of panes.values()) {
    if (pane.status !== 'closed' || pane.clients.size > 0) continue;
    pane.buffer = [];
    pane.bufferBytes = 0;
    panes.delete(pane.id);
    pruned += 1;
  }
  return pruned;
}

/**
 * Throw a typed error when the pane cap has been reached. Closed, unattached
 * panes are pruned first so long-running sessions do not leak registry slots.
 */
export function checkPaneCapacity(maxPanes = MAX_PANES) {
  if (panes.size < maxPanes) return;
  pruneClosedPanes();
  if (panes.size < maxPanes) return;
  const err = new Error(`服务端窗格数量已达上限（${maxPanes}），请先关闭不再使用的窗格`);
  err.code = 'pane_limit';
  err.maxPanes = maxPanes;
  throw err;
}

/** Test-only hook: direct access to the registry so limits can be exercised. */
export const __testing = {
  panes,
  reset() {
    panes.clear();
  },
};

const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][A-Z0-9]/g;

export function stripAnsi(text) {
  return String(text || '').replace(ANSI_RE, '');
}

function clamp(value, lo, hi, dflt) {
  const n = Number(value);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function paneInfo(pane) {
  return {
    paneId: pane.id,
    title: pane.title,
    host: pane.host,
    port: pane.port,
    username: pane.username,
    status: pane.status,
    agent: pane.agent,
    createdAt: pane.createdAt,
    lastActivity: pane.lastActivity,
    clients: pane.clients.size,
    error: pane.error || null,
    config: {
      host: pane.host,
      port: pane.port,
      username: pane.username,
      name: pane.title,
      term: pane.config.term || 'xterm-256color',
    },
  };
}

class Pane {
  constructor(config) {
    this.id = 'pane_' + crypto.randomBytes(4).toString('hex');
    this.config = config;
    this.title = config.name || `${config.username}@${config.host}`;
    this.host = String(config.host || '');
    this.port = Number(config.port) || 22;
    this.username = String(config.username || '');
    this.status = 'connecting';
    this.error = null;
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
    this.clients = new Set();
    this.buffer = [];
    this.bufferBytes = 0;
    this.seq = 0;
    this.agent = null;
    this.client = null;
    this.shell = null;
    this.sftp = null;
    this.logStream = null;
    this.logPath = null;
    this.hostKeyError = null;
    this.oscTail = '';
  }

  send(obj) {
    for (const ws of this.clients) {
      try {
        if (ws.readyState === 1) ws.send(JSON.stringify(obj));
      } catch {
        /* ignore */
      }
    }
  }

  broadcastData(chunk) {
    this.scanOsc(chunk);
    const entry = appendBufferChunk(this, chunk);
    enforceTotalBufferLimit();
    this.lastActivity = Date.now();
    this.send({ type: 'data', b64: entry.b64, seq: entry.seq });
    this.writeLog(chunk);
  }

  scanOsc(chunk) {
    const text = this.oscTail + chunk.toString('utf8');
    const re = /\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
    let match;
    let consumed = 0;
    while ((match = re.exec(text))) {
      const info = {};
      for (const part of match[1].split(':')) {
        const idx = part.indexOf('=');
        if (idx > 0) info[part.slice(0, idx)] = part.slice(idx + 1);
      }
      this.setAgent({ state: info.state || 'working', app: info.app || 'agent', source: 'osc' });
      consumed = re.lastIndex;
    }
    // Keep only the unparsed tail: a complete OSC 7501 must not be matched
    // again (and re-broadcast) on every following chunk.
    const rest = text.slice(consumed);
    this.oscTail = rest.length > 512 ? rest.slice(-512) : rest;
  }

  attach(ws) {
    this.clients.add(ws);
    ws.send(
      JSON.stringify({
        type: 'pane',
        ...paneInfo(this),
        replay: true,
      })
    );
    for (const chunk of this.buffer) {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'data', b64: chunk.b64, seq: chunk.seq, replay: true }));
    }
    if (this.agent) {
      ws.send(JSON.stringify({ type: 'agent', ...this.agent }));
    }
  }

  detach(ws) {
    this.clients.delete(ws);
  }

  write(data) {
    if (!this.shell) return;
    try {
      this.shell.write(data);
    } catch (err) {
      this.send({ type: 'error', message: mapError(err) });
    }
  }

  resize(cols, rows) {
    if (!this.shell) return;
    try {
      this.shell.setWindow(rows, cols, 0, 0);
    } catch {
      /* ignore */
    }
  }

  writeLog(chunk) {
    if (!this.logStream) return;
    try {
      this.logStream.write(chunk);
    } catch {
      /* ignore */
    }
  }

  async setLogging(enabled) {
    if (!enabled) {
      if (this.logStream) {
        try {
          this.logStream.end();
        } catch {
          /* ignore */
        }
      }
      this.logStream = null;
      this.logPath = null;
      this.send({ type: 'log', enabled: false });
      return;
    }
    if (this.logStream) {
      this.send({ type: 'log', enabled: true, path: this.logPath });
      return;
    }
    ensureDataDirs();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeHost = (this.host || 'session').replace(/[^a-zA-Z0-9._-]/g, '_');
    this.logPath = path.join(LOG_DIR, `${safeHost}_${this.port}_${stamp}.log`);
    this.logStream = fs.createWriteStream(this.logPath, { flags: 'a' });
    this.send({ type: 'log', enabled: true, path: this.logPath });
  }

  setAgent(agent) {
    const state = agent.state || 'unknown';
    const kind = agent.kind || agent.app || '';
    if (state === 'unknown' || !kind) {
      const had = Boolean(this.agent);
      this.agent = null;
      if (had) this.send({ type: 'agent', state: 'unknown', kind: '', source: agent.source || 'client' });
      return;
    }
    const prev = this.agent;
    this.agent = {
      kind,
      label: agent.label || kind,
      state,
      source: agent.source || 'client',
      message: agent.message || agent.msg || '',
      evidence: agent.evidence || null,
      at: Date.now(),
      since: prev && prev.state === state ? prev.since : Date.now(),
    };
    this.send({ type: 'agent', ...this.agent });
  }

  close(reason = '窗格已关闭') {
    if (this.shell) {
      try {
        this.shell.end();
      } catch {
        /* ignore */
      }
    }
    if (this.client) {
      try {
        this.client.end();
      } catch {
        /* ignore */
      }
    }
    if (this.logStream) {
      try {
        this.logStream.end();
      } catch {
        /* ignore */
      }
    }
    this.status = 'closed';
    this.send({ type: 'closed', reason });
    for (const ws of this.clients) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    panes.delete(this.id);
  }
}

export function createPane(config, opts = {}) {
  checkPaneCapacity();
  const pane = new Pane(config);
  panes.set(pane.id, pane);

  let auth;
  try {
    auth = buildAuth(config.auth || {});
  } catch (err) {
    pane.status = 'error';
    pane.error = err.message;
    pane.send({ type: 'status', state: 'error', message: err.message });
    return pane;
  }

  const c = new Client();
  pane.client = c;
  pane.send({ type: 'status', state: 'connecting' });

  c.on('ready', () => {
    pane.status = 'connected';
    pane.send({ type: 'status', state: 'connected' });
    const cols = clamp(opts.cols || config.cols, 20, 500, 100);
    const rows = clamp(opts.rows || config.rows, 5, 300, 30);
    c.shell({ term: config.term || 'xterm-256color', cols, rows }, (err, stream) => {
      if (err) {
        pane.status = 'error';
        pane.error = mapError(err);
        pane.send({ type: 'error', message: '无法打开 shell：' + pane.error });
        return;
      }
      pane.shell = stream;
      stream.on('data', (chunk) => pane.broadcastData(chunk));
      if (stream.stderr) stream.stderr.on('data', (chunk) => pane.broadcastData(chunk));
      stream.on('close', () => {
        if (pane.status !== 'closed') {
          pane.status = 'closed';
          const canRestart = Boolean(config.startCommand);
          pane.send({
            type: 'closed',
            reason: '远程会话已结束',
            ...(canRestart ? { canRestart: true } : {}),
          });
        }
      });
      if (config.logging && config.logging.enabled) pane.setLogging(true).catch(() => {});
    });
  });

  c.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
    finish(prompts.map(() => String((config.auth && config.auth.password) || '')));
  });
  c.on('error', (err) => {
    pane.status = 'error';
    pane.error = pane.hostKeyError || mapError(err);
    pane.send({ type: 'error', message: pane.error });
    pane.send({ type: 'status', state: 'error', message: pane.error });
  });
  c.on('close', () => {
    if (pane.status !== 'closed' && pane.status !== 'error') {
      pane.status = 'closed';
      const canRestart = Boolean(config.startCommand);
      pane.send({
        type: 'closed',
        reason: '连接已断开',
        ...(canRestart ? { canRestart: true } : {}),
      });
    }
  });

  try {
    c.connect({
      host: pane.host,
      port: pane.port,
      username: pane.username,
      readyTimeout: 25000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 4,
      tryKeyboard: auth.method === 'keyboard-interactive' || auth.method === 'auto',
      hostVerifier: (key) => {
        const result = verifyHostKey({
          host: pane.host,
          port: pane.port,
          key,
          acceptNewHostKey: Boolean(config.acceptNewHostKey),
          onEvent: (event) => pane.send({ type: 'hostkey', ...event }),
        });
        if (!result.ok) pane.hostKeyError = result.error;
        return result.ok;
      },
      ...auth.opts,
    });
  } catch (err) {
    pane.status = 'error';
    pane.error = mapError(err);
    pane.send({ type: 'error', message: pane.error });
  }
  return pane;
}

export function getPane(paneId) {
  return panes.get(paneId) || null;
}

export function listPanes() {
  return [...panes.values()].map(paneInfo);
}

export function closePane(paneId) {
  const pane = panes.get(paneId);
  if (!pane) return false;
  pane.close('窗格已关闭');
  return true;
}

export function paneRead(paneId, lines = 80) {
  const pane = panes.get(paneId);
  if (!pane) throw new Error('窗格不存在');
  // Decode once so multi-byte characters split across chunks stay intact.
  const text = Buffer.concat(pane.buffer.map((chunk) => Buffer.from(chunk.b64, 'base64'))).toString('utf8');
  const plain = stripAnsi(text);
  const rows = plain.split(/\r?\n/);
  return rows.slice(-clamp(lines, 1, 2000, 80)).join('\n');
}

export function paneInput(paneId, data) {
  const pane = panes.get(paneId);
  if (!pane) throw new Error('窗格不存在');
  pane.write(String(data || ''));
}

const KEYS = {
  esc: '\x1b',
  escape: '\x1b',
  enter: '\r',
  return: '\r',
  tab: '\t',
  space: ' ',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  home: '\x1b[H',
  end: '\x1b[F',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
  backspace: '\x7f',
  delete: '\x1b[3~',
  'ctrl+c': '\x03',
  'ctrl+d': '\x04',
  'ctrl+l': '\x0c',
  'ctrl+z': '\x1a',
};

export function paneKeys(paneId, keys) {
  const list = Array.isArray(keys) ? keys : [keys];
  const data = list
    .map((key) => {
      const lower = String(key || '').toLowerCase();
      if (KEYS[lower]) return KEYS[lower];
      if (/^ctrl\+[a-z]$/.test(lower)) return String.fromCharCode(lower.charCodeAt(5) - 96);
      return String(key || '');
    })
    .join('');
  paneInput(paneId, data);
}

export function paneSetAgent(paneId, agent) {
  const pane = panes.get(paneId);
  if (!pane) return;
  pane.setAgent({
    kind: agent.kind || agent.app || 'agent',
    label: agent.label || '',
    state: agent.state || 'unknown',
    source: agent.source || 'client',
    message: agent.message || agent.msg || '',
    evidence: agent.evidence || null,
  });
}

export async function waitAgentState(paneId, until = ['idle', 'done', 'blocked'], timeoutMs = 60000) {
  const pane = panes.get(paneId);
  if (!pane) throw new Error('窗格不存在');
  const wanted = new Set(until);
  const deadline = Date.now() + clamp(timeoutMs, 1000, 300000, 60000);
  while (Date.now() < deadline) {
    if (pane.agent && wanted.has(pane.agent.state)) return pane.agent;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('等待代理状态超时');
}

/* ------------------------------ SFTP ------------------------------ */

async function getSftp(pane) {
  if (pane.sftp) return pane.sftp;
  if (!pane.client) throw new Error('尚未建立 SSH 连接');
  return new Promise((resolve, reject) => {
    pane.client.sftp((err, sftp) => {
      if (err) return reject(err);
      pane.sftp = sftp;
      resolve(sftp);
    });
  });
}

/** 持久窗格的 SFTP 操作表（与普通会话共用实现，只是不带 uid/gid、不支持 chmod） */
const SFTP_OPS = createSftpOps();

async function handleSftp(pane, msg) {
  const op = String(msg.op || '');
  const base = { type: 'sftp', op, id: msg.id };
  const reply = (payload) => pane.send({ ...base, ok: true, ...payload });
  try {
    const handler = SFTP_OPS[op];
    if (!handler) throw new Error(`不支持的 SFTP 操作：${op}`);
    const sftp = await getSftp(pane);
    await handler({ sftp, pane, msg, base, reply, openUploads });
  } catch (err) {
    pane.send({ ...base, ok: false, error: mapError(err) });
  }
}

/** 持久窗格的端口转发（与普通会话共用 port-forward.js 实现）。 */
async function handlePortForward(pane, msg) {
  if (!pane.client) {
    pane.send({ type: 'port-forward', op: msg.op, id: msg.id, ok: false, error: '尚未建立 SSH 连接' });
    return;
  }
  const op = String(msg.op || '');
  const base = { type: 'port-forward', op, id: msg.id };
  try {
    if (op === 'list') {
      const ports = await listPorts(pane.client, msg);
      pane.send({ ...base, ok: true, ports });
      return;
    }
    if (op === 'forward-local') {
      const { stream, localPort } = await forwardLocal(pane.client, msg);
      pane.send({
        ...base, ok: true,
        localPort: localPort || 0,
        remoteHost: msg.remoteHost || '127.0.0.1', remotePort: Number(msg.remotePort) || 80,
      });
      stream.on('close', () => pane.send({ ...base, op: 'closed', localPort: localPort || 0 }));
      return;
    }
    if (op === 'forward-remote') {
      const { remotePort, unlisten } = await forwardRemote(pane.client, msg);
      pane.send({
        ...base, ok: true,
        remotePort,
        localHost: msg.localHost || '127.0.0.1', localPort: Number(msg.localPort) || 22,
      });
      void unlisten;
      return;
    }
    throw new Error(`不支持的端口转发操作：${op}`);
  } catch (err) {
    pane.send({ ...base, ok: false, error: mapError(err) });
  }
}

export function handlePaneSocket(ws) {
  let pane = null;

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'create': {
        const config = msg.config || {};
        try {
          pane = createPane(config, { cols: msg.cols, rows: msg.rows });
        } catch (err) {
          ws.send(
            JSON.stringify({
              type: 'error',
              message: err.message || '创建窗格失败',
              code: err.code || 'pane_create_failed',
            })
          );
          return;
        }
        pane.attach(ws);
        break;
      }
      case 'attach': {
        const target = getPane(msg.paneId);
        if (!target) {
          ws.send(JSON.stringify({ type: 'error', message: '窗格不存在或已结束', code: 'pane_not_found' }));
          return;
        }
        pane = target;
        pane.attach(ws);
        break;
      }
      case 'input':
        if (pane) pane.write(String(msg.data || ''));
        break;
      case 'input-b64':
        if (pane) pane.write(Buffer.from(String(msg.b64 || ''), 'base64'));
        break;
      case 'resize':
        if (pane) pane.resize(clamp(msg.cols, 20, 500, 80), clamp(msg.rows, 2, 300, 24));
        break;
      case 'close':
        if (pane) pane.close('窗格已关闭');
        pane = null;
        break;
      case 'log':
        if (pane) await pane.setLogging(Boolean(msg.enabled));
        break;
      case 'sftp':
        if (pane) await handleSftp(pane, msg);
        break;
      case 'port-forward':
        if (pane) await handlePortForward(pane, msg);
        break;
      case 'agent-status':
        if (pane) paneSetAgent(pane.id, msg);
        break;
      case 'ping':
        ws.send(JSON.stringify({ type: 'pong' }));
        break;
      default:
        break;
    }
  });

  ws.on('close', () => {
    if (pane) pane.detach(ws);
  });
  ws.on('error', () => {
    if (pane) pane.detach(ws);
  });
}

/* ------------------------------------------------------------------ */
/* P2-2 会话休眠：空闲窗格自动释放 SSH 连接，保留 buffer 便于唤醒         */
/* ------------------------------------------------------------------ */

const SLEEP_IDLE_MS = 30 * 60 * 1000; // 默认 30 分钟无输入且无 agent 活动

/** 只断开连接，不删窗格：buffer / agent / 配置都留着，下次写输入时唤醒。 */
export function sleepPane(paneId, reason = '空闲休眠') {
  const pane = panes.get(paneId);
  if (!pane || pane.status === 'sleeping' || pane.status === 'closed') return false;
  if (pane.shell) {
    try {
      pane.shell.end();
    } catch {
      /* ignore */
    }
  }
  if (pane.client) {
    try {
      pane.client.end();
    } catch {
      /* ignore */
    }
  }
  if (pane.logStream) {
    try {
      pane.logStream.end();
    } catch {
      /* ignore */
    }
  }
  pane.shell = null;
  pane.client = null;
  pane.logStream = null;
  pane.status = 'sleeping';
  pane.sleepingAt = Date.now();
  pane.send({ type: 'status', state: 'sleeping', message: reason });
  return true;
}

/** 每 5 分钟扫一次，把「无客户端 + 超时 + 无 agent 活动」的窗格休眠。 */
function startIdleScanner() {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const pane of panes.values()) {
      if (pane.status !== 'connected') continue;
      if (pane.clients.size > 0) continue;
      // 有 agent 正在干活（working / blocked）就不休眠
      if (pane.agent && (pane.agent.state === 'working' || pane.agent.state === 'blocked')) continue;
      if (now - (pane.lastActivity || pane.createdAt) < SLEEP_IDLE_MS) continue;
      sleepPane(pane.id);
    }
  }, 5 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
}

startIdleScanner();
