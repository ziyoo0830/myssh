/**
 * 会话定时器清理测试（不需要 DOM / xterm）。
 *
 * 覆盖 clearSessionTimers()：所有挂在会话上的 timer 都要被清掉，
 * 并且 terminal.js 的 dispose() 确实走到它。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clearSessionTimers, SESSION_TIMEOUT_KEYS } from '../ui/src/lib/terminal-timers.js';

let passed = 0;
const fails = [];
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fails.push(name);
    console.log(`  ✗ ${name} — ${err.message}`);
  }
};

/** 造一个只有定时器字段的对象，不碰终端 / xterm */
function makeOwner() {
  const owner = {};
  for (const key of SESSION_TIMEOUT_KEYS) owner[key] = setTimeout(() => {}, 60000);
  owner.fitTimer = 12345;
  owner.framesCancelled = [];
  return owner;
}

const cancelFrame = (id) => {
  /* 测试里只记录，不真的取消 */
  globalThis.__cancelledFrame = id;
};

console.log('[1] 清空全部定时器');
check('四个 timeout 字段都被置空', () => {
  const owner = makeOwner();
  clearSessionTimers(owner, { cancelFrame });
  for (const key of SESSION_TIMEOUT_KEYS) assert.equal(owner[key], null, key);
});
check('fitTimer（rAF）被置空并传入取消', () => {
  const owner = makeOwner();
  clearSessionTimers(owner, { cancelFrame });
  assert.equal(owner.fitTimer, null);
  assert.equal(globalThis.__cancelledFrame, 12345);
});
check('返回被清掉的字段名', () => {
  const owner = makeOwner();
  const cleared = clearSessionTimers(owner, { cancelFrame });
  assert.equal(cleared.length, SESSION_TIMEOUT_KEYS.length + 1);
  assert.ok(cleared.includes('fitTimer'));
});

console.log('[2] 边界情况');
check('空对象 / null 不抛异常', () => {
  clearSessionTimers({}, { cancelFrame });
  assert.deepEqual(clearSessionTimers(null), []);
});
check('重复调用安全', () => {
  const owner = makeOwner();
  clearSessionTimers(owner, { cancelFrame });
  clearSessionTimers(owner, { cancelFrame });
  for (const key of SESSION_TIMEOUT_KEYS) assert.equal(owner[key], null, key);
});
check('没有 fitTimer 时不调用 cancelFrame', () => {
  globalThis.__cancelledFrame = undefined;
  const owner = makeOwner();
  owner.fitTimer = null;
  clearSessionTimers(owner, { cancelFrame });
  assert.equal(globalThis.__cancelledFrame, undefined);
});

console.log('[3] terminal.js 接线');
const terminalSrc = readFileSync(new URL('../ui/src/lib/terminal.js', import.meta.url), 'utf8');
const disposeBody = terminalSrc.slice(terminalSrc.indexOf('  dispose(options = {})'));
const disposeEnd = disposeBody.indexOf('\n  }\n');

check('dispose() 调用 clearTimers()', () => {
  assert.ok(disposeBody.slice(0, disposeEnd).includes('this.clearTimers()'), 'dispose 未调用 clearTimers');
});
check('clearTimers() 调用 clearSessionTimers(this)', () => {
  const body = terminalSrc.slice(terminalSrc.indexOf('  clearTimers()'));
  const end = body.indexOf('\n  }\n');
  assert.ok(body.slice(0, end).includes('clearSessionTimers(this)'), 'clearTimers 未调用 clearSessionTimers');
});
check('clearTimers() 同时停脚本与 zmodem 挂起缓冲', () => {
  const body = terminalSrc.slice(terminalSrc.indexOf('  clearTimers()'));
  const end = body.indexOf('\n  }\n');
  const inner = body.slice(0, end);
  assert.ok(inner.includes('this.stopScript()'), '未调用 stopScript');
  assert.ok(inner.includes('this.discardZmodemHold()'), '未调用 discardZmodemHold');
});

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('\n失败项：');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
