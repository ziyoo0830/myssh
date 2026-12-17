import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  activePane,
  bindPaneSession,
  closeDialog,
  confirm as confirmDialog,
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

function formatUptime(seconds) {
  if (!seconds || seconds < 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`;
}

function notify(kind, agent) {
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

/**
 * Agent 状态面板（Ctrl+K）。
 * 目前接入了 Hermes 和常见终端 CLI agent；新的 agent 类型在
 * server/agent-providers.js 的 PROVIDERS 里加一项即可，这里不用改。
 */
export default function AgentStatusDialog({ dialog }) {
  useApp();
  const pane = activePane();
  const host = (pane && pane.session && pane.session.host) || '';
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [unread, setUnread] = useState(() => new Set());
  const [notifyState, setNotifyState] = useState(() => {
    if (typeof window === 'undefined' || typeof window.Notification !== 'function') return 'unsupported';
    return window.Notification.permission;
  });
  const tracker = useRef(null);
  if (!tracker.current) tracker.current = createTracker();

  const close = () => closeDialog(dialog.id, true);

  const load = useCallback(async () => {
    if (!host) {
      setError('请先打开一个到这个主机的会话');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/agents/scan?host=${encodeURIComponent(host)}`);
      // 接口可能返回非 JSON（例如桌面端后端没起来时的 503 文本），要给出可读的错误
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
      setData({ ...json, agents: agents.map((a) => ({ ...byId.get(a.name), ...a })) });

      if (events.length) {
        const marked = [];
        for (const event of events) {
          const agent = (json.agents || []).find((a) => a.id === event.name) || {};
          const name = agent.label || agent.name || event.name;
          toast(EVENT_TEXT[event.kind] ? EVENT_TEXT[event.kind](name) : `${name}: ${event.state}`);
          if (event.kind !== 'started') {
            marked.push(event.name);
            notify(event.kind, { ...agent, state: event.state });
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

  /** 停掉一个 agent：远端执行 tmux kill-session */
  const stop = async (agent) => {
    const label = agent.label || agent.name;
    const yes = await confirmDialog({
      title: `停止 ${label}？`,
      message: `会在服务器上执行 tmux kill-session -t ${agent.tmuxSession}。agent 里没保存的进度会丢失。`,
      okLabel: '停止',
      danger: true,
    });
    if (!yes) return;
    try {
      const res = await fetch('/api/agents/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host, session: agent.tmuxSession }),
      });
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`接口返回异常（HTTP ${res.status}）：${text.slice(0, 80)}`);
      }
      if (!res.ok) throw new Error(json.error || '停止失败');
      toast(`已停止 ${label}`);
      await load();
    } catch (err) {
      toast(`停止失败：${err.message}`);
    }
  };

  const agents = (data && data.agents) || [];
  const busy = agents.filter((a) => a.state === 'working').length;
  const waiting = agents.filter((a) => a.state === 'blocked' || a.state === 'errored').length;

  return (
    <DialogShell
      title={`Agent 状态 · ${host || '未选择主机'}`}
      width={680}
      onClose={close}
      closeReason={true}
      onBackdrop={close}
      footer={
        <>
          <span className="hermes-summary">
            {agents.length
              ? `${agents.length} 个 agent · ${busy} 个在干活${waiting ? ` · ${waiting} 个等你` : ''}`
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
      {error && <div className="hermes-error">{error}</div>}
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
      <ul className="hermes-list">
        {agents.map((agent) => (
          <li key={agent.id} className={`hermes-row ${agent.state}`}>
            <div className="hermes-head">
              <span className={`hermes-dot ${agent.state}`} aria-hidden="true">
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
                <button type="button" className="btn" onClick={() => attach(agent)} disabled={!agent.tmuxSession}>
                  前台
                </button>
                {agent.running && agent.tmuxSession && (
                  <button type="button" className="btn" onClick={() => stop(agent)} title="结束这个 tmux 会话">
                    停止
                  </button>
                )}
              </span>
            </div>
            {agent.preview && <pre className="hermes-preview">{agent.preview}</pre>}
          </li>
        ))}
      </ul>
    </DialogShell>
  );
}
