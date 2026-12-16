'use strict';
/**
 * MySSH — `app://` protocol.
 *
 * The renderer loads `app://myssh/` instead of `http://127.0.0.1:52700/`, so
 * the desktop build needs no local HTTP server at all:
 *
 *   app://myssh/...          -> static files from public/
 *   app://myssh/api/...      -> the exact same API logic as server/index.js
 *                               (imported, not re-implemented)
 *
 * The static handler keeps the MIME table and the path-traversal guard of
 * server/index.js byte-for-byte identical in behaviour.
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SCHEME = 'app';
const HOST = 'myssh';
const ORIGIN = `${SCHEME}://${HOST}`;

// Keep in sync with MIME_TYPES in server/index.js.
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

/* ------------------------------------------------------------------ */
/* locations                                                           */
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

function firstExistingDir(candidates) {
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** `public/` lives next to the shell in the portable layout, one level up in dev. */
function locatePublicDir(appDir) {
  const found = firstExistingDir([
    path.join(appDir, 'public'),
    path.join(appDir, '..', 'public'),
  ]);
  if (!found) throw new Error('public/ not found next to the desktop shell');
  return found;
}

/** server/index.js is a sibling of the shell in the portable layout. */
function locateServerEntry(appDir) {
  return firstExistingFile([
    path.join(appDir, 'server', 'index.js'),
    path.join(appDir, '..', 'server', 'index.js'),
  ]);
}

/* ------------------------------------------------------------------ */
/* Node req/res adapters for the shared API implementation             */
/* ------------------------------------------------------------------ */

class FakeRequest {
  constructor({ method = 'GET', url = '/', headers = {}, body = Buffer.alloc(0) } = {}) {
    this.method = method;
    this.url = url;
    this.headers = { ...headers };
    this.body = Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''), 'utf8');
    this.destroyed = false;
    this._listeners = { data: [], end: [], error: [] };
  }

  on(event, handler) {
    if (this._listeners[event]) this._listeners[event].push(handler);
    return this;
  }

  once(event, handler) {
    return this.on(event, handler);
  }

  /** Replay the captured body to whoever called readBody(req). */
  start() {
    setImmediate(() => {
      if (this.body.length) {
        for (const handler of this._listeners.data) handler(this.body);
      }
      for (const handler of this._listeners.end) handler();
    });
  }

  destroy() {
    this.destroyed = true;
  }
}

class FakeResponse {
  constructor() {
    this.statusCode = 200;
    this.statusMessage = '';
    this.headersSent = false;
    this.finished = false;
    this.headers = {};
    this.chunks = [];
    this.writableEnded = false;
    this._resolve = null;
    this.done = new Promise((resolve) => {
      this._resolve = resolve;
    });
  }

  setHeader(name, value) {
    this.headers[String(name).toLowerCase()] = value;
    return this;
  }

  getHeader(name) {
    return this.headers[String(name).toLowerCase()];
  }

  removeHeader(name) {
    delete this.headers[String(name).toLowerCase()];
  }

  writeHead(status, headers) {
    this.statusCode = status;
    this.headersSent = true;
    if (headers && typeof headers === 'object') {
      for (const [key, value] of Object.entries(headers)) {
        this.setHeader(key, value);
      }
    }
    return this;
  }

  write(chunk) {
    if (chunk) this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return true;
  }

  end(chunk) {
    if (chunk) this.write(chunk);
    this.finished = true;
    this.writableEnded = true;
    this._resolve({ status: this.statusCode, headers: this.headers, body: Buffer.concat(this.chunks) });
    return this;
  }

  destroy(err) {
    if (!this.finished) {
      this.statusCode = 500;
      this.finished = true;
      this.writableEnded = true;
      this._resolve({
        status: 500,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        body: Buffer.from(err && err.message ? err.message : 'response destroyed', 'utf8'),
      });
    }
    return this;
  }
}

/* ------------------------------------------------------------------ */
/* protocol registration                                               */
/* ------------------------------------------------------------------ */

/**
 * Must run BEFORE app.whenReady(): declares `app://` as a standard, secure
 * scheme so fetch(), modules, and relative URLs behave like an origin.
 */
function registerAppScheme(protocol) {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        bypassCSP: false,
      },
    },
  ]);
}

/* ------------------------------------------------------------------ */
/* request handling                                                    */
/* ------------------------------------------------------------------ */

async function readRequestBody(request) {
  try {
    const buffer = await request.arrayBuffer();
    return Buffer.from(buffer);
  } catch {
    return Buffer.alloc(0);
  }
}

/**
 * Calls the shared `handleApi(req, res, pathname, url)` from server/index.js
 * through Node-shaped adapters and turns the result into a fetch Response.
 */
