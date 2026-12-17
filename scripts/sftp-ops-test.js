/**
 * SFTP 共享实现测试（不需要真机）。
 *
 * 覆盖 sftp-ops.js：目录项转换、排序、流限流、分片上传状态机，
 * 以及两种窗格各自的操作表差异（uid/gid、chmod）。
 */
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import {
  MAX_SFTP_FILE,
  call,
  createSftpOps,
  listDirectory,
  readChunk,
  readStreamCapped,
  toEntry,
  writeChunk,
  closeUpload,
} from '../server/sftp-ops.js';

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
const checkAsync = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fails.push(name);
    console.log(`  ✗ ${name} — ${err.message}`);
  }
};

/** 造一个假 ssh2 目录项 */
function entry(filename, { dir = false, link = false, size = 0 } = {}) {
  return {
    filename,
    longname: `-rw-r--r-- 1 u g ${size} ${filename}`,
    attrs: {
      size,
      mtime: 1700000000,
      mode: 0o100644,
      uid: 1000,
      gid: 1000,
      isDirectory: () => dir,
      isSymbolicLink: () => link,
    },
  };
}

console.log('[1] 目录项转换');
check('普通文件 → "-"', () => {
  const e = toEntry(entry('a.txt', { size: 42 }));
  assert.equal(e.type, '-');
  assert.equal(e.size, 42);
  assert.equal(e.name, 'a.txt');
});
check('目录 → "d"', () => assert.equal(toEntry(entry('dir', { dir: true })).type, 'd'));
check('符号链接 → "l"', () => assert.equal(toEntry(entry('ln', { link: true })).type, 'l'));
check('mtime 转成毫秒', () => assert.equal(toEntry(entry('a')).mtime, 1700000000000));
check('默认不带 uid/gid', () => {
  const e = toEntry(entry('a'));
  assert.equal('uid' in e, false);
});
check('withOwner 时带 uid/gid', () => {
  const e = toEntry(entry('a'), { withOwner: true });
  assert.equal(e.uid, 1000);
  assert.equal(e.gid, 1000);
});

console.log('[2] 列目录排序与截断');
await checkAsync('目录在前，其余按名字', async () => {
  const sftp = {
    readdir(dir, cb) {
      cb(null, [entry('z.txt'), entry('adir', { dir: true }), entry('b.txt')]);
    },
  };
  const list = await listDirectory(sftp, '.');
  assert.deepEqual(
    list.map((e) => e.name),
    ['adir', 'b.txt', 'z.txt']
  );
});
await checkAsync('超过 5000 条会截断', async () => {
  const many = Array.from({ length: 6000 }, (_, i) => entry(`f${String(i).padStart(5, '0')}`));
  const sftp = { readdir: (dir, cb) => cb(null, many) };
  const list = await listDirectory(sftp, '.');
  assert.equal(list.length, 5000);
});

console.log('[3] 流限流');
await checkAsync('正常读完返回拼接结果', async () => {
  const stream = Readable.from([Buffer.from('abc'), Buffer.from('def')]);
  const buf = await readStreamCapped(stream);
  assert.equal(buf.toString(), 'abcdef');
});
await checkAsync('超过上限会拒绝', async () => {
  /* 造一个大于上限的分块，避免真的分配 64MB */
  const big = { length: MAX_SFTP_FILE + 1 };
  const stream = new Readable({ read() {} });
  stream.destroy = () => {};
  const p = readStreamCapped(stream, '太大了');
  stream.emit('data', big);
  await assert.rejects(p, /太大了/);
});
await checkAsync('流错误会透传', async () => {
  const stream = new Readable({ read() {} });
  const p = readStreamCapped(stream);
  stream.emit('error', new Error('网络断了'));
  await assert.rejects(p, /网络断了/);
});

console.log('[4] 按偏移读');
await checkAsync('readChunk 返回 offset/size/data', async () => {
  const sftp = {
    createReadStream(file, opts) {
      assert.equal(opts.start, 10);
      assert.equal(opts.end, 19);
      return Readable.from([Buffer.from('0123456789')]);
    },
  };
  const r = await readChunk(sftp, '/f', 10, 10);
  assert.equal(r.offset, 10);
  assert.equal(r.size, 10);
  assert.equal(Buffer.from(r.data, 'base64').toString(), '0123456789');
});

console.log('[5] 两种窗格的操作表差异');
const plainOps = createSftpOps();
const sessionOps = createSftpOps({ withOwner: true, chmod: true });
check('持久窗格表没有 chmod', () => assert.equal('chmod' in plainOps, false));
check('普通会话表有 chmod', () => assert.equal('chmod' in sessionOps, true));
check('两边都有基础操作', () => {
  const base = ['realpath', 'list', 'download', 'upload', 'mkdir', 'remove', 'rename', 'read-chunk', 'write-open', 'write-chunk', 'write-close'];
  for (const op of base) {
    assert.ok(plainOps[op], `持久窗格缺 ${op}`);
    assert.ok(sessionOps[op], `普通会话缺 ${op}`);
  }
});

console.log('[6] 分片上传状态机');
await checkAsync('write-open → write-chunk → write-close', async () => {
  const openUploads = new Map();
  const written = [];
  let closed = false;
  const sftp = {
    createWriteStream(target) {
      return {
        write(buf, cb) {
          written.push(buf.toString());
          cb(null);
        },
        end() {
          closed = true;
          setImmediate(() => this.emit('close'));
        },
        on(event, handler) {
          if (event === 'close') this._onClose = handler;
          if (event === 'error') this._onError = handler;
        },
        emit(event) {
          if (event === 'close' && this._onClose) this._onClose();
        },
      };
    },
  };

  const replies = [];
  const reply = (p) => replies.push(p);

  await sessionOps['write-open']({ sftp, msg: { path: '/f', uploadId: 'u1' }, reply, openUploads });
  assert.equal(replies[0].uploadId, 'u1');
  assert.ok(openUploads.has('u1'));

  await sessionOps['write-chunk']({
    msg: { uploadId: 'u1', data: Buffer.from('hello').toString('base64') },
    reply,
    openUploads,
  });
  assert.equal(replies[1].size, 5);

  await sessionOps['write-close']({ msg: { uploadId: 'u1' }, reply, openUploads });
  assert.equal(replies[2].path, '/f');
  assert.equal(replies[2].size, 5);
  assert.equal(openUploads.has('u1'), false);
  assert.equal(closed, true);
  assert.deepEqual(written, ['hello']);
});
await checkAsync('未知 uploadId 会报错', async () => {
  await assert.rejects(
    sessionOps['write-chunk']({ msg: { uploadId: 'nope', data: '' }, reply: () => {}, openUploads: new Map() }),
    /upload not open/
  );
});

console.log('[7] call() 包 Promise');
await checkAsync('成功回调', async () => {
  const v = await call((a, b, cb) => cb(null, a + b), 1, 2);
  assert.equal(v, 3);
});
await checkAsync('错误回调', async () => {
  await assert.rejects(call((cb) => cb(new Error('boom'))), /boom/);
});

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('\n失败项：');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
