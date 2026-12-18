/**
 * 借鉴项单元测试：Quiet run 判定、extraArgs 安全校验、send mode 语义。
 * 用法：node scripts/borrow-test.mjs
 */
import { isQuietOutput } from '../server/agent-state.js';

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

console.log('── Quiet run：安静轮次判定 ──');
check('只有 OK → 安静', isQuietOutput('OK'), true);
check('只有 Done → 安静', isQuietOutput('Done'), true);
check('只有「完成」→ 安静', isQuietOutput('完成'), true);
check('提示符 + OK → 安静', isQuietOutput('y3138@debian13:~$ OK'), true);
check('空画面 → 安静', isQuietOutput(''), true);
check('只有提示符 → 安静', isQuietOutput('y3138@debian13:~$'), true);
check('有实际输出 → 不安静', isQuietOutput('改好了 3 个文件，测试全部通过'), false);
check('多行输出 → 不安静', isQuietOutput('line one\nline two\nline three'), false);
check('长文本 → 不安静', isQuietOutput('这是一个比较长的说明，包含了具体的改动内容和测试结果，不应被视为安静轮次'), false);
check('报错内容 → 不安静', isQuietOutput('Error: cannot find module foo'), false);
check('短但有内容的句子 → 不安静', isQuietOutput('已部署到测试机'), false);
check('多词短句 → 不安静', isQuietOutput('done, all tests pass'), false);

console.log('\n── extraArgs 安全校验 ──');
// 复制 launchAgent 里的校验规则
const SAFE = /^[A-Za-z0-9._:=@\/ -]+$/;
const cases = [
  ['--model sensenova-6.8-flash-lite', true],
  ['--provider custom --temperature 0.7', true],
  ['--path /home/user/proj', true],
  ['--email a@b.com', true],
  ['', false], // 空串不通过正则，但代码里 trim 后为空会跳过
  ['--x; rm -rf /', false],
  ['--x $(whoami)', false],
  ['--x `id`', false],
  ['--x && echo bad', false],
  ['--x "quoted"', false],
  ['--x | cat', false],
];
for (const [input, expectSafe] of cases) {
  if (input === '') continue;
  check(`「${input}」${expectSafe ? '放行' : '拦截'}`, SAFE.test(input), expectSafe);
}

console.log('\n── send mode 语义 ──');
// 模拟 UI 侧判定：blocked 时发 answer，否则 task
const modeOf = (state) => (state === 'blocked' ? 'answer' : 'task');
check('blocked → answer', modeOf('blocked'), 'answer');
check('working → task', modeOf('working'), 'task');
check('idle → task', modeOf('idle'), 'task');
check('errored → task', modeOf('errored'), 'task');

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
