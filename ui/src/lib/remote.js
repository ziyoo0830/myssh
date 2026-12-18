/**
 * P2-4 远程服务器分离：前端可配置「远程 MySSH 服务器地址」。
 *
 * 桌面版走 app://（API 桥接进主进程），remoteBase() 返回空字符串，
 * 所有相对路径 /api/... 和 /ws/pane 就落到当前 location.host。
 * 填了远程地址（如 http://192.168.1.5:8080）后，所有请求改发到那台机器，
 * 实现 client / server 拆分。
 */

const KEY = 'myssh.remoteServer';

export function getRemoteServer() {
  try {
    return String(localStorage.getItem(KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setRemoteServer(value) {
  try {
    const v = String(value || '').trim();
    if (v) localStorage.setItem(KEY, v);
    else localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** API base：远程地址（去尾斜杠）或空串（表示当前主机）。 */
export function apiBase() {
  const remote = getRemoteServer();
  return remote ? remote.replace(/\/+$/, '') : '';
}

/** WebSocket 端点：远程时 wss://，本地时按页面协议。 */
export function wsBase() {
  const remote = getRemoteServer();
  if (remote) {
    const url = new URL(remote.replace(/\/+$/, ''));
    return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}`;
}

/** 拼一个 API 路径：`api('/api/agents/fleet')`。 */
export function api(pathname) {
  return `${apiBase()}${pathname}`;
}
