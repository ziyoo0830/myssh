import React, { useCallback, useEffect, useState } from 'react';
import { activatePane, activateTab, closeDialog, getLiveAgents, getState, subscribe, useApp } from '../../store.js';
import DialogShell from './DialogShell.jsx';
import Icon from '../Icon.jsx';
import { STATE_ICON, STATE_LABEL } from '../../lib/agent-state.js';

/**
 * Agent 状态表（Ctrl+K）。
 *
 * 只做一件事：把所有窗格里跑着的 agent 的当前状态列出来。
 * 不做操作、不做分组、不做历史 —— 要看细节就点「定位」跳回那个窗格。
 *
 * 数据来源：
 *   - 状态：窗格终端收到的 OSC 7501（hermes 自己上报的）
 *   - profile 名：用户敲的命令（因为 OSC 里只有 app=hermes，没有 profile）
 */
export default function AgentStatusDialog({ dialog }) {
  useApp();
  const close = () => closeDialog(dialog.id, true);
  const [rows, setRows] = useState([]);

  const load = useCallback(() => {
    const live = getLiveAgents();
    setRows(
      live.map((a) => ({
        paneId: a.paneId,
        profile: a.profile || a.label || 'hermes',
        state: a.state || 'idle',
        stateLabel: STATE_LABEL[a.state] || a.stateLabel || '空闲',
        host: a.host || '',
        username: a.username || '',
      }))
    );
  }, []);

  useEffect(() => {
    load();
    // OSC 上报会触发 store 的 emit，这里跟着重读，不用轮询
    return subscribe(() => load());
  }, [load]);

  /** 跳到这个 agent 所在的窗格 */
  const locate = (row) => {
    const s = getState();
    const tab = s.tabs.find((t) => t.panes.some((p) => p.id === row.paneId));
    if (!tab) return;
    activateTab(tab.id);
    activatePane(tab.id, row.paneId);
    close();
  };

  /* 表格按状态排序：异常的排最前，其次等你、干活、完成、空闲 */
  const ORDER = { errored: 0, blocked: 1, working: 2, done: 3, idle: 4, offline: 5 };
  const sorted = [...rows].sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9));

  return (
    <DialogShell
      title="Agent 状态"
      width={640}
      onClose={close}
      closeReason={true}
      onBackdrop={close}
      footer={
        <>
          <span className="agent-table-summary">
            {sorted.length ? `${sorted.length} 个 agent` : ''}
          </span>
          <button type="button" className="btn primary" onClick={close}>
            关闭
          </button>
        </>
      }
    >
      {!sorted.length ? (
        <div className="agent-table-empty">
          还没有 agent 在跑。在终端里输入 <code>agent2</code> 或 <code>hermes</code> 启动一个。
        </div>
      ) : (
        <table className="agent-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>状态</th>
              <th>主机</th>
              <th aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr key={row.paneId} className={row.state}>
                <td className="agent-table-name">{row.profile}</td>
                <td>
                  <span className={`agent-state ${row.state}`}>
                    <Icon name={STATE_ICON[row.state] || 'info'} />
                    {row.stateLabel}
                  </span>
                </td>
                <td className="agent-table-host">
                  {row.username ? `${row.username}@` : ''}
                  {row.host}
                </td>
                <td className="agent-table-action">
                  <button type="button" className="btn" onClick={() => locate(row)} title="跳到这个 agent 所在的窗格">
                    定位
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </DialogShell>
  );
}
