import React, { useEffect } from 'react';
import { useApp, init, getTerminal, applyTheme } from './store.js';
import CommandPalette from './components/CommandPalette.jsx';
import Workarea from './components/Workarea.jsx';
import AgentDetail from './components/AgentDetail.jsx';
import AgentAttention from './components/AgentAttention.jsx';
import StatusBar from './components/StatusBar.jsx';
import DialogHost from './components/DialogHost.jsx';
import ContextMenu from './components/ContextMenu.jsx';
import ToastHost from './components/ToastHost.jsx';
import { useShortcuts } from './lib/shortcuts.js';
import { startAgentMonitor } from './lib/agent-monitor.js';
// Loaded last so it can refine every component style below it.
import './macos.css';
import './crt.css';

/**
 * Applies settings.theme ("light" | "dark" | "system") to <html data-theme>.
 * For "system" the OS preference is tracked live so the UI follows it without
 * a reload. applyTheme() is idempotent and safe under StrictMode.
 */
function useTheme() {
  const s = useApp();
  const theme = s.settings.theme || 'system';
  useEffect(() => {
    applyTheme(theme);
    if (theme !== 'system' || typeof window === 'undefined' || !window.matchMedia) return undefined;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme('system');
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    }
    // Safari < 14
    if (typeof query.addListener === 'function') {
      query.addListener(onChange);
      return () => query.removeListener(onChange);
    }
    return undefined;
  }, [theme]);
}

export default function App() {
  const s = useApp();
  useTheme();
  useShortcuts();
  useEffect(() => {
    init();
  }, []);
  useEffect(() => startAgentMonitor(), []);
  useEffect(() => {
    const terminal = getTerminal();
    if (terminal) setTimeout(() => terminal.fit(), 20);
  }, [s.activeTabId]);
  return (
    <div id="app" className={s.settings.menuCollapsed ? 'menubar-collapsed' : ''}>
      {/* 会话面板已移除：打开会话用 Ctrl+K 命令面板或首页的会话列表 */}
      <main id="main">
        <Workarea />
        <AgentDetail />
      </main>
      {s.settings.showStatus && <StatusBar />}
      <DialogHost />
      <CommandPalette />
      <AgentAttention />
      <ContextMenu />
      <ToastHost />
    </div>
  );
}
