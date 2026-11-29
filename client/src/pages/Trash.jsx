import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { EmptyState, Icon, Spinner, formatBytes, formatDateTime, useUI } from '../ui.jsx';

export function TrashPage() {
  const { toast, confirm } = useUI();
  const [docs, setDocs] = useState(null);

  const load = useCallback(() => api('GET', '/api/documents?trash=1&limit=100&sort=updated').then((d) => setDocs(d.documents)).catch((e) => toast(e.message, 'error')), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  async function restore(d) {
    try { await api('POST', `/api/documents/${d.id}/restore`); toast('Restored', 'success'); load(); } catch (e) { toast(e.message, 'error'); }
  }
  async function destroy(d) {
    if (!(await confirm({ title: 'Delete forever?', message: `“${d.title}” and its encrypted file will be permanently removed. This cannot be undone.`, confirmLabel: 'Delete forever', danger: true }))) return;
    try { await api('DELETE', `/api/documents/${d.id}`); toast('Permanently deleted', 'success'); load(); } catch (e) { toast(e.message, 'error'); }
  }
  async function empty() {
    if (!(await confirm({ title: 'Empty trash?', message: `${docs.length} document(s) will be permanently deleted. This cannot be undone.`, confirmLabel: 'Empty trash', danger: true }))) return;
    try { await api('POST', '/api/documents/bulk', { action: 'delete', ids: docs.map((d) => d.id) }); toast('Trash emptied', 'success'); load(); } catch (e) { toast(e.message, 'error'); }
  }

  if (!docs) return <div className="center-pad"><Spinner /></div>;
  const daysLeft = (d) => Math.max(0, 30 - Math.floor((Date.now() - d.deletedAt) / 86400_000));

  return (
    <div className="page">
      <div className="toolbar">
        <div><h1>Trash</h1><p className="muted">Items are deleted automatically after 30 days.</p></div>
        {docs.length > 0 && <button className="btn btn-danger-ghost" onClick={empty}><Icon name="trash" size={16} /> Empty trash</button>}
      </div>
      {docs.length === 0 ? <EmptyState icon="trash" title="Trash is empty">Documents you delete show up here first.</EmptyState> : (
        <ul className="card plain-list">
          {docs.map((d) => (
            <li key={d.id} className="list-row">
              <div>
                <div className="strong">{d.title}</div>
                <div className="muted small">{formatBytes(d.size)} · deleted {formatDateTime(d.deletedAt)} · {daysLeft(d)} days left</div>
              </div>
              <div className="row gap">
                <button className="btn btn-sm" onClick={() => restore(d)}><Icon name="restore" size={14} /> Restore</button>
                <button className="btn btn-sm btn-danger-ghost" onClick={() => destroy(d)}>Delete forever</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
