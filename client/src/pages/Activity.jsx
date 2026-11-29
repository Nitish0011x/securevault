import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { EmptyState, Spinner, describeAgent, formatDateTime, useUI } from '../ui.jsx';

const LABELS = {
  register: 'Account created', email_verified: 'Email verified', login: 'Signed in', logout: 'Signed out', login_failed: 'Failed sign-in attempt',
  account_locked: 'Account temporarily locked', password_changed: 'Password changed', password_reset: 'Password reset', session_revoked: 'Device signed out',
  refresh_reuse_detected: 'Suspicious session reuse blocked', '2fa_enabled': 'Two-step verification enabled', '2fa_disabled': 'Two-step verification disabled',
  upload: 'Document uploaded', view: 'Document viewed', download: 'Document downloaded', update: 'Details edited', reveal_number: 'Document number revealed',
  trash: 'Moved to trash', restore: 'Restored from trash', delete_permanent: 'Permanently deleted', share_created: 'Share link created',
  share_revoked: 'Share link revoked', share_viewed: 'Share link opened', share_download: 'Shared document downloaded',
};
const WARN = new Set(['login_failed', 'account_locked', 'refresh_reuse_detected', 'delete_permanent', '2fa_disabled']);

export function ActivityPage() {
  const { toast } = useUI();
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);

  useEffect(() => { api('GET', `/api/activity?page=${page}&limit=25`).then(setData).catch((e) => toast(e.message, 'error')); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <div className="center-pad"><Spinner /></div>;
  const pages = Math.max(1, Math.ceil(data.total / data.limit));
  return (
    <div className="page">
      <h1>Activity</h1>
      <p className="muted">Everything that happened in your account. If something here looks wrong, change your password and sign out other devices in Settings.</p>
      {data.events.length === 0 ? <EmptyState icon="activity" title="No activity yet" /> : (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>Event</th><th>Details</th><th>Time</th><th>IP address</th><th>Device</th></tr></thead>
            <tbody>
              {data.events.map((e) => (
                <tr key={e.id}>
                  <td><span className={`badge ${WARN.has(e.action) ? 'badge-warn' : ''}`}>{LABELS[e.action] || e.action}</span></td>
                  <td className="clip">{e.detail || '—'}</td>
                  <td className="nowrap">{formatDateTime(e.at)}</td>
                  <td className="mono">{e.ip}</td>
                  <td>{describeAgent(e.userAgent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav className="pager" aria-label="Pagination">
          <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="muted small">Page {page} of {pages}</span>
          <button className="btn btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </nav>
      )}
    </div>
  );
}
