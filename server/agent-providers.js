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
import { classify } from '../web/src/lib/agent-state.js';

const MARK = {
  profiles: '@@PROFILES',
  sessions: '@@SESSIONS',
  procs: '@@PROCS',
  panes: '@@PANES',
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
    const next = after.search(/@@(PROFILES|SESSIONS|PROCS|PANES|PREVIEW|END)/);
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
  return lines.slice(-8).join('\n');
}

function stateOf(preview, cpu, running) {
  return classify({ preview, cpu, running, changed: false }).state;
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
          cpu: proc ? proc.cpu : 0,
          uptimeSeconds: proc ? proc.etimes : null,
          state: running ? stateOf(preview, proc ? proc.cpu : 0, true) : 'offline',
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
