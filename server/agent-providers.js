/**
 * Agent 探测与「提供方」注册表。
 *
 * 目标：Ctrl+K 弹出的状态面板不只认 hermes，还能认其它终端 agent
 * （Claude Code / Codex / OpenCode / Gemini CLI …）。以后要加新类型，
 * 只要在 PROVIDERS 里加一项，实现 detect(ctx) 即可，界面无需改动。
 *
 * ctx 是一次 SSH 探测拿到的公共数据：
 *   { profiles, sessions, procs, panes, previews }
 *   - profiles：~/.local/bin 下的 agent 包装脚本名（hermes / agent2 …）
 *   - sessions：tmux 会话（name / attached / activity / created）
 *   - procs   ：进程（pid / cpu / etimes / profile）
 *   - panes   ：tmux 窗格（session / pid / 前台命令，用来认 CLI agent）
 *   - previews：每个 tmux 会话最近若干行画面（session -> string）
 */
import { Client } from 'ssh2';
import { classify, extractChoices, extractQuestion } from './agent-state.js';

const MARK = {
  profiles: '@@PROFILES',
  sessions: '@@SESSIONS',
  procs: '@@PROCS',
  panes: '@@PANES',
  cpu: '@@CPU',
  preview: '@@PREVIEW',
  end: '@@END',
};

const PROBE_SCRIPT = [
  'BIN="$HOME/.local/bin"',
  `echo ${MARK.profiles}`,
  'ls -1 "$BIN" 2>/dev/null | grep -E "^(hermes|agent[0-9]+)$" | sort',
  `echo ${MARK.sessions}`,
  'tmux ls -F "#{session_name}|#{session_attached}|#{session_activity}|#{session_created}" 2>/dev/null',
  `echo ${MARK.procs}`,
  'ps -eo pid,pcpu,etimes,args 2>/dev/null | grep -E "hermes-agent/.hermes/bin/hermes|$BIN/(hermes|agent[0-9]+)" | grep -v grep',
  `echo ${MARK.panes}`,
  'tmux list-panes -a -F "#{session_name}|#{pane_pid}|#{pane_current_command}" 2>/dev/null',
  /*
   * ps 的 pcpu 是「进程生命周期平均值」，agent 干完活后还会挂着很高的旧值，
   * 所以这里采样两次 /proc/<pid>/stat 自己算瞬时占用。
   */
  `echo ${MARK.cpu}`,
  'HZ=$(getconf CLK_TCK 2>/dev/null || echo 100)',
  'echo "H $HZ"',
  'PIDS=$(ps -eo pid,args 2>/dev/null | grep -E "hermes-agent/.hermes/bin/hermes|$BIN/(hermes|agent[0-9]+)" | grep -v grep | grep -v "tmux new" | awk "{print \\$1}")',
  'for p in $PIDS; do echo "B $p $(awk "{print \\$14+\\$15}" /proc/$p/stat 2>/dev/null)"; done',
  'sleep 0.6',
  'for p in $PIDS; do',
  '  T=$(awk "{print \\$14+\\$15}" /proc/$p/stat 2>/dev/null)',
  '  PP=$(awk "/^PPid:/{print \\$2}" /proc/$p/status 2>/dev/null)',
  '  C=$(tr "\\000" " " < /proc/$p/cmdline 2>/dev/null)',
  '  echo "A $p $T $PP $C"',
  'done',
  `echo ${MARK.preview}`,
  'tmux ls -F "#{session_name}" 2>/dev/null | head -20 | while read -r s; do',
  '  echo "~~$s"',
  '  tmux capture-pane -p -J -t "$s" -S -14 2>/dev/null | tail -14',
  'done',
  `echo ${MARK.end}`,
].join('\n');

function execOnce(session, script, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let done = false;
    const finish = (err, out) => {
      if (done) return;
      done = true;
      try { client.end(); } catch { /* ignore */ }
      if (err) reject(err);
      else resolve(out);
    };
    client.on('ready', () => {
      client.exec(script, (err, stream) => {
        if (err) return finish(err);
        let out = '';
        stream.on('data', (d) => { out += d.toString('utf8'); });
        stream.stderr.on('data', (d) => { out += d.toString('utf8'); });
        stream.on('close', () => finish(null, out));
        return undefined;
      });
    });
    client.on('error', (e) => finish(e));
    client.connect({
      host: session.host,
      port: Number(session.port) || 22,
      username: session.username,
      password: session.auth && session.auth.password ? session.auth.password : undefined,
      readyTimeout: timeoutMs,
    });
  });
}

