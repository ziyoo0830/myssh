import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { attachSshSession } from './ssh.js';
import { attachAgentSocket } from './agents.js';
import { probeHermes } from './hermes.js';
import { answerAgent, launchAgent, scanAgents, sendToAgent, stopAgent } from './agent-providers.js';
import {
  handlePaneSocket,
  listPanes,
  createPane,
  getPane,
  closePane,
  paneRead,
  paneInput,
  paneKeys,
  paneSetAgent,
  waitAgentState,
} from './pane-manager.js';
import {
  ensureDataDirs,
  loadSessions,
  saveSessions,
  loadKnownHosts,
  deleteKnownHost,
} from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

/** /api/agents/<name> 的动作表 */
const AGENT_ACTIONS = {
  stop: (target, payload) => stopAgent(target, payload.session),
  send: (target, payload) => sendToAgent(target, payload.session, payload.text, { steer: payload.steer }),
  answer: (target, payload) =>
    answerAgent(target, payload.session, { index: payload.index, current: payload.current }),
  launch: (target, payload) =>
    launchAgent(target, {
      agent: payload.agent,
      cwd: payload.cwd,
      permissionMode: payload.permissionMode,
      worktree: payload.worktree,
    }),
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Reject cross-origin browser requests so a random web page cannot drive the
 * local API (CSRF) while the app is running. Requests without an Origin header
 * (curl, hc, smoke tests) are still allowed.
 */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === (req.headers.host || '');
  } catch {
    return false;
  }
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Length': stat.size,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath)
      .on('error', () => res.destroy())
      .pipe(res);
  });
}

/**
 * Reusable API dispatcher. Exported so the Electron desktop build can serve the
 * exact same endpoints in-process (desktop-electron/protocol.js) without an
 * HTTP server; the HTTP path below calls it unchanged.
 */
