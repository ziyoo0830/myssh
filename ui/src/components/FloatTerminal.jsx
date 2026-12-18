import React, { useEffect, useRef, useState } from 'react';
import { TerminalSession } from '../lib/terminal.js';
import { closeFloatTerminal, getState, getTerminal } from '../store.js';
import Icon from './Icon.jsx';

/**
 * 浮动终端（P1-3）：应用内置顶的小终端窗格。
 * 打开时从当前活动窗格的会话克隆一份配置（同一主机/认证），新建一条独立
 * SSH 连接，因此不干扰原窗格的会话状态；可拖动、可缩放。
 */
export default function FloatTerminal() {
  const hostRef = useRef(null);
  const sessionRef = useRef(null);
  const [size, setSize] = useState({ width: 460, height: 280, x: 40, y: 60 });
  const [drag, setDrag] = useState(null);

  useEffect(() => {
    const st = getState();
    const sourcePaneId = st.floatTerminal && st.floatTerminal.paneId;
    const source = sourcePaneId ? getTerminal(sourcePaneId) : null;
    if (!source || !source.session) return undefined;
    const session = {
      ...source.session,
      // 独立连接，用独立 id，避免与源窗格冲突
      id: 'float_' + Math.random().toString(36).slice(2, 8),
    };
    const float = new TerminalSession(
      { id: session.id, session, paneId: null },
      hostRef.current,
      {}
    );
    sessionRef.current = float;
    float.connect();
    return () => {
      try {
        float.dispose();
      } catch {
        /* ignore */
      }
      if (sessionRef.current === float) sessionRef.current = null;
    };
    // 只挂载一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 拖动标题栏
  const onTitleDown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY, ox: size.x, oy: size.y };
    setDrag(start);
    const move = (e) => {
      setSize((prev) => ({
        ...prev,
        x: Math.max(0, start.ox + (e.clientX - start.x)),
        y: Math.max(0, start.oy + (e.clientY - start.y)),
      }));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setDrag(null);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  return (
    <div className="float-terminal" style={{ left: size.x, top: size.y, width: size.width, height: size.height }}>
      <div className="float-terminal-title" onMouseDown={onTitleDown} title="拖动移动，右下角缩放">
        <Icon name="terminal" />
        <span className="float-terminal-label">浮动终端</span>
        <button
          type="button"
          className="float-terminal-close"
          aria-label="关闭浮动终端"
          onClick={() => closeFloatTerminal()}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="float-terminal-host" ref={hostRef} />
      <div className="float-terminal-resize" aria-hidden="true" />
    </div>
  );
}
