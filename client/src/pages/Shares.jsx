import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { EmptyState, Icon, Spinner, describeAgent, formatDateTime, timeLeft, useUI } from '../ui.jsx';

export function SharesPage() {
  const { toast, confirm } = useUI();
  const [shares, setShares] = useState(null);
  const [openLog, setOpenLog] = useState(null);
  const [log, setLog] = useState([]);

  const load = useCallback(() => api('GET', '/api/shares').then((d) => setShares(d.shares)).catch((e) => toast(e.message, 'error')), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  async function revoke(s) {
    if (!(await confirm({ title: 'Revoke link?', message: 'Anyone holding this link will lose access immediately.', confirmLabel: 'Revoke', danger: true }))) return;
    try { await api('DELETE', `/api/shares/${s.id}`); toast('Link revoked', 'success'); load(); } catch (e) { toast(e.message, 'error'); }
  }

  async function toggleLog(s) {
    if (openLog === s.id) return setOpenLog(null);
    try { const d = await api('GET', `/api/shares/${s.id}/log`); setLog(d.log); setOpenLog(s.id); } catch (e) { toast(e.message, 'error'); }
  }

  if (!shares) return <div className="center-pad"><Spinner /></div>;
  return (
    <div className="page">
      <h1>Shared links</h1>
      <p className="muted">Links you created. To share a document, open it in your vault and choose Share.</p>
      {shares.length === 0 ? <EmptyState icon="share" title="No links yet">Share links are time-limited and can be revoked at any time.</EmptyState> : (
        <ul className="card plain-list">
          {shares.map((s) => (
            <li key={s.id} className="list-block">
              <div className="list-row">
                <div>
                  <div className="strong">{s.docTitle}</div>
                  <div className="muted small">
                    <span className={`badge ${s.status === 'active' ? 'badge-ok' : ''}`}>{s.status}</span>{' '}
                    {s.status === 'active' ? timeLeft(s.expiresAt) : `ended ${formatDateTime(s.expiresAt)}`} · {s.accessCount} view{s.accessCount === 1 ? '' : 's'} · {s.hasPin ? 'PIN protected' : 'no PIN'} · {s.allowDownload ? 'download allowed' : 'view-only'}
                  </div>
                </div>
                <div className="row gap">
                  <button className="btn btn-sm" onClick={() => toggleLog(s)}><Icon name="eye" size={14} /> {openLog === s.id ? 'Hide' : 'Access log'}</button>
                  {s.status === 'active' && <button className="btn btn-sm btn-danger-ghost" onClick={() => revoke(s)}>Revoke</button>}
                </div>
              </div>
              {openLog === s.id && (
                <div className="log-box">
                  {log.length === 0 ? <p className="muted small">Nobody has opened this link yet.</p> : (
                    <table className="table">
                      <thead><tr><th>When</th><th>Result</th><th>IP address</th><th>Device</th></tr></thead>
                      <tbody>{log.map((l, i) => (
                        <tr key={i}><td>{formatDateTime(l.at)}</td><td>{l.success ? <span className="badge badge-ok">opened</span> : <span className="badge badge-danger">wrong PIN</span>}</td><td className="mono">{l.ip}</td><td>{describeAgent(l.userAgent)}</td></tr>
                      ))}</tbody>
                    </table>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
