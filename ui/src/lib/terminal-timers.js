/**
 * 会话定时器清理。
 *
 * 单独抽成一个不依赖 xterm / DOM 的小模块，这样可以在 Node 里直接测：
 * terminal.js 里 dispose() 必须走到这里，否则窗格关掉后
 * 重连 / 提示符注入 / 忙碌状态的回调还会继续跑，碰到已销毁的终端。
 */

/** 挂在会话实例上的 timeout 字段（requestAnimationFrame 单独处理）。 */
export const SESSION_TIMEOUT_KEYS = [
  'detectTimer',
  '_reconnectTimer',
  '_busyTimer',
  '_tuiPromptTimer',
];

/**
 * 清掉 `owner` 上的所有定时器。
 * @param {object} owner - 会话实例（只要有这些字段即可，不要求是真正的 TerminalSession）
 * @param {{cancelFrame?: (id: number) => void}} options - rAF 取消函数，便于测试注入
 * @returns {string[]} 实际被清掉的字段名，方便调用方断言 / 打日志
 */
export function clearSessionTimers(owner, options = {}) {
  if (!owner) return [];
  const cancelFrame = options.cancelFrame || globalThis.cancelAnimationFrame;
  const cleared = [];

  for (const key of SESSION_TIMEOUT_KEYS) {
    if (owner[key]) {
      clearTimeout(owner[key]);
      owner[key] = null;
      cleared.push(key);
    }
  }

  if (owner.fitTimer) {
    if (typeof cancelFrame === 'function') cancelFrame(owner.fitTimer);
    owner.fitTimer = null;
    cleared.push('fitTimer');
  }

  return cleared;
}
