/**
 * SFTP 操作实现（共享）。
 *
 * ssh.js（普通交互式会话）和 pane-manager.js（服务端持久窗格）各有一套
 * 几乎一样的 SFTP 处理逻辑；把与状态无关的部分抽到这里，两边共用。
 *
 * 注意：分片上传的 openUploads 表由调用方各自持有，不放在这里 ——
 * 两种窗格的会话生命周期不同，共用一张表会串号。
 */

import path from 'node:path';

export const MAX_SFTP_FILE = 64 * 1024 * 1024;
export const MAX_SFTP_ENTRIES = 5000;

/** ssh2 的回调 API 包一层 Promise */
export function call(fn, ...args) {
  return new Promise((resolve, reject) => {
    fn(...args, (err, value) => (err ? reject(err) : resolve(value)));
  });
}

/**
 * 把 ssh2 的目录项压成前端要的形状。
 * @param {object} entry - ssh2 readdir 返回的一项
 * @param {{withOwner?: boolean}} options - 是否带上 uid/gid（普通会话需要）
 */
export function toEntry(entry, options = {}) {
  const attrs = entry.attrs || {};
  const base = {
    name: entry.filename,
    longname: entry.longname,
    type: attrs.isDirectory() ? 'd' : attrs.isSymbolicLink() ? 'l' : '-',
    size: Number(attrs.size || 0),
    mtime: Number(attrs.mtime || 0) * 1000,
    mode: Number(attrs.mode || 0),
  };
  if (options.withOwner) {
    base.uid = entry.attrs ? attrs.uid : undefined;
    base.gid = entry.attrs ? attrs.gid : undefined;
  }
  return base;
}

/** 目录优先，其余按名字 */
export function sortEntries(a, b) {
  if ((a.type === 'd') !== (b.type === 'd')) return a.type === 'd' ? -1 : 1;
  return a.name.localeCompare(b.name);
}

/** 列目录：排序 + 截断到 MAX_SFTP_ENTRIES */
export async function listDirectory(sftp, dir, options = {}) {
  const list = await call(sftp.readdir.bind(sftp), dir);
  return list
    .map((entry) => toEntry(entry, options))
    .sort(sortEntries)
    .slice(0, MAX_SFTP_ENTRIES);
}

/**
 * 读满一个流到内存，超过 MAX_SFTP_FILE 就中断（避免撑爆内存）。
 *
 * 超限时立刻 reject，不能等 'end'：destroy() 之后流只会发 'close'，
 * 'end' 永远不会来，等它就会让请求一直挂着（大文件下载卡死）。
 */
export function readStreamCapped(stream, limitMessage = '文件超过 64MB 限制') {
  const chunks = [];
  let size = 0;
  let failed = null;
  let settled = false;
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    stream.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_SFTP_FILE) {
        failed = new Error(limitMessage);
        finish(reject, failed);
        stream.destroy();
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => finish(resolve, Buffer.concat(chunks)));
    stream.on('error', (err) => finish(reject, err));
    /* destroy() 走这里；正常读完的 'end' 已经 settle，不会再触发 */
    stream.on('close', () => {
      if (failed) finish(reject, failed);
    });
  });
}

