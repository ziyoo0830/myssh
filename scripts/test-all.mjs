/**
 * 跑所有不依赖真机 / 图形界面的单元测试。
 *
 * 这些测试在 Windows / macOS / Linux 上都能跑，CI 三平台都会调用。
 * 桌面端到端测试（scripts/electron-test.mjs）需要真实 MySSH.exe 和一台
 * 可连的服务器，不进 CI。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SUITES = [
  ['agent 状态判定', 'scripts/agent-state-test.js'],
  ['agent 类型识别', 'scripts/agent-detect-test.js'],
  ['窗格内存上限', 'scripts/memory-test.js'],
  ['终端定时器清理', 'scripts/terminal-timers-test.js'],
  ['菜单动作覆盖', 'scripts/menu-actions-test.js'],
  ['SFTP 共享实现', 'scripts/sftp-ops-test.js'],
  ['长函数检查', 'scripts/long-function-check.mjs'],
];

let failed = 0;
const results = [];

for (const [label, script] of SUITES) {
  process.stdout.write(`\n──────── ${label} ────────\n`);
  const run = spawnSync(process.execPath, [path.join(root, script)], {
    stdio: 'inherit',
    cwd: root,
  });
  const ok = run.status === 0;
  if (!ok) failed += 1;
  results.push({ label, ok });
}

console.log('\n════════ 汇总 ════════');
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.label}`);
console.log(failed ? `\n${failed} 组失败` : '\n全部通过 ✅');
process.exit(failed ? 1 : 0);
