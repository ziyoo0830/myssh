/**
 * 对比：源码构建产物 vs 部署目录里的产物，判断是否一致。
 */
import fs from 'node:fs';
import path from 'node:path';

const decode = (s) => s.replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));

const SRC = 'public/app/app.js';
const DEST = path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'resources', 'app', 'public', 'app', 'app.js');

const srcStat = fs.statSync(SRC);
const dstStat = fs.statSync(DEST);
const srcText = fs.readFileSync(SRC, 'utf8');
const dstText = fs.readFileSync(DEST, 'utf8');

console.log('=== 文件对比 ===');
console.log(`源码构建: ${srcStat.mtime.toLocaleString('zh-CN')}  ${srcText.length} 字节`);
console.log(`部署目录: ${dstStat.mtime.toLocaleString('zh-CN')}  ${dstText.length} 字节`);
console.log(`内容完全一致: ${srcText === dstText}`);

const d = decode(dstText);
console.log('\n=== 部署产物里的新功能 ===');
const checks = [
  ['静默分组', '已静默'],
  ['提示词', '存为提示词'],
  ['安静轮次', 'finished-quiet'],
  ['OSC52', '已从远端复制'],
  ['提示词模块', 'myssh.prompts'],
];
let allOk = true;
for (const [label, needle] of checks) {
  const ok = d.includes(needle);
  if (!ok) allOk = false;
  console.log(`  ${ok ? '✓' : '✗'} ${label}（找 "${needle}"）`);
}

console.log('\n=== 其他文件一致性 ===');
for (const rel of ['server/agent-providers.js', 'server/agent-state.js', 'server/api.js']) {
  const a = fs.readFileSync(rel, 'utf8');
  const b = fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'MySSH-app', 'resources', 'app', rel), 'utf8');
  console.log(`  ${a === b ? '✓' : '✗'} ${rel}`);
}

console.log(`\n${allOk ? '✓ 部署的是最新代码' : '✗ 部署的是旧代码'}`);
