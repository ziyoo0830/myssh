import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  activatePane,
  activateTab,
  activePane,
  bindPaneSession,
  closeDialog,
  confirm as confirmDialog,
  getLiveAgents,
  getState,
  prompt,
  splitPane,
  subscribe,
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
  /*
   * 面板只汇总「当前打开的所有窗格」里的 agent。
   *
   * 没有多主机总览了：数据来自窗格终端收到的 OSC 7501，
   * 只有真的在窗格里跑着 hermes 的才有状态可看。
   */
  const hosts = [];
  const fleet = false;
  const currentHost = pane && pane.session ? { host: pane.session.host, label: pane.session.name } : null;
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

  /**
   * 面板数据来自 store 里的 liveAgents —— 也就是各窗格里终端收到的 OSC 7501。
   *
   * 不再远程 SSH 进去扫 tmux：用户是直接在窗格里跑 hermes agent2 的，
   * agent 自己会通过 OSC 7501 上报状态，比抓画面准，也不用多开连接。
   */
  const load = useCallback(() => {
    const live = getLiveAgents();
    setData({
      agents: live.map((a) => ({
        id: a.paneId,
        name: a.label || a.kind,
        label: a.label || a.kind,
        kind: a.kind,
        state: a.state,
        stateLabel: a.stateLabel,
        message: a.message || '',
        running: true,
        host: a.host,
        hostLabel: a.username ? `${a.username}@${a.host}` : a.host,
        paneName: a.paneName,
        // 没有 tmuxSession：这些 agent 就在窗格里，点「前台」不需要再 attach
        tmuxSession: '',
      })),
    });
  }, []);

  useEffect(() => {
    load();
    /*
     * store 每次变动（OSC 上报会触发 emit）就重读一遍。
     * 比轮询快，也不会空转。
     */
    const unsubscribe = subscribe(() => load());
    return unsubscribe;
  }, [load]);

  /**
   * 跳到这个 agent 所在的窗格。
   *
   * 现在 agent 是用户直接在窗格里跑起来的（不用 tmux），
   * 所以「前台」就是把那个窗格切到前面，不是再开一个新连接 attach。
   */
  const attach = (agent) => {
    const s = getState();
    const tab = s.tabs.find((t) => t.panes.some((p) => p.id === agent.id));
    if (!tab) {
      toast('这个 agent 所在的窗格已经关掉了');
      return;
    }
    setUnread((prev) => {
      const merged = new Set(prev);
      merged.delete(agent.id);
      return merged;
    });
    activateTab(tab.id);
    activatePane(tab.id, agent.id);
    close();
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

  const agents = (data && data.agents) || [];
  /* 有 focus 时面板只属于当前窗格，标题直接用 agent / 会话名 */
  const focusedLabel = (data && data.focusLabel) || '';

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
              /*
               * Ctrl+K 只做汇总查看，不做操作。
               * 要干活请回到终端窗格 —— 那里有 agent 自己的界面。
               */
              <button type="button" className="btn" onClick={() => attach(agent)} title="在新窗格里接上这个 agent">
                前台
              </button>
            )}
            {!agent.running && (
              /* 未运行就什么都不用做：面板只负责告诉你它没在跑 */
              <span className="hermes-hint">未运行</span>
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

        {/*
         * 这里原本有「发消息 / 启动 / 权限配置」等操作区。
         * 按需求，Ctrl+K 只做汇总查看，不承担操作 ——
         * 要干活请回到终端窗格，那里有 agent 自己的界面。
         */}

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
          ['done', '已完成'],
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
