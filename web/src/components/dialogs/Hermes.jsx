import React, { useCallback, useEffect, useRef, useState } from 'react';
import { activePane, bindPaneSession, closeDialog, splitPane, toast, useApp } from '../../store.js';
import DialogShell from './DialogShell.jsx';
import Icon from '../Icon.jsx';

const STATE_LABEL = {
  working: '工作中',
  idle: '空闲',
  blocked: '等待输入',
  errored: '异常',
  offline: '未启动',
};

const ALERT_STATES = new Set(['blocked', 'errored']);

function stateIcon(state) {
  if (state === 'working') return 'bolt';
  if (state === 'blocked') return 'warning';
  if (state === 'errored') return 'close';
  if (state === 'idle') return 'monitor';
  return 'info';
}

function formatUptime(seconds) {
  if (!seconds || seconds < 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`;
  return `${m}m`;
}

/** 系统通知：有权限就弹，没有就只靠面板里的「有更新」标记。 */
function notifyAgents(list) {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') return;
  if (window.Notification.permission !== 'granted') return;
  for (const agent of list) {
    try {
      new window.Notification(`hermes-${agent.name}`, {
        body: `${STATE_LABEL[agent.state] || agent.state}${agent.preview ? `\n${agent.preview.split('\n').pop()}` : ''}`,
        silent: false,
      });
    } catch {
      /* ignore */
    }
  }
}

/**
 * Hermes 工作区：列出这台主机上的 hermes / agentN，显示状态与最近输出，
 * 一键把某个 agent 拉到前台（在 tmux 里 attach，断开也不丢）。
 */
export default function HermesDialog({ dialog }) {
  const s = useApp();
  const pane = activePane();
  const host = (pane && pane.session && pane.session.host) || '';
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [unread, setUnread] = useState(() => new Set());
  const prevStates = useRef({});
  /* 上一轮每个 agent 的画面，用来判断“有没有新输出” */
  const prevPreview = useRef({});

  const close = () => closeDialog(dialog.id, true);

  const load = useCallback(async () => {
    if (!host) {
      setError('请先打开一个到这个主机的会话');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/hermes?host=${encodeURIComponent(host)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '探测失败');
      // 服务端只给画面/进程，这里结合 CPU 与画面变化判断是否真的在干活
      const refined = (json.agents || []).map((agent) => {
        const before = prevPreview.current[agent.name];
        const changed = before !== undefined && before !== agent.preview;
        prevPreview.current[agent.name] = agent.preview;
        if (agent.state === 'offline' || agent.state === 'errored' || agent.state === 'blocked') return agent;
        const busy = Number(agent.cpu || 0) >= 1 || changed;
        return { ...agent, state: busy ? 'working' : 'idle' };
      });
      setData({ ...json, agents: refined });

      // 状态跃迁检测：变成「等待输入 / 异常」时提醒并打上未读标记
      const agents = json.agents || [];
      const next = {};
      const alerts = [];
      for (const agent of agents) {
        const before = prevStates.current[agent.name];
        next[agent.name] = agent.state;
        if (before && before !== agent.state && ALERT_STATES.has(agent.state)) alerts.push(agent);
      }
      prevStates.current = next;
      if (alerts.length) {
        setUnread((prev) => {
          const merged = new Set(prev);
          alerts.forEach((a) => merged.add(a.name));
          return merged;
        });
        alerts.forEach((a) => toast(`hermes-${a.name}：${STATE_LABEL[a.state] || a.state}`));
        notifyAgents(alerts);
      }
    } catch (err) {
      setError(err.message || '探测失败');
    } finally {
      setLoading(false);
    }
  }, [host]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const attach = (agent) => {
    if (!pane || !pane.session) return;
    const bin = `$HOME/.local/bin/${agent.name}`;
    const session = {
      ...pane.session,
      name: `hermes-${agent.name}`,
      startCommand:
        `tmux has-session -t hermes-${agent.name} 2>/dev/null || tmux new -d -s hermes-${agent.name} "${bin}"; ` +
        `tmux attach -t hermes-${agent.name}`,
    };
    setUnread((prev) => {
      const merged = new Set(prev);
      merged.delete(agent.name);
      return merged;
    });
    close();
    // 在当前标签页右侧开一个新窗格，而不是新标签页
    const created = splitPane(pane.id, 'row', { empty: true });
    if (!created) {
      toast('窗格数量已达上限');
      return;
    }
    bindPaneSession(created.id, session);
    toast(`正在右侧窗格接入 hermes-${agent.name}`);
  };

  const agents = (data && data.agents) || [];

  return (
    <DialogShell
      title={`Hermes 工作区 · ${host || '未选择主机'}`}
      width={640}
      onClose={close}
      closeReason={true}
      onBackdrop={close}
      footer={
        <>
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
      {!error && !agents.length && !loading && (
        <div className="hermes-empty">没有发现 hermes / agentN 命令（远端 ~/.local/bin）</div>
      )}
      <ul className="hermes-list">
        {agents.map((agent) => (
          <li key={agent.name} className={`hermes-row ${agent.state}`}>
            <div className="hermes-head">
              <span className={`hermes-dot ${agent.state}`} aria-hidden="true">
                <Icon name={stateIcon(agent.state)} />
              </span>
              <span className="hermes-name">{agent.name}</span>
              <span className={`hermes-state ${agent.state}`}>{STATE_LABEL[agent.state] || agent.state}</span>
              {agent.uptimeSeconds ? <span className="hermes-up">{formatUptime(agent.uptimeSeconds)}</span> : null}
              {unread.has(agent.name) && <span className="hermes-new">有更新</span>}
              <span className="hermes-actions">
                <button type="button" className="btn" onClick={() => attach(agent)}>
                  前台
                </button>
              </span>
            </div>
            {agent.preview && <pre className="hermes-preview">{agent.preview}</pre>}
          </li>
        ))}
      </ul>
    </DialogShell>
  );
}
