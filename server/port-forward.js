/**
 * 端口转发（P1-1）。
 *
 * 通过 SSH 连接在远程和本地之间建立端口转发，供普通会话（ssh.js）和
 * 持久窗格（pane-manager.js）共用：
 *
 *   - listPorts：远程端口扫描（连接 127.0.0.1 探测监听状态）
 *   - forwardLocal：本地端口 -> 远程目标（ssh2 forwardOut）
 *   - forwardRemote：远程端口 -> 本地目标（ssh2 forwardIn）
 *
 * 每个转发的生命周期绑定在 `client` 上，连接断开即失效。
 */

/** 单次探测一个远程端口是否在监听（用 forwardOut 连 127.0.0.1 试探）。 */
function probePort(client, port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ port, open: false, reason: 'timeout' });
    }, timeoutMs);
    client.forwardOut('127.0.0.1', 0, '127.0.0.1', port, (err) => {
      clearTimeout(timer);
      if (err) resolve({ port, open: false, reason: String(err.code || err.message || 'closed') });
      else resolve({ port, open: true });
    });
  });
}

/**
 * 扫描远程主机上常见端口（HTTP/HTTPS/DB/Redis 等）的监听状态。
 * @param {import('ssh2').Client} client
 * @param {{ports?: number[], concurrent?: number}} opts
 */
export async function listPorts(client, opts = {}) {
  const defaultPorts = [21, 22, 23, 25, 53, 80, 110, 143, 443, 3306, 5432, 6379, 8080, 8443, 8888, 9000, 9200, 27017];
  const ports = Array.isArray(opts.ports) && opts.ports.length ? opts.ports.map(Number) : defaultPorts;
  const concurrent = Math.max(1, Math.min(8, Number(opts.concurrent) || 4));
  const results = [];
  for (let i = 0; i < ports.length; i += concurrent) {
    const batch = ports.slice(i, i + concurrent);
    const settled = await Promise.all(batch.map((p) => probePort(client, p)));
    results.push(...settled);
  }
  return results;
}

/** 本地端口 -> 远程目标。返回 { localPort } 或抛错。 */
export function forwardLocal(client, { localPort, remoteHost, remotePort }) {
  return new Promise((resolve, reject) => {
    const lport = Math.min(65535, Math.max(0, Number(localPort) || 0));
    client.forwardOut('127.0.0.1', lport || 0, remoteHost || '127.0.0.1', Number(remotePort) || 80, (err, stream) => {
      if (err) return reject(err);
      resolve({ stream, localPort: lport });
    });
  });
}

/** 远程端口 -> 本地目标。返回 { remotePort, unlisten }。 */
export function forwardRemote(client, { remotePort, localHost, localPort }) {
  return new Promise((resolve, reject) => {
    client.forwardIn('127.0.0.1', Number(remotePort) || 8080, (err, boundPort) => {
      if (err) return reject(err);
      const unlisten = () => {
        try {
          client.unforwardIn('127.0.0.1', boundPort, () => {});
        } catch {
          /* ignore */
        }
      };
      client.on('tcp connection', (info, accept, rejectConn) => {
        if (info.destPort !== boundPort) return;
        const out = client.forwardOut('127.0.0.1', 0, localHost || '127.0.0.1', Number(localPort) || 22, (err2, stream) => {
          if (err2) {
            rejectConn && rejectConn();
            return;
          }
          const incoming = accept();
          if (!incoming) return;
          incoming.pipe(stream).pipe(incoming);
        });
        void out;
      });
      resolve({ remotePort: boundPort, unlisten });
    });
  });
}

/** 端口描述表：常见端口 -> 服务名。 */
export const PORT_LABELS = {
  21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 80: 'HTTP',
  110: 'POP3', 143: 'IMAP', 443: 'HTTPS', 3306: 'MySQL', 5432: 'PostgreSQL',
  6379: 'Redis', 8080: 'HTTP-Alt', 8443: 'HTTPS-Alt', 8888: 'HTTP-Alt2',
  9000: 'PHP-FPM', 9200: 'Elasticsearch', 27017: 'MongoDB',
};
