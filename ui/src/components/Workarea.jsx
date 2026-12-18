import React, { useRef } from 'react';
import { useApp, getState, openSession, splitPane, toast, activateTab } from '../store.js';
import TabBar from './TabBar.jsx';
import SplitView from './SplitView.jsx';
import Welcome from './Welcome.jsx';

/**
 * 拖放分屏（P1-2）：把标签页拖到某个窗格的边缘，就地拆出一个窗格。
 * 目标窗格 = 活动标签页的当前窗格；drop 区域分上下左右四个边。
 */
function dropZoneOf(event, rect) {
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  // 边缘 15% 判定方向；靠近角落优先水平/垂直
  if (x < 0.15) return 'left';
  if (x > 0.85) return 'right';
  if (y < 0.15) return 'top';
  if (y > 0.85) return 'bottom';
  return null;
}

export default function Workarea() {
  const s = useApp();
  const panesRef = useRef(null);

  const onTabDragOver = (event, tab) => {
    if (!event.dataTransfer || !event.dataTransfer.types.includes('myssh/tab')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    const rect = panesRef.current && panesRef.current.getBoundingClientRect();
    if (!rect) return;
    const zone = dropZoneOf(event, rect);
    const el = panesRef.current;
    el.classList.toggle('drop-left', zone === 'left');
    el.classList.toggle('drop-right', zone === 'right');
    el.classList.toggle('drop-top', zone === 'top');
    el.classList.toggle('drop-bottom', zone === 'bottom');
  };

  const onTabDrop = (event) => {
    event.preventDefault();
    const el = panesRef.current;
    if (el) el.classList.remove('drop-left', 'drop-right', 'drop-top', 'drop-bottom');
    const draggedId = event.dataTransfer.getData('myssh/tab');
    if (!draggedId) return;
    const st = getState();
    const dragged = st.tabs.find((t) => t.id === draggedId);
    if (!dragged) return;
    const session = dragged.panes && dragged.panes[0] && dragged.panes[0].session;
    if (!session) {
      toast('这个标签页还没有会话，无法拖拽分屏');
      return;
    }
    const rect = el && el.getBoundingClientRect();
    if (!rect) return;
    const zone = dropZoneOf(event, rect);
    if (!zone) return;

    // 目标窗格：活动标签页的当前窗格
    const targetTab = st.tabs.find((t) => t.id === st.activeTabId);
    const targetPane = targetTab && (targetTab.panes.find((p) => p.id === targetTab.activePaneId) || targetTab.panes[0]);
    if (!targetPane || !targetTab) {
      toast('没有可拆分的目标窗格');
      return;
    }
    // 拖过来的会话在本标签页里拆出一个窗格（复制会话配置）
    const direction = zone === 'left' || zone === 'right' ? 'row' : 'column';
    const before = zone === 'left' || zone === 'top';
    const split = splitPane(targetPane.id, direction, { before, session });
    if (split) {
      activateTab(targetTab.id);
      toast('已从拖拽的标签页拆分出窗格');
    }
  };

  return (
    <section id="workarea">
      {s.tabs.length !== 1 && <TabBar />}
      <div
        id="panes"
        ref={panesRef}
        onDragOver={(event) => {
          const active = s.tabs.find((t) => t.id === s.activeTabId);
          if (active) onTabDragOver(event, active);
        }}
        onDragLeave={() => {
          const el = panesRef.current;
          if (el) el.classList.remove('drop-left', 'drop-right', 'drop-top', 'drop-bottom');
        }}
        onDrop={onTabDrop}
      >
        {s.tabs.map((tab) => (
          <div key={tab.id} className={`tab-layout${tab.id === s.activeTabId ? ' active' : ''}`}>
            <SplitView tab={tab} node={tab.layout} tabActive={tab.id === s.activeTabId} />
          </div>
        ))}
      </div>
      {!s.tabs.length && <Welcome />}
    </section>
  );
}
