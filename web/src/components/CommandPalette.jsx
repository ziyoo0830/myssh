import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  activePane,
  closeActivePane,
  closeTab,
  getState,
  openDialog,
  findSession,
  openSession,
  setCommandOpen,
  setSidePanel,
  setSettings,
  setTheme,
  splitPane,
  toggleMenuCollapsed,
  useApp,
} from '../store.js';
import { runAction } from '../lib/menu-actions.js';
import { toggleSftp } from '../lib/sftp.js';
import Icon from './Icon.jsx';

/* Grouped, keyboard-driven command list (Spotlight / ⌘K style). */

const GROUPS = ['会话', '操作', '窗格', '代理'];

const THEME_LABEL = { system: '外观：跟随系统', light: '外观：浅色', dark: '外观：深色' };
const THEME_NEXT = { system: 'dark', dark: 'light', light: 'system' };
const THEME_SHORT = { system: '跟随系统', light: '浅色', dark: '深色' };

export default function CommandPalette() {
  const s = useApp();
  const open = Boolean(s.commandOpen);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  const theme = s.settings.theme || 'system';
  const pane = open ? activePane() : null;
  const tab = pane ? s.tabs.find((t) => t.id === pane.tabId) || null : null;
  const selectedSession =
    s.selectedKind === 'session' ? findSession(s.selectedId) : null;

  /* Every action is described by data; a fresh list is built per render so
   * labels / checked hints reflect the live store. */
  const commands = useMemo(() => {
    if (!open) return [];
    const items = [];
    const push = (group, entry) => items.push({ group, ...entry });

    push('会话', {
      id: 'hermes-workspace',
      label: 'Hermes 工作区…',
      icon: 'agent',
      hint: '查看并接入这台机器上的 hermes / agent2 / agent3…',
      run: () => openDialog('hermes'),
    });
    push('会话', {
      id: 'new-session',
      label: '新建会话…',
      icon: 'newSession',
      keys: ['Ctrl', 'N'],
      hint: '打开会话属性',
      run: () => runAction('new-session'),
    });
    push('会话', {
      id: 'quick-connect',
      label: '快速连接…',
      icon: 'bolt',
      keys: ['Alt', 'Q'],
      hint: selectedSession ? selectedSession.host : '输入主机 / 端口 / 认证',
      run: () => runAction('quick-connect'),
    });
    push('会话', {
      id: 'connect',
      label: selectedSession ? `连接所选会话：${selectedSession.name || selectedSession.host}` : '连接所选会话',
      icon: 'connect',
      hint: selectedSession ? `${selectedSession.username}@${selectedSession.host}` : '先在会话管理器中选择',
      run: () => {
        const current = getState();
        const session = current.selectedKind === 'session' ? findSession(current.selectedId) : null;
        if (session) {
          openSession({
            ...session,
            fontSize: session.fontSize || current.settings.fontSize,
            colorScheme: session.colorScheme || current.settings.scheme,
          });
        } else {
          runAction('quick-connect');
        }
      },
    });
    push('会话', {
      id: 'sftp',
      label: 'SFTP 文件传输',
      icon: 'sftp',
      keys: ['Ctrl', 'Shift', 'S'],
      hint: s.sftp.open ? '隐藏面板' : '显示面板',
      run: () => toggleSftp(),
    });
    push('会话', {
      id: 'properties',
      label: '会话属性…',
      icon: 'settings',
      hint: '查看 / 编辑当前会话',
      run: () => runAction('properties'),
    });

    push('操作', {
      id: 'toggle-menu',
      label: `菜单栏：${s.settings.menuCollapsed ? '展开' : '折叠'}`,
      icon: 'menu',
      keys: ['Ctrl', 'Shift', 'M'],
      hint: s.settings.menuCollapsed ? '当前为紧凑命令栏' : '当前为完整菜单',
      run: () => toggleMenuCollapsed(),
    });
    push('操作', {
      id: 'toggle-theme',
      label: `外观：切换到${THEME_SHORT[THEME_NEXT[theme]] || '深色'}`,
      icon: THEME_NEXT[theme] === 'light' ? 'sun' : 'moon',
      hint: THEME_LABEL[theme],
      run: () => setTheme(THEME_NEXT[theme]),
    });
    push('操作', {
      id: 'find',
      label: '在终端中查找…',
      icon: 'search',
      keys: ['Ctrl', 'F'],
      hint: 'xterm 搜索栏',
      run: () => runAction('find'),
    });
    push('操作', {
      id: 'clear',
      label: '清屏',
      icon: 'trash',
      hint: '清除当前终端显示',
      run: () => runAction('clear'),
    });

    push('窗格', {
      id: 'split-right',
      label: '左右分屏',
      icon: 'splitRight',
      keys: ['Ctrl', 'Shift', 'D'],
      hint: pane ? '在当前窗格右侧' : '需要活动窗格',
      disabled: !pane,
      run: () => runAction('split-right'),
    });
    push('窗格', {
      id: 'split-down',
      label: '上下分屏',
      icon: 'splitDown',
      keys: ['Ctrl', 'Shift', 'E'],
      hint: pane ? '在当前窗格下方' : '需要活动窗格',
      disabled: !pane,
      run: () => runAction('split-down'),
    });
    push('窗格', {
      id: 'close-pane',
      label: '关闭当前窗格',
      icon: 'close',
      keys: ['Ctrl', 'W'],
      hint: tab && tab.panes.length > 1 ? `${tab.panes.length} 个窗格` : '关闭当前标签页',
      disabled: !pane,
      run: () => closeActivePane(),
    });
    push('窗格', {
      id: 'close-tab',
      label: '关闭当前标签页',
      icon: 'close',
      hint: tab ? tab.title : '没有打开的标签页',
      disabled: !tab,
      run: () => closeTab(getState().activeTabId),
    });
    push('窗格', {
      id: 'next-tab',
      label: '下一个标签页',
      icon: 'chevronRight',
      keys: ['Ctrl', 'Tab'],
      hint: `${s.tabs.length} 个标签页`,
      disabled: s.tabs.length < 2,
      run: () => runAction('next-tab'),
    });
    push('窗格', {
      id: 'prev-tab',
      label: '上一个标签页',
      icon: 'chevronRight',
      keys: ['Ctrl', 'Shift', 'Tab'],
      hint: `${s.tabs.length} 个标签页`,
      disabled: s.tabs.length < 2,
      run: () => runAction('prev-tab'),
    });

    push('代理', {
      id: 'agent-center',
      label: '代理中心',
      icon: 'agent',
      hint: '远程监控 AI 代理',
      run: () => setSidePanel('agents'),
    });
    push('代理', {
      id: 'pane-panel',
      label: '窗格与代理状态',
      icon: 'terminal',
      hint: '查看所有窗格的代理状态',
      run: () => setSidePanel('panes'),
    });
    push('代理', {
      id: 'known-hosts',
      label: '主机密钥管理器…',
      icon: 'key',
      hint: '已知主机指纹',
      run: () => runAction('known-hosts'),
    });
    push('代理', {
      id: 'shortcuts',
      label: '键盘快捷键…',
      icon: 'info',
      hint: '查看全部快捷键',
      run: () => runAction('shortcuts'),
    });
    push('代理', {
      id: 'about',
      label: '关于 MySSH…',
      icon: 'app',
      hint: '版本与说明',
      run: () => runAction('about'),
    });
    push('代理', {
      id: 'help',
      label: '帮助…',
      icon: 'info',
      hint: '停靠、连接、分屏、文件传输',
      run: () => runAction('dock-help'),
    });
    push('代理', {
      id: 'settings',
      label: '偏好设置…',
      icon: 'settings',
      hint: '侧边栏与状态栏',
      run: () => runAction('settings'),
    });

    return items;
  }, [
    open,
    selectedSession,
    s.settings.showTree,
    s.settings.menuCollapsed,
    s.settings.theme,
    s.sftp.open,
    s.tabs.length,
    pane,
    tab,
    theme,
  ]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    const scored = [];
    for (const item of commands) {
      const label = item.label.toLowerCase();
      const hint = String(item.hint || '').toLowerCase();
      let score = -1;
      if (label.includes(needle)) score = label.startsWith(needle) ? 3 : 2;
      else if (hint.includes(needle)) score = 1;
      else if (item.group.toLowerCase().includes(needle)) score = 0;
      if (score >= 0) scored.push({ item, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((entry) => entry.item);
  }, [commands, query]);

  /* Reset the query whenever the palette opens. */
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setIndex(0);
    const timer = setTimeout(() => {
      if (inputRef.current) inputRef.current.focus();
    }, 20);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (index >= filtered.length) setIndex(filtered.length ? filtered.length - 1 : 0);
  }, [filtered, index]);

  /* Keep the highlighted row scrolled into view. */
  useEffect(() => {
    if (!open) return;
    const node = listRef.current && listRef.current.querySelector(`[data-cmd-index="${index}"]`);
    if (node && node.scrollIntoView) node.scrollIntoView({ block: 'nearest' });
  }, [index, open]);

  if (!open) return null;

  const close = () => setCommandOpen(false);

  const runAt = (i) => {
    const item = filtered[i];
    if (!item || item.disabled) return;
    close();
    item.run();
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      if (filtered.length) setIndex((i) => (i + 1) % filtered.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (filtered.length) setIndex((i) => (i - 1 + filtered.length) % filtered.length);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      runAt(index);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.code === 'KeyK') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  let flatIndex = 0;
  const groups = GROUPS.map((group) => ({
    title: group,
    items: filtered.filter((item) => item.group === group),
  })).filter((group) => group.items.length > 0);

  return (
    <div
      className="cmdk-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        onKeyDown={onKeyDown}
      >
        <div className="cmdk-search">
          <Icon name="search" className="cmdk-search-icon" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder="搜索会话、操作、窗格或代理…"
            aria-label="搜索命令"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
          />
          <span className="tb-kbd cmdk-esc">Esc</span>
        </div>
        <div className="cmdk-results" ref={listRef}>
          {!filtered.length && <div className="cmdk-empty">没有匹配的命令</div>}
          {groups.map((group) => (
            <div className="cmdk-group" key={group.title} role="group" aria-label={group.title}>
              <div className="cmdk-group-title">{group.title}</div>
              {group.items.map((item) => {
                const current = flatIndex++;
                const selected = current === index;
                return (
                  <button
                    type="button"
                    key={item.id}
                    data-cmd-index={current}
                    className={`cmdk-item${selected ? ' selected' : ''}${item.disabled ? ' disabled' : ''}`}
                    aria-disabled={item.disabled ? 'true' : undefined}
                    onMouseEnter={() => setIndex(current)}
                    onClick={() => runAt(current)}
                  >
                    <span className="cmdk-icon">
                      <Icon name={item.icon || 'terminal'} />
                    </span>
                    <span className="cmdk-label">{item.label}</span>
                    {item.hint && <span className="cmdk-hint">{item.hint}</span>}
                    {item.keys && (
                      <span className="cmdk-shortcut">
                        {item.keys.map((key) => (
                          <span className="tb-kbd" key={key}>
                            {key}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="cmdk-foot">
          <span className="cmdk-keys">
            <span className="cmdk-key">
              <span className="tb-kbd">↑</span>
              <span className="tb-kbd">↓</span>
              选择
            </span>
            <span className="cmdk-key">
              <span className="tb-kbd">↵</span>
              执行
            </span>
            <span className="cmdk-key">
              <span className="tb-kbd">Esc</span>
              关闭
            </span>
          </span>
          <span className="cmdk-count">{filtered.length} 个命令</span>
        </div>
      </div>
    </div>
  );
}
