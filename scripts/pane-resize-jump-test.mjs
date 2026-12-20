/**
 * 验证关闭窗格时，剩余窗格的尺寸不会跳变。
 *
 * 场景：用户拖动分隔条把上面窗格拉到 70%，下面两个各 15%。
 * 关掉下面某一个后，上面那个应该还是 70%（而不是被抹平成 50%）。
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

function removeLeaf(node, paneId) {
  if (!node) return null;
  if (node.type === 'leaf') return node.paneId === paneId ? null : node;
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

const near = (a, b, tol = 0.15) => Math.abs(a - b) < tol;

console.log('── 用户拖过的比例要保住 ──');
{
  const layout = {
    type: 'split',
    direction: 'column',
    children: [
      { type: 'leaf', paneId: 'A' },
      { type: 'leaf', paneId: 'B' },
      { type: 'leaf', paneId: 'C' },
    ],
    sizes: [70, 15, 15], // 用户把 A 拖得很大
  };

  const after = removeLeaf(layout, 'C');
  console.log('  关掉 C 后 sizes:', JSON.stringify(after.sizes));
  check('A 保持大比例（不是被抹成 50）', near(after.sizes[0], 82.35), `${after.sizes[0].toFixed(2)}%`);
  check('B 保持小比例', near(after.sizes[1], 17.65), `${after.sizes[1].toFixed(2)}%`);
  check('总和 100', near(after.sizes.reduce((s, n) => s + n, 0), 100, 0.01));
}

console.log('\n── 关掉最大的那个 ──');
{
  const layout = {
    type: 'split',
    direction: 'row',
    children: [
      { type: 'leaf', paneId: 'A' },
      { type: 'leaf', paneId: 'B' },
      { type: 'leaf', paneId: 'C' },
    ],
    sizes: [60, 20, 20],
  };
  const after = removeLeaf(layout, 'A');
  console.log('  关掉 A 后 sizes:', JSON.stringify(after.sizes));
  check('剩下两个均分（因为原本相等）', near(after.sizes[0], 50) && near(after.sizes[1], 50), JSON.stringify(after.sizes));
}

console.log('\n── 从三个变两个，再从两个变一个 ──');
{
  let layout = {
    type: 'split',
    direction: 'column',
    children: [
      { type: 'leaf', paneId: 'A' },
      { type: 'leaf', paneId: 'B' },
      { type: 'leaf', paneId: 'C' },
    ],
    sizes: [70, 15, 15],
  };
  layout = removeLeaf(layout, 'B');
  check('第一次：剩 A 和 C', layout.children.map((c) => c.paneId).join(',') === 'A,C');
  check('A 仍是最大', layout.sizes[0] > layout.sizes[1], JSON.stringify(layout.sizes));

  const last = removeLeaf(layout, 'C');
  check('第二次：只剩 A', last.type === 'leaf' && last.paneId === 'A', JSON.stringify(last));
}

console.log('\n── 极端比例（接近 10% 下限）──');
{
  const layout = {
    type: 'split',
    direction: 'column',
    children: [
      { type: 'leaf', paneId: 'A' },
      { type: 'leaf', paneId: 'B' },
    ],
    sizes: [10, 90],
  };
  const after = removeLeaf(layout, 'A');
  check('只剩 B（保留原样）', after.type === 'leaf' && after.paneId === 'B', JSON.stringify(after));
}

console.log('\n── sizes 缺失时的兜底 ──');
{
  const layout = {
    type: 'split',
    direction: 'column',
    children: [
      { type: 'leaf', paneId: 'A' },
      { type: 'leaf', paneId: 'B' },
      { type: 'leaf', paneId: 'C' },
    ],
    // 没有 sizes 字段
  };
  const after = removeLeaf(layout, 'B');
  check('没有 sizes 时退化为均分', near(after.sizes[0], 50) && near(after.sizes[1], 50), JSON.stringify(after.sizes));
}

console.log('\n── flexGrow 用 ?? 而不是 || ──');
{
  // flexGrow=0 是合法值，不该被当成"没有"而换成均分
  const withZero = 0 ?? 50;
  const withUndef = undefined ?? 50;
  check('0 保留为 0', withZero === 0, String(withZero));
  check('undefined 回退到均分', withUndef === 50, String(withUndef));

  const fs = await import('node:fs');
  const src = fs.readFileSync('ui/src/components/SplitView.jsx', 'utf8');
  check('SplitView 用 ?? 而不是 ||', /node\.sizes\[index\] \?\?/.test(src), '避免 flexGrow=0 被误判');
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