export async function handleApi(req, res, pathname, url) {
      if (pathname === '/api/health') {
        // 健康检查允许跨源访问，便于外部探活脚本调用。
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return undefined;
        }
        return sendJson(res, 200, { ok: true, name: 'myssh', time: new Date().toISOString() });
      }
  if (pathname === '/api/sessions') {
    if (req.method === 'GET') return sendJson(res, 200, loadSessions());
    if (req.method === 'PUT' || req.method === 'POST') {
      try {
        const body = await readBody(req);
        const data = JSON.parse(body || '{}');
        const saved = saveSessions(data);
        return sendJson(res, 200, saved);
      } catch (err) {
        return sendJson(res, 400, { error: err.message || '保存会话失败' });
      }
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  }
  if (pathname === '/api/known-hosts') {
    if (req.method === 'GET') return sendJson(res, 200, loadKnownHosts());
    return sendJson(res, 405, { error: 'method not allowed' });
  }
  // Hermes 多 agent 工作区：按主机名探测远端的 agent / tmux 会话 / 进程
  if (pathname === '/api/hermes') {
    const host = url.searchParams.get('host') || '';
    const data = loadSessions();
    const target = (data.sessions || []).find((s) => s.host === host || s.id === host);
    if (!target) return sendJson(res, 404, { error: '找不到这个主机的会话' });
    try {
      const result = await probeHermes(target);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 502, { error: (err && err.message) || '探测失败' });
    }
  }
  /*
   * Agent 操作：停止 / 追加指令 / 确认框选择 / 启动。
   * 统一走 POST + JSON body，错误统一返回 { error }。
   */
  if (pathname.startsWith('/api/agents/') && AGENT_ACTIONS[pathname.slice('/api/agents/'.length)]) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let payload = {};
    try {
      payload = JSON.parse((await readBody(req)) || '{}');
    } catch {
      return sendJson(res, 400, { error: '请求格式不正确' });
    }
    const data = loadSessions();
    const target = (data.sessions || []).find((s) => s.host === payload.host || s.id === payload.host);
    if (!target) return sendJson(res, 404, { error: '找不到这个主机的会话' });
    try {
      const result = await AGENT_ACTIONS[pathname.slice('/api/agents/'.length)](target, payload);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 502, { error: (err && err.message) || '操作失败' });
    }
  }
  // Agent 状态扫描：Hermes + 其它终端 CLI agent（提供方见 server/agent-providers.js）
  if (pathname === '/api/agents/scan') {
    const host = url.searchParams.get('host') || '';
    const data = loadSessions();
    const target = (data.sessions || []).find((s) => s.host === host || s.id === host);
    if (!target) return sendJson(res, 404, { error: '找不到这个主机的会话' });
    try {
      const result = await scanAgents(target);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 502, { error: (err && err.message) || '探测失败' });
    }
  }
  if (pathname.startsWith('/api/known-hosts/')) {
    const id = decodeURIComponent(pathname.slice('/api/known-hosts/'.length));
    if (req.method === 'DELETE') {
      const removed = deleteKnownHost(id);
      return sendJson(res, removed ? 200 : 404, { ok: removed, id });
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  }

  if (pathname === '/api/panes') {
    if (req.method === 'GET') return sendJson(res, 200, { panes: listPanes() });
    if (req.method === 'POST') {
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const pane = createPane(body, { cols: body.cols, rows: body.rows });
        return sendJson(res, 200, { pane: pane.id, status: pane.status });
      } catch (err) {
        if (err && err.code === 'pane_limit') {
          return sendJson(res, 429, { error: err.message, code: err.code, maxPanes: err.maxPanes });
        }
        return sendJson(res, 400, { error: err.message || '创建窗格失败' });
      }
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  }

  const paneMatch = pathname.match(/^\/api\/panes\/([^/]+)(?:\/(read|input|keys|close))?$/);
  if (paneMatch) {
    const paneId = decodeURIComponent(paneMatch[1]);
    const action = paneMatch[2];
    const pane = getPane(paneId);
    if (!pane) return sendJson(res, 404, { error: '窗格不存在' });
    try {
      if (action === 'read' && req.method === 'GET') {
        const lines = Number(url.searchParams.get('lines') || 80);
        return sendJson(res, 200, { paneId, text: paneRead(paneId, lines) });
      }
      if (action === 'input' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        paneInput(paneId, body.data || '');
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'keys' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        paneKeys(paneId, body.keys || []);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'close' && req.method === 'POST') {
        closePane(paneId);
        return sendJson(res, 200, { ok: true });
      }
      if (!action && req.method === 'GET') {
        return sendJson(res, 200, { pane });
      }
      return sendJson(res, 405, { error: 'method not allowed' });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || '操作失败' });
    }
  }

  if (pathname === '/api/agents') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    const agents = listPanes()
      .filter((p) => p.agent)
      .map((p) => ({
        paneId: p.paneId,
        title: p.title,
        host: p.host,
        kind: p.agent.kind,
        label: p.agent.label,
        state: p.agent.state,
        source: p.agent.source,
        message: p.agent.message,
        since: p.agent.since,
        agent: p.agent,
      }));
    return sendJson(res, 200, { agents });
  }

  const agentReport = pathname.match(/^\/api\/agents\/([^/]+)\/report$/);
  if (agentReport) {
    const paneId = decodeURIComponent(agentReport[1]);
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    if (!getPane(paneId)) return sendJson(res, 404, { error: '窗格不存在' });
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      paneSetAgent(paneId, body);
      const pane = getPane(paneId);
      return sendJson(res, 200, { ok: true, agent: pane ? pane.agent : null });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || '上报失败' });
    }
  }

  const agentExplain = pathname.match(/^\/api\/agents\/([^/]+)\/explain$/);
  if (agentExplain) {
    const paneId = decodeURIComponent(agentExplain[1]);
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    const pane = getPane(paneId);
    if (!pane) return sendJson(res, 404, { error: '窗格不存在' });
    const agent = pane.agent;
    return sendJson(res, 200, {
      paneId,
      title: pane.title,
      agent,
      detection: agent
        ? {
            source: agent.source,
            ruleId: agent.evidence && agent.evidence.ruleId ? agent.evidence.ruleId : null,
            lines: (agent.evidence && agent.evidence.lines) || [],
          }
        : null,
    });
  }

  const agentMatch = pathname.match(/^\/api\/agents\/([^/]+)\/(status|prompt|keys|wait)$/);
  if (agentMatch) {
    const paneId = decodeURIComponent(agentMatch[1]);
    const action = agentMatch[2];
    const pane = getPane(paneId);
    if (!pane) return sendJson(res, 404, { error: '窗格不存在' });
    try {
      if (action === 'status' && req.method === 'GET') {
        return sendJson(res, 200, { paneId, agent: pane.agent });
      }
      if (action === 'prompt' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        paneInput(paneId, String(body.text || ''));
        if (body.enter !== false) {
          setTimeout(() => {
            try {
              paneInput(paneId, '\r');
            } catch {
              /* ignore */
            }
          }, 30);
        }
        if (body.wait) {
          const agent = await waitAgentState(paneId, ['idle', 'done', 'blocked'], body.timeout || 60000);
          return sendJson(res, 200, { ok: true, agent });
        }
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'keys' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        paneKeys(paneId, body.keys || []);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'wait' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const until = body.until ? (Array.isArray(body.until) ? body.until : [body.until]) : ['idle', 'done', 'blocked'];
        const agent = await waitAgentState(paneId, until, body.timeout || 60000);
        return sendJson(res, 200, { ok: true, agent });
      }
      return sendJson(res, 405, { error: 'method not allowed' });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || '操作失败' });
    }
  }

  return sendJson(res, 404, { error: 'unknown api endpoint' });
}

