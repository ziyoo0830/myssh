import React from 'react';
import { closeAllTabs, openDialog, openSession, toast, useApp } from '../store.js';
import Icon from './Icon.jsx';

/** 退出程序：桌面版直接关窗口，浏览器版只能尽量关掉标签页。 */
function quitApp() {
  const api = typeof window !== 'undefined' ? window.__mysshWindow : null;
  if (api && api.active) {
    api.close();
    return;
  }
  try {
    closeAllTabs();
  } catch {
    /* ignore */
  }
  try {
    window.close();
  } catch {
    /* ignore */
  }
  toast('浏览器不允许脚本关闭窗口，请直接关闭这个标签页');
}

/** 首页只放最常用的几条，一条一行。 */
const TIPS = [
  [['Ctrl', 'N'], '新建会话'],
  [['Alt', 'Q'], '快速连接'],
  [['Ctrl', 'B'], '显示 / 隐藏侧边栏'],
  [['Ctrl', 'K'], '命令面板'],
  [['Ctrl', 'Tab'], '切换标签页'],
  [['Ctrl', 'Shift', 'C'], '复制'],
  [['Ctrl', 'Shift', 'V'], '粘贴'],
  [['Ctrl', 'Shift', 'D'], '左右分屏'],
  [['Ctrl', 'F'], '查找'],
  [['F11'], '全屏'],
];

/**
 * onPick 存在 = 渲染在空白窗格里：此时「退出」只关掉这个窗格；
 * 否则是软件首页，「退出」关闭整个程序。
 */
export default function Welcome({ onPick, onExit }) {
  const s = useApp();
  const sessions = (s.data && s.data.sessions) || [];
  const shown = sessions.slice(0, 6);
  return (
    <div id="welcome">
      <div className="welcome-card">
        <div className="welcome-logo">
          <Icon name="app" />
        </div>
        <h1>MySSH</h1>
        <div className="welcome-actions">
          <button className="btn primary" onClick={() => openDialog('quick-connect')}>
            快速连接…
          </button>
          <button className="btn" onClick={() => openDialog('properties', { session: null })}>
            新建会话…
          </button>
          <button className="btn" onClick={onExit || quitApp}>
            退出
          </button>
        </div>
        {/* 打开软件就能直接点已保存的会话，不用先去左侧找 */}
        <div className="welcome-sessions">
          <div className="welcome-tips-title">已保存的会话</div>
          {shown.length ? (
            <>
              <ul className="welcome-session-list">
                {shown.map((session) => (
                  <li key={session.id}>
                    <button
                      type="button"
                      className="welcome-session"
                      title={`${session.username}@${session.host}:${session.port}`}
                      onClick={() => (onPick ? onPick(session) : openSession(session))}
                    >
                      <span className="ws-icon">
                        <Icon name="monitor" />
                      </span>
                      <span className="ws-name">{session.name}</span>
                      {!String(session.name || '').includes(session.host) && (
                        <span className="ws-host">{`${session.host}:${session.port}`}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              {sessions.length > shown.length && (
                <div className="welcome-session-more">
                   {`还有 ${sessions.length - shown.length} 个会话，按 Ctrl+K 搜索打开`}
                </div>
              )}
            </>
          ) : (
            <div className="welcome-session-empty">还没有保存的会话，点上面的「新建会话…」添加。</div>
          )}
        </div>
        <div className="welcome-tips">
          <div className="welcome-tips-title">常用快捷键</div>
          <ul className="welcome-tips-list">
            {TIPS.map(([keys, label]) => (
              <li key={label}>
                <span className="tip-keys">
                  {keys.map((key, index) => (
                    <React.Fragment key={key}>
                      {index > 0 && <span className="tip-plus">+</span>}
                      <kbd>{key}</kbd>
                    </React.Fragment>
                  ))}
                </span>
                <span className="tip-label">{label}</span>
              </li>
            ))}
          </ul>
          <button type="button" className="welcome-more" onClick={() => openDialog('shortcuts')}>
            全部快捷键…
          </button>
        </div>
      </div>
    </div>
  );
}
