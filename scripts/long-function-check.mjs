/**
 * 长函数检查：找出方法体超过阈值的函数，防止再长回去。
 * 阈值默认 80 行，可用 --max N 覆盖。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd());
const SKIP = /node_modules|\.tools|[/\\]dist[/\\]|[/\\]public[/\\]app[/\\]|[/\\]data[/\\]|[/\\]\.git[/\\]/;
const MAX = Number(process.argv[process.argv.indexOf('--max') + 1]) || 80;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (SKIP.test(full)) continue;
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs)$/.test(entry.name) && !/\.tmp-/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = [
  ...walk(path.join(root, 'ui', 'src')),
  ...walk(path.join(root, 'server')),
  ...walk(path.join(root, 'desktop-electron')),
].filter((f) => !/[\\/]scripts[\\/]/.test(f));

const offenders = [];

for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let start = -1;
  let depth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (start < 0) {
      /* 类方法 / 对象方法：缩进 2~4 格 + 名字(...) { */
      if (/^\s{2,4}(async\s+)?(\*?\s*)?[a-zA-Z_$]['\w$]*\s*\([^)]*\)\s*\{\s*$/.test(line)) {
        start = i;
        depth = 1;
      }
      continue;
    }
    depth += (line.match(/\{/g) || []).length;
    depth -= (line.match(/\}/g) || []).length;
    if (depth <= 0) {
      const len = i - start + 1;
      if (len > MAX) {
        const name = (lines[start].match(/[a-zA-Z_$][\w$]*\s*\(/) || ['?'])[0].replace(/\s*\($/, '');
        offenders.push({
          where: `${path.relative(root, file).replace(/\\/g, '/')}:${start + 1}`,
          name,
          len,
        });
      }
      start = -1;
    }
  }
}

console.log(`=== 超过 ${MAX} 行的函数（${offenders.length} 个）===`);
for (const o of offenders.sort((a, b) => b.len - a.len)) {
  console.log(`  ${String(o.len).padStart(4)} 行  ${o.where}  ${o.name}()`);
}
if (!offenders.length) console.log('  （无）');

process.exit(offenders.length ? 1 : 0);
