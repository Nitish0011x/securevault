import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ExpiryBadge, Field, Icon, Spinner, formatBytes, formatDateTime, useUI } from '../ui.jsx';
import { ShareDialog } from './ShareDialog.jsx';

const DOC_TYPES = ['Aadhaar', 'PAN', 'Passport', 'Driving licence', 'Voter ID', 'Marksheet', 'Degree certificate', 'Bank statement', 'Insurance policy', 'Vehicle RC', 'Medical record', 'Other'];

export function DocDrawer({ docId, folders, onClose, onChanged }) {
  const { toast, confirm } = useUI();
  const [doc, setDoc] = useState(null);
  const [form, setForm] = useState(null);
  const [numberTouched, setNumberTouched] = useState(false);
  const [previewUrl, setPreviewUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [sharing, setSharing] = useState(false);

  const hydrate = (d) => {
    setDoc(d);
    setForm({
      title: d.title, docType: d.docType || '', issuer: d.issuer || '', docNumber: '', issueDate: d.issueDate || '',
      expiryDate: d.expiryDate || '', notes: d.notes || '', tags: d.tags.join(', '), folderId: d.folderId || '',
    });
    setNumberTouched(false);
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [{ document: d }, { url }] = await Promise.all([
          api('GET', `/api/documents/${docId}`),
          api('POST', `/api/documents/${docId}/file-url`, {}),
        ]);
        if (!alive) return;
        hydrate(d);
        setPreviewUrl(url);
      } catch (err) { toast(err.message, 'error'); onClose(); }
    })();
    return () => { alive = false; };
  }, [docId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !sharing && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, sharing]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function revealNumber() {
    try {
      const { docNumber } = await api('GET', `/api/documents/${docId}/number`);
      setForm({ ...form, docNumber: docNumber || '' });
    } catch (err) { toast(err.message, 'error'); }
  }

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const body = {
        title: form.title, docType: form.docType, issuer: form.issuer, issueDate: form.issueDate || null,
        expiryDate: form.expiryDate || null, notes: form.notes, folderId: form.folderId || undefined,
        tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean),
        ...(numberTouched ? { docNumber: form.docNumber } : {}),
      };
      if (!body.folderId) delete body.folderId;
      const { document: d } = await api('PATCH', `/api/documents/${docId}`, body);
      hydrate(d);
      toast('Saved', 'success');
      onChanged();
    } catch (err) { toast(err.message, 'error'); } finally { setSaving(false); }
  }

  async function download() {
    try {
      const { url } = await api('POST', `/api/documents/${docId}/file-url`, { download: true });
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.originalName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) { toast(err.message, 'error'); }
  }

  async function trash() {
    if (!(await confirm({ title: 'Move to trash?', message: `“${doc.title}” stays in trash for 30 days and can be restored.`, confirmLabel: 'Move to trash', danger: true }))) return;
    try {
      await api('POST', `/api/documents/${docId}/trash`);
      toast('Moved to trash', 'success');
      onChanged();
      onClose();
    } catch (err) { toast(err.message, 'error'); }
  }

  return (
    <>
      <div className="drawer-backdrop" onMouseDown={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Document details">
        <div className="drawer-head">
          <h2>{doc ? doc.title : 'Document'}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        {!doc ? <div className="center-pad"><Spinner /></div> : (
          <div className="drawer-body">
            <div className="preview">
              {previewUrl && doc.mime === 'application/pdf' && <iframe title={`Preview of ${doc.title}`} src={previewUrl} />}
              {previewUrl && doc.mime.startsWith('image/') && <img src={previewUrl} alt={`Preview of ${doc.title}`} />}
            </div>
            <div className="row gap wrap meta-row">
              <span className="badge">{doc.mime === 'application/pdf' ? 'PDF' : doc.mime.split('/')[1].toUpperCase()}</span>
              <span className="badge">{formatBytes(doc.size)}</span>
              <span className="badge">Added {formatDateTime(doc.createdAt)}</span>
              <ExpiryBadge status={doc.expiryStatus} date={doc.expiryDate} />
            </div>
            <div className="row gap wrap">
              <button className="btn" onClick={download}><Icon name="download" size={16} /> Download</button>
              <button className="btn" onClick={() => setSharing(true)}><Icon name="share" size={16} /> Share</button>
              <button className="btn btn-danger-ghost" onClick={trash}><Icon name="trash" size={16} /> Trash</button>
            </div>

            <form onSubmit={save} className="stack">
              <h3 className="section-title">Details</h3>
              <Field label="Title"><input required maxLength={200} value={form.title} onChange={set('title')} /></Field>
              <div className="grid-2">
                <Field label="Document type">
                  <input list="doc-types" maxLength={80} value={form.docType} onChange={set('docType')} placeholder="e.g. Passport" />
                  <datalist id="doc-types">{DOC_TYPES.map((t) => <option key={t} value={t} />)}</datalist>
                </Field>
                <Field label="Issued by"><input maxLength={120} value={form.issuer} onChange={set('issuer')} placeholder="e.g. UIDAI" /></Field>
              </div>
              <Field label="Document number" hint="Stored encrypted. Shown masked until you reveal it.">
                <div className="copy-row">
                  <input
                    maxLength={60} value={form.docNumber} autoComplete="off"
                    placeholder={doc.docNumberMasked || 'Not set'}
                    onChange={(e) => { setNumberTouched(true); setForm({ ...form, docNumber: e.target.value }); }}
                  />
                  {doc.docNumberMasked && !numberTouched && !form.docNumber && (
                    <button type="button" className="btn" onClick={revealNumber}><Icon name="eye" size={16} /> Reveal</button>
                  )}
                </div>
              </Field>
              <div className="grid-2">
                <Field label="Issue date"><input type="date" value={form.issueDate} onChange={set('issueDate')} /></Field>
                <Field label="Expiry date" hint="We email you 30 and 7 days before."><input type="date" value={form.expiryDate} onChange={set('expiryDate')} /></Field>
              </div>
              <Field label="Folder">
                <select value={form.folderId} onChange={set('folderId')}>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </Field>
              <Field label="Tags" hint="Comma separated, up to 10."><input value={form.tags} onChange={set('tags')} placeholder="id, government" /></Field>
              <Field label="Notes"><textarea rows={3} maxLength={2000} value={form.notes} onChange={set('notes')} /></Field>
              <button className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
            </form>
          </div>
        )}
      </aside>
      {sharing && doc && <ShareDialog doc={doc} onClose={() => setSharing(false)} />}
    </>
  );
}