/** 按偏移读一段文件 */
export async function readChunk(sftp, file, offset, length) {
  const start = Number(offset) || 0;
  const span = Math.max(1, Math.min(Number(length) || 8 * 1024 * 1024, 32 * 1024 * 1024));
  const parts = [];
  let size = 0;
  await new Promise((resolve, reject) => {
    const stream = sftp.createReadStream(file, { start, end: start + span - 1 });
    stream.on('data', (c) => {
      parts.push(c);
      size += c.length;
    });
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return { offset: start, size, data: Buffer.concat(parts).toString('base64') };
}

/** 往已打开的上传流写一段 */
export function writeChunk(ctx, buf) {
  return new Promise((resolve, reject) => {
    ctx.stream.write(buf, (err) => (err ? reject(err) : resolve()));
  });
}

/** 结束一个分片上传：等流真正关闭再返回 */
export function closeUpload(ctx) {
  return new Promise((resolve, reject) => {
    ctx.stream.on('close', resolve);
    ctx.stream.on('error', reject);
    ctx.stream.end();
  });
}

/**
 * 造一张 SFTP 操作表。
 *
 * 每个 handler 收到 { sftp, msg, reply, openUploads }：
 *   - reply(payload) 会自动补上 ok:true（type/op/id 由调用方拼）
 *   - openUploads 由调用方传进来，两种窗格各用各的表，避免串号
 *
 * @param {{withOwner?: boolean, chmod?: boolean, downloadLimitMessage?: string}} options
 *   withOwner：列目录时带 uid/gid（普通会话需要）
 *   chmod：是否支持 chmod 操作
 *   downloadLimitMessage：超过 64MB 时的提示语
 */
export function createSftpOps(options = {}) {
  const {
    withOwner = false,
    chmod = false,
    downloadLimitMessage = '文件超过 64MB 限制',
  } = options;

  const ops = {
    async realpath({ sftp, msg, reply }) {
      const p = await call(sftp.realpath.bind(sftp), msg.path || '.');
      reply({ path: p });
    },

    async list({ sftp, msg, reply }) {
      const dir = String(msg.path || '.');
      reply({ path: dir, entries: await listDirectory(sftp, dir, { withOwner }) });
    },

    async download({ sftp, msg, reply }) {
      const file = String(msg.path || '');
      if (!file) throw new Error('缺少文件路径');
      const buf = await readStreamCapped(sftp.createReadStream(file), downloadLimitMessage);
      reply({
        path: file,
        name: path.posix.basename(file),
        size: buf.length,
        data: buf.toString('base64'),
      });
    },

    async upload({ sftp, msg, reply }) {
      const file = String(msg.path || '');
      const buf = Buffer.from(String(msg.data || ''), 'base64');
      if (!file) throw new Error('缺少目标路径');
      if (buf.length > MAX_SFTP_FILE) throw new Error('文件超过 64MB 限制');
      await call(sftp.writeFile.bind(sftp), file, buf);
      reply({ path: file, size: buf.length });
    },

    async mkdir({ sftp, msg, reply }) {
      await call(sftp.mkdir.bind(sftp), String(msg.path || ''), { mode: 0o755 });
      reply({ path: msg.path });
    },

    async remove({ sftp, msg, reply }) {
      const target = String(msg.path || '');
      const stat = await call(sftp.stat.bind(sftp), target);
      if (stat.isDirectory()) await call(sftp.rmdir.bind(sftp), target);
      else await call(sftp.unlink.bind(sftp), target);
      reply({ path: target });
    },

    async rename({ sftp, msg, reply }) {
      await call(sftp.rename.bind(sftp), String(msg.from || ''), String(msg.to || ''));
      reply({ from: msg.from, to: msg.to });
    },

    async 'read-chunk'({ sftp, msg, reply }) {
      reply(await readChunk(sftp, String(msg.path || ''), msg.offset, msg.length));
    },

    async 'write-open'({ sftp, msg, reply, openUploads }) {
      const target = String(msg.path || '');
      const uploadId = String(msg.uploadId || '');
      if (!target || !uploadId) throw new Error('missing path or uploadId');
      const stream = sftp.createWriteStream(target);
      openUploads.set(uploadId, { stream, size: 0, path: target });
      reply({ uploadId });
    },

    async 'write-chunk'({ msg, reply, openUploads }) {
      const ctx = openUploads.get(String(msg.uploadId || ''));
      if (!ctx) throw new Error('upload not open');
      const buf = Buffer.from(String(msg.data || ''), 'base64');
      await writeChunk(ctx, buf);
      ctx.size += buf.length;
      reply({ size: ctx.size });
    },

    async 'write-close'({ msg, reply, openUploads }) {
      const uploadId = String(msg.uploadId || '');
      const ctx = openUploads.get(uploadId);
      if (!ctx) throw new Error('upload not open');
      await closeUpload(ctx);
      openUploads.delete(uploadId);
      reply({ path: ctx.path, size: ctx.size });
    },
  };

  if (chmod) {
    ops.chmod = async ({ sftp, msg, reply }) => {
      await call(sftp.chmod.bind(sftp), String(msg.path || ''), Number(msg.mode) || 0o644);
      reply({ path: msg.path });
    };
  }

  return ops;
}
