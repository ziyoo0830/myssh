/**
 * 验证 agent 扫描能拿到工作目录（重启时用它把 agent 拉回原目录）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanAgents } from '../server/agent-providers.js';

const file = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
if (!fs.existsSync(file)) {
  console.log('没有已保存的会话，跳过');
  process.exit(0);
}
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const sessions = (data.sessions || []).filter((s) => s.host);
const target = sessions.find((s) => Number(s.port) === 22) || sessions[0];
if (!target) {
  console.log('没有可用会话，跳过');
  process.exit(0);
}
console.log('目标主机:', `${target.username}@${target.host}:${target.port}`);

try {
  const res = await scanAgents(target);
  const agents = res.agents || [];
  console.log('agent 数:', agents.length, '\n');
  for (const a of agents) {
    console.log(
      `  ${String(a.label).padEnd(24)} state=${String(a.state).padEnd(9)} running=${String(a.running).padEnd(5)} cwd=${a.cwd || '(空)'}`
    );
  }
  const withCwd = agents.filter((a) => a.cwd).length;
  console.log(`\n带工作目录的 agent: ${withCwd}/${agents.length}`);
  if (agents.length && !withCwd) {
    console.log('提示：主机上可能没有 tmux 会话（agent 未在 tmux 里运行）');
  }
} catch (err) {
  console.log('扫描失败:', err.message);
}
process.exit(0);
