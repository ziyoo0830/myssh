import React from 'react';
import { closeDialog, setSettings, useApp } from '../../store.js';
import DialogShell from './DialogShell.jsx';

const THEMES = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'crt', label: 'SecureCRT' },
];

/**
 * 偏好设置。状态栏默认不显示，这里可以随时打开；侧边栏同理。
 * 每一项立即生效（写入 settings 并持久化），没有「确定 / 取消」的语义差异，
 * 所以底部只留一个「完成」。
 */
export default function SettingsDialog({ dialog }) {
  const s = useApp();
  const settings = s.settings || {};
  const close = () => closeDialog(dialog.id, true);
  const patch = (value) => setSettings(value);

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
        <div className="settings-group-title">界面</div>
        <label className="settings-row" htmlFor="setShowSidebar">
          <span className="settings-label">
            显示侧边栏
            <small>会话、菜单、工具、窗格与代理面板（Ctrl+B）</small>
          </span>
          <input
            id="setShowSidebar"
            type="checkbox"
            className="settings-switch"
            checked={Boolean(settings.showTree)}
            onChange={(event) => patch({ showTree: event.target.checked })}
          />
        </label>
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
      </div>
    </DialogShell>
  );
}