function sections(raw) {
  const get = (name) => {
    const start = raw.indexOf(name);
    if (start < 0) return '';
    const after = raw.slice(start + name.length);
    const next = after.search(/@@(PROFILES|SESSIONS|PROCS|PANES|CPU|PREVIEW|END)/);
    return next < 0 ? after : after.slice(0, next);
  };
  return {
    profiles: get(MARK.profiles).split('\n').map((l) => l.trim()).filter(Boolean),
    sessions: get(MARK.sessions)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, attached, activity, created] = line.split('|');
        return {
          name,
          attached: Number(attached) > 0,
          activity: Number(activity) * 1000 || 0,
          created: Number(created) * 1000 || 0,
        };
      }),
    procs: get(MARK.procs)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\s+/);
        const args = parts.slice(3).join(' ');
        const byFlag = args.match(/-p\s+([A-Za-z0-9_-]+)/);
        const byPath = args.match(/\/(hermes|agent[0-9]+)(?:\s|$)/);
        return {
          pid: Number(parts[0]),
          cpu: Number(parts[1]) || 0,
          etimes: Number(parts[2]),
          profile: byFlag ? byFlag[1] : byPath ? byPath[1] : '',
          args,
        };
      })
      .filter((p) => p.profile),
    panes: get(MARK.panes)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [session, pid, command] = line.split('|');
        return { session, pid: Number(pid), command: command || '' };
      }),
    /*
     * 瞬时 CPU：探测脚本采样两次 /proc/<pid>/stat，这里算差值。
     * 返回值形如 { pid: 23.4 }。
     */
    cpuByPid: (() => {
      const before = new Map();
      const after = new Map();
      const profiles = new Map();
      const parents = new Map();
      let hz = 100;
      for (const line of get(MARK.cpu).split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(/\s+/);
        if (parts[0] === 'H') {
          hz = Number(parts[1]) || 100;
        } else if (parts[0] === 'B') {
          before.set(Number(parts[1]), Number(parts[2]) || 0);
        } else if (parts[0] === 'A') {
          const pid = Number(parts[1]);
          after.set(pid, Number(parts[2]) || 0);
          parents.set(pid, Number(parts[3]) || 0);
          const cmd = parts.slice(4).join(' ');
          const byFlag = cmd.match(/-p\s+([A-Za-z0-9_-]+)/);
          const byPath = cmd.match(/\/(hermes|agent[0-9]+)(?:\s|$)/);
          profiles.set(pid, byFlag ? byFlag[1] : byPath ? byPath[1] : '');
        }
      }
      const out = {};
      for (const [pid, ticks] of after) {
        const prev = before.get(pid);
        if (prev === undefined) continue;
        // ticks 是 USER_HZ 单位，采样间隔 0.6 秒
        out[pid] = Math.max(0, ((ticks - prev) / hz / 0.6) * 100);
      }
      /*
       * 真正的计算在子进程里（hermes 的 python），
       * 所以按 profile 汇总时要把它的直接子进程也算进来。
       */
      const totalByProfile = {};
      for (const [pid, cpu] of Object.entries(out)) {
        const profile = profiles.get(Number(pid));
        if (!profile) continue;
        totalByProfile[profile] = (totalByProfile[profile] || 0) + cpu;
        for (const [childPid, parentPid] of parents) {
          if (parentPid === Number(pid) && out[childPid]) totalByProfile[profile] += out[childPid];
        }
      }
      return { byPid: out, profileOf: Object.fromEntries(profiles), totalByProfile };
    })(),
    previews: (() => {
      const map = {};
      let current = null;
      for (const line of get(MARK.preview).split('\n')) {
        if (line.startsWith('~~')) {
          current = line.slice(2).trim();
          map[current] = [];
        } else if (current) {
          map[current].push(line);
        }
      }
      return map;
    })(),
  };
}

/** 一次 SSH 拿到所有公共数据 */
export async function runProbe(session) {
  const raw = await execOnce(session, PROBE_SCRIPT);
  return { raw, ...sections(raw) };
}

