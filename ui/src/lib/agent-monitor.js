/**
 * Agent 后台监控（多主机）。
 *
 * 每 6 秒向 /api/agents/fleet 要一次「所有已保存主机」的 agent 状态
 * （服务端复用 SSH 连接，所以轮询不会把登录日志刷爆）。
 * 状态跃迁时自动汇报：
 *   - 干完了（回到输入状态）→ 提醒你可以派下一个任务
 *   - 等你确认（确认框）    → 提醒你需要介入
 *   - 出错了               → 提醒你去看
 *
 * 多台主机、多个 agent 同时变化时合并成一条提示，避免一次弹一堆。
 * 同时把「需要介入 / 正在干活」的数量写回 store，用于标题栏计数。
 */
import { createTracker } from './agent-state.js';
import { findPanesBySession, setAgentSummary, showAgentNotice, toast } from '../store.js';
import { api } from './remote.js';

const TEXT = {
  finished: (name) => `${name} 干完了，等你派下一个任务`,
  blocked: (name) => `${name} 在等你确认`,
  errored: (name) => `${name} 出错了`,
};

const VERB = {
  blocked: '在等你确认',
  errored: '出错了',
  finished: '干完了',
};

const KIND_WEIGHT = { blocked: 3, errored: 2, finished: 1 };
const HISTORY_KEY = 'myssh.agentHistory';

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const data = raw ? JSON.parse(raw) : [];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

/** P2-2 会话历史：记录一次 agent 状态跃迁（最多 200 条）。 */
function recordHistory(entry) {
  try {
    const list = loadHistory();
    list.unshift(entry);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 200)));
  } catch {
    /* ignore */
  }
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
    running = true;
    let needs = 0;
    let working = 0;
    try {
      const res = await fetch(api('/api/agents/fleet'));
      if (!res.ok) return;
      const json = await res.json();
      const hosts = (json.hosts || []).filter((item) => item.ok);
      const urgent = [];

      for (const hostResult of hosts) {
        const agentsIn = hostResult.agents || [];
        for (const agent of agentsIn) {
          if (agent.state === 'blocked' || agent.state === 'errored') needs += 1;
          else if (agent.state === 'working') working += 1;
        }

        const key = hostResult.sessionId || hostResult.host;
        let tracker = trackers.get(key);
        if (!tracker) {
          tracker = createTracker();
          trackers.set(key, tracker);
        }
        const { events } = tracker.update(agentsIn.map((agent) => ({ ...agent, name: agent.id })));
        for (const event of events) {
          if (event.kind === 'started') continue;
          const agent = agentsIn.find((item) => item.id === event.name) || {};
          recordHistory({
            at: Date.now(),
            kind: event.kind,
            state: event.state,
            agent: agent.name || event.name,
            label: agent.label || agent.name || event.name,
            host: hostResult.host,
            hostLabel: hostResult.label || hostResult.host,
          });
          urgent.push({
            event,
            agent,
            host: hostResult.host,
            hostLabel: hostResult.label || hostResult.host,
          });
        }
      }

      if (!urgent.length) return;

      // 窗格内提示：每个 agent 单独弹，方便就地处理
      for (const item of urgent) {
        const label = item.agent.label || item.agent.name || item.event.name;
        const panes = findPanesBySession(item.host, item.agent.tmuxSession);
        for (const { pane } of panes) {
          showAgentNotice(pane.id, {
            kind: item.event.kind,
            text: TEXT[item.event.kind] ? TEXT[item.event.kind](label) : `${label}: ${item.event.state}`,
            detail: String(item.agent.preview || '').split('\n').filter((line) => line.trim()).pop() || '',
          });
        }
      }

      // 全局提示：跨主机、跨 agent 合并成一条
      if (urgent.length === 1) {
        const item = urgent[0];
        const label = item.agent.label || item.agent.name || item.event.name;
        const text = TEXT[item.event.kind] ? TEXT[item.event.kind](label) : `${label}: ${item.event.state}`;
        toast(`${text}（${item.hostLabel}）`);
        notify(`hermes-${item.agent.name || ''}`, `${text}\n${item.hostLabel}`);
        return;
      }

      const names = urgent.map((item) => item.agent.name || item.event.name);
      const hostsInvolved = [...new Set(urgent.map((item) => item.hostLabel))];
      const worst = urgent.reduce(
        (acc, item) => (KIND_WEIGHT[item.event.kind] > KIND_WEIGHT[acc] ? item.event.kind : acc),
        urgent[0].event.kind
      );
      const verb = VERB[worst] || '有变化';
      const where = hostsInvolved.length > 1 ? `${hostsInvolved.length} 台主机` : hostsInvolved[0];
      toast(
        `${urgent.length} 个 agent ${verb}（${where}）：${names.slice(0, 3).join('、')}${names.length > 3 ? '…' : ''}`
      );
      notify(`${urgent.length} 个 agent ${verb}`, `${hostsInvolved.join('、')}\n${names.join('、')}`);
    } catch {
      /* 单次轮询失败不影响下一次 */
    } finally {
      setAgentSummary({ needs, working });
      running = false;
    }
  };

  const timer = setInterval(tick, 6000);
  return () => clearInterval(timer);
}

/** P2-2：读取 agent 会话历史（最近状态跃迁）。 */
export function getAgentHistory() {
  return loadHistory();
}

export function clearAgentHistory() {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify([]));
  } catch {
    /* ignore */
  }
}
