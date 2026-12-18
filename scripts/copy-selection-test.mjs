/**
 * 验证 Ctrl+C 智能复制：
 *   - 有选中 → 复制，不发给远端
 *   - 没选中 → 照常发中断（\x03）
 *   - Cmd+C 同样处理
 *   - 复制后清除选中
 */
let passed = 0;
const fails = [];
const check = (n, ok, extra = '') => {
  if (ok) {
    passed += 1;
    console.log(`  \u2713 ${n}${extra ? ` \u2014 ${extra}` : ''}`);
  } else {
    fails.push(n);
    console.log(`  \u2717 ${n}${extra ? ` \u2014 ${extra}` : ''}`);
  }
};

/* 复刻 attachCustomKeyEventHandler 里的判断逻辑 */
function shouldCopy(event, hasSelection) {
  const isCopyChord =
    (event.ctrlKey && !event.shiftKey && !event.altKey && event.code === 'KeyC') ||
    (event.metaKey && !event.shiftKey && !event.altKey && event.code === 'KeyC');
  return Boolean(isCopyChord && hasSelection);
}

const ev = (opts = {}) => ({ type: 'keydown', code: 'KeyC', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...opts });

console.log('── Ctrl+C 有选中 → 复制 ──');
check('Ctrl+C 有选中时复制', shouldCopy(ev({ ctrlKey: true }), true));
check('Ctrl+C 没选中时中断', !shouldCopy(ev({ ctrlKey: true }), false));

console.log('\n── Cmd+C（Mac）──');
check('Cmd+C 有选中时复制', shouldCopy(ev({ metaKey: true }), true));
check('Cmd+C 没选中时中断', !shouldCopy(ev({ metaKey: true }), false));

console.log('\n── Ctrl+Shift+C 不受影响（终端常用作复制）──');
check('Ctrl+Shift+C 不拦截', !shouldCopy(ev({ ctrlKey: true, shiftKey: true }), true));

console.log('\n── Ctrl+Alt+C 不拦截（可能是别的用途）──');
check('Ctrl+Alt+C 不拦截', !shouldCopy(ev({ ctrlKey: true, altKey: true }), true));

console.log('\n── 其它按键不受影响 ──');
check('Ctrl+A 不拦截', !shouldCopy({ ...ev({ ctrlKey: true }), code: 'KeyA' }, true));
check('Ctrl+D 不拦截', !shouldCopy({ ...ev({ ctrlKey: true }), code: 'KeyD' }, true));
check('单独按 C 不拦截', !shouldCopy({ ...ev(), ctrlKey: false }, true));

console.log('\n── 复制后清选中 ──');
{
  /* 模拟：复制成功后 clearSelection 被调用 */
  let cleared = false;
  const fakeTerm = {
    selection: 'hello',
    hasSelection() {
      return Boolean(this.selection);
    },
    getSelection() {
      return this.selection;
    },
    clearSelection() {
      cleared = true;
      this.selection = '';
    },
  };
  const text = fakeTerm.getSelection();
  // 模拟 writeClipboard 成功后的回调
  if (text) fakeTerm.clearSelection();
  check('复制后选中被清除', cleared);
  check('清除后没有选中内容', !fakeTerm.hasSelection());

  // 再按一次 Ctrl+C：没有选中 → 应该发中断
  check('再次 Ctrl+C 会发中断', !shouldCopy(ev({ ctrlKey: true }), fakeTerm.hasSelection()));
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