/** 每个 tmux 会话最近几行画面 */
function previewOf(ctx, name) {
  const lines = (ctx.previews[name] || []).filter((l) => l.trim());
  return lines.slice(-24).join('\n');
}

function stateOf(preview, cpu, running) {
  return classify({ preview, cpu, running, changed: false });
}

/* ───────────────────────── 提供方注册表 ───────────────────────── */

/**
 * 已知的终端 CLI agent：按 tmux 窗格的前台命令识别。
 * 以后加新 agent，往这里加一行即可。
 */
const CLI_AGENTS = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini CLI',
  aider: 'Aider',
  goose: 'Goose',
  cursor: 'Cursor',
  qwen: 'Qwen Code',
  crush: 'Crush',
  amp: 'Amp',
};

export const PROVIDERS = [
  {
    id: 'hermes',
    label: 'Hermes',
    /** 包装脚本 hermes / agentN + tmux 会话 hermes-<name> */
    detect(ctx) {
      return ctx.profiles.map((name) => {
        const tmuxName = `hermes-${name}`;
        const sess = ctx.sessions.find((s) => s.name === tmuxName) || null;
        const proc = ctx.procs.find((p) => p.profile === name) || null;
        const preview = previewOf(ctx, tmuxName);
        const running = Boolean(sess) || Boolean(proc);
        // 瞬时 CPU（含子进程），比 ps 的平均值可靠
        const live = ctx.cpuByPid && ctx.cpuByPid.totalByProfile ? ctx.cpuByPid.totalByProfile[name] : undefined;
        const cpu = live !== undefined ? live : proc ? proc.cpu : 0;
        const verdict = running ? stateOf(preview, cpu, true) : { state: 'offline', reason: '没有进程也没有 tmux 会话' };
        const blocked = verdict.state === 'blocked';
        return {
          id: `hermes:${name}`,
          provider: 'hermes',
          kind: 'hermes',
          name,
          label: `hermes-${name}`,
          tmuxSession: tmuxName,
          inTmux: Boolean(sess),
          attached: Boolean(sess && sess.attached),
          running,
          pid: proc ? proc.pid : null,
          cpu: Math.round(cpu * 10) / 10,
          uptimeSeconds: proc ? proc.etimes : null,
          state: verdict.state,
          reason: verdict.reason,
          question: blocked ? extractQuestion(preview) : '',
          choices: blocked ? extractChoices(preview) : [],
          preview,
          lastActivity: sess ? sess.activity : null,
        };
      });
    },
  },
  {
    id: 'cli',
    label: '终端 Agent',
    /** 其它 CLI agent：看 tmux 窗格的前台命令 */
    detect(ctx) {
      const seen = new Set();
      const out = [];
      for (const pane of ctx.panes) {
        const cmd = (pane.command || '').toLowerCase();
        const kind = Object.keys(CLI_AGENTS).find((k) => cmd === k || cmd.startsWith(`${k}-`));
        if (!kind) continue;
        if (seen.has(pane.session)) continue;
        seen.add(pane.session);
        const preview = previewOf(ctx, pane.session);
        const proc = ctx.procs.find((p) => p.pid === pane.pid) || null;
        out.push({
          id: `cli:${pane.session}`,
          provider: 'cli',
          kind,
          name: pane.session,
          label: `${CLI_AGENTS[kind]}`,
          tmuxSession: pane.session,
          inTmux: true,
          attached: Boolean((ctx.sessions.find((s) => s.name === pane.session) || {}).attached),
          running: true,
          pid: pane.pid,
          cpu: proc ? proc.cpu : 0,
          uptimeSeconds: null,
          state: stateOf(preview, proc ? proc.cpu : 0, true),
          preview,
          lastActivity: null,
        });
      }
      return out;
    },
  },
];

/** 探测一台主机上所有提供方发现的 agent */
export async function scanAgents(session) {
  const ctx = await runProbe(session);
  const agents = [];
  const used = [];
  for (const provider of PROVIDERS) {
    try {
      const found = provider.detect(ctx);
      if (found.length) used.push({ id: provider.id, label: provider.label, count: found.length });
      agents.push(...found);
    } catch (err) {
      /* 单个提供方失败不影响其它 */
    }
  }
  return { providers: used, agents, sessions: ctx.sessions, raw: ctx.raw };
}