async function handleApiRequest(handleApi, request, pathname, url, headers, body) {
  const req = new FakeRequest({ method: request.method, url: url.pathname + url.search, headers, body });
  const res = new FakeResponse();

  req.start();
  try {
    await handleApi(req, res, pathname, url);
  } catch (err) {
    return errorResponse(500, err && err.message ? err.message : 'internal error');
  }

  // Some API branches (e.g. OPTIONS on /api/health) return without ending the
  // response; treat that as an empty reply instead of hanging.
  if (!res.finished && !res.writableEnded) {
    if (!res.headersSent && res.chunks.length === 0) {
      res.writeHead(204);
    }
    res.end();
  }

  const settled = await res.done;
  return responseFrom(settled, request.method);
}

function responseFrom({ status, headers, body }, method) {
  const outHeaders = new Headers();
  let hasLength = false;
  for (const [key, value] of Object.entries(headers || {})) {
    if (value === undefined || value === null) continue;
    if (key === 'content-length') hasLength = true;
    outHeaders.set(key, String(value));
  }
  if (!hasLength && status !== 204 && status !== 304) {
    outHeaders.set('content-length', String(body ? body.length : 0));
  }
  if (method === 'HEAD' || status === 204 || status === 304) {
    return new Response(null, { status, headers: outHeaders });
  }
  return new Response(body && body.length ? body : new Uint8Array(0), { status, headers: outHeaders });
}

function errorResponse(status, message) {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function notFound() {
  return new Response(JSON.stringify({ error: 'not found' }), {
    status: 404,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function forbidden() {
  return new Response(JSON.stringify({ error: 'forbidden' }), {
    status: 403,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Mirrors serveStatic() in server/index.js, including the traversal guard. */
async function serveStatic(publicDir, request, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(publicDir, relative);
  const guard = path.resolve(publicDir) + path.sep;
  if (!filePath.startsWith(guard) && filePath !== path.resolve(publicDir)) {
    return forbidden();
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    return notFound();
  }
  if (!stat.isFile()) return notFound();

  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'content-type': MIME_TYPES[ext] || 'application/octet-stream',
    'cache-control': 'no-cache',
    'content-length': String(stat.size),
  };
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });

  try {
    const data = await fsp.readFile(filePath);
    return new Response(data, { status: 200, headers });
  } catch {
    return notFound();
  }
}

let installedHandler = null;

/** The handler passed to protocol.handle('app', ...), for diagnostics. */
function currentHandler() {
  return installedHandler;
}

/**
 * Install the `app://` handler. Resolves the API implementation lazily so the
 * ESM server modules are imported once, after the main process is ready.
 */
async function installAppProtocol(protocol, options = {}) {
  const appDir = options.appDir || __dirname;
  const publicDir = locatePublicDir(appDir);
  const serverEntry = locateServerEntry(appDir);

  let handleApi = null;
  let loadError = null;
  if (serverEntry) {
    try {
      const mod = await import(pathToFileURL(serverEntry).href);
      if (typeof mod.handleApi !== 'function') {
        loadError = new Error(`handleApi is not exported by ${serverEntry}`);
      } else {
        handleApi = mod.handleApi;
      }
    } catch (err) {
      loadError = err;
    }
  } else {
    loadError = new Error('server/index.js not found');
  }
  if (loadError) {
    console.error('[myssh] API backend unavailable:', loadError.message);
  }

  const handler = async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== HOST) return errorResponse(404, 'unknown host');

      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return errorResponse(400, 'bad request');
      }

      if (pathname.startsWith('/api/')) {
        if (!handleApi) {
          return errorResponse(503, 'API backend unavailable: ' + (loadError ? loadError.message : 'unknown'));
        }
        const headers = {};
        request.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
        const body = request.method === 'GET' || request.method === 'HEAD' ? Buffer.alloc(0) : await readRequestBody(request);
        return await handleApiRequest(handleApi, request, pathname, url, headers, body);
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return errorResponse(405, 'method not allowed');
      }
      return await serveStatic(publicDir, request, pathname);
    } catch (err) {
      return errorResponse(500, err && err.message ? err.message : 'protocol error');
    }
  };

  installedHandler = handler;
  protocol.handle(SCHEME, handler);

  return { publicDir, serverEntry };
}

module.exports = {
  SCHEME,
  HOST,
  ORIGIN,
  MIME_TYPES,
  registerAppScheme,
  installAppProtocol,
  currentHandler,
  // exported for tests / debugging
  FakeRequest,
  FakeResponse,
  locatePublicDir,
  locateServerEntry,
  serveStatic,
};
