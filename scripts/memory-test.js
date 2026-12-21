/**
 * Unit tests for the server-side pane memory limits (no SSH, no servers).
 *
 * Run with:
 *   node scripts/memory-test.js
 *
 * Covers:
 *   - MAX_BUFFER_BYTES (1 MB) per-pane replay buffer eviction
 *   - base64 "stored bytes" accounting instead of raw payload bytes
 *   - the newest chunk is always kept, even when it alone exceeds the cap
 *   - MAX_TOTAL_BUFFER_BYTES (24 MB) cross-pane guard evicting from the largest pane
 *   - MAX_PANES (32) hard cap and the typed `pane_limit` error
 *   - pruning of closed, unattached panes before refusing a new one
 */
import {
  MAX_BUFFER_BYTES,
  MAX_TOTAL_BUFFER_BYTES,
  MAX_PANES,
  appendBufferChunk,
  chunkBase64,
  trimBuffer,
  bufferBytesOf,
  enforceTotalBufferLimit,
  totalBufferBytes,
  activePaneCount,
  checkPaneCapacity,
  pruneClosedPanes,
  createPane,
  __testing,
} from '../server/pane-manager.js';

let failures = 0;
function check(name, actual, expected) {
  const ok = Object.is(actual, expected);
  if (!ok) failures += 1;
  console.log(
    `${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`}`
  );
}
function checkTrue(name, condition) {
  check(name, Boolean(condition), true);
}
function throwsCode(name, fn, code) {
  let err = null;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  check(`${name} (throws)`, Boolean(err), true);
  if (err) check(`${name} (code)`, err.code, code);
}

/** A fake pane: only the fields the buffer helpers touch. */
function fakePane(extra = {}) {
  return { id: 'pane_fake', status: 'connected', clients: new Set(), buffer: [], bufferBytes: 0, seq: 0, ...extra };
}

function resetRegistry() {
  __testing.reset();
}

/* ------------------------------------------------------------------ */
/* 1. exported limits                                                   */
/* ------------------------------------------------------------------ */

check('MAX_BUFFER_BYTES is 1 MiB', MAX_BUFFER_BYTES, 1024 * 1024);
check('MAX_TOTAL_BUFFER_BYTES is 24 MiB', MAX_TOTAL_BUFFER_BYTES, 24 * 1024 * 1024);
check('MAX_PANES is 32', MAX_PANES, 32);

/* ------------------------------------------------------------------ */
/* 2. stored-size accounting (raw bytes, base64 only on send)           */
/* ------------------------------------------------------------------ */

{
  const pane = fakePane();
  const entry = appendBufferChunk(pane, Buffer.alloc(3000, 0x61));
  check('raw size recorded for reference', entry.size, 3000);
  /*
   * 缓冲里现在存原始 Buffer，不再预转 base64。
   * 成本就是原字节数 —— 这样同样额度能多存 1/3 的历史。
   */
  check('stored cost equals raw size', entry.cost, entry.size);
  checkTrue('entry keeps the raw buffer', Buffer.isBuffer(entry.buf));
  check('no pre-encoded base64 kept', entry.b64, undefined);
  check('chunkBase64 converts on demand', chunkBase64(entry), Buffer.alloc(3000, 0x61).toString('base64'));
  check('pane.bufferBytes tracks stored cost', pane.bufferBytes, entry.cost);
  check('bufferBytesOf recomputes from chunks', bufferBytesOf(pane), entry.cost);
  check('first seq is 1', entry.seq, 1);
  check('buffer holds one chunk', pane.buffer.length, 1);
}

/* ------------------------------------------------------------------ */
/* 3. per-pane eviction                                                 */
/* ------------------------------------------------------------------ */

{
  const pane = fakePane();
  const raw = 64 * 1024; // base64 ≈ 87384 stored bytes per chunk
  for (let i = 0; i < 40; i += 1) {
    appendBufferChunk(pane, Buffer.alloc(raw, i));
  }
  checkTrue('bufferBytes stays within MAX_BUFFER_BYTES', pane.bufferBytes <= MAX_BUFFER_BYTES);
  checkTrue('bufferBytes equals sum of kept chunk costs', pane.bufferBytes === bufferBytesOf(pane));
  checkTrue('some old chunks were evicted', pane.buffer.length < 40);
  check('newest seq is preserved', pane.buffer[pane.buffer.length - 1].seq, pane.seq);
  check('seq keeps increasing across evictions', pane.seq, 40);
  checkTrue('every kept chunk has cost', pane.buffer.every((c) => c.cost === c.size));
}

/* ------------------------------------------------------------------ */
/* 4. newest chunk is always kept, even if it alone exceeds the cap     */
/* ------------------------------------------------------------------ */

{
  const pane = fakePane();
  const huge = Buffer.alloc(MAX_BUFFER_BYTES + 4096, 0x7a); // base64 > 1 MiB
  appendBufferChunk(pane, Buffer.alloc(1024, 0x61));
  const last = appendBufferChunk(pane, huge);
  check('only the newest oversized chunk remains', pane.buffer.length, 1);
  check('newest oversized chunk is kept', pane.buffer[0].seq, last.seq);
  checkTrue('single chunk may exceed the cap', pane.bufferBytes > MAX_BUFFER_BYTES);
  check('trimBuffer is a no-op for a single chunk', trimBuffer(pane), 0);
}

/* ------------------------------------------------------------------ */
/* 5. trimBuffer accounting stays consistent                            */
/* ------------------------------------------------------------------ */

{
  const pane = fakePane();
  for (let i = 0; i < 10; i += 1) appendBufferChunk(pane, Buffer.alloc(32 * 1024, i));
  const before = pane.buffer.length;
  const cap = pane.buffer[0].cost * 2; // room for exactly two chunks
  const dropped = trimBuffer(pane, cap);
  check('trimBuffer reports evicted chunks', dropped > 0, true);
  check('trimBuffer keeps two chunks at a two-chunk cap', pane.buffer.length, 2);
  checkTrue('trimBuffer reduced chunk count', pane.buffer.length < before);
  check('trimBuffer keeps bufferBytes consistent', pane.bufferBytes, bufferBytesOf(pane));
  checkTrue('trimBuffer respects the requested cap', pane.bufferBytes <= cap);

  // A cap smaller than one chunk still keeps the newest chunk (documented overshoot).
  const tiny = fakePane();
  for (let i = 0; i < 5; i += 1) appendBufferChunk(tiny, Buffer.alloc(32 * 1024, i));
  const tinyDropped = trimBuffer(tiny, 1000);
  check('tiny cap drops all but the newest chunk', tiny.buffer.length, 1);
  check('tiny cap reports four evictions', tinyDropped, 4);
  check('tiny cap keeps the newest seq', tiny.buffer[0].seq, 5);
  check('tiny cap overshoots by exactly one chunk cost', tiny.bufferBytes, tiny.buffer[0].cost);
}

/* ------------------------------------------------------------------ */
/* 6. total memory guard                                                */
/* ------------------------------------------------------------------ */

{
  resetRegistry();
  const a = fakePane({ id: 'pane_a' });
  const b = fakePane({ id: 'pane_b' });
  const c = fakePane({ id: 'pane_c' });
  for (let i = 0; i < 50; i += 1) {
    appendBufferChunk(a, Buffer.alloc(10 * 1024, i));
    appendBufferChunk(b, Buffer.alloc(10 * 1024, i));
    appendBufferChunk(c, Buffer.alloc(10 * 1024, i));
  }
  __testing.panes.set(a.id, a);
  __testing.panes.set(b.id, b);
  __testing.panes.set(c.id, c);
  const totalBefore = totalBufferBytes();
  checkTrue('registry total exceeds the guard before enforcement', totalBefore > 600 * 1024);
  const maxTotal = 600 * 1024;
  const dropped = enforceTotalBufferLimit(maxTotal);
  checkTrue('guard evicted chunks', dropped > 0);
  checkTrue('registry total is within the guard', totalBufferBytes() <= maxTotal);
  check('totalBufferBytes equals per-pane sum', totalBufferBytes(), a.bufferBytes + b.bufferBytes + c.bufferBytes);
  check('guard leaves the newest chunk of pane a', a.buffer[a.buffer.length - 1].seq, a.seq);
  check('guard leaves the newest chunk of pane b', b.buffer[b.buffer.length - 1].seq, b.seq);
  check('guard leaves the newest chunk of pane c', c.buffer[c.buffer.length - 1].seq, c.seq);
  checkTrue('guard targets the largest pane first', a.buffer.length <= b.buffer.length + 1);

  // No-op when already under the budget.
  check('guard is a no-op when under budget', enforceTotalBufferLimit(MAX_TOTAL_BUFFER_BYTES), 0);

  // Degenerate case: every pane down to its last chunk => guard must terminate.
  const tiny = fakePane({ id: 'pane_tiny' });
  __testing.panes.clear();
  appendBufferChunk(tiny, Buffer.alloc(4 * 1024, 1));
  appendBufferChunk(tiny, Buffer.alloc(4 * 1024, 2));
  __testing.panes.set(tiny.id, tiny);
  const tinyDropped = enforceTotalBufferLimit(1);
  check('guard terminates with one chunk per pane', tinyDropped, 1);
  check('guard never empties a pane', tiny.buffer.length, 1);
}

/* ------------------------------------------------------------------ */
/* 7. pane cap                                                          */
/* ------------------------------------------------------------------ */

{
  resetRegistry();
  for (let i = 0; i < MAX_PANES; i += 1) {
    const pane = fakePane({ id: `pane_cap_${i}` });
    __testing.panes.set(pane.id, pane);
  }
  check('activePaneCount counts the registry', activePaneCount(), MAX_PANES);
  throwsCode('checkPaneCapacity refuses pane 33', () => checkPaneCapacity(), 'pane_limit');
  check('registry unchanged after refusal', activePaneCount(), MAX_PANES);

  // createPane must refuse synchronously, before opening any SSH connection.
  throwsCode('createPane refuses at the cap', () => createPane({ host: '127.0.0.1', port: 1 }), 'pane_limit');
  check('refused createPane did not register a pane', activePaneCount(), MAX_PANES);

  // A closed pane with no clients is pruned, freeing a slot.
  __testing.panes.get('pane_cap_0').status = 'closed';
  check('pruneClosedPanes drops a closed, unattached pane', pruneClosedPanes(), 1);
  check('activePaneCount after prune', activePaneCount(), MAX_PANES - 1);
  check('checkPaneCapacity passes after prune', checkPaneCapacity(), undefined);

  // A closed pane that still has a client attached is NOT pruned.
  const attached = __testing.panes.get('pane_cap_1');
  attached.status = 'closed';
  attached.clients.add({});
  check('pruneClosedPanes keeps a closed pane with clients', pruneClosedPanes(), 0);
  check('attached closed pane still registered', activePaneCount(), MAX_PANES - 1);
}

/* ------------------------------------------------------------------ */
/* 8. under-cap createPane path is untouched by the cap                 */
/* ------------------------------------------------------------------ */

{
  resetRegistry();
  // checkPaneCapacity on an empty registry must not throw. We do not call
  // createPane here because it would dial SSH; the guard itself is enough.
  let threw = false;
  try {
    checkPaneCapacity();
  } catch {
    threw = true;
  }
  check('checkPaneCapacity passes on an empty registry', threw, false);
}

resetRegistry();

if (failures) {
  console.error(`\n${failures} 项失败 ❌`);
  process.exit(1);
}
console.log('\n全部通过 ✅');
