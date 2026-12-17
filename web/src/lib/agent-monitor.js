/**
 * Agent 后台监控。
 *
 * 只要当前有窗格连着某台主机，就定期扫描这台主机上的所有 agent；
 * 状态跃迁时自动汇报：
 *   - 干完了（回到输入状态）→ 提醒你可以派下一个任务
 *   - 等你确认（确认框）    → 提醒你需要介入
 *   - 出错了               → 提醒你去看
 * 提示同时出现在：窗格内提示条（如果这个 agent 就在某个窗格里）+ 全局 toast + 系统通知。
 */
import { createTracker } from './agent-state.js';
import { findPanesBySession, getState, showAgentNotice, toast } from '../store.js';

const TEXT = {
  finished: (name) => `${name} 干完了，等你派下一个任务`,
  blocked: (name) => `${name} 在等你确认`,
  errored: (name) => `${name} 出错了`,
};

/** 有窗格的主机（同一台机器只扫一次，避免无谓的 SSH） */
function watchedHosts() {
  const hosts = new Set();
  for (const tab of getState().tabs) {
    for (const pane of tab.panes) {
      const session = pane.session;
      if (session && session.host) hosts.add(session.host);
    }
  }
  return [...hosts];
}

function notify(kind, agent) {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') return;
  if (window.Notification.permission !== 'granted') return;
  const last = String(agent.preview || '').split('\n').filter((l) => l.trim()).pop() || '';
  try {
    new window.Notification(`hermes-${agent.name}`, {
      body: `${TEXT[kind] ? TEXT[kind](agent.label || agent.name) : agent.state}${last ? `\n${last.slice(0, 80)}` : ''}`,
      silent: false,
    });
  } catch {
    /* ignore */
  }
}

export function startAgentMonitor() {
  const trackers = new Map();
  let running = false;

  const tick = async () => {
    if (running) return;
    const hosts = watchedHosts();
    if (!hosts.length) return;
    running = true;
    try {
      for (const host of hosts) {
        try {
          const res = await fetch(`/api/agents/scan?host=${encodeURIComponent(host)}`);
          if (!res.ok) continue;
          const json = await res.json();
          let tracker = trackers.get(host);
          if (!tracker) {
            tracker = createTracker();
            trackers.set(host, tracker);
          }
          const agentsIn = json.agents || [];
          const { events } = tracker.update(agentsIn.map((a) => ({ ...a, name: a.id })));
          for (const event of events) {
            // 开始干活不用打扰
            if (event.kind === 'started') continue;
            const agent = agentsIn.find((a) => a.id === event.name) || {};
            const label = agent.label || agent.name || event.name;
            const text = TEXT[event.kind] ? TEXT[event.kind](label) : `${label}: ${event.state}`;
            const detail =
              String(agent.preview || '')
                .split('\n')
                .filter((l) => l.trim())
                .pop() || '';

            toast(`${text}（${host}）`);
            notify(event.kind, agent);

            // 这个 agent 正在某个窗格里 → 再弹窗格内提示
            const panes = findPanesBySession(host, agent.tmuxSession);
            for (const { pane } of panes) {
              showAgentNotice(pane.id, { kind: event.kind, text, detail });
            }
          }
        } catch {
          /* 单台主机失败不影响其它主机 */
        }
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, 5000);
  return () => clearInterval(timer);
}
