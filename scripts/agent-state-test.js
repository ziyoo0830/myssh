/**
 * Agent 状态机测试：分类规则 + 跃迁事件。
 * 运行：node scripts/agent-state-test.js
 */
import { classify, createTracker, extractQuestion, formatAgo, STATE_LABEL } from '../ui/src/lib/agent-state.js';

let passed = 0;
const fails = [];
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) passed += 1;
  else fails.push(`${name}\n    期望 ${JSON.stringify(expected)}\n    实际 ${JSON.stringify(actual)}`);
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}`);
}

console.log('[1] 单次分类');
check('没有 tmux 会话 → 未启动', classify({ running: false, preview: '' }).state, 'offline');
check('Traceback → 异常', classify({ preview: 'Traceback (most recent call last):\n  File "x"', cpu: 3 }).state, 'errored');
check('Error: → 异常', classify({ preview: 'Error: connect failed' }).state, 'errored');
check('(y/n) → 等待输入', classify({ preview: 'Overwrite file? (y/n)' }).state, 'blocked');
check('Continue? → 等待输入', classify({ preview: 'Continue? ' }).state, 'blocked');
check('press enter → 等待输入', classify({ preview: 'Press Enter to continue' }).state, 'blocked');
check('CPU 高 → 工作中', classify({ preview: 'thinking...', cpu: 12 }).state, 'working');
check('有新输出 → 工作中', classify({ preview: 'building...', cpu: 0, changed: true }).state, 'working');
check('esc to interrupt → 工作中', classify({ preview: '  esc to interrupt' }).state, 'working');
check('停在 $ 提示符 → 空闲', classify({ preview: 'y3138@debian13:~$ ' }).state, 'idle');
check('停在 ❯ 提示符 → 空闲', classify({ preview: '❯' }).state, 'idle');
check('无新输出且非提示符 → 空闲', classify({ preview: 'some old output', cpu: 0 }).state, 'idle');
check('状态文案齐全（含 done）', Object.keys(STATE_LABEL).sort(), ['blocked', 'done', 'errored', 'idle', 'offline', 'working']);


console.log('[1b] 真实 hermes 画面（2026-12-17 实测）');
const HERMES_BUSY = [
  '❯ Reply with exactly: OK',
  '────────────────────────────────────────',
  '── ⠦ ( ˘⌣˘)♡ 反思... · 2s ───────────────────────────── Reply with exactly: OK ─',
  '☤ ❯ 输入以引导本轮 · Tab 排到之后',
  ' ☤ sensenova-6.8-flash-lite · 上下文 -- · [░░░░░░░░░░] -- · 1m · ⏱ 1秒',
].join('\n');
const HERMES_IDLE = [
  'OK',
  '─ 9.0s · 7:27 AM',
  '────────────────────────────── OK ─',
  'agent2 ❯ 输入 / 浏览命令，或按 Ctrl+P 打开命令面板',
  ' ☤ sensenova-6.8-flash-lite · 46.8K/262.1K · [██░░░░░░░░] 18% · ◷ 5.9s',
].join('\n');
check('真实画面：干活中（盲文转圈 + 反思）→ 工作中', classify({ preview: HERMES_BUSY, cpu: 0, changed: false }).state, 'working');
check('真实画面：干完了（提示符 + 计时停住）→ 空闲', classify({ preview: HERMES_IDLE, cpu: 0, changed: true }).state, 'idle');
check('干完那一刻即使画面有变化也要判空闲', classify({ preview: HERMES_IDLE, cpu: 0, changed: true }).state, 'idle');


console.log('[1c] 真实 hermes 确认框（2026-12-17 实测）');
const HERMES_ASK = [
  '│ ▸ 确认执行吗？将运行：mkdir -p /tmp/myssh-agent-test │',
  '│ ❯ 1. 确认执行 (Recommended)                          │',
  '│ 2. 取消                                              │',
  '│ 3. 其他（输入你的回答）                              │',
  '  ↑/↓ 选择，Enter 锁定，Tab 下一个问题  (504s)',
  '── ⠸ ❓ 确认执行吗？将运行：mkdir -p /tmp/myssh-agent-test',
  '? ❯ ',
  ' ☤ sensenova-6.8-flash-lite · 49.7K/262.1K · 19%',
].join('\n');
const HERMES_WORKING = [
  '── ⠏ 工作中… · 4s ───────────── 说明计划并等待继续 ─',
  ' ☤ ❯ 输入以引导本轮 · Tab 排到之后',
  ' ☤ sensenova-6.8-flash-lite · 47.4K/262.1K · 18%',
].join('\n');
check('确认框 → 等待输入（不能被转圈误判成工作中）', classify({ preview: HERMES_ASK, cpu: 0.2, changed: true }).state, 'blocked');
check('普通干活画面 → 工作中', classify({ preview: HERMES_WORKING, cpu: 0.2, changed: true }).state, 'working');


console.log('[1d] 真实 hermes Clarify 提问（2026-12-17 实测）');
const HERMES_CLARIFY = [
  '❯ 请执行 touch /tmp/myssh-panel-ok，执行前先问我确认。',
  '? 澄清：确认执行 \`touch /tmp/myssh-panel-ok\` 吗？（在 /tmp 下创建一个空的标记文件 myssh-panel-ok） → 确认，执行 (Recommended)',
  '❓ Clarify 确认执行 \`touch /tmp/myssh-panel-ok\` 吗？  165.5s',
  '── ⠇ ◉_◉ 斟酌... · 4m · ↓ 167 tok ──────────────────',
  ' ☤ sensenova-6.8-flash-lite · 49.4K/262.1K · 19%',
].join('\n');
check('Clarify 提问 → 等待输入', classify({ preview: HERMES_CLARIFY, cpu: 0, changed: false }).state, 'blocked');
const q = extractQuestion(HERMES_CLARIFY);
check('问题摘要不含状态栏', !/sensenova|上下文|斟酌/.test(q), true);
check('问题摘要包含关键内容', q.includes('myssh-panel-ok'), true);

console.log('[2] 跃迁事件');
const tracker = createTracker();
const base = { running: true, cpu: 0 };

let r = tracker.update([{ name: 'agent2', ...base, preview: 'y3138@x:~$ ' }]);
check('首次轮询不产生事件', r.events.length, 0);
check('初始状态为空闲', r.agents[0].state, 'idle');

r = tracker.update([{ name: 'agent2', ...base, cpu: 9, preview: 'thinking...' }]);
check('空闲 → 工作：触发 started', r.events.map((e) => e.kind), ['started']);

r = tracker.update([{ name: 'agent2', ...base, cpu: 8, preview: 'still thinking...' }]);
check('持续工作不重复触发', r.events.length, 0);

r = tracker.update([{ name: 'agent2', ...base, preview: 'y3138@x:~$ ' }]);
check('工作 → 空闲（只有提示符，无实质输出）：触发 finished-quiet', r.events.map((e) => e.kind), ['finished-quiet']);

r = tracker.update([{ name: 'agent2', ...base, cpu: 9, preview: 'thinking again...' }]);
r = tracker.update([{ name: 'agent2', ...base, preview: '改好了 3 个文件，测试全部通过\ny3138@x:~$ ' }]);
check('工作 → 空闲（有实质输出）：触发 finished', r.events.map((e) => e.kind), ['finished']);

r = tracker.update([{ name: 'agent2', ...base, preview: 'Overwrite? (y/n)' }]);
check('空闲 → 等待：触发 blocked', r.events.map((e) => e.kind), ['blocked']);

r = tracker.update([{ name: 'agent2', ...base, preview: 'Traceback (most recent call last):' }]);
check('等待 → 异常：触发 errored', r.events.map((e) => e.kind), ['errored']);

r = tracker.update([{ name: 'agent2', running: false, preview: '' }]);
check('会话消失 → 未启动', r.agents[0].state, 'offline');

console.log('[3] 相对时间');
check('5 秒 → 刚刚', formatAgo(5000), '刚刚');
check('90 秒 → 2 分钟前', formatAgo(90000), '2 分钟前');
check('3 小时 → 3 小时前', formatAgo(3 * 3600 * 1000), '3 小时前');

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('\n失败项：');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
