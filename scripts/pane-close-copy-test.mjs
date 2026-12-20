/**
 * 验证两个修复：
 *   1. 关闭窗格后剩余窗格会重新 fit（不再刷屏）
 *   2. 中英文混排复制时行尾空格被清理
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

/* ---------- 1. 布局尺寸 ---------- */

function removeLeaf(node, paneId) {
  if (!node) return null;
  if (node.type === 'leaf') return node.paneId === paneId ? null : node;
  // 保留剩余窗格的相对比例，不抹平成均分
  const kept = [];
  const keptSizes = [];
  node.children.forEach((child, i) => {
    const next = removeLeaf(child, paneId);
    if (next) {
      kept.push(next);
      keptSizes.push(Number(node.sizes?.[i]) || 0);
    }
  });
  if (!kept.length) return null;
  if (kept.length === 1) return kept[0];
  const total = keptSizes.reduce((s, n) => s + n, 0);
  const sizes = total > 0 ? keptSizes.map((n) => (n / total) * 100) : kept.map(() => 100 / kept.length);
  return { ...node, children: kept, sizes };
}

console.log('── 关闭窗格后保留相对比例 ──');
{
  const layout = {
    type: 'split',
    direction: 'column',
    children: [
      { type: 'leaf', paneId: 'A' },
      { type: 'leaf', paneId: 'B' },
    ],
    sizes: [70, 30], // 用户拖过，上面大下面小
  };

  const after = removeLeaf(layout, 'B');
  check('只剩一个节点（不再是 split）', after.type === 'leaf', after.type);
  check('保留的是 A', after.paneId === 'A', after.paneId);
}

console.log('\n── 三窗格关中间一个 ──');
{
  const layout = {
    type: 'split',
    direction: 'column',
    children: [
      { type: 'leaf', paneId: 'A' },
      { type: 'leaf', paneId: 'B' },
      { type: 'leaf', paneId: 'C' },
    ],
    sizes: [50, 25, 25],
  };
  const after = removeLeaf(layout, 'B');
  check('剩下两个节点', after.children.length === 2, `${after.children.length}`);
  check('A 和 C 都在', after.children.map((c) => c.paneId).join(',') === 'A,C', after.children.map((c) => c.paneId).join(','));
  // [50, 25, 25] 删掉 B（25）→ 剩 50 和 25 → 归一化 [66.67, 33.33]
  check(
    'sizes 保留相对比例（不是均分）',
    Math.abs(after.sizes[0] - 66.67) < 0.1 && Math.abs(after.sizes[1] - 33.33) < 0.1,
    JSON.stringify(after.sizes)
  );
  check('sizes 总和仍是 100', Math.abs(after.sizes.reduce((s, n) => s + n, 0) - 100) < 0.01);
  check('sizes 长度和 children 一致', after.sizes.length === after.children.length, `${after.sizes.length} vs ${after.children.length}`);
}

console.log('\n── 嵌套 split 关闭 ──');
{
  const layout = {
    type: 'split',
    direction: 'row',
    children: [
      { type: 'leaf', paneId: 'A' },
      {
        type: 'split',
        direction: 'column',
        children: [
          { type: 'leaf', paneId: 'B' },
          { type: 'leaf', paneId: 'C' },
        ],
        sizes: [60, 40],
      },
    ],
    sizes: [50, 50],
  };
  const after = removeLeaf(layout, 'C');
  check('外层仍是 row', after.direction === 'row', after.direction);
  check('内层塌缩成叶子 B', after.children[1].type === 'leaf' && after.children[1].paneId === 'B', JSON.stringify(after.children[1]));
  check('外层 sizes 仍和 children 对齐', after.sizes.length === after.children.length, `${after.sizes.length} vs ${after.children.length}`);
}

/* ---------- 2. 复制清理 ---------- */

function cleanCopy(raw) {
  return raw
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
}

console.log('\n── 中英文混排复制 ──');
{
  // xterm 定宽缓冲：中文占 2 列，行尾补空格
  const raw = 'agent2 已完成    \n状态：工作中      \nHello World     ';
  const got = cleanCopy(raw);
  check('行尾空格被去掉', !/[ \t]$/m.test(got), JSON.stringify(got));
  check('内容完整保留', got === 'agent2 已完成\n状态：工作中\nHello World', JSON.stringify(got));
}

console.log('\n── 行首缩进要保留 ──');
{
  const raw = '    def foo():  \n        return 1   ';
  const got = cleanCopy(raw);
  check('行首缩进保留', got.startsWith('    def foo():'), JSON.stringify(got));
  check('行尾空格去掉', !/[ \t]$/m.test(got));
}

console.log('\n── 末尾空行去掉 ──');
{
  const raw = 'done\n\n\n';
  check('末尾换行清理', cleanCopy(raw) === 'done', JSON.stringify(cleanCopy(raw)));
}

console.log('\n── 纯空白选中 ──');
{
  const raw = '   \n  \n';
  const got = cleanCopy(raw);
  check('纯空白清理后为空', got === '' || got.trim() === '', JSON.stringify(got));
}

/* ---------- 3. 静态检查 ---------- */
{
  const fs = await import('node:fs');
  const store = fs.readFileSync('ui/src/store.js', 'utf8');
  const term = fs.readFileSync('ui/src/lib/terminal.js', 'utf8');

  console.log('\n── 源码检查 ──');
  check(
    'closePane 后派发 resize 事件',
    /closePane[\s\S]{0,2000}dispatchEvent\(new Event\('resize'\)\)/.test(store),
    '让剩余窗格重新 fit'
  );
  check('copySelection 清理行尾空白', /replace\(\/\[ \\t\]\+\$\/, ''\)/.test(term));
  check('空内容有提示', /没有可复制的内容/.test(term));
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
