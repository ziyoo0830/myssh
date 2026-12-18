import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'ssh2';

const file = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const s = (data.sessions || []).find((x) => Number(x.port) === 22);

const c = new Client();
const run = (cmd) =>
  new Promise((resolve, reject) => {
    c.exec(cmd, (err, stream) => {
      if (err) return reject(err);
      let out = '';
      stream.on('data', (d) => {
        out += d.toString();
      });
      stream.on('close', () => resolve(out));
    });
  });

c.on('ready', async () => {
  console.log('已连接', s.host, '\n');
  const probes = [
    ['~/.local/bin/hermes 类型', 'file ~/.local/bin/hermes'],
    ['hermes 前 5 行', 'head -5 ~/.local/bin/hermes'],
    ['当前 tmux 会话', 'tmux ls 2>&1'],
    ['hermes 进程', 'ps -eo pid,args | grep -E "hermes|agent[0-9]" | grep -v grep | head -5'],
  ];
  for (const [label, cmd] of probes) {
    console.log(`=== ${label} ===`);
    const out = await run(cmd);
    console.log(out.trim().slice(0, 500) || '(空)');
    console.log();
  }
  c.end();
});

c.on('error', (e) => {
  console.log('连接失败', e.message);
  process.exit(1);
});
c.connect({ host: s.host, port: s.port, username: s.username, password: s.auth && s.auth.password });
