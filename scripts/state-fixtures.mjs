/**
 * 在远程主机上制造 4 种真实 agent 状态，验证 Ctrl+K 面板的状态判定与显示。
 *
 * 原理：hermes provider 的识别规则是
 *   1. ~/.local/bin 下有可执行文件 hermes 或 agent<N>
 *   2. tmux 会话名是 hermes-<profile>
 * 所以往 ~/.local/bin 放 agent8..agent11 四个 shim，各起一个 hermes-agentN 会话，
 * 让画面分别呈现「工作中 / 等待输入 / 异常 / 空闲」。
 *
 * 用法：
 *   node scripts/state-fixtures.mjs setup    # 建立 fixture
 *   node scripts/state-fixtures.mjs status   # 扫描并校验状态
 *   node scripts/state-fixtures.mjs clean    # 清理（恢复原样）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'ssh2';
import { scanAgents } from '../server/agent-providers.js';

const action = process.argv[2] || 'status';
const file = path.join(os.homedir(), 'AppData', 'Roaming', 'MySSH', 'data', 'sessions.json');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const s = (data.sessions || []).find((x) => Number(x.port) === 22);
if (!s) {
  console.log('没有可用会话');
  process.exit(1);
}

/* 每种状态对应的画面脚本。用 sh 语法，注意转义。 */
const FIXTURES = [
  {
    profile: 'agent8',
    expect: 'working',
    // 持续刷新 + 转圈 + esc to interrupt → 判定工作中
    body: `while true; do
  printf '\\r\\033[2K  ⠋ thinking... (esc to interrupt)'
  sleep 0.15
done`,
  },
  {
    profile: 'agent9',
    expect: 'blocked',
    // 停在确认框 → 判定等待输入
    body: `printf '\\n  Overwrite config? (y/n) '
read -r ans
echo "answer: $ans"
sleep 600`,
  },
  {
    profile: 'agent10',
    expect: 'errored',
    // Traceback → 判定异常
    body: `echo 'Traceback (most recent call last):'
echo '  File "main.py", line 12, in <module>'
echo 'ValueError: bad config'
sleep 600`,
  },
  {
    profile: 'agent11',
    expect: 'idle',
    // 停在 shell 提示符 → 判定空闲
    body: `printf 'y3138@debian13:~$ '
sleep 600`,
  },
];

const c = new Client();
let HOME = '';
const run = (cmd) =>
  new Promise((resolve, reject) => {
    c.exec(cmd, (err, stream) => {
      if (err) return reject(err);
      let out = '';
      let errOut = '';
      stream.on('data', (d) => {
        out += d.toString();
      });
      stream.stderr.on('data', (d) => {
        errOut += d.toString();
      });
      stream.on('close', () => resolve({ out, err: errOut }));
    });
  });

/** 写 shim 脚本：base64 传输，避免一切引号/转义问题 */
async function writeShim(profile, body) {
  const script = `#!/bin/sh\n${body}\n`;
  const b64 = Buffer.from(script, 'utf8').toString('base64');
  await run(
    `mkdir -p "${HOME}/.local/bin" && echo '${b64}' | base64 -d > "${HOME}/.local/bin/${profile}" && chmod +x "${HOME}/.local/bin/${profile}"`
  );
}

async function setup() {
  console.log('建立 fixture…');
  // 取远程真实 HOME：tmux 命令里用绝对路径最可靠（$HOME / ~ 在多层引号里容易被吃掉）
  const homeRes = await run('echo $HOME');
  HOME = homeRes.out.trim();
  if (!HOME) throw new Error('拿不到远程 $HOME');
  console.log('  HOME =', HOME);

  for (const f of FIXTURES) await run(`tmux kill-session -t hermes-${f.profile} 2>/dev/null; true`);

  for (const f of FIXTURES) {
    await writeShim(f.profile, f.body);
    /*
     * 关键点（踩过的坑）：
     *   1. 不能用 exec —— exec 让 shim 替代 shell，进程一退会话就没了
     *   2. 用绝对路径，别用 ~ 或 $HOME —— 多层引号里它们会被吃掉，
     *      结果起了个空 shell，画面永远是空的
     */
    await run(`tmux new -d -s hermes-${f.profile} -c "${HOME}" "${HOME}/.local/bin/${f.profile}" 2>&1 || true`);
  }
  await new Promise((r) => setTimeout(r, 3000));

  const ls = await run('tmux ls 2>&1');
  console.log(ls.out.trim());

  // 立刻校验画面有没有出来（shim 刚启动时画面还是空的，多等一会儿）
  await new Promise((r) => setTimeout(r, 2000));
  for (const f of FIXTURES) {
    // 注意：这里不能接 | tail —— capture-pane 走 pty，套管道会返回空
    const cap = await run(`tmux capture-pane -p -J -t hermes-${f.profile} 2>/dev/null`);
    const text = cap.out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-2)
      .join(' ');
    console.log(`  ${f.profile}: 画面${text ? '有内容 ✓' : '为空 ✗'} — "${text.slice(0, 50)}"`);
  }
}

async function status() {
  const res = await scanAgents(s);
  const agents = res.agents || [];
  console.log(`\n扫描到 ${agents.length} 个 agent：`);
  for (const a of agents) {
    const hit = FIXTURES.find((f) => a.tmuxSession === `hermes-${f.profile}`);
    const mark = hit ? (a.state === hit.expect ? '✓' : '✗') : ' ';
    const want = hit ? ` (期望 ${hit.expect})` : '';
    console.log(
      `  ${mark} ${String(a.label).padEnd(22)} state=${String(a.state).padEnd(9)}${want} cwd=${a.cwd || '-'}`
    );
  }

  console.log('\n=== fixture 校验 ===');
  let ok = 0;
  for (const f of FIXTURES) {
    const a = agents.find((x) => x.tmuxSession === `hermes-${f.profile}`);
    const got = a ? a.state : '缺失';
    const pass = got === f.expect;
    if (pass) ok += 1;
    console.log(`  ${pass ? '✓' : '✗'} ${f.profile.padEnd(8)} 期望=${f.expect.padEnd(8)} 实际=${got}`);
  }
  console.log(`\n${ok}/${FIXTURES.length} 通过`);
  if (ok !== FIXTURES.length) process.exitCode = 1;
}

async function clean() {
  console.log('清理…');
  const homeRes = await run('echo $HOME');
  const home = homeRes.out.trim() || '~';
  for (const f of FIXTURES) await run(`tmux kill-session -t hermes-${f.profile} 2>/dev/null; true`);
  // 删掉 shim，恢复 ~/.local/bin 原样
  for (const f of FIXTURES) await run(`rm -f "${home}/.local/bin/${f.profile}"`);
  const ls = await run('tmux ls 2>&1');
  console.log(ls.out.trim() || '(已无 tmux 会话)');
  const left = await run(`ls -1 "${home}/.local/bin" 2>/dev/null | grep -E '^agent(8|9|10|11)$' || echo '(shim 已清理)'`);
  console.log(left.out.trim());
}

c.on('ready', async () => {
  try {
    if (action === 'setup') await setup();
    else if (action === 'status') await status();
    else if (action === 'clean') await clean();
    else console.log('用法: setup | status | clean');
  } catch (err) {
    console.log('失败:', err.message);
    process.exitCode = 1;
  }
  c.end();
});
c.on('error', (e) => {
  console.log('连接失败', e.message);
  process.exit(1);
});
c.connect({ host: s.host, port: s.port, username: s.username, password: s.auth && s.auth.password });