export function startServer(options = {}) {
  const port = Number(options.port || process.env.PORT || 52700);
  const host = options.host || process.env.HOST || '127.0.0.1';
  ensureDataDirs();

  const server = http.createServer((req, res) => {
    let pathname;
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      pathname = decodeURIComponent(url.pathname);
      if (pathname.startsWith('/api/')) {
            // /api/health is probed cross-origin by the desktop shell splash
            // page, so it must not be blocked by the same-origin guard.
            if (pathname !== '/api/health' && !sameOrigin(req)) {
              sendJson(res, 403, { error: 'forbidden origin' });
              return;
            }
        handleApi(req, res, pathname, url).catch((err) => {
          sendJson(res, 500, { error: err.message || '服务器内部错误' });
        });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'method not allowed' });
        return;
      }
      serveStatic(req, res, pathname);
    } catch {
      sendJson(res, 400, { error: 'bad request' });
    }
  });

  const wss = new WebSocketServer({ server, maxPayload: 128 * 1024 * 1024 });
  wss.on('connection', (ws, req) => {
    if (!sameOrigin(req)) {
      ws.close(1008, 'forbidden origin');
      return;
    }
    let pathname = '/ws';
    try {
      pathname = new URL(req.url || '/ws', 'http://localhost').pathname;
    } catch {
      /* ignore */
    }
    if (pathname === '/ws/agents') attachAgentSocket(ws);
    else if (pathname === '/ws/pane') handlePaneSocket(ws);
    else if (pathname === '/ws') attachSshSession(ws);
    else ws.close(1008, 'unknown path');
  });
  wss.on('error', (err) => console.error('[ws]', err.message));

  server.on('error', (err) => console.error('[http]', err.message));
  server.listen(port, host, () => {
    const addr = server.address();
    const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${addr.port}`;
    console.log(`[myssh] listening on ${url}`);
  });

  server.on('close', () => {
    try {
      wss.close();
    } catch {
      /* ignore */
    }
  });

  return server;
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  startServer();
}
