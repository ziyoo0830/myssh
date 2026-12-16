import React, { useEffect } from 'react';
import { useApp, hideContextMenu } from '../store.js';
import Icon from './Icon.jsx';

export default function ContextMenu() {
  const s = useApp();
  const menu = s.contextMenu;
  useEffect(() => {
    if (!menu) return;
    const hide = () => hideContextMenu();
    document.addEventListener('click', hide);
    window.addEventListener('blur', hide);
    return () => {
      document.removeEventListener('click', hide);
      window.removeEventListener('blur', hide);
    };
  }, [menu]);
  if (!menu) return null;
  return (
    <div
      id="contextMenu"
      className="open"
      style={{ left: Math.max(4, menu.x), top: Math.max(4, menu.y) }}
      onClick={(e) => e.stopPropagation()}
    >
      {menu.items.map((item, index) =>
        item.sep ? (
          <div key={`sep-${index}`} className="menu-sep" />
        ) : (
          <div
            key={`${item.label || 'item'}-${index}`}
            className={`menu-item${item.disabled ? ' disabled' : ''}`}
            onClick={() => {
              if (item.disabled) return;
              hideContextMenu();
              if (typeof item.action === 'function') item.action();
            }}
          >
            {item.icon && (
              <span className="menu-icon" aria-hidden="true">
                <Icon name={item.icon} />
              </span>
            )}
            <span>{item.label}</span>
            {item.shortcut && <span className="shortcut">{item.shortcut}</span>}
          </div>
        )
      )}
    </div>
  );
}
