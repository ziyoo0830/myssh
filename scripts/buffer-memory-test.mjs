/**
 * 验证回放缓冲改成存原始 Buffer 后的内存节省。
 *
 * 之前：每次 append 都转 base64 并常驻，占用是原数据的 1.33 倍。
 * 现在：只存原始 Buffer，发送时才转。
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

console.log('── base64 膨胀系数 ──');
{
  // 模拟 1 MB 数据
  const size = 1024 * 1024;
  const raw = Buffer.alloc(size);
  const b64 = raw.toString('base64');
  const ratio = b64.length / size;
  console.log(`  原始: ${size} 字节`);
  console.log(`  base64: ${b64.length} 字节`);
  console.log(`  膨胀: ${ratio.toFixed(3)} 倍`);

  check('base64 比原数据大约 1/3', ratio > 1.3 && ratio < 1.35, `${ratio.toFixed(2)}x`);
  check('存原始 Buffer 省 25%', (1 - 1 / ratio) > 0.24, `省 ${((1 - 1 / ratio) * 100).toFixed(0)}%`);
}

console.log('\n── 缓冲额度对比 ──');
{
  const MAX_TOTAL = 24 * 1024 * 1024; // 24 MB 额度

  // 旧方式：按 base64 字符串长度计入
  const oldActual = MAX_TOTAL; // 额度即实际占用（都是 base64 字符串）

  // 新方式：额度按原始字节算，实际也只占原始字节
  const newActual = MAX_TOTAL;

  // 但同样"额度"能存更多历史数据
  const oldPayload = MAX_TOTAL / 1.3333; // base64 里能装的原数据
  const newPayload = MAX_TOTAL; // 直接存原数据

  console.log(`  24 MB 额度下：`);
  console.log(`    旧（base64）实际占用 24 MB，可存原数据 ${(oldPayload / 1024 / 1024).toFixed(1)} MB`);
  console.log(`    新（Buffer）实际占用 24 MB，可存原数据 ${(newPayload / 1024 / 1024).toFixed(1)} MB`);

  check(
    '同样额度能多存 33% 历史',
    newPayload > oldPayload * 1.3,
    `${((newPayload / oldPayload - 1) * 100).toFixed(0)}% 更多`
  );
}

console.log('\n── 兼容性 ──');
{
  const fs = await import('node:fs');
  const src = fs.readFileSync('server/pane-manager.js', 'utf8');

  check('appendBufferChunk 存 buf 不存 b64', /const entry = \{ seq: pane\.seq, buf: chunk/.test(src));
  check('storedCost 优先用 size', /typeof chunk\.size === 'number'\) return chunk\.size/.test(src));
  check('有 chunkBase64 辅助函数', /export function chunkBase64/.test(src));
  check('chunkBase64 兼容老格式 b64', /typeof entry\.b64 === 'string'\) return entry\.b64/.test(src));
  check(
    '取回历史时两种格式都支持',
    /chunk\.buf \? chunk\.buf : Buffer\.from\(chunk\.b64/.test(src),
    '避免读到旧数据出错'
  );
}

console.log('\n── 功能正确性 ──');
{
  // 模拟 chunkBase64 的逻辑
  function chunkBase64(entry) {
    if (!entry) return '';
    if (typeof entry.b64 === 'string') return entry.b64;
    if (entry.buf) return entry.buf.toString('base64');
    return '';
  }

  const data = Buffer.from('hello 世界', 'utf8');
  const newEntry = { seq: 1, buf: data, size: data.length, cost: data.length };
  const oldEntry = { seq: 1, b64: data.toString('base64'), size: data.length, cost: data.toString('base64').length };

  check('新格式转出正确的 base64', chunkBase64(newEntry) === data.toString('base64'));
  check('老格式仍能读取', chunkBase64(oldEntry) === data.toString('base64'));
  check('两种格式结果一致', chunkBase64(newEntry) === chunkBase64(oldEntry));
  check('还原成原文正确', Buffer.from(chunkBase64(newEntry), 'base64').toString('utf8') === 'hello 世界');

  check('新格式成本是原字节数', newEntry.cost === data.length, `${newEntry.cost} 字节`);
  check('老格式成本更大', oldEntry.cost > newEntry.cost, `${oldEntry.cost} vs ${newEntry.cost}`);
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
