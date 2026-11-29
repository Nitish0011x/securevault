import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Icon, Spinner, formatBytes, useUI } from '../ui.jsx';

export function AdminPage() {
  const { toast } = useUI();
  const [s, setS] = useState(null);
  useEffect(() => { api('GET', '/api/admin/stats').then(setS).catch((e) => toast(e.message, 'error')); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return <div className="center-pad"><Spinner /></div>;

  const tiles = [
    ['users', 'Users', s.users], ['check', 'Verified users', s.verifiedUsers], ['plus', 'New in last 7 days', s.newUsersLast7Days],
    ['shield', 'With two-step on', s.twoFactorUsers], ['file', 'Documents', s.documents], ['trash', 'In trash', s.documentsInTrash],
    ['lock', 'Encrypted storage', formatBytes(s.storageBytes)], ['activity', 'Active sessions', s.activeSessions], ['share', 'Active share links', s.activeShareLinks],
  ];
  return (
    <div className="page">
      <h1>Admin overview</h1>
      <p className="muted">Aggregate usage only. Administrators cannot see anyone's documents, names or document numbers.</p>
      <div className="stat-grid">
        {tiles.map(([icon, label, value]) => (
          <div key={label} className="stat stat-static"><Icon name={icon} /><div><div className="stat-num">{value}</div><div className="muted small">{label}</div></div></div>
        ))}
      </div>
    </div>
  );
}
