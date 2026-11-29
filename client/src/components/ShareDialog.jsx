import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Field, Icon, Modal, formatDateTime, timeLeft, useUI } from '../ui.jsx';

export function ShareDialog({ doc, onClose }) {
  const { toast, confirm } = useUI();
  const [existing, setExisting] = useState([]);
  const [form, setForm] = useState({ expiresIn: '24h', pin: '', allowDownload: false });
  const [created, setCreated] = useState(null); // { url }
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const d = await api('GET', '/api/shares');
    setExisting(d.shares.filter((s) => s.docId === doc.id));
  }, [doc.id]);
  useEffect(() => { load().catch(() => {}); }, [load]);

  async function create(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const d = await api('POST', `/api/documents/${doc.id}/shares`, {
        expiresIn: form.expiresIn, allowDownload: form.allowDownload, ...(form.pin ? { pin: form.pin } : {}),
      });
      setCreated({ url: `${window.location.origin}${d.path}`, hasPin: !!form.pin });
      setForm({ ...form, pin: '' });
      load();
    } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { toast('Copy failed. Select the link and copy it manually.', 'error'); }
  }

  async function revoke(s) {
    if (!(await confirm({ title: 'Revoke link?', message: 'Anyone holding this link will lose access immediately.', confirmLabel: 'Revoke', danger: true }))) return;
    try { await api('DELETE', `/api/shares/${s.id}`); toast('Link revoked', 'success'); load(); } catch (err) { toast(err.message, 'error'); }
  }

  return (
    <Modal title={`Share “${doc.title}”`} onClose={onClose}>
      {created ? (
        <div className="stack">
          <div className="notice notice-ok"><Icon name="check" size={16} /> Link created. Copy it now: for security it can't be shown again.</div>
          <div className="copy-row">
            <input readOnly value={created.url} onFocus={(e) => e.target.select()} aria-label="Share link" />
            <button className="btn btn-primary" onClick={copy}><Icon name="copy" size={16} /> {copied ? 'Copied' : 'Copy'}</button>
          </div>
          {created.hasPin && <p className="muted small">Send the PIN separately, through a different channel than the link.</p>}
          <button className="btn" onClick={() => setCreated(null)}>Create another link</button>
        </div>
      ) : (
        <form onSubmit={create} className="stack">
          <div className="grid-2">
            <Field label="Link expires after">
              <select value={form.expiresIn} onChange={(e) => setForm({ ...form, expiresIn: e.target.value })}>
                <option value="1h">1 hour</option><option value="24h">24 hours</option><option value="7d">7 days</option>
              </select>
            </Field>
            <Field label="PIN (optional)" hint="4 to 8 digits">
              <input inputMode="numeric" pattern="\d{4,8}" maxLength={8} placeholder="None" value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '') })} />
            </Field>
          </div>
          <label className="check">
            <input type="checkbox" checked={form.allowDownload} onChange={(e) => setForm({ ...form, allowDownload: e.target.checked })} />
            <span>Allow download <span className="muted">(otherwise view-only, with no download button)</span></span>
          </label>
          <p className="muted small">Viewers only see the file, title and issuer. The document number and your notes are never shared.</p>
          <button className="btn btn-primary" disabled={busy}><Icon name="link" size={16} /> {busy ? 'Creating…' : 'Create link'}</button>
        </form>
      )}

      {existing.length > 0 && (
        <>
          <h3 className="section-title">Links for this document</h3>
          <ul className="plain-list">
            {existing.map((s) => (
              <li key={s.id} className="list-row">
                <div>
                  <span className={`badge ${s.status === 'active' ? 'badge-ok' : ''}`}>{s.status}</span>{' '}
                  <span className="small">{s.status === 'active' ? timeLeft(s.expiresAt) : formatDateTime(s.expiresAt)}</span>
                  <div className="muted small">{s.accessCount} view{s.accessCount === 1 ? '' : 's'} · {s.hasPin ? 'PIN' : 'no PIN'} · {s.allowDownload ? 'download allowed' : 'view-only'}</div>
                </div>
                {s.status === 'active' && <button className="btn btn-sm btn-danger-ghost" onClick={() => revoke(s)}>Revoke</button>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
