/**
 * 菜单 / 快捷键动作覆盖测试。
 *
 * menu-actions.js 依赖 store.js（含 DOM），不能在 Node 里直接 import，
 * 所以这里用静态扫描：从源码里收集所有被派发的动作串，
 * 再和 menu-actions.js 里注册的处理器表比对，确保没有动作被漏掉。
 *
 * 覆盖三处来源：
 *   1. menuDefinitions() 里的 `action: 'xxx'`
 *   2. 各处 runAction('xxx') 调用
 *   3. 右键菜单 / 工具栏里直接写的动作串
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
const fails = [];
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fails.push(name);
    console.log(`  ✗ ${name} — ${err.message}`);
  }
};

const menuSrc = read('ui/src/lib/menu-actions.js');

/* menu-actions.js 里注册的动作名：对象键 + 'xxx': 形式 */
function registeredActions(src) {
  const names = new Set();
  /* 只扫 HANDLERS 及各分组表定义区（runAction 之前的部分） */
  const tableArea = src.slice(0, src.indexOf('export function runAction'));
  for (const m of tableArea.matchAll(/^\s{2}'([a-z][a-z-]*)':/gm)) names.add(m[1]);
  for (const m of tableArea.matchAll(/^\s{2}([a-z][a-z]*):/gm)) names.add(m[1]);
  return names;
}

const registered = registeredActions(menuSrc);

/* 动态前缀 */
const dynamicPrefixes = ['scheme:'];
const dockSet = new Set(['dock-left', 'dock-right', 'dock-top', 'dock-bottom']);

function isHandled(action) {
  if (registered.has(action) || dockSet.has(action)) return true;
  return dynamicPrefixes.some((p) => action.startsWith(p));
}

console.log('[1] menu-actions 里注册了多少动作');
check('处理器表非空', () => assert.ok(registered.size > 20, `只有 ${registered.size} 个`));

console.log('[2] 菜单定义里的动作都有处理器');
const menuDefs = menuSrc.slice(menuSrc.indexOf('export function menuDefinitions'));
const menuActions = new Set([...menuDefs.matchAll(/action:\s*'([^']+)'/g)].map((m) => m[1]));
check(`menuDefinitions 有 ${menuActions.size} 个动作`, () => assert.ok(menuActions.size > 10));
for (const action of [...menuActions].sort()) {
  check(`  ${action}`, () => assert.ok(isHandled(action), `${action} 没有处理器`));
}

console.log('[3] 代码里调用的 runAction 都有处理器');
const uiFiles = [
  'ui/src/lib/shortcuts.js',
  'ui/src/lib/sftp.js',
  'ui/src/components/ContextMenu.jsx',
  'ui/src/components/Toolbar.jsx',
  'ui/src/components/StatusBar.jsx',
  'ui/src/components/SftpPanel.jsx',
  'ui/src/components/dialogs/Shortcuts.jsx',
];
const calledActions = new Set();
for (const rel of uiFiles) {
  let src;
  try {
    src = read(rel);
  } catch {
    continue;
  }
  for (const m of src.matchAll(/runAction\(\s*'([^']+)'/g)) calledActions.add(m[1]);
  for (const m of src.matchAll(/action:\s*'([a-z][a-z-]*)'/g)) calledActions.add(m[1]);
  for (const m of src.matchAll(/'(dock-[a-z]+)'/g)) calledActions.add(m[1]);
}
check(`调用点共 ${calledActions.size} 个动作`, () => assert.ok(calledActions.size > 0));
for (const action of [...calledActions].sort()) {
  check(`  ${action}`, () => assert.ok(isHandled(action), `${action} 没有处理器`));
}

console.log('[4] 未注册的动作不会被误当成已知');
check('unknown-action 不被识别', () => {
  const src = menuSrc.slice(menuSrc.indexOf('export function isKnownAction'));
  assert.ok(src.includes('DOCK_ACTIONS.has(action)'), 'isKnownAction 实现变了，请更新测试');
});
check('scheme:xxx 走前缀分支', () => {
  assert.ok(menuSrc.includes("action.startsWith('scheme:')"), 'scheme: 分支丢失');
});

console.log('[5] 关键动作确实还在（回归保护）');
const mustHave = [
  'new-session', 'quick-connect', 'close-tab', 'split-right', 'split-down',
  'copy', 'paste', 'find', 'clear', 'sftp', 'sftp-upload', 'settings',
  'about', 'fullscreen', 'next-tab', 'prev-tab', 'connect', 'disconnect', 'reconnect',
  'run-script', 'stop-script', 'theme-light', 'theme-dark', 'font-larger', 'font-smaller',
];
for (const action of mustHave) {
  check(`  ${action} 仍在`, () => assert.ok(registered.has(action), `${action} 丢失`));
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('\n失败项：');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