/**
 * 停掉一个 agent 的 tmux 会话（等价于 tmux kill-session -t <name>）。
 * 只允许合法的会话名，避免拼进 shell。
 */
export async function stopAgent(session, tmuxSession) {
  const name = String(tmuxSession || '');
  if (!/^[A-Za-z0-9._:-]+$/.test(name)) throw new Error('会话名不合法');
  const out = await execOnce(session, `tmux kill-session -t '${name}' 2>&1 || true`);
  return { ok: true, session: name, output: out.trim() };
}

/** tmux 里发一段字面文本（-l 保证特殊字符不被当按键解释） */
function sendKeysCmd(tmuxSession, text) {
  const escaped = JSON.stringify(String(text));
  return `tmux send-keys -t '${tmuxSession}' -l ${escaped}`;
}

/**
 * 给 agent 追加指令。
 * steer=true 时先打断当前轮次（Esc），再投递 —— 对应 herdr2 的 `--steer`。
 */
export async function sendToAgent(session, tmuxSession, text, options = {}) {
  const name = String(tmuxSession || '');
  if (!/^[A-Za-z0-9._:-]+$/.test(name)) throw new Error('会话名不合法');
  const body = String(text || '').trim();
  if (!body) throw new Error('消息不能为空');
  const steps = [];
  if (options.steer) {
    steps.push(`tmux send-keys -t '${name}' Escape`);
    steps.push('sleep 0.4');
  }
  steps.push(sendKeysCmd(name, body));
  steps.push('sleep 0.3');
  steps.push(`tmux send-keys -t '${name}' Enter`);
  await execOnce(session, steps.join('; '));
  return { ok: true, session: name, steer: Boolean(options.steer) };
}

/**
 * 在确认框里选一项（一键审批）。
 * 用方向键把光标挪到目标项再回车，比直接发数字更稳。
 */
export async function answerAgent(session, tmuxSession, options = {}) {
  const name = String(tmuxSession || '');
  if (!/^[A-Za-z0-9._:-]+$/.test(name)) throw new Error('会话名不合法');
  const target = Number(options.index);
  const current = Number(options.current) || 1;
  if (!Number.isFinite(target) || target < 1 || target > 9) throw new Error('选项序号不合法');
  const steps = [];
  const delta = target - current;
  const key = delta > 0 ? 'Down' : 'Up';
  for (let i = 0; i < Math.abs(delta); i += 1) steps.push(`tmux send-keys -t '${name}' ${key}`);
  if (steps.length) steps.push('sleep 0.2');
  steps.push(`tmux send-keys -t '${name}' Enter`);
  await execOnce(session, steps.join('; '));
  return { ok: true, session: name, index: target };
}

/** 启动一个新的 agent（可选工作目录 / 权限模式 / git worktree） */
export async function launchAgent(session, options = {}) {
  const agent = String(options.agent || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!agent) throw new Error('agent 名称不合法');
  const tmuxSession = `hermes-${agent}`;
  const flags = [];
  const mode = String(options.permissionMode || 'default');
  if (mode === 'yolo') flags.push('--yolo');
  else if (mode === 'checkpoints') flags.push('--checkpoints');
  if (options.worktree) flags.push('--worktree');
  const cwd = String(options.cwd || '').trim();
  const dirArg = cwd ? ` -c ${JSON.stringify(cwd)}` : '';
  const cmd = `"$HOME/.local/bin/${agent}"${flags.length ? ' ' + flags.join(' ') : ''}`;
  const script = [
    `tmux kill-session -t '${tmuxSession}' 2>/dev/null || true`,
    `tmux new -d -s '${tmuxSession}'${dirArg} ${JSON.stringify(cmd)} 2>&1 || true`,
    'sleep 1',
    `tmux has-session -t '${tmuxSession}' 2>/dev/null && echo STARTED || echo FAILED`,
  ].join('; ');
  const out = await execOnce(session, script);
  if (!out.includes('STARTED')) throw new Error('启动失败：' + out.trim().slice(0, 120));
  return { ok: true, session: tmuxSession, flags, cwd: cwd || null };
}
