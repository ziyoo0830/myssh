/**
 * Agent 后台监控。
 *
 * 只要当前有窗格连着某台主机，就定期扫描这台主机上的所有 agent；
 * 状态跃迁时自动汇报：
 *   - 干完了（回到输入状态）→ 提醒你可以派下一个任务
 *   - 等你确认（确认框）    → 提醒你需要介入
 *   - 出错了               → 提醒你去看
 *
 * 多个 agent 同时变化时合并成一条提示，避免一次弹一堆。
 * 同时把「需要介入 / 正在干活」的数量写回 store，用于标题栏计数。
 */
import { createTracker } from './agent-state.js';
import { findPanesBySession, getState, setAgentSummary, showAgentNotice, toast } from '../store.js';

const TEXT = {
  finished: (name) => `${name} 干完了，等你派下一个任务`,
  blocked: (name) => `${name} 在等你确认`,
  errored: (name) => `${name} 出错了`,
};

const KIND_WEIGHT = { blocked: 3, errored: 2, finished: 1 };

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

function notify(title, body) {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') return;
  if (window.Notification.permission !== 'granted') return;
  try {
    new window.Notification(title, { body, silent: false });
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
    if (!hosts.length) {
      setAgentSummary({ needs: 0, working: 0 });
      return;
    }
    running = true;
    let needs = 0;
    let working = 0;
    try {
      for (const host of hosts) {
        try {
          const res = await fetch(`/api/agents/scan?host=${encodeURIComponent(host)}`);
          if (!res.ok) continue;
          const json = await res.json();
          const agentsIn = json.agents || [];
          for (const agent of agentsIn) {
            if (agent.state === 'blocked' || agent.state === 'errored') needs += 1;
            else if (agent.state === 'working') working += 1;
          }

          let tracker = trackers.get(host);
          if (!tracker) {
            tracker = createTracker();
            trackers.set(host, tracker);
          }
          const { events } = tracker.update(agentsIn.map((a) => ({ ...a, name: a.id })));
          const urgent = events.filter((e) => e.kind !== 'started');
          if (!urgent.length) continue;

          // 窗格内提示：每个 agent 单独弹，方便就地处理
          for (const event of urgent) {
            const agent = agentsIn.find((a) => a.id === event.name) || {};
            const label = agent.label || agent.name || event.name;
            const panes = findPanesBySession(host, agent.tmuxSession);
            for (const { pane } of panes) {
              showAgentNotice(pane.id, {
                kind: event.kind,
                text: TEXT[event.kind] ? TEXT[event.kind](label) : `${label}: ${agent.state}`,
                detail: String(agent.preview || '').split('\n').filter((l) => l.trim()).pop() || '',
              });
            }
          }

          // 全局提示：多个合并成一条
          if (urgent.length === 1) {
            const event = urgent[0];
            const agent = agentsIn.find((a) => a.id === event.name) || {};
            const label = agent.label || agent.name || event.name;
            const text = TEXT[event.kind] ? TEXT[event.kind](label) : `${label}: ${event.state}`;
            toast(`${text}（${host}）`);
            notify(`hermes-${agent.name || ''}`, text);
          } else {
            const names = urgent.map((e) => {
              const a = agentsIn.find((x) => x.id === e.name) || {};
              return a.name || e.name;
            });
            const worst = urgent.reduce(
              (acc, e) => (KIND_WEIGHT[e.kind] > KIND_WEIGHT[acc] ? e.kind : acc),
              urgent[0].kind
            );
            const verb = worst === 'blocked' ? '在等你确认' : worst === 'errored' ? '出错了' : '干完了';
            toast(`${urgent.length} 个 agent ${verb}（${host}）：${names.slice(0, 3).join('、')}${names.length > 3 ? '…' : ''}`);
            notify(`${urgent.length} 个 agent ${verb}`, `${host}\n${names.join('、')}`);
          }
        } catch {
          /* 单台主机失败不影响其它主机 */
        }
      }
    } finally {
      setAgentSummary({ needs, working });
      running = false;
    }
  };

  const timer = setInterval(tick, 5000);
  return () => clearInterval(timer);
}
