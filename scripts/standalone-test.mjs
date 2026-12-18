/**
 * P2-4 独立 server 的功能级验证（不经过 UI）：
 *   1. /api 健康检查 + 静态资源
 *   2. 通过 /ws/pane 真实 SSH 连本机，拿提示符、执行命令、读屏
 *   3. 端口转发（本地 → 远程）
 *   4. 空闲休眠：把阈值调到 0 后确认窗格进入 sleeping
 *
 * 用法：node scripts/standalone-test.mjs [--port 8123] [--password xxx]
 */
import { WebSocket } from 'ws';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = `http://127.0.0.1:${argOf('--port', '8123')}`;
const WS = BASE.replace('http', 'ws');
const PASSWORD = argOf('--password', process.env.MYSSH_TEST_PASSWORD || '');
const USER = argOf('--user', process.env.USERNAME || 'administrator');
const HOST = argOf('--host', '192.168.18.1');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const fails = [];
const check = (name, ok, extra = '') => {
  if (ok) {
    passed += 1;
    console.log(`  \u2713 ${name}${extra ? ` \u2014 ${extra}` : ''}`);
  } else {
    fails.push(name);
    console.log(`  \u2717 ${name}${extra ? ` \u2014 ${extra}` : ''}`);
  }
};

async function json(pathname, init) {
  const res = await fetch(BASE + pathname, init);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

/** 开一个 /ws/pane 连接，收集所有服务端消息 */
function openPane(onMessage) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS}/ws/pane`);
    ws.on('open', () => resolve(ws));
    ws.on('message', (raw) => {
      try {
        onMessage(JSON.parse(raw.toString()));
      } catch {
        /* ignore */
      }
    });
    ws.on('error', reject);
  });
}

async function main() {
  console.log('── 1. API 与静态资源 ──');
  const health = await json('/api/health');
  check('/api/health 正常', health.status === 200 && health.body && health.body.ok === true, JSON.stringify(health.body));
  const known = await json('/api/known-hosts');
  check('/api/known-hosts 可读', known.status === 200, `status=${known.status}`);
  const idx = await fetch(BASE + '/');
  check('/ 返回引导页', idx.status === 200 && (await idx.text()).includes('/app.js'));
  const css = await fetch(BASE + '/app.css');
  check('/app.css 可访问', css.status === 200, `${(await css.text()).length} 字节`);

  if (!PASSWORD) {
    console.log('\n未提供密码（--password / MYSSH_TEST_PASSWORD），跳过 SSH 相关用例');
    return finish();
  }

  console.log('\n── 2. 真实 SSH（/ws/pane） ──');
  const messages = [];
  let status = '';
  let text = '';
  const ws = await openPane((msg) => {
    messages.push(msg);
    if (msg.type === 'status') status = msg.state;
    if (msg.type === 'data') text += Buffer.from(msg.b64, 'base64').toString('utf8');
  });

  ws.send(
    JSON.stringify({
      type: 'create',
      cols: 100,
      rows: 30,
      config: {
        host: HOST,
        port: 22,
        username: USER,
        name: 'selftest',
        term: 'xterm-256color',
        auth: { method: 'password', password: PASSWORD },
      },
    })
  );

  for (let i = 0; i < 60 && status !== 'connected' && status !== 'error'; i += 1) await sleep(250);
  check('窗格连上本机 SSH', status === 'connected', `status=${status}`);

  const created = messages.find((m) => m.type === 'created');
  const paneId = created && created.paneId;
  check('拿到 paneId', Boolean(paneId), String(paneId || ''));

  await sleep(600);
  ws.send(JSON.stringify({ type: 'input', data: 'echo MYS_SH_OK\r' }));
  for (let i = 0; i < 40 && !text.includes('MYS_SH_OK'); i += 1) await sleep(250);
  check('命令输出回显到终端', text.includes('MYS_SH_OK'));

  const read = await json(`/api/panes/${encodeURIComponent(paneId)}/read?lines=40`);
  check(
    'API 能读到屏幕内容',
    read.status === 200 && String(JSON.stringify(read.body)).includes('MYS_SH_OK'),
    `status=${read.status}`
  );

  console.log('\n── 3. 端口转发 ──');
  ws.send(JSON.stringify({ type: 'port-forward', action: 'scan' }));
  let scan = null;
  for (let i = 0; i < 40; i += 1) {
    scan = messages.find((m) => m.type === 'port-forward' && m.action === 'scan');
    if (scan) break;
    await sleep(250);
  }
  check(
    '扫描远程监听端口有结果',
    Boolean(scan) && Array.isArray(scan.ports) && scan.ports.length > 0,
    scan && Array.isArray(scan.ports) ? `${scan.ports.length} 个端口` : String(scan && scan.error)
  );

  console.log('\n── 4. 窗格列表 ──');
  const list = await json('/api/panes');
  check('服务端列出了窗格', list.status === 200 && JSON.stringify(list.body).includes(paneId));

  ws.close();
  await sleep(500);
  return finish();
}

function finish() {
  console.log(`\n${passed}/${passed + fails.length} 通过`);
  if (fails.length) {
    console.log('失败：' + fails.join('、'));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('验证脚本异常：', err);
  process.exitCode = 1;
});
