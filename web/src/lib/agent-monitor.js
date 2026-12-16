/**
 * Agent 后台监控。
 *
 * 只要当前有窗格跑着 hermes-*，就定期探测远端状态；
 * 当某个已经打开的 agent 从「工作中」变成「空闲/等你确认/出错」时，
 * 在它自己的窗格里弹一条提示（参考 herdr2 的窗口内提醒）。
 */
import { createTracker } from './agent-state.js';
import { findPanesBySession, getState, showAgentNotice } from '../store.js';

const TEXT = {
  finished: (name) => `${name} 干完了，回到输入状态`,
  blocked: (name) => `${name} 在等你确认`,
  errored: (name) => `${name} 出错了`,
};

/** 有 hermes 窗格的主机（没有就不探测，避免无谓的 SSH） */
function watchedHosts() {
  const hosts = new Set();
  for (const tab of getState().tabs) {
    for (const pane of tab.panes) {
      const session = pane.session;
      if (!session || !session.host) continue;
      if (/^hermes-/.test(session.name || '')) hosts.add(session.host);
    }
  }
  return [...hosts];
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
            if (event.kind === 'started') continue;
            const agent = agentsIn.find((a) => a.id === event.name) || {};
            const panes = findPanesBySession(host, agent.tmuxSession);
            for (const { pane } of panes) {
              showAgentNotice(pane.id, {
                kind: event.kind,
                text: TEXT[event.kind] ? TEXT[event.kind](agent.label || agent.name) : `${agent.label || event.name}: ${event.state}`,
                detail: String(agent.preview || '')
                  .split('\n')
                  .filter((l) => l.trim())
                  .pop() || '',
              });
            }
          }
        } catch (err) {
          console.debug('[monitor] error', String(err && err.message));
        }
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, 5000);
  return () => clearInterval(timer);
}
