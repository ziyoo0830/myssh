import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  activePane,
  bindPaneSession,
  closeDialog,
  confirm as confirmDialog,
  getState,
  splitPane,
  toast,
  useApp,
} from '../../store.js';
import DialogShell from './DialogShell.jsx';
import Icon from '../Icon.jsx';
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
  { id: 'idle', label: '空闲' },
  { id: 'offline', label: '未启动' },
  { id: 'settled', label: '已完成', collapsedByDefault: true },
];

const SETTLED_KEY = 'myssh.settledAgents';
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

/**
 * Agent 状态面板（Ctrl+K）。
 * 新的 agent 类型在 server/agent-providers.js 的 PROVIDERS 里加一项即可。
 */
export default function AgentStatusDialog({ dialog }) {
  useApp();
  const pane = activePane();
  /*
   * 默认跟随「当前窗格」的主机：不同服务器上的 agent 名字各不相同，
   * 但同一个窗口里可能同时连着好几台，所以再给一个主机切换条。
   */
  const hosts = useMemo(() => {
    const list = [];
    const tab = getState().tabs.find((t) => t.id === getState().activeTabId);
    for (const p of (tab && tab.panes) || []) {
      const h = p.session && p.session.host;
      if (h && !list.some((x) => x.host === h)) list.push({ host: h, label: p.session.name || h });
    }
    return list;
  }, []);
  const [host, setHost] = useState(() => (pane && pane.session && pane.session.host) || '');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [unread, setUnread] = useState(() => new Set());
  const [settled, setSettled] = useState(() => new Set(loadJson(SETTLED_KEY, [])));
  /* load() 里要用最新的 settled，但不想因为它的变化重建定时器 */
  const settledRef = useRef(settled);
  const [collapsed, setCollapsed] = useState(() => new Set(['settled']));
  const [expanded, setExpanded] = useState(null); // 正在展开哪一行（发消息 / 启动）
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState('');
  const [launchCfg, setLaunchCfg] = useState(() => loadJson(LAUNCH_KEY, {}));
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

  const load = useCallback(async () => {
    if (!host) {
      setError('请先打开一个到这个主机的会话');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/agents/scan?host=${encodeURIComponent(host)}`);
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`接口返回异常（HTTP ${res.status}）：${text.slice(0, 80)}`);
      }
      if (!res.ok) throw new Error(json.error || '探测失败');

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
  }, [host]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [load]);

  const attach = (agent) => {
    if (!pane || !pane.session || !agent.tmuxSession) {
      toast('这个 agent 没有 tmux 会话，无法接管');
      return;
    }
    const session = {
      ...pane.session,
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
      await postActionRaw('stop', { host, session: agent.tmuxSession });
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
        host,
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
      await postActionRaw('send', { host, session: agent.tmuxSession, text: body, steer });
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

  const launch = async (agent) => {
    const cfg = launchCfg[agent.id] || {};
    setBusy(agent.id);
    try {
      await postActionRaw('launch', {
        host,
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

  const patchLaunchCfg = (id, patch) => {
    const next = { ...launchCfg, [id]: { ...(launchCfg[id] || {}), ...patch } };
    setLaunchCfg(next);
    saveJson(LAUNCH_KEY, next);
  };

  const agents = (data && data.agents) || [];

  const grouped = useMemo(() => {
    const map = { needs: [], working: [], idle: [], offline: [], settled: [] };
    for (const agent of agents) {
      if (settled.has(agent.id) && agent.state === 'idle') map.settled.push(agent);
      else if (agent.state === 'blocked' || agent.state === 'errored') map.needs.push(agent);
      else if (agent.state === 'working') map.working.push(agent);
      else if (agent.state === 'idle') map.idle.push(agent);
      else map.offline.push(agent);
    }
    // 需要你：确认框优先于报错
    map.needs.sort((a, b) => (a.state === 'blocked' ? -1 : 1) - (b.state === 'blocked' ? -1 : 1));
    return map;
  }, [agents, settled]);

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
    /*
     * 等待确认的行直接把输入框展开：Clarify 这类提问没有编号选项，
     * 必须打字回答，藏在「发消息」按钮后面太绕。
     */
    const showCompose = agent.running && (open || agent.state === 'blocked');
    return (
      <li key={agent.id} className={`hermes-row ${agent.state}`}>
        <div className="hermes-head">
          <span className={`hermes-dot ${agent.state}`} aria-hidden="true" title={agent.reason || ''}>
            <Icon name={STATE_ICON[agent.state] || 'info'} />
          </span>
          <span className="hermes-name">{agent.label || agent.name}</span>
          {agent.kind !== 'hermes' && (
            <span className="hermes-kind">{KIND_LABEL[agent.kind] || agent.kind}</span>
          )}
          <span className={`hermes-state ${agent.state}`}>{STATE_LABEL[agent.state] || agent.state}</span>
          {agent.state === 'working' && <span className="hermes-pulse" aria-hidden="true" />}
          {agent.since ? <span className="hermes-up">{formatAgo(agent.elapsed)}</span> : null}
          {agent.uptimeSeconds ? <span className="hermes-up">· 运行 {formatUptime(agent.uptimeSeconds)}</span> : null}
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
              </>
            )}
            {!agent.running && (
              <button
                type="button"
                className="btn"
                onClick={() => setExpanded(open ? null : agent.id)}
                title="配置并启动"
              >
                启动
              </button>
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
            </div>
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
      title={`Agent 状态 · ${host || '未选择主机'}`}
      width={720}
      resizable
      onClose={close}
      closeReason={true}
      onBackdrop={close}
      footer={
        <>
          <span className="hermes-summary">
            {agents.length ? `${agents.length} 个 agent · ${needs} 个等你 · ${working} 个在干活` : ''}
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
      {error && <div className="hermes-error">{error}</div>}
      {hosts.length > 1 && (
        <div className="hermes-hosts">
          <span className="hermes-hosts-label">主机</span>
          {hosts.map((item) => (
            <button
              key={item.host}
              type="button"
              className={`hermes-host${item.host === host ? ' active' : ''}`}
              title={item.host}
              onClick={() => setHost(item.host)}
            >
              {item.host}
            </button>
          ))}
        </div>
      )}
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
        <div className="hermes-empty">这台主机上没有发现正在运行的 agent</div>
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
              {group.hint && needs > 0 && group.id === 'needs' ? (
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
