/**
 * 状态机测试：done / idle 区分、OSC 7501 解析。
 */
import { classify, STATE_LABEL, STATE_ICON, isQuietOutput } from '../server/agent-state.js';

let passed = 0;
const fails = [];
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } else {
    fails.push(name);
    console.log(`  \u2717 ${name} — 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
};

console.log('── 状态标签完整性 ──');
const STATES = ['working', 'idle', 'done', 'blocked', 'errored', 'offline'];
for (const s of STATES) {
  check(`${s} 有标签`, Boolean(STATE_LABEL[s]), true);
  check(`${s} 有图标`, Boolean(STATE_ICON[s]), true);
}

console.log('\n── done vs idle 区分 ──');
const prompt = 'y3138@debian13:~$ ';

// 上一轮 working，现在回到提示符且 CPU 降下来 → done
check(
  'working → 提示符 = done',
  classify({ preview: prompt, cpu: 0, running: true, changed: true, prevState: 'working' }).state,
  'done'
);

// 上一轮本来就空闲 → 还是 idle
check(
  'idle → 提示符 = idle',
  classify({ preview: prompt, cpu: 0, running: true, changed: false, prevState: 'idle' }).state,
  'idle'
);

// 首次扫描（没有 prevState）→ idle
check(
  '首次（无 prevState）= idle',
  classify({ preview: prompt, cpu: 0, running: true, changed: false, prevState: '' }).state,
  'idle'
);

// working 但 CPU 还高 → 不能判 done（长时间命令）
check(
  'working → 提示符但 CPU 仍高 = idle（不当成 done）',
  classify({ preview: prompt, cpu: 15, running: true, changed: true, prevState: 'working' }).state,
  'idle'
);

console.log('\n── 忙碌判定（长时间命令）──');
check(
  '高 CPU = working',
  classify({ preview: 'running...', cpu: 25, running: true, changed: false, prevState: '' }).state,
  'working'
);
check(
  '有新输出 = working',
  classify({ preview: 'some output', cpu: 0, running: true, changed: true, prevState: '' }).state,
  'working'
);
check(
  'esc to interrupt = working',
  classify({ preview: '  esc to interrupt', cpu: 0, running: true, changed: false, prevState: '' }).state,
  'working'
);

console.log('\n── 等待确认 ──');
check(
  '(y/n) = blocked',
  classify({ preview: 'Overwrite? (y/n)', cpu: 0, running: true, changed: false, prevState: '' }).state,
  'blocked'
);

console.log('\n── 异常 ──');
check(
  'Traceback = errored',
  classify({ preview: 'Traceback (most recent call last):', cpu: 0, running: true, changed: false, prevState: '' }).state,
  'errored'
);

console.log('\n── OSC 7501 协议解析（模拟 hermes 输出）──');
// hermes 的格式：ESC ] 7501 ; state=X : app=hermes [ : kind=Y ] [ : msg=base64 ] ESC \
function parseOsc7501(payload) {
  const info = {};
  for (const part of String(payload || '').split(':')) {
    const idx = part.indexOf('=');
    if (idx > 0) info[part.slice(0, idx)] = part.slice(idx + 1);
  }
  return info;
}

check('解析 idle', parseOsc7501('state=idle:app=hermes'), { state: 'idle', app: 'hermes' });
check('解析 working', parseOsc7501('state=working:app=hermes'), { state: 'working', app: 'hermes' });
check('解析 done', parseOsc7501('state=done:app=hermes'), { state: 'done', app: 'hermes' });
check(
  '解析 blocked + kind',
  parseOsc7501('state=blocked:app=hermes:kind=permission'),
  { state: 'blocked', app: 'hermes', kind: 'permission' }
);
check(
  '解析带 base64 msg',
  (() => {
    const b64 = Buffer.from('需要确认删除').toString('base64');
    const r = parseOsc7501(`state=blocked:app=hermes:kind=question:msg=${b64}`);
    return Buffer.from(r.msg, 'base64').toString('utf8');
  })(),
  '需要确认删除'
);
check('解析 clear', parseOsc7501('state=clear'), { state: 'clear' });

console.log('\n── 所有合法状态值 ──');
const VALID = ['idle', 'working', 'done', 'blocked', 'error'];
for (const s of VALID) {
  const label = s === 'error' ? 'errored' : s;
  check(`hermes 的 ${s} 能映射到标签`, Boolean(STATE_LABEL[label]), true);
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
