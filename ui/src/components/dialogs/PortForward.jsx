import React, { useCallback, useEffect, useRef, useState } from 'react';
import { closeDialog, getTerminal, toast } from '../../store.js';
import DialogShell from './DialogShell.jsx';

const DEFAULT_PORTS = [80, 443, 3306, 5432, 6379, 8080, 8888, 9200, 27017];

const PORT_LABEL = {
  21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 80: 'HTTP',
  110: 'POP3', 143: 'IMAP', 443: 'HTTPS', 3306: 'MySQL', 5432: 'PostgreSQL',
  6379: 'Redis', 8080: 'HTTP-Alt', 8443: 'HTTPS-Alt', 8888: 'HTTP-Alt2',
  9000: 'PHP-FPM', 9200: 'Elasticsearch', 27017: 'MongoDB',
};

/** 端口转发对话框（P1-1）：扫描远程端口 + 建立本地/远程转发。 */
export default function PortForwardDialog({ dialog }) {
  const paneId = dialog.props && dialog.props.paneId;
  const terminalRef = useRef(null);
  const [tab, setTab] = useState('scan');
  const [ports, setPorts] = useState([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [forwardError, setForwardError] = useState('');
  const [localInfo, setLocalInfo] = useState(null);

  const [localPort, setLocalPort] = useState('');
  const [remoteHost, setRemoteHost] = useState('127.0.0.1');
  const [remotePort, setRemotePort] = useState('');

  const [rRemotePort, setRRemotePort] = useState('');
  const [rLocalHost, setRLocalHost] = useState('127.0.0.1');
  const [rLocalPort, setRLocalPort] = useState('');

  useEffect(() => {
    terminalRef.current = getTerminal(paneId);
    if (!terminalRef.current) toast('当前窗格未连接，无法端口转发');
  }, [paneId]);

  const close = () => closeDialog(dialog.id, true);

  const scan = useCallback(async () => {
    setScanning(true);
    setScanError('');
    setPorts([]);
    try {
      const res = await terminalRef.current.portScan(DEFAULT_PORTS);
      setPorts((res && res.ports) || []);
      const open = ((res && res.ports) || []).filter((p) => p.open);
      if (open.length) toast(`发现 ${open.length} 个开放端口`);
    } catch (err) {
      setScanError((err && err.message) || '扫描失败');
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'scan') scan();
  }, [tab, scan]);

  const doForwardLocal = async () => {
    setForwardError('');
    try {
      const res = await terminalRef.current.portForwardLocal(
        Number(localPort) || 0,
        remoteHost,
        Number(remotePort) || 80
      );
      setLocalInfo({
        localPort: res.localPort || localPort,
        remoteHost: res.remoteHost,
        remotePort: res.remotePort,
      });
      toast(`已建立本地转发 127.0.0.1:${res.localPort || localPort} → ${res.remoteHost}:${res.remotePort}`);
    } catch (err) {
      setForwardError((err && err.message) || '转发失败');
    }
  };

  const doForwardRemote = async () => {
    setForwardError('');
    try {
      const res = await terminalRef.current.portForwardRemote(
        Number(rRemotePort) || 8080,
        rLocalHost,
        Number(rLocalPort) || 22
      );
      toast(`已建立远程转发 127.0.0.1:${res.remotePort} → ${rLocalHost}:${rLocalPort}`);
    } catch (err) {
      setForwardError((err && err.message) || '转发失败');
    }
  };

  return (
    <DialogShell title="端口转发" width={620} onClose={close} closeReason={true} onBackdrop={close}
      footer={
        <button type="button" className="btn primary" onClick={close}>关闭</button>
      }
    >
      <div className="portforward-tabs" role="tablist">
        {[
          ['scan', '扫描端口'],
          ['local', '本地 → 远程'],
          ['remote', '远程 → 本地'],
        ].map(([id, label]) => (
          <button key={id} type="button"
            className={`portforward-tab${tab === id ? ' active' : ''}`}
            onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'scan' && (
        <div className="portforward-body">
          {scanning ? <div className="sheet-empty">正在扫描…</div> : null}
          {scanError ? <div className="form-hint error-hint" role="alert">{scanError}</div> : null}
          {!scanning && !scanError && ports.length ? (
            <table className="sheet-table">
              <thead>
                <tr><th>端口</th><th>服务</th><th>状态</th></tr>
              </thead>
              <tbody>
                {ports.map((p) => (
                  <tr key={p.port}>
                    <td>{p.port}</td>
                    <td>{PORT_LABEL[p.port] || ''}</td>
                    <td>{p.open ? <span className="pf-open">开放</span> : <span className="pf-closed">关闭</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <button type="button" className="btn" onClick={scan} disabled={scanning}>
            重新扫描
          </button>
        </div>
      )}

      {tab === 'local' && (
        <div className="portforward-body">
          <div className="form-grid">
            <label className="form-row">
              <span className="form-label">本地端口</span>
              <input type="number" value={localPort} onChange={(e) => setLocalPort(e.target.value)}
                placeholder="0 = 自动分配" />
            </label>
            <label className="form-row">
              <span className="form-label">远程主机</span>
              <input type="text" value={remoteHost} onChange={(e) => setRemoteHost(e.target.value)} />
            </label>
            <label className="form-row">
              <span className="form-label">远程端口</span>
              <input type="number" value={remotePort} onChange={(e) => setRemotePort(e.target.value)} />
            </label>
          </div>
          <button type="button" className="btn primary" onClick={doForwardLocal}>建立转发</button>
          {localInfo ? (
            <div className="form-hint" role="status">
              转发已建立：127.0.0.1:{localInfo.localPort} → {localInfo.remoteHost}:{localInfo.remotePort}
            </div>
          ) : null}
        </div>
      )}

      {tab === 'remote' && (
        <div className="portforward-body">
          <div className="form-grid">
            <label className="form-row">
              <span className="form-label">远程端口</span>
              <input type="number" value={rRemotePort} onChange={(e) => setRRemotePort(e.target.value)} />
            </label>
            <label className="form-row">
              <span className="form-label">本地主机</span>
              <input type="text" value={rLocalHost} onChange={(e) => setRLocalHost(e.target.value)} />
            </label>
            <label className="form-row">
              <span className="form-label">本地端口</span>
              <input type="number" value={rLocalPort} onChange={(e) => setRLocalPort(e.target.value)} />
            </label>
          </div>
          <button type="button" className="btn primary" onClick={doForwardRemote}>建立转发</button>
        </div>
      )}

      {forwardError ? <div className="form-hint error-hint" role="alert">{forwardError}</div> : null}
    </DialogShell>
  );
}
