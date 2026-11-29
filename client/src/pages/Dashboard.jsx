import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Link } from '../router.jsx';
import { EmptyState, ExpiryBadge, Icon, Spinner, formatBytes, formatDateTime, useUI } from '../ui.jsx';

export function DashboardPage() {
  const { user } = useAuth();
  const { toast } = useUI();
  const [s, setS] = useState(null);

  useEffect(() => { api('GET', '/api/stats').then(setS).catch((e) => toast(e.message, 'error')); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!s) return <div className="center-pad"><Spinner /></div>;
  const pct = Math.min(100, (s.usedBytes / s.quotaBytes) * 100);
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="page">
      <h1>{greet}, {user.name.split(' ')[0]}</h1>
      <p className="muted">Here's what's in your vault.</p>

      <div className="stat-grid">
        <Link to="/vault" className="stat"><Icon name="file" /><div><div className="stat-num">{s.docCount}</div><div className="muted small">Documents</div></div></Link>
        <Link to="/shares" className="stat"><Icon name="share" /><div><div className="stat-num">{s.activeShares}</div><div className="muted small">Active share links</div></div></Link>
        <Link to="/trash" className="stat"><Icon name="trash" /><div><div className="stat-num">{s.trashCount}</div><div className="muted small">In trash</div></div></Link>
        <div className="stat stat-static">
          <Icon name="shield" />
          <div className="grow">
            <div className="stat-num small-num">{formatBytes(s.usedBytes)} <span className="muted small">of {formatBytes(s.quotaBytes)}</span></div>
            <div className="bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Storage used"><div style={{ width: `${pct}%` }} className={pct > 90 ? 'danger' : ''} /></div>
          </div>
        </div>
      </div>

      <div className="grid-2 gap-lg">
        <section className="card">
          <div className="card-head"><h2><Icon name="clock" size={18} /> Expiring soon</h2></div>
          {s.expiring.length === 0 ? <p className="muted pad">Nothing expires in the next 60 days. 🎉</p> : (
            <ul className="plain-list">
              {s.expiring.map((d) => (
                <li key={d.id} className="list-row">
                  <div><div className="strong">{d.title}</div><div className="muted small">{d.docType || d.originalName}</div></div>
                  <ExpiryBadge status={d.expiryStatus} date={d.expiryDate} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <div className="card-head"><h2><Icon name="upload" size={18} /> Recent uploads</h2><Link to="/vault" className="small">View all</Link></div>
          {s.recent.length === 0 ? (
            <EmptyState icon="upload" title="No documents yet"><Link to="/vault" className="btn btn-primary">Upload your first document</Link></EmptyState>
          ) : (
            <ul className="plain-list">
              {s.recent.map((d) => (
                <li key={d.id} className="list-row">
                  <div><div className="strong">{d.title}</div><div className="muted small">{formatBytes(d.size)}</div></div>
                  <span className="muted small">{formatDateTime(d.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
