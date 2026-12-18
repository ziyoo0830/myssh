import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  activePane,
  bindPaneSession,
  closeDialog,
  confirm as confirmDialog,
  getState,
  prompt,
  splitPane,
  toast,
  useApp,
} from '../../store.js';
import DialogShell from './DialogShell.jsx';
import Icon from '../Icon.jsx';
import { getPrompts, savePrompt, removePrompt, touchPrompt } from '../../lib/prompts.js';
import { createTracker, formatAgo, STATE_ICON, STATE_LABEL } from '../../lib/agent-state.js';

const KIND_LABEL = {
  hermes: 'Hermes',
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

const EVENT_TEXT = {
  started: (name) => `${name} 开始干活`,
  finished: (name) => `${name} 干完了`,
  blocked: (name) => `${name} 在等你确认`,
  errored: (name) => `${name} 出错了`,
};

/** 分组顺序：需要人的放最前面 */
const GROUPS = [
  { id: 'needs', label: '需要你', hint: '确认框 / 报错' },
  { id: 'working', label: '进行中' },
  { id: 'snoozed', label: '已静默', hint: '后台继续跑，出事会自动回到上面', collapsedByDefault: true },
  { id: 'idle', label: '空闲' },
  { id: 'offline', label: '未启动' },
  { id: 'settled', label: '已完成', collapsedByDefault: true },
];

const SETTLED_KEY = 'myssh.settledAgents';
const SNOOZED_KEY = 'myssh.snoozedAgents';
const LAUNCH_KEY = 'myssh.agentLaunch';

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式下写不进去就算了 */
  }
}

function formatUptime(seconds) {
  if (!seconds || seconds < 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`;
}

function notifyAgent(kind, agent) {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') return;
  if (window.Notification.permission !== 'granted') return;
  const last = String(agent.preview || '').split('\n').filter((l) => l.trim()).pop() || '';
  try {
    new window.Notification(agent.label || agent.name, {
      body: `${STATE_LABEL[agent.state] || agent.state}${last ? `\n${last.slice(0, 80)}` : ''}`,
      silent: kind === 'started',
    });
  } catch {
    /* ignore */
  }
}

async function postAction(action, payload) {
  const res = await fetch(`/api/agents/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`接口返回异常（HTTP ${res.status}）：${text.slice(0, 80)}`);
  }
  if (!res.ok) throw new Error(json.error || '操作失败');
  return json;
}

/** 窗格画面和 agent 预览的相同行数，用来判断「这个窗格是不是这个 agent」 */
function scoreTail(tail, preview) {
  const lines = new Set((tail || []).map((line) => String(line || '').trim()).filter((line) => line.length > 3));
  if (!lines.size) return 0;
  let score = 0;
  for (const line of String(preview || '').split('\n')) {
    const text = line.trim();
    if (text.length > 3 && lines.has(text)) score += 1;
  }
  return score;
}

/**
 * 找出「当前窗格对应的那个 agent」，只用来高亮，不再收窄列表。
 *
 * 以前这里会把列表收窄到只剩一个 agent。问题是：同一台服务器上跑着 4 个
 * profile，按 Ctrl+K 却只能看到 1 个，还得切窗格才能看别的 —— 但它们本来
 * 就在同一台机器上，用户想看的是「这台服务器上的所有 agent」。
 *
 * 现在按服务器显示全部，只把当前窗格那个标出来。
 *
 * 匹配优先级：
 *   1) 窗格绑定了 tmux 会话（点「前台」进来）→ 直接按会话名对上
 *   2) 否则拿窗格最近画面和每个 agent 的 capture-pane 预览比对，取最像的
 *   3) 都对不上就没有高亮
 */
