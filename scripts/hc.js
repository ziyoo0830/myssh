#!/usr/bin/env node
/**
 * hc — small automation CLI for the MySSH web client.
 * Mirrors the Herdr primitives (pane / agent) for scripts and agents.
 *
 * Usage:
 *   hc panes
 *   hc agents
 *   hc read <paneId> [--lines N]
 *   hc send <paneId> <text...>
 *   hc keys <paneId> <key...>
 *   hc prompt <paneId> <text...> [--wait] [--timeout ms]
 *   hc wait <paneId> --until idle,blocked [--timeout ms]
 *   hc status <paneId>
 *   hc report <paneId> --state idle|working|blocked|done [--agent 名称] [--source 来源] [--message 文本]
 *   hc explain <paneId>
 *   hc close <paneId>
 */
const BASE = process.env.CRT_URL || `http://127.0.0.1:${process.env.PORT || 52700}`;

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

async function request(path, options = {}) {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    fail(`HTTP ${res.status}: ${data && data.error ? data.error : text}`, 1);
  }
  return data;
}

function parseFlags(args) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--wait') flags.wait = true;
    else if (arg === '--no-enter') flags.enter = false;
    else if (arg === '--lines') flags.lines = Number(args[++i]);
    else if (arg === '--timeout') flags.timeout = Number(args[++i]);
    else if (arg === '--until') flags.until = String(args[++i] || '').split(',').filter(Boolean);
    else if (arg === '--state') flags.state = String(args[++i] || '');
    else if (arg === '--agent') flags.agent = String(args[++i] || '');
    else if (arg === '--source') flags.source = String(args[++i] || '');
    else if (arg === '--message') flags.message = String(args[++i] || '');
    else if (arg === '--host') flags.host = String(args[++i] || '');
    else if (arg === '--port') flags.port = Number(args[++i]);
    else if (arg === '--user') flags.user = String(args[++i] || '');
    else if (arg === '--password') flags.password = String(args[++i] || '');
    else if (arg === '--name') flags.name = String(args[++i] || '');
    else rest.push(arg);
  }
  return { flags, rest };
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(`hc — MySSH automation CLI (base: ${BASE})

  hc open --host <host> --port 22 --user <user> --password <pwd> [--name 名称]
                                   新建服务端窗格
  hc panes                         列出服务端窗格
  hc agents                        列出带代理状态的窗格
  hc read <paneId> [--lines N]     读取窗格文本
  hc send <paneId> <text...>       向窗格发送文本（不回车）
  hc keys <paneId> <key...>        发送按键（esc/enter/ctrl+c/up...）
  hc prompt <paneId> <text...>     发送提示并回车，可 --wait
  hc wait <paneId> --until idle,blocked [--timeout ms]
  hc status <paneId>               查看代理状态
  hc report <paneId> --state working|blocked|done|idle [--agent 名称] [--source 来源] [--message 文本]
                                   上报代理状态（Herdr report-agent 风格）
  hc explain <paneId>              查看状态与检测依据
  hc close <paneId>                关闭窗格

环境变量：CRT_URL（默认 http://127.0.0.1:52700）`);
    return;
  }

  const { flags, rest } = parseFlags(args);

  switch (cmd) {
    case 'open': {
      const host = flags.host || rest[0];
      const port = flags.port || Number(rest[1] || 22);
      const user = flags.user || rest[2];
      const password = flags.password || rest[3] || '';
      if (!host || !user) {
        fail('用法：hc open --host <host> --port 22 --user <user> --password <pwd> [--name 名称]');
      }
      const data = await request('/api/panes', {
        method: 'POST',
        body: JSON.stringify({
          host,
          port,
          username: user,
          name: flags.name || `${user}@${host}`,
          auth: { method: 'password', password },
        }),
      });
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    case 'panes':
    case 'list': {
      const data = await request('/api/panes');
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    case 'agents': {
      const data = await request('/api/agents');
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    case 'read': {
      const paneId = rest[0];
      if (!paneId) fail('用法：hc read <paneId> [--lines N]');
      const data = await request(`/api/panes/${encodeURIComponent(paneId)}/read?lines=${flags.lines || 80}`);
      process.stdout.write(data.text + '\n');
      break;
    }
    case 'send': {
      const paneId = rest.shift();
      if (!paneId || !rest.length) fail('用法：hc send <paneId> <text...>');
      await request(`/api/panes/${encodeURIComponent(paneId)}/input`, {
        method: 'POST',
        body: JSON.stringify({ data: rest.join(' ') }),
      });
      console.log(JSON.stringify({ ok: true }));
      break;
    }
    case 'keys': {
      const paneId = rest.shift();
      if (!paneId || !rest.length) fail('用法：hc keys <paneId> <key...>');
      await request(`/api/panes/${encodeURIComponent(paneId)}/keys`, {
        method: 'POST',
        body: JSON.stringify({ keys: rest }),
      });
      console.log(JSON.stringify({ ok: true }));
      break;
    }
    case 'prompt': {
      const paneId = rest.shift();
      if (!paneId || !rest.length) fail('用法：hc prompt <paneId> <text...> [--wait]');
      const data = await request(`/api/agents/${encodeURIComponent(paneId)}/prompt`, {
        method: 'POST',
        body: JSON.stringify({
          text: rest.join(' '),
          enter: flags.enter !== false,
          wait: Boolean(flags.wait),
          timeout: flags.timeout || 60000,
        }),
      });
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    case 'wait': {
      const paneId = rest[0];
      if (!paneId) fail('用法：hc wait <paneId> --until idle,blocked');
      const data = await request(`/api/agents/${encodeURIComponent(paneId)}/wait`, {
        method: 'POST',
        body: JSON.stringify({
          until: flags.until || ['idle', 'done', 'blocked'],
          timeout: flags.timeout || 60000,
        }),
      });
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    case 'status': {
      const paneId = rest[0];
      if (!paneId) fail('用法：hc status <paneId>');
      const data = await request(`/api/agents/${encodeURIComponent(paneId)}/status`);
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    case 'report': {
      const paneId = rest[0];
      if (!paneId || !flags.state) {
        fail('用法：hc report <paneId> --state idle|working|blocked|done [--agent 名称] [--source 来源] [--message 文本]');
      }
      const data = await request(`/api/agents/${encodeURIComponent(paneId)}/report`, {
        method: 'POST',
        body: JSON.stringify({
          state: flags.state,
          agent: flags.agent || 'agent',
          kind: flags.agent || 'agent',
          label: flags.agent || '',
          source: flags.source || 'hc',
          message: flags.message || '',
        }),
      });
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    case 'explain': {
      const paneId = rest[0];
      if (!paneId) fail('用法：hc explain <paneId>');
      const data = await request(`/api/agents/${encodeURIComponent(paneId)}/explain`);
      console.log(JSON.stringify(data, null, 2));
      break;
    }
    case 'close': {
      const paneId = rest[0];
      if (!paneId) fail('用法：hc close <paneId>');
      const data = await request(`/api/panes/${encodeURIComponent(paneId)}/close`, { method: 'POST' });
      console.log(JSON.stringify(data));
      break;
    }
    default:
      fail(`未知命令：${cmd}（运行 hc help 查看用法）`, 2);
  }
}

main().catch((err) => fail(err.message || String(err)));
