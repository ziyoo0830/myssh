import React, { useState } from 'react';
import { closeDialog, setSettings, toast, useApp } from '../../store.js';
import { importThemeFromText } from '../../lib/themes.js';
import { runAction } from '../../lib/menu-actions.js';
import { getRemoteServer, setRemoteServer } from '../../lib/remote.js';
import DialogShell from './DialogShell.jsx';

const THEMES = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'crt', label: 'SecureCRT' },
  { value: 'tui', label: 'TUI（终端风）' },
];

/**
 * 偏好设置：状态栏开关与外观主题。
 * 每一项立即生效（写入 settings 并持久化），没有「确定 / 取消」的语义差异，
 * 所以底部只留一个「完成」。
 */
export default function SettingsDialog({ dialog }) {
  const s = useApp();
  const settings = s.settings || {};
  const close = () => closeDialog(dialog.id, true);
  const patch = (value) => setSettings(value);
  const [remote, setRemote] = useState(() => getRemoteServer());

  return (
    <DialogShell
      title="偏好设置"
      width={460}
      onClose={close}
      closeReason={true}
      onBackdrop={close}
      footer={
        <button type="button" className="btn primary" onClick={close}>
          完成
        </button>
      }
    >
      <div className="settings-group">
        <div className="settings-group-title">服务器</div>
        <label className="settings-row" htmlFor="setRemote">
          <span className="settings-label">
            远程服务器地址
            <small>填了则 UI 连接这台 MySSH 服务器（client / server 拆分），留空用内置</small>
          </span>
          <input
            id="setRemote"
            type="text"
            className="settings-input"
            placeholder="http://192.168.1.5:8080"
            value={remote}
            onChange={(event) => setRemote(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn settings-import-theme"
          onClick={() => {
            setRemoteServer(remote);
            toast('远程服务器地址已保存，重开连接生效');
          }}
        >
          保存远程地址
        </button>
      </div>
      <div className="settings-group">
        <div className="settings-group-title">界面</div>
                <label className="settings-row" htmlFor="setShowStatus">
          <span className="settings-label">
            显示状态栏
            <small>底部的连接状态、终端尺寸与时间</small>
          </span>
          <input
            id="setShowStatus"
            type="checkbox"
            className="settings-switch"
            checked={Boolean(settings.showStatus)}
            onChange={(event) => patch({ showStatus: event.target.checked })}
          />
        </label>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">外观</div>
        <div className="settings-segmented" role="radiogroup" aria-label="外观">
          {THEMES.map((theme) => (
            <button
              key={theme.value}
              type="button"
              role="radio"
              aria-checked={(settings.theme || 'system') === theme.value}
              className={`settings-seg${(settings.theme || 'system') === theme.value ? ' active' : ''}`}
              onClick={() => patch({ theme: theme.value })}
            >
              {theme.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn settings-import-theme"
          onClick={() => {
            const picker = document.createElement('input');
            picker.type = 'file';
            picker.accept = '.json,.ini,.conf,.txt,text/plain,application/json';
            picker.addEventListener('change', async () => {
              const file = picker.files && picker.files[0];
              if (!file) return;
              try {
                const text = await file.text();
                const result = importThemeFromText(text, file.name.replace(/\.[^.]+$/, ''));
                runAction('scheme:' + result.id);
              } catch (err) {
                // 导入失败静默提示
                setSettings({ theme: settings.theme });
              }
            });
            picker.click();
          }}
        >
          导入终端主题（Ghostty / Warp）
        </button>
      </div>

      <div className="settings-group">
        <div className="settings-group-title">TUI</div>
        <label className="settings-row" htmlFor="setTuiPrompt">
          <span className="settings-label">
            连接时注入 TUI 提示符
            <small>只对本次会话 export PS1，不改服务器文件；带启动命令（tmux attach 等）的会话不注入</small>
          </span>
          <input
            id="setTuiPrompt"
            type="checkbox"
            className="settings-switch"
            checked={Boolean(settings.tuiPrompt)}
            onChange={(event) => patch({ tuiPrompt: event.target.checked })}
          />
        </label>
      </div>
    </DialogShell>
  );
}