function pickCurrentAgent(agents, tmuxSession, tail) {
  if (tmuxSession) {
    const hit = agents.find((agent) => agent.tmuxSession === tmuxSession);
    if (hit) return { id: hit.id, label: hit.label || hit.name };
  }
  if (tail && tail.length) {
    const ranked = agents
      .map((agent) => ({ agent, score: scoreTail(tail, agent.preview) }))
      .sort((left, right) => right.score - left.score);
    if (ranked.length && ranked[0].score >= 2) {
      const agent = ranked[0].agent;
      return { id: agent.id, label: agent.label || agent.name };
    }
  }
  /*
   * 普通连接的窗格跑的是裸 shell，没绑定 tmux 会话，画面对不上任何 agent。
   * 这时如果这台服务器上只有一个 agent 在跑，那它显然就是眼前这个。
   */
  const running = agents.filter((agent) => agent.running);
  if (running.length === 1) {
    return { id: running[0].id, label: running[0].label || running[0].name };
  }
  return null;
}

/**
 * Agent 状态面板（Ctrl+K）。
 * 新的 agent 类型在 server/agent-providers.js 的 PROVIDERS 里加一项即可。
 */
export default function AgentStatusDialog({ dialog }) {
  useApp();
  const pane = activePane();
  /* 快捷键那边会带进「当前窗格」的信息，面板只显示这个窗格里的 agent */
  const focus = (dialog.props && dialog.props.focus) || null;
  const focusSession = (focus && focus.tmuxSession) || '';
  const focusTail = focus && Array.isArray(focus.tail) ? focus.tail : [];
  /*
   * 主机列表 = 当前窗口里连着的主机 + 会话管理器里保存的主机。
   * 加上后者，「没开窗格」的服务器也能被一起监控（多主机总览）。
   * 用会话 id 当 key：同一台机器上可能存了多个账号/端口的会话。
   */
  const hosts = useMemo(() => {
    const list = [];
    const add = (key, host, label) => {
      if (!key || !host || list.some((item) => item.key === key)) return;
      list.push({ key, host, label: label || host });
    };
    const tab = getState().tabs.find((t) => t.id === getState().activeTabId);
    for (const p of (tab && tab.panes) || []) {
      const session = p.session;
      if (session && session.host) add(session.id || `host:${session.host}`, session.host, session.name);
    }
    const saved = (getState().data && getState().data.sessions) || [];
    for (const session of saved) {
      if (session.host) {
        add(session.id, session.host, session.name || `${session.username || ''}@${session.host}`);
      }
    }
    return list;
  }, []);
  const [hostKey, setHostKey] = useState(() => {
    if (pane && pane.session && pane.session.host) {
      return pane.session.id || `host:${pane.session.host}`;
    }
    if (hosts.length > 1) return '*';
    return (hosts[0] && hosts[0].key) || '';
  });
  const fleet = hostKey === '*';
  const currentHost = hosts.find((item) => item.key === hostKey) || null;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [unread, setUnread] = useState(() => new Set());
  const [settled, setSettled] = useState(() => new Set(loadJson(SETTLED_KEY, [])));
  // 已静默：隐藏但后台继续跑；一旦 blocked/errored 会被强制拉回「需要你」
  const [snoozed, setSnoozed] = useState(() => new Set(loadJson(SNOOZED_KEY, [])));
  /* load() 里要用最新的 settled，但不想因为它的变化重建定时器 */
  const settledRef = useRef(settled);
  const [collapsed, setCollapsed] = useState(() => new Set(['settled', 'snoozed']));
  const [expanded, setExpanded] = useState(null); // 正在展开哪一行（发消息 / 启动）
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState('');
  const [launchCfg, setLaunchCfg] = useState(() => loadJson(LAUNCH_KEY, {}));
  // 可复用提示词：多条 profile 并行时，同一句话要发给不同 agent
  const [prompts, setPrompts] = useState(() => getPrompts());
  const [notifyState, setNotifyState] = useState(() => {
    if (typeof window === 'undefined' || typeof window.Notification !== 'function') return 'unsupported';
    return window.Notification.permission;
  });
  const tracker = useRef(null);
  if (!tracker.current) tracker.current = createTracker();

  const close = () => closeDialog(dialog.id, true);

  const persistSettled = (next) => {
    settledRef.current = next;
    setSettled(next);
    saveJson(SETTLED_KEY, [...next]);
  };

  /** 切换「静默」：隐藏但后台继续跑；出事（blocked/errored）会自动回到「需要你」 */
  const toggleSnooze = (agent) => {
    setSnoozed((prev) => {
      const next = new Set(prev);
      if (next.has(agent.id)) next.delete(agent.id);
      else next.add(agent.id);
      saveJson(SNOOZED_KEY, [...next]);
      return next;
    });
  };

  const load = useCallback(async () => {
    if (!fleet && !currentHost) {
      setError('请先打开一个到这个主机的会话');
      return;
    }
    setLoading(true);
    setError('');
    try {
      let json;
      if (fleet) {
        const res = await fetch('/api/agents/fleet');
        const text = await res.text();
        try {
          json = JSON.parse(text);
        } catch {
          throw new Error(`接口返回异常（HTTP ${res.status}）：${text.slice(0, 80)}`);
        }
        if (!res.ok) throw new Error(json.error || '探测失败');
        /*
         * 多主机时不同服务器上可能有同名 agent（都叫 agent2），
         * 所以 id 里带上主机，避免 tracker / 已读 / 归档互相串。
         */
        const failures = [];
        const merged = [];
        for (const item of json.hosts || []) {
          if (!item.ok) {
            failures.push({ host: item.host, label: item.label || item.host, error: item.error });
            continue;
          }
          const sessionKey = item.sessionId || item.host;
          for (const agent of item.agents || []) {
            merged.push({
              ...agent,
              host: item.host,
              hostLabel: item.label || item.host,
              hostKey: sessionKey,
              id: `${sessionKey}|${agent.id}`,
            });
          }
        }
        json = { ...json, agents: merged, failures, hostCount: (json.hosts || []).length };
      } else {
        const res = await fetch(`/api/agents/scan?host=${encodeURIComponent(currentHost.host)}`);
        const text = await res.text();
        try {
          json = JSON.parse(text);
        } catch {
          throw new Error(`接口返回异常（HTTP ${res.status}）：${text.slice(0, 80)}`);
        }
        if (!res.ok) throw new Error(json.error || '探测失败');
        /*
         * 不再把列表收窄到当前窗格那个 agent。
         * 同一台服务器上跑多个 profile 时，用户想看的是这台机器上的全部 agent；
         * 当前窗格对应的那个用 focusLabel 标出来即可。
         */
        const current = pickCurrentAgent(json.agents || [], focusSession, focusTail);
        json = {
          ...json,
          focusLabel: current ? current.label : '',
          focusAgentId: current ? current.id : '',
        };
      }

      const { agents, events } = tracker.current.update(
        (json.agents || []).map((a) => ({ ...a, name: a.id }))
      );
      const byId = new Map((json.agents || []).map((a) => [a.id, a]));
      // tracker 用 id 当 name 跟踪状态，这里合并回来时要还原成真实的 agent 名
      setData({
        ...json,
        agents: agents.map((tracked) => {
          const original = byId.get(tracked.name) || {};
          return { ...original, state: tracked.state, reason: tracked.reason, changed: tracked.changed, since: tracked.since, elapsed: tracked.elapsed, name: original.name || tracked.name, id: tracked.name };
        }),
      });

      // 干完的自动归档；重新开干就复活
      let settledChanged = false;
      const nextSettled = new Set(settledRef.current);
      for (const event of events) {
        if (event.kind === 'finished' && nextSettled.has(event.name) === false) {
          nextSettled.add(event.name);
          settledChanged = true;
        } else if (event.kind === 'started' && nextSettled.has(event.name)) {
          nextSettled.delete(event.name);
          settledChanged = true;
        }
      }
      if (settledChanged) persistSettled(nextSettled);

      if (events.length) {
        const marked = [];
        for (const event of events) {
          const agent = (json.agents || []).find((a) => a.id === event.name) || {};
          const name = agent.label || agent.name || event.name;
          toast(EVENT_TEXT[event.kind] ? EVENT_TEXT[event.kind](name) : `${name}: ${event.state}`);
          if (event.kind !== 'started') {
            marked.push(event.name);
            notifyAgent(event.kind, { ...agent, state: event.state });
          }
        }
        if (marked.length) {
          setUnread((prev) => {
            const merged = new Set(prev);
            marked.forEach((n) => merged.add(n));
            return merged;
          });
        }
      }
    } catch (err) {
      setError(err.message || '探测失败');
    } finally {
      setLoading(false);
    }
  }, [currentHost, fleet, focusSession, focusTail]);

  useEffect(() => {
    load();
    const timer = setInterval(load, fleet ? 6000 : 4000);
    return () => clearInterval(timer);
  }, [load, fleet]);

  const attach = (agent) => {
    if (!pane || !pane.session || !agent.tmuxSession) {
      toast('这个 agent 没有 tmux 会话，无法接管');
      return;
    }
    /*
     * 多主机总览里，agent 可能不在当前窗格那台机器上；
     * 这时用会话管理器里保存的同一台主机的配置去连，别用错密码。
     */
    let base = pane.session;
    if (agent.host && agent.host !== pane.session.host) {
      const saved = ((getState().data && getState().data.sessions) || []).find(
        (item) => item.host === agent.host
      );
      if (!saved) {
        toast(`没有保存 ${agent.host} 的会话，无法前台接入`);
        return;
      }
      base = saved;
    }
    const session = {
      ...base,
      name: agent.tmuxSession,
      startCommand: `tmux attach -t ${agent.tmuxSession}`,
    };
    setUnread((prev) => {
      const merged = new Set(prev);
      merged.delete(agent.id);
      return merged;
    });
    close();
    const created = splitPane(pane.id, 'row', { empty: true });
    if (!created) {
      toast('窗格数量已达上限');
      return;
    }
    bindPaneSession(created.id, session);
    toast(`正在右侧窗格接入 ${agent.label || agent.name}`);
  };

  const stop = async (agent) => {
    const label = agent.label || agent.name;
    const yes = await confirmDialog({
      title: `停止 ${label}？`,
      message: `会在服务器上执行 tmux kill-session -t ${agent.tmuxSession}。agent 里没保存的进度会丢失。`,
      okLabel: '停止',
      danger: true,
    });
    if (!yes) return;
    setBusy(agent.id);
    try {
      await postActionRaw('stop', {
        host: agent.host || (currentHost && currentHost.host) || '',
        session: agent.tmuxSession,
      });
      toast(`已停止 ${label}`);
      await load();
    } catch (err) {
      toast(`停止失败：${err.message}`);
    } finally {
      setBusy('');
    }
  };

  /** 一键审批：把确认框里的选项做成按钮 */
  const answer = async (agent, choice) => {
    const current = (agent.choices || []).find((c) => c.selected) || (agent.choices || [])[0] || {};
    setBusy(agent.id);
    try {
      await postActionRaw('answer', {
        host: agent.host || (currentHost && currentHost.host) || '',
        session: agent.tmuxSession,
        index: choice.index,
        current: current.index || 1,
      });
      toast(`已选择「${choice.label}」`);
      await load();
    } catch (err) {
      toast(`操作失败：${err.message}`);
    } finally {
      setBusy('');
    }
  };

  const sendMessage = async (agent, steer) => {
    const body = draft.trim();
    if (!body) return;
    setBusy(agent.id);
    try {
      await postActionRaw('send', {
        host: agent.host || (currentHost && currentHost.host) || '',
        session: agent.tmuxSession,
        text: body,
        steer,
        /*
         * answer vs task：
         *   agent 正在等你回答时（blocked），发出去的是「回答」，
         *   发完不应该把它当成「派了新任务」立刻移出「需要你」，
         *   要等状态真正跃迁（离开 blocked）才移。
         *   其余情况是派新任务。
         */
        mode: agent.state === 'blocked' ? 'answer' : 'task',
      });
      toast(steer ? '已打断并发送' : '已发送（会排队）');
      setDraft('');
      setExpanded(null);
      await load();
    } catch (err) {
      toast(`发送失败：${err.message}`);
    } finally {
      setBusy('');
    }
  };

  /** 一键把保存的提示词发给某个 agent。 */
  const sendPrompt = async (agent, item) => {
    if (!agent.tmuxSession) {
      toast('这个 agent 还没在运行');
      return;
    }
    setBusy(agent.id);
    try {
      await postActionRaw('send', {
        host: agent.host || (currentHost && currentHost.host) || '',
        session: agent.tmuxSession,
        text: item.text,
        // blocked 状态下这条是在「回答」，不是派新任务
        mode: agent.state === 'blocked' ? 'answer' : 'task',
      });
      touchPrompt(item.id);
      setPrompts(getPrompts());
      toast(`已发送「${item.label}」`);
      await load();
    } catch (err) {
      toast(`发送失败：${err.message}`);
    } finally {
      setBusy('');
    }
  };

  const launch = async (agent) => {
    const cfg = launchCfg[agent.id] || {};
    setBusy(agent.id);
    try {
      await postActionRaw('launch', {
        host: agent.host || (currentHost && currentHost.host) || '',
        agent: agent.name,
        cwd: cfg.cwd || '',
        permissionMode: cfg.permissionMode || 'default',
        worktree: Boolean(cfg.worktree),
      });
      toast(`已启动 ${agent.label || agent.name}`);
      setExpanded(null);
      await load();
    } catch (err) {
      toast(`启动失败：${err.message}`);
    } finally {
      setBusy('');
    }
  };

  /**
   * 一键重启：agent 退出 / 崩溃后用「原来的工作目录」重新拉起。
   * 优先用扫描到的工作目录，其次用用户保存的配置，最后留空（用 $HOME）。
   * 如果进程还在，会把它原来带的额外参数（--model 等）一并重放。
   */
  const restart = async (agent) => {
    const cfg = launchCfg[agent.id] || {};
    const cwd = agent.cwd || cfg.cwd || '';
    setBusy(agent.id);
    try {
      await postActionRaw('launch', {
        host: agent.host || (currentHost && currentHost.host) || '',
        agent: agent.name,
        cwd,
        permissionMode: cfg.permissionMode || 'default',
        worktree: Boolean(cfg.worktree),
        // 原样重放用户手动加的启动参数，避免重启后行为变化
        extraArgs: agent.cmdline || '',
      });
      const extra = agent.cmdline ? `，带 ${agent.cmdline}` : '';
      toast(`已重启 ${agent.label || agent.name}${cwd ? `（${cwd}）` : ''}${extra}`);
      setExpanded(null);
      await load();
    } catch (err) {
      toast(`重启失败：${err.message}`);
    } finally {
      setBusy('');
    }
  };

  const patchLaunchCfg = (id, patch) => {
    const next = { ...launchCfg, [id]: { ...(launchCfg[id] || {}), ...patch } };
    setLaunchCfg(next);
    saveJson(LAUNCH_KEY, next);
  };

  const agents = (data && data.agents) || [];
  /* 有 focus 时面板只属于当前窗格，标题直接用 agent / 会话名 */
  const focusedLabel = (data && data.focusLabel) || focusSession;

  const grouped = useMemo(() => {
    const map = { needs: [], working: [], snoozed: [], idle: [], offline: [], settled: [] };
    for (const agent of agents) {
      /*
       * 「需要你」永远优先：静默中的 agent 一旦 blocked / errored，
       * 必须强制回到「需要你」——静默只是不想看它，不是不想知道它出事。
       */
      if (agent.state === 'blocked' || agent.state === 'errored') map.needs.push(agent);
      else if (snoozed.has(agent.id)) map.snoozed.push(agent);
      else if (settled.has(agent.id) && agent.state === 'idle') map.settled.push(agent);
      else if (agent.state === 'working') map.working.push(agent);
      else if (agent.state === 'idle') map.idle.push(agent);
      else map.offline.push(agent);
    }
    // 需要你：确认框优先于报错
    map.needs.sort((a, b) => (a.state === 'blocked' ? -1 : 1) - (b.state === 'blocked' ? -1 : 1));
    return map;
  }, [agents, settled, snoozed]);

  const needs = grouped.needs.length;
  const working = grouped.working.length;

  const toggleGroup = (id) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderRow = (agent) => {
    const open = expanded === agent.id;
    const cfg = launchCfg[agent.id] || {};
    const isBusy = busy === agent.id;
    /* 当前窗格正在跑的就是这个 agent（只做高亮，不影响操作） */
    const isCurrent = Boolean(data && data.focusAgentId && data.focusAgentId === agent.id);
    /*
     * 等待确认的行直接把输入框展开：Clarify 这类提问没有编号选项，
     * 必须打字回答，藏在「发消息」按钮后面太绕。
     */
    const showCompose = agent.running && (open || agent.state === 'blocked');
    return (
      <li
        key={agent.id}
        /* current = 当前窗格正在跑的这个 agent，加个边标让用户一眼看到 */
        className={`hermes-row ${agent.state}${isCurrent ? ' current' : ''}`}
      >
        <div className="hermes-head">
          <span className={`hermes-dot ${agent.state}`} aria-hidden="true" title={agent.reason || ''}>
            <Icon name={STATE_ICON[agent.state] || 'info'} />
          </span>
          <span className="hermes-name">{agent.label || agent.name}</span>
          {agent.kind !== 'hermes' && (
            <span className="hermes-kind">{KIND_LABEL[agent.kind] || agent.kind}</span>
          )}
          {fleet && (
            <span className="hermes-hosttag" title={agent.host}>
              {agent.hostLabel || agent.host}
            </span>
          )}
          <span className={`hermes-state ${agent.state}`}>{STATE_LABEL[agent.state] || agent.state}</span>
          {agent.state === 'working' && <span className="hermes-pulse" aria-hidden="true" />}
          {agent.since ? <span className="hermes-up">{formatAgo(agent.elapsed)}</span> : null}
          {agent.uptimeSeconds ? <span className="hermes-up">· 运行 {formatUptime(agent.uptimeSeconds)}</span> : null}
          {agent.cwd ? (
            <span className="hermes-cwd" title={`工作目录：${agent.cwd}（重启时用这个目录）`}>
              {agent.cwd.replace(/^.*\//, '') || '/'}
            </span>
          ) : null}
          {unread.has(agent.id) && <span className="hermes-new">有更新</span>}
          <span className="hermes-actions">
            {agent.running && agent.tmuxSession && (
              <>
                <button type="button" className="btn" onClick={() => attach(agent)}>
                  前台
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setExpanded(open ? null : agent.id)}
                  title="给这个 agent 追加指令"
                >
                  发消息
                </button>
                <button type="button" className="btn" onClick={() => stop(agent)} disabled={isBusy}>
                  停止
                </button>
                {/* 静默：收进「已静默」分组，但 agent 继续跑；出事会自动弹回来 */}
                <button
                  type="button"
                  className="btn"
                  onClick={() => toggleSnooze(agent)}
                  title={
                    snoozed.has(agent.id)
                      ? '取消静默，移回列表'
                      : '静默：收进「已静默」分组，但继续跑；遇确认框/报错会自动回到「需要你」'
                  }
                >
                  {snoozed.has(agent.id) ? '取消静默' : '静默'}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => restart(agent)}
                  disabled={isBusy}
                  title={`用相同工作目录重新拉起${agent.cwd ? `：${agent.cwd}` : ''}`}
                >
                  重启
                </button>
              </>
            )}
            {!agent.running && (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setExpanded(open ? null : agent.id)}
                  title="配置并启动"
                >
                  启动
                </button>
                {/* agent 已经退出：一键用原目录重新拉起 */}
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => restart(agent)}
                  disabled={isBusy}
                  title={`用相同工作目录重新拉起${agent.cwd ? `：${agent.cwd}` : ''}`}
                >
                  重启
                </button>
              </>
            )}
          </span>
        </div>

        {agent.question ? <div className="hermes-question">要执行：{agent.question}</div> : null}
        {agent.choices && agent.choices.length ? (
          <div className="hermes-choices">
            {agent.choices.map((choice) => (
              <button
                key={choice.index}
                type="button"
                className={`btn${choice.selected ? ' primary' : ''}`}
                onClick={() => answer(agent, choice)}
                disabled={isBusy}
              >
                {choice.index}. {choice.label}
              </button>
            ))}
          </div>
        ) : null}

        {showCompose ? (
          <div className="hermes-compose">
            <textarea
              value={draft}
              placeholder={agent.state === 'blocked' ? '回答它的问题，回车发送…' : '给这个 agent 发消息…'}
              onChange={(e) => setDraft(e.target.value)}
              rows={2}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage(agent, false);
                }
              }}
            />
            <div className="hermes-compose-actions">
              <button type="button" className="btn primary" onClick={() => sendMessage(agent, false)} disabled={isBusy || !draft.trim()}>
                发送
              </button>
              <button type="button" className="btn" onClick={() => sendMessage(agent, true)} disabled={isBusy || !draft.trim()} title="先按 Esc 打断当前轮次，再发送">
                打断并发送
              </button>
              {/* 把这段文字存成可复用提示词，下次一键选给任意 agent */}
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const text = draft.trim();
                  if (!text) {
                    toast('先输入内容再保存');
                    return;
                  }
                  const label = await prompt({
                    title: '保存为提示词',
                    label: '短标题（留空用正文开头）',
                    placeholder: '例如：检查部署状态',
                    value: '',
                    okLabel: '保存',
                  });
                  const item = savePrompt(text, label || '');
                  if (item) {
                    toast(`已保存提示词：${item.label}`);
                    setDraft('');
                  }
                }}
                disabled={isBusy || !draft.trim()}
                title="存为可复用提示词"
              >
                存为提示词
              </button>
            </div>
            {/* 已有提示词：点一下直接发，省得重复手打 */}
            {prompts.length ? (
              <div className="hermes-prompts">
                <span className="hermes-prompts-label">提示词</span>
                {prompts.slice(0, 6).map((item) => (
                  <span key={item.id} className="hermes-prompt-chip">
                    <button
                      type="button"
                      className="btn hermes-prompt-send"
                      onClick={() => sendPrompt(agent, item)}
                      disabled={isBusy}
                      title={item.text}
                    >
                      {item.label}
                    </button>
                    <button
                      type="button"
                      className="hermes-prompt-del"
                      onClick={() => {
                        removePrompt(item.id);
                        setPrompts(getPrompts());
                      }}
                      title="删除这条提示词"
                      aria-label={`删除提示词 ${item.label}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {open && !agent.running ? (
          <div className="hermes-compose">
            <label className="hermes-field">
              <span>工作目录</span>
              <input
                type="text"
                value={cfg.cwd || ''}
                placeholder="留空 = 默认目录，例如 ~/proj/web"
                onChange={(e) => patchLaunchCfg(agent.id, { cwd: e.target.value })}
              />
            </label>
            <label className="hermes-field">
              <span>权限</span>
              <select
                value={cfg.permissionMode || 'default'}
                onChange={(e) => patchLaunchCfg(agent.id, { permissionMode: e.target.value })}
              >
                <option value="default">默认（危险命令会问我）</option>
                <option value="yolo">全放行（--yolo，不再确认）</option>
                <option value="checkpoints">默认 + 文件检查点（--checkpoints）</option>
              </select>
            </label>
            <label className="hermes-check">
              <input
                type="checkbox"
                checked={Boolean(cfg.worktree)}
                onChange={(e) => patchLaunchCfg(agent.id, { worktree: e.target.checked })}
              />
              <span>在独立 git worktree 里跑（--worktree）</span>
            </label>
            <div className="hermes-compose-actions">
              <button type="button" className="btn primary" onClick={() => launch(agent)} disabled={isBusy}>
                启动
              </button>
            </div>
          </div>
        ) : null}

        {agent.preview && !(agent.choices && agent.choices.length) ? (
          <pre className="hermes-preview">{agent.preview}</pre>
        ) : null}
      </li>
    );
  };

  return (
    <DialogShell
      /* 标题按「服务器」走：面板列的是这台机器上的全部 agent，不是单个窗格 */
      title={`Agent 状态 · ${
        fleet ? '全部主机' : (currentHost && (currentHost.label || currentHost.host)) || '未选择主机'
      }`}
      width={720}
      resizable
      onClose={close}
      closeReason={true}
      onBackdrop={close}
      footer={
        <>
          <span className="hermes-summary">
            {agents.length
              ? `${fleet ? `${(data && data.hostCount) || hosts.length} 台主机 · ` : ''}${agents.length} 个 agent · ${needs} 个等你 · ${working} 个在干活`
              : ''}
          </span>
          <button type="button" className="btn" onClick={load} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
          <button type="button" className="btn primary" onClick={close}>
            关闭
          </button>
        </>
      }
    >
      {/* 状态图例：把「语义状态点」的含义摆出来，用户不用猜颜色 */}
      <div className="hermes-legend" aria-label="状态图例">
        {[
          ['working', '工作中'],
          ['blocked', '等待输入'],
          ['idle', '空闲'],
          ['errored', '异常'],
          ['offline', '未启动'],
        ].map(([state, label]) => (
          <span key={state} className="hermes-legend-item">
            <span className={`hermes-dot ${state}`} aria-hidden="true">
              <Icon name={STATE_ICON[state] || 'info'} />
            </span>
            {label}
          </span>
        ))}
      </div>

      {error && <div className="hermes-error">{error}</div>}
      {!error && data && data.failures && data.failures.length ? (
        <div className="hermes-error">
          {data.failures.length} 台主机连不上：
          {data.failures
            .slice(0, 3)
            .map((item) => `${item.label || item.host}（${item.error}）`)
            .join('；')}
        </div>
      ) : null}
      {/* 有多台主机就始终给出切换条：面板是按服务器看 agent，不是按窗格 */}
      {hosts.length > 1 && (
        <div className="hermes-hosts">
          <span className="hermes-hosts-label">主机</span>
          <button
            type="button"
            className={`hermes-host${fleet ? ' active' : ''}`}
            title="扫描所有已保存的服务器"
            onClick={() => setHostKey('*')}
          >
            全部主机
          </button>
          {hosts.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`hermes-host${item.key === hostKey ? ' active' : ''}`}
              title={item.host}
              onClick={() => setHostKey(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      {focusedLabel ? (
        <div className="hermes-notify-tip">
          <span>
            当前窗格是 <b>{focusedLabel}</b>；这台服务器上的 agent 都列在下面，可以直接操作。
          </span>
        </div>
      ) : null}
      {!error && notifyState !== 'granted' && (
        <div className="hermes-notify-tip">
          <span>桌面通知没开：agent 干完或等你确认时，切走窗口就收不到提醒。</span>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              if (typeof window === 'undefined' || typeof window.Notification !== 'function') {
                toast('当前环境不支持桌面通知');
                return;
              }
              const result = await window.Notification.requestPermission();
              setNotifyState(result);
              if (result === 'granted') toast('桌面通知已开启');
              else toast('没有获得通知权限，可以在系统设置里手动允许');
            }}
          >
            开启通知
          </button>
        </div>
      )}
      {!error && !agents.length && !loading && (
        <div className="hermes-empty">
          {fleet ? '这些主机上没有发现正在运行的 agent' : '这台服务器上没有发现正在运行的 agent'}
        </div>
      )}

      {GROUPS.map((group) => {
        const list = grouped[group.id] || [];
        if (!list.length) return null;
        const isCollapsed = collapsed.has(group.id);
        return (
          <section key={group.id} className={`hermes-group ${group.id}`}>
            <button type="button" className="hermes-group-head" onClick={() => toggleGroup(group.id)}>
              <span className="hermes-group-title">{group.label}</span>
              <span className="hermes-group-count">{list.length}</span>
              {group.hint && (group.id === 'snoozed' || (needs > 0 && group.id === 'needs')) ? (
                <span className="hermes-group-hint">{group.hint}</span>
              ) : null}
              <span className="hermes-group-toggle">{isCollapsed ? '▸' : '▾'}</span>
            </button>
            {!isCollapsed && <ul className="hermes-list">{list.map(renderRow)}</ul>}
          </section>
        );
      })}
    </DialogShell>
  );
}

/** 统一的动作请求 */
async function postActionRaw(action, payload) {
  return postAction(action, payload);
}
