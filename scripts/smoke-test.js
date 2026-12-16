import http from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { startDemoServer } from './demo-server.js';

const APP_PORT = 52799;
const DEMO_PORT = 22299;
const HOST = '127.0.0.1';

function httpGet(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: HOST, port, path: pathname }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
      );
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('http timeout')));
  });
}

function httpPut(port, pathname, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        host: HOST,
        port,
        path: pathname,
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

function httpPost(port, pathname, payload = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        host: HOST,
        port,
        path: pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

function httpDelete(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port, path: pathname, method: 'DELETE' }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

function openWs(port, pathname = '/ws') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${HOST}:${port}${pathname}`);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

function textOf(msg) {
  return Buffer.from(msg.b64 || '', 'base64').toString('utf8');
}

class Collector {
  constructor(ws) {
    this.ws = ws;
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    this.text = '';
    this.decoder = new TextDecoder('utf-8');
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.messages.push(msg);
      if (msg.type === 'data' && msg.b64) {
        this.text += this.decoder.decode(Buffer.from(msg.b64, 'base64'), { stream: true });
      }
      for (const waiter of [...this.waiters]) {
        if (waiter.predicate(msg)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
        }
      }
    });
    ws.on('close', () => {
      this.closed = true;
    });
  }

  waitFor(predicate, timeoutMs = 10000) {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve };
      waiter.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('等待 WebSocket 消息超时'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  waitForText(substr, timeoutMs = 10000) {
    if (this.text.includes(substr)) return Promise.resolve({ text: this.text });
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate: (msg) => msg.type === 'data' && this.text.includes(substr),
        resolve,
      };
      waiter.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('等待终端输出超时：' + substr));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }
}

function assert(condition, message) {
  if (!condition) throw new Error('断言失败: ' + message);
  console.log('  ✓ ' + message);
}

let sftpSeq = 0;
function sftpCall(collector, op, params = {}) {
  const id = ++sftpSeq;
  collector.send({ type: 'sftp', op, id, ...params });
  return collector.waitFor((m) => m.type === 'sftp' && m.id === id).then((msg) => {
    if (!msg.ok) throw new Error(msg.error || 'SFTP 操作失败');
    return msg;
  });
}

async function main() {
  console.log('[1/5] 启动演示 SSH 服务器与 Web 应用…');
  const demo = startDemoServer({ port: DEMO_PORT, quiet: true });
  const app = startServer({ port: APP_PORT });
  await Promise.all([once(demo, 'listening'), once(app, 'listening')]);
  console.log('      演示 SSH: ' + HOST + ':' + DEMO_PORT + '  应用: http://' + HOST + ':' + APP_PORT);

  try {
    console.log('[2/5] 检查 HTTP 页面与 API…');
    const index = await httpGet(APP_PORT, '/');
    assert(index.status === 200, 'GET / 返回 200');
    assert(index.body.includes('MySSH'), '首页包含 MySSH 界面');
    assert(index.body.includes('/app/app.js'), '首页加载 React 构建产物');
    const bundle = await httpGet(APP_PORT, '/app/app.js');
    assert(bundle.status === 200 && bundle.body.length > 1000, 'React 构建产物可访问');

    const sessions = await httpGet(APP_PORT, '/api/sessions');
    assert(sessions.status === 200, 'GET /api/sessions 返回 200');
    const sessionData = JSON.parse(sessions.body);
    assert(Array.isArray(sessionData.sessions), '会话列表存在');

    const health = await httpGet(APP_PORT, '/api/health');
    assert(JSON.parse(health.body).ok === true, '健康检查通过');

    const knownBefore = JSON.parse((await httpGet(APP_PORT, '/api/known-hosts')).body);
    const hostId = `${HOST}:${DEMO_PORT}`;
    if (knownBefore.hosts && knownBefore.hosts[hostId]) {
      await httpDelete(APP_PORT, '/api/known-hosts/' + encodeURIComponent(hostId));
    }

    console.log('[3/5] 通过 WebSocket 建立 SSH 会话…');
    const ws = await openWs(APP_PORT);
    const collector = new Collector(ws);
    collector.send({
      type: 'open',
      config: {
        host: HOST,
        port: DEMO_PORT,
        username: 'demo',
        auth: { method: 'password', password: 'demo' },
        term: 'xterm-256color',
        cols: 100,
        rows: 30,
      },
    });

    const connected = await collector.waitFor((m) => m.type === 'status' && m.state === 'connected');
    assert(Boolean(connected.info && connected.info.serverVersion), 'SSH 握手完成（' + connected.info.serverVersion + '）');

    const hostKey = await collector.waitFor((m) => m.type === 'hostkey');
    assert(hostKey.action === 'added' && hostKey.fingerprint.startsWith('SHA256:'), '首次连接记录主机指纹（TOFU）');

    await collector.waitForText('演示服务器');
    assert(true, '收到演示服务器欢迎信息（UTF-8 正常）');

    collector.send({ type: 'data', data: 'help\r' });
    await collector.waitForText('可用命令');
    assert(true, 'shell 命令执行并返回结果');

    collector.send({ type: 'data', data: 'ls\r' });
    await collector.waitForText('README.md');
    assert(true, 'ls 输出正常');

    const real = await sftpCall(collector, 'realpath', { path: '.' });
    assert(real.path === '/home/demo', 'SFTP realpath 返回主目录');
    const list = await sftpCall(collector, 'list', { path: '/home/demo' });
    assert(list.entries.some((e) => e.name === 'README.md'), 'SFTP 列出远程文件');

    const uploadPayload = Buffer.from('hello myssh sftp', 'utf8').toString('base64');
    await sftpCall(collector, 'upload', { path: '/home/demo/upload-test.txt', data: uploadPayload });
    const downloaded = await sftpCall(collector, 'download', { path: '/home/demo/upload-test.txt' });
    assert(
      Buffer.from(downloaded.data, 'base64').toString('utf8') === 'hello myssh sftp',
      'SFTP 上传 / 下载往返一致'
    );
    await sftpCall(collector, 'mkdir', { path: '/home/demo/newdir' });
    await sftpCall(collector, 'rename', { from: '/home/demo/upload-test.txt', to: '/home/demo/newdir/renamed.txt' });
    await sftpCall(collector, 'remove', { path: '/home/demo/newdir/renamed.txt' });
    await sftpCall(collector, 'remove', { path: '/home/demo/newdir' });
    assert(true, 'SFTP 新建目录 / 重命名 / 删除正常');

    console.log('[3.5/5] 代理远程监控…');
    const agentWs = await openWs(APP_PORT, '/ws/agents');
    const agentCollector = new Collector(agentWs);
    agentCollector.send({
      type: 'watch',
      sessionId: 'demo',
      config: {
        host: HOST,
        port: DEMO_PORT,
        username: 'demo',
        auth: { method: 'password', password: 'demo' },
      },
    });
    await agentCollector.waitFor((m) => m.type === 'machine' && m.state === 'connected');
    const agentsMsg = await agentCollector.waitFor((m) => m.type === 'agents');
    assert(agentsMsg.agents.length >= 3, '代理扫描发现远程代理进程（' + agentsMsg.agents.length + ' 个）');
    const claudeAgent = agentsMsg.agents.find((a) => a.kind === 'claude' && a.sessionPath);
    assert(Boolean(claudeAgent), '代理已关联到最近会话文件');
    agentCollector.send({
      type: 'feed',
      agentId: claudeAgent.id,
      path: claudeAgent.sessionPath,
      kind: claudeAgent.kind,
      lines: 80,
    });
    const feedMsg = await agentCollector.waitFor((m) => m.type === 'feed' && m.agentId === claudeAgent.id);
    assert(feedMsg.ok && feedMsg.events.length >= 2, '代理活动流解析出 ' + (feedMsg.events || []).length + ' 条事件');
    agentWs.close();

    console.log('[3.6/5] 持久化窗格与代理自动化 API…');
    const paneWs = await openWs(APP_PORT, '/ws/pane');
    const paneCollector = new Collector(paneWs);
    paneCollector.send({
      type: 'create',
      config: {
        host: HOST,
        port: DEMO_PORT,
        username: 'demo',
        auth: { method: 'password', password: 'demo' },
        name: '持久化测试窗格',
      },
      cols: 100,
      rows: 30,
    });
    const paneMsg = await paneCollector.waitFor((m) => m.type === 'pane');
    assert(Boolean(paneMsg.paneId), '创建服务端窗格（' + paneMsg.paneId + '）');
    await paneCollector.waitFor((m) => m.type === 'status' && m.state === 'connected');
    await paneCollector.waitForText('演示服务器');

    paneCollector.send({ type: 'input', data: 'help\r' });
    await paneCollector.waitForText('可用命令');

    const panes = JSON.parse((await httpGet(APP_PORT, '/api/panes')).body).panes;
    assert(panes.some((p) => p.paneId === paneMsg.paneId), 'GET /api/panes 列出运行中的窗格');

    const read = JSON.parse((await httpGet(APP_PORT, `/api/panes/${paneMsg.paneId}/read?lines=40`)).body);
    assert(read.text.includes('demo@demo'), '读取窗格屏幕文本（服务端持久状态）');

    const prompt = await httpPost(APP_PORT, `/api/agents/${paneMsg.paneId}/prompt`, { text: 'whoami', enter: true });
    assert(prompt.status === 200, '代理自动化 API 提交提示');
    await new Promise((r) => setTimeout(r, 600));
    const read2 = JSON.parse((await httpGet(APP_PORT, `/api/panes/${paneMsg.paneId}/read?lines=40`)).body);
    assert(read2.text.includes('demo'), '命令执行结果可通过 API 读取');

    paneCollector.send({ type: 'input', data: 'hc blocked\r' });
    await new Promise((r) => setTimeout(r, 500));
    const status = JSON.parse((await httpGet(APP_PORT, `/api/agents/${paneMsg.paneId}/status`)).body);
    assert(status.agent && status.agent.state === 'blocked', '服务端解析 OSC 7501 代理状态');
    const waitRes = await httpPost(APP_PORT, `/api/agents/${paneMsg.paneId}/wait`, { until: ['blocked'], timeout: 3000 });
    assert(waitRes.status === 200, '等待代理状态 API 立即返回');

    const report = await httpPost(APP_PORT, `/api/agents/${paneMsg.paneId}/report`, {
      state: 'working',
      agent: 'claude',
      kind: 'claude',
      source: 'custom',
      message: 'smoke test',
    });
    assert(report.status === 200, 'report-agent API 上报状态');
    const explain = JSON.parse((await httpGet(APP_PORT, `/api/agents/${paneMsg.paneId}/explain`)).body);
    assert(explain.agent && explain.agent.state === 'working', 'explain API 返回当前状态');
    assert(explain.detection && explain.detection.source === 'custom', 'explain API 返回检测来源');

    paneWs.close();
    await new Promise((r) => setTimeout(r, 200));
    const paneWs2 = await openWs(APP_PORT, '/ws/pane');
    const paneCollector2 = new Collector(paneWs2);
    paneCollector2.send({ type: 'attach', paneId: paneMsg.paneId });
    const replayMsg = await paneCollector2.waitFor((m) => m.type === 'pane' && m.replay === true);
    assert(replayMsg.paneId === paneMsg.paneId, '重新附加到同一窗格（分离/重连）');
    await paneCollector2.waitFor((m) => m.type === 'data' && m.replay === true);
    assert(true, '重放窗格历史输出');
    const closeRes = await httpPost(APP_PORT, `/api/panes/${paneMsg.paneId}/close`, {});
    assert(closeRes.status === 200, '关闭窗格');
    paneWs2.close();

    collector.send({ type: 'resize', cols: 132, rows: 40 });
    collector.send({ type: 'ping' });
    await collector.waitFor((m) => m.type === 'pong');
    assert(true, '终端尺寸调整与心跳正常');

    console.log('[4/5] 校验主机密钥与会话持久化…');
    const known = await httpGet(APP_PORT, '/api/known-hosts');
    const knownData = JSON.parse(known.body);
    assert(Boolean(knownData.hosts[HOST + ':' + DEMO_PORT]), '主机密钥已写入 known_hosts');

    const put = await httpPut(APP_PORT, '/api/sessions', sessionData);
    assert(put.status === 200, 'PUT /api/sessions 保存成功');

    collector.send({ type: 'data', data: 'exit\r' });
    const closed = await collector.waitFor((m) => m.type === 'closed');
    assert(Boolean(closed.reason), 'exit 后收到会话关闭通知');
    ws.close();

    console.log('[5/5] 校验错误处理…');
    const badWs = await openWs(APP_PORT);
    const badCollector = new Collector(badWs);
    badCollector.send({
      type: 'open',
      config: { host: HOST, port: 1, username: 'nobody', auth: { method: 'password', password: 'x' } },
    });
    const errorMsg = await badCollector.waitFor((m) => m.type === 'error');
    assert(errorMsg.message.includes('连接被拒绝'), '连接失败时返回友好错误：' + errorMsg.message);
    badWs.close();

    console.log('\n全部检查通过 ✅');
  } finally {
    app.close();
    demo.close();
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const hardTimeout = setTimeout(() => {
  console.error('\n测试整体超时 ❌');
  process.exit(1);
}, 90000);

main()
  .then(() => {
    clearTimeout(hardTimeout);
    process.exit(0);
  })
  .catch((err) => {
    clearTimeout(hardTimeout);
    console.error('\n测试失败 ❌');
    console.error(err);
    process.exit(1);
  });
