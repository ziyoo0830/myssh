import { getState, setState, getTerminal, confirm, prompt, toast, showContextMenu } from '../store.js';

export function joinPath(base, name) {
  if (!base || base === '/') return `/${name}`;
  return `${base.replace(/\/+$/, '')}/${name}`;
}

export function dirname(p) {
  if (!p || p === '/') return '/';
  const clean = p.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  if (idx <= 0) return '/';
  return clean.slice(0, idx);
}

export function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function activeTab() {
  const s = getState();
  const tab = s.tabs.find((t) => t.id === s.activeTabId);
  if (!tab) return null;
  return tab.panes.find((p) => p.id === tab.activePaneId) || tab.panes[0] || null;
}

/** 每个窗格各自一份 SFTP 状态，互不影响。 */
const DEFAULT_SFTP = { open: false, path: '.', entries: [], selected: null, status: '未连接', loading: false };

function sftpOf(pane) {
  return { ...DEFAULT_SFTP, ...((pane && pane.sftp) || {}) };
}

function patchSftp(patch) {
  const pane = activeTab();
  if (pane) {
    pane.sftp = { ...sftpOf(pane), ...patch };
    // 让 store 发一次更新通知
    setState({ tabs: [...getState().tabs] });
    return;
  }
  setState({ sftp: { ...sftpOf(null), ...patch } });
}

export function openSftp() {
  const tab = activeTab();
  if (!tab) {
    toast('请先连接一个会话，再使用 SFTP');
    return;
  }
  patchSftp({ open: true });
  refreshSftp();
}

export function closeSftp() {
  patchSftp({ open: false });
}

export function toggleSftp() {
  if (sftpOf(activeTab()).open) closeSftp();
  else openSftp();
}

export async function refreshSftp(targetPath) {
  const tab = activeTab();
  if (!sftpOf(tab).open) return;
  if (!tab) {
    patchSftp({ status: '没有活动的会话', entries: [] });
    return;
  }
  if (tab.status !== 'connected') {
    patchSftp({ status: '等待会话连接…' });
    return;
  }
  const terminal = getTerminal(tab.id);
  if (!terminal || typeof terminal.sftpRequest !== 'function') {
    patchSftp({ status: 'SFTP 不可用' });
    return;
  }
  patchSftp({ loading: true, status: '正在读取目录…' });
  try {
    const path = targetPath || getState().sftp.path || '.';
    const real = await terminal.sftpRequest('realpath', { path });
    const dir = real.path || path;
    const list = await terminal.sftpRequest('list', { path: dir });
    patchSftp({
      path: dir,
      entries: list.entries || [],
      selected: null,
      loading: false,
      status: `${(list.entries || []).length} 项 · ${dir}`,
    });
  } catch (err) {
    patchSftp({ entries: [], loading: false, status: 'SFTP 不可用：' + err.message });
  }
}

function base64ToBlob(b64) {
  const raw = atob(b64 || '');
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes]);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function downloadEntry(entry) {
  const tab = activeTab();
  if (!tab || !entry || entry.type === 'd') return;
  const terminal = getTerminal(tab.id);
  if (!terminal) return;
  try {
    const res = await terminal.sftpRequest('download', {
      path: joinPath(getState().sftp.path, entry.name),
    });
    const blob = base64ToBlob(res.data);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.name || entry.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 8000);
    toast(`已下载 ${res.name || entry.name}（${formatSize(res.size)}）`);
  } catch (err) {
    toast('下载失败：' + err.message);
  }
}

export async function uploadFile(file) {
  const tab = activeTab();
  if (!tab || !file) return;
  const terminal = getTerminal(tab.id);
  if (!terminal) return;
  patchSftp({ status: `正在上传 ${file.name}…` });
  try {
    const buffer = await file.arrayBuffer();
    await terminal.sftpRequest('upload', {
      path: joinPath(getState().sftp.path, file.name),
      data: arrayBufferToBase64(buffer),
    });
    toast(`已上传 ${file.name}`);
    await refreshSftp();
  } catch (err) {
    patchSftp({ status: '上传失败：' + err.message });
    toast('上传失败：' + err.message);
  }
}

export async function mkdirEntry() {
  const tab = activeTab();
  if (!tab) return;
  const name = await prompt({ title: '新建目录', label: '目录名称', value: 'new-folder', okLabel: '创建' });
  if (!name || !name.trim()) return;
  const terminal = getTerminal(tab.id);
  try {
    await terminal.sftpRequest('mkdir', { path: joinPath(getState().sftp.path, name.trim()) });
    await refreshSftp();
    toast('目录已创建');
  } catch (err) {
    toast('创建目录失败：' + err.message);
  }
}

export async function renameEntry(entry) {
  const tab = activeTab();
  if (!tab || !entry) return;
  const name = await prompt({ title: '重命名', label: '新名称', value: entry.name, okLabel: '重命名' });
  if (!name || !name.trim() || name.trim() === entry.name) return;
  const terminal = getTerminal(tab.id);
  try {
    await terminal.sftpRequest('rename', {
      from: joinPath(getState().sftp.path, entry.name),
      to: joinPath(getState().sftp.path, name.trim()),
    });
    await refreshSftp();
    toast('已重命名');
  } catch (err) {
    toast('重命名失败：' + err.message);
  }
}

export async function deleteEntry(entry) {
  const tab = activeTab();
  if (!tab || !entry) return;
  const ok = await confirm({
    title: '删除远程文件',
    message: `确定删除 <b>${entry.name}</b> 吗？此操作不可恢复。`,
    danger: true,
    okLabel: '删除',
  });
  if (!ok) return;
  const terminal = getTerminal(tab.id);
  try {
    await terminal.sftpRequest('remove', { path: joinPath(getState().sftp.path, entry.name) });
    await refreshSftp();
    toast('已删除');
  } catch (err) {
    toast('删除失败：' + err.message);
  }
}

export function entryMenu(entry, x, y) {
  showContextMenu(
    [
      { label: '下载', disabled: entry.type === 'd', action: () => downloadEntry(entry) },
      { label: '重命名…', action: () => renameEntry(entry) },
      { label: '删除', action: () => deleteEntry(entry) },
    ],
    x,
    y
  );
}
