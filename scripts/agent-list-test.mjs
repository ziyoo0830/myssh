/**
 * 验证远程 agent 扫描：listAgents 能发现外部客户端跑的 agent。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listAgents } from '../server/agent-list.js';

const file = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const s = (data.sessions || []).find((x) => Number(x.port) === 22);
if (!s) {
  console.log('没有可用会话');
  process.exit(0);
}

console.log('目标主机:', `${s.username}@${s.host}`);
console.log('\n=== 远程 agent 清单 ===');

try {
  const agents = await listAgents(s);
  for (const a of agents) {
    const flags = [];
    if (a.pid) flags.push(`pid=${a.pid}`);
    if (a.activeSessions) flags.push(`sessions=${a.activeSessions}`);
    if (a.busy) flags.push('有后台任务');
    console.log(`  ${a.label.padEnd(16)} running=${String(a.running).padEnd(5)} ${flags.join(' ')}`);
  }
  const running = agents.filter((a) => a.running);
  console.log(`\n共 ${agents.length} 个 profile，${running.length} 个在跑`);
  if (running.length) {
    console.log('运行中:', running.map((a) => a.name).join(', '));
  }
} catch (err) {
  console.log('扫描失败:', err.message);
  process.exitCode = 1;
}
process.exit(0);
