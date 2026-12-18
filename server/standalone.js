/**
 * MySSH — 独立 HTTP/WS 服务器（P2-4 远程服务器分离）。
 *
 * 桌面版把 API 和 socket 都桥接进 Electron 主进程（见 electron-bridge.js）。
 * 这个入口让同一套 server/ 代码独立跑在一个 HTTP 端口上，前端可配置
 * 「远程服务器地址」连过来，实现 client / server 拆分。
 *
 * 用法：
 *   node server/standalone.js            # 默认 127.0.0.1:8080
 *   node server/standalone.js --port 9000
 *   node server/standalone.js --host 0.0.0.0
 *
 * 依赖：ws（已在 package.json）。不监听任何 SSH 之外的端口。
 */
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebSocketServer } from 'ws';

import { handleApi } from './api.js';
import { handlePaneSocket } from './pane-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function argOf(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const host = argOf('--host', '127.0.0.1');
const port = Number(argOf('--port', '8080')) || 8080;

/** 静态文件：把 public/app 目录里的产物喂给浏览器（远程 UI 场景）。 */
function serveStatic(req, res, pathname) {
  const root = path.resolve(__dirname, '..', 'public', 'app');
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  // 桌面版 index.html 由 Electron 的 protocol.js 现拼，构建产物里没有，
  // 这里补一份最小的引导页，让浏览器直接访问就能跑起同一份 UI。
  if (rel === '/index.html') {
    const html = [
      '<!doctype html>',
      '<html lang="zh-CN">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>MySSH</title>',
      '<link rel="stylesheet" href="/app.css">',
      '</head>',
      '<body>',
      '<div id="root"></div>',
      '<script type="module" src="/app.js"></script>',
      '</body>',
      '</html>',
    ].join('\n');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(html);
    return;
  }
  import('node:fs').then((fs) => {
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const ext = path.extname(file);
      const type =
        ext === '.js'
          ? 'text/javascript'
          : ext === '.css'
            ? 'text/css'
            : ext === '.html'
              ? 'text/html'
              : ext === '.json'
                ? 'application/json'
                : 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': `${type}; charset=utf-8`,
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `${host}:${port}`}`);
  const pathname = url.pathname;
  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname, url).catch((err) => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'internal error' }));
    });
    return;
  }
  serveStatic(req, res, pathname);
});

const wss = new WebSocketServer({ server, path: '/ws/pane' });
wss.on('connection', (ws) => {
  handlePaneSocket(ws);
});

server.listen(port, host, () => {
  console.log(`[myssh-standalone] listening on http://${host}:${port}`);
  console.log(`[myssh-standalone] UI: http://${host}:${port}/`);
});
