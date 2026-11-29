import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, uploadFile } from '../api.js';
import { DocDrawer } from '../components/DocDrawer.jsx';
import { EmptyState, ExpiryBadge, Icon, Spinner, formatBytes, useUI } from '../ui.jsx';

const ALLOWED = /\.(pdf|jpe?g|png)$/i;
const MAX_BYTES = 10 * 1024 * 1024;

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function VaultPage() {
  const { toast, confirm } = useUI();
  const [folders, setFolders] = useState([]);
  const [folderId, setFolderId] = useState(null);
  const [docs, setDocs] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [sort, setSort] = useState('created');
  const [order, setOrder] = useState('desc');
  const [view, setView] = useState(() => { try { return localStorage.getItem('sv-view') || 'grid'; } catch { return 'grid'; } });
  const [selected, setSelected] = useState(new Set());
  const [openId, setOpenId] = useState(null);
  const [uploads, setUploads] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [newFolder, setNewFolder] = useState(null); // null = hidden, string = input value
  const [renaming, setRenaming] = useState(null); // { id, name }
  const [reload, setReload] = useState(0);
  const fileInput = useRef(null);
  const dragDepth = useRef(0);
  const PAGE_SIZE = 24;

  const loadFolders = useCallback(async () => {
    const d = await api('GET', '/api/folders');
    setFolders(d.folders);
  }, []);

  useEffect(() => { loadFolders().catch((e) => toast(e.message, 'error')); }, [loadFolders, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const params = new URLSearchParams({ sort, order, page: String(page), limit: String(PAGE_SIZE) });
    if (folderId) params.set('folderId', folderId);
    if (dq) params.set('q', dq);
    api('GET', `/api/documents?${params}`)
      .then((d) => { if (alive) { setDocs(d.documents); setTotal(d.total); } })
      .catch((e) => toast(e.message, 'error'))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [folderId, dq, sort, order, page, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setPage(1); setSelected(new Set()); }, [folderId, dq, sort, order]);
  useEffect(() => { try { localStorage.setItem('sv-view', view); } catch { /* ignore */ } }, [view]);

  const refresh = () => setReload((n) => n + 1);

  // ------------------------------------------------------------ uploads
  async function startUploads(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    const items = files.map((f, i) => ({ id: `${Date.now()}-${i}`, name: f.name, size: f.size, progress: 0, status: 'queued', error: '', file: f }));
    setUploads((u) => [...items, ...u]);
    const patch = (id, p) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, ...p } : x)));
    let ok = 0;
    for (const it of items) {
      if (!ALLOWED.test(it.name)) { patch(it.id, { status: 'error', error: 'Only PDF, JPG and PNG files are allowed' }); continue; }
      if (it.size > MAX_BYTES) { patch(it.id, { status: 'error', error: 'File is larger than 10 MB' }); continue; }
      if (it.size === 0) { patch(it.id, { status: 'error', error: 'File is empty' }); continue; }
      patch(it.id, { status: 'uploading' });
      try {
        await uploadFile(it.file, { folderId, onProgress: (p) => patch(it.id, { progress: p }) });
        patch(it.id, { status: 'done', progress: 1 });
        ok++;
      } catch (err) {
        patch(it.id, { status: 'error', error: err instanceof ApiError ? err.message : 'Upload failed' });
      }
    }
    if (ok) { toast(`${ok} file${ok > 1 ? 's' : ''} encrypted and stored`, 'success'); refresh(); }
    setTimeout(() => setUploads((u) => u.filter((x) => x.status === 'error' || x.status === 'uploading' || x.status === 'queued')), 4000);
  }

  const onDrop = (e) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    startUploads(e.dataTransfer.files);
  };

  // ------------------------------------------------------------ folders
  async function createFolder(e) {
    e.preventDefault();
    const name = (newFolder || '').trim();
    if (!name) return setNewFolder(null);
    try {
      const d = await api('POST', '/api/folders', { name });
      setNewFolder(null);
      await loadFolders();
      setFolderId(d.folder.id);
    } catch (err) { toast(err.message, 'error'); }
  }

  async function renameFolder(e) {
    e.preventDefault();
    try {
      await api('PATCH', `/api/folders/${renaming.id}`, { name: renaming.name });
      setRenaming(null);
      loadFolders();
    } catch (err) { toast(err.message, 'error'); }
  }

  async function deleteFolder(f) {
    if (!(await confirm({ title: `Delete “${f.name}”?`, message: 'Its documents are not deleted; they move to “Other”.', confirmLabel: 'Delete folder', danger: true }))) return;
    try {
      await api('DELETE', `/api/folders/${f.id}`);
      if (folderId === f.id) setFolderId(null);
      refresh();
    } catch (err) { toast(err.message, 'error'); }
  }

  // ------------------------------------------------------------- bulk
  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allSelected = docs.length > 0 && docs.every((d) => selected.has(d.id));

  async function bulk(action, extra = {}) {
    const ids = [...selected];
    if (action === 'trash' && !(await confirm({ title: `Move ${ids.length} document${ids.length > 1 ? 's' : ''} to trash?`, message: 'You can restore them from the trash for 30 days.', confirmLabel: 'Move to trash', danger: true }))) return;
    try {
      const d = await api('POST', '/api/documents/bulk', { action, ids, ...extra });
      toast(`${d.affected} updated`, 'success');
      setSelected(new Set());
      refresh();
    } catch (err) { toast(err.message, 'error'); }
  }

  const currentFolder = folders.find((f) => f.id === folderId);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div
      className="vault"
      onDragEnter={(e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth.current++; setDragging(true); } }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <aside className="folders" aria-label="Folders">
        <button className={`folder-item ${folderId === null ? 'active' : ''}`} onClick={() => setFolderId(null)}>
          <Icon name="folder" size={16} /> <span>All documents</span>
        </button>
        {folders.map((f) => (
          <div key={f.id} className={`folder-item ${folderId === f.id ? 'active' : ''}`}>
            {renaming?.id === f.id ? (
              <form onSubmit={renameFolder} className="inline-form">
                <input autoFocus value={renaming.name} maxLength={50} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} onBlur={() => setRenaming(null)} aria-label="Folder name" />
              </form>
            ) : (
              <>
                <button className="folder-main" onClick={() => setFolderId(f.id)}><Icon name="folder" size={16} /> <span>{f.name}</span></button>
                <span className="count">{f.count}</span>
                {!f.isDefault && (
                  <span className="folder-actions">
                    <button className="icon-btn sm" onMouseDown={(e) => e.preventDefault()} onClick={() => setRenaming({ id: f.id, name: f.name })} aria-label={`Rename ${f.name}`}><Icon name="edit" size={14} /></button>
                    <button className="icon-btn sm" onClick={() => deleteFolder(f)} aria-label={`Delete ${f.name}`}><Icon name="trash" size={14} /></button>
                  </span>
                )}
              </>
            )}
          </div>
        ))}
        {newFolder === null ? (
          <button className="folder-item add" onClick={() => setNewFolder('')}><Icon name="plus" size={16} /> New folder</button>
        ) : (
          <form onSubmit={createFolder} className="inline-form pad">
            <input autoFocus placeholder="Folder name" maxLength={50} value={newFolder} onChange={(e) => setNewFolder(e.target.value)} onBlur={() => !newFolder && setNewFolder(null)} aria-label="New folder name" />
          </form>
        )}
      </aside>

      <section className="vault-main">
        <div className="toolbar">
          <h1>{currentFolder ? currentFolder.name : 'All documents'}</h1>
          <div className="toolbar-right">
            <div className="search">
              <Icon name="search" size={16} />
              <input type="search" placeholder="Search title, issuer, tag…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search documents" />
            </div>
            <select value={`${sort}:${order}`} onChange={(e) => { const [s, o] = e.target.value.split(':'); setSort(s); setOrder(o); }} aria-label="Sort by">
              <option value="created:desc">Newest first</option>
              <option value="created:asc">Oldest first</option>
              <option value="title:asc">Title A–Z</option>
              <option value="title:desc">Title Z–A</option>
              <option value="expiry:asc">Expiring soonest</option>
              <option value="size:desc">Largest first</option>
            </select>
            <div className="seg" role="group" aria-label="View">
              <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} aria-label="Grid view" aria-pressed={view === 'grid'}><Icon name="grid" size={16} /></button>
              <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label="List view" aria-pressed={view === 'list'}><Icon name="list" size={16} /></button>
            </div>
            <button className="btn btn-primary" onClick={() => fileInput.current?.click()}><Icon name="upload" size={16} /> Upload</button>
            <input ref={fileInput} type="file" hidden multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/png,image/jpeg" onChange={(e) => { startUploads(e.target.files); e.target.value = ''; }} data-testid="file-input" />
          </div>
        </div>

        {selected.size > 0 && (
          <div className="bulkbar" role="toolbar" aria-label="Bulk actions">
            <label className="check"><input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(docs.map((d) => d.id)))} /> <strong>{selected.size} selected</strong></label>
            <select defaultValue="" onChange={(e) => { if (e.target.value) { bulk('move', { folderId: e.target.value }); e.target.value = ''; } }} aria-label="Move selected to folder">
              <option value="" disabled>Move to…</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
            <button className="btn btn-sm btn-danger-ghost" onClick={() => bulk('trash')}><Icon name="trash" size={14} /> Trash</button>
            <button className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>Clear</button>
          </div>
        )}

        {uploads.length > 0 && (
          <ul className="uploads" aria-label="Uploads">
            {uploads.map((u) => (
              <li key={u.id} className={`upload upload-${u.status}`}>
                <Icon name={u.status === 'done' ? 'check' : u.status === 'error' ? 'alert' : 'upload'} size={16} />
                <div className="upload-info">
                  <div className="upload-name">{u.name} <span className="muted small">{formatBytes(u.size)}</span></div>
                  {u.status === 'error' ? <div className="small danger-text">{u.error}</div> : <div className="bar"><div style={{ width: `${Math.round(u.progress * 100)}%` }} /></div>}
                </div>
                {u.status === 'error' && <button className="icon-btn sm" onClick={() => setUploads((l) => l.filter((x) => x.id !== u.id))} aria-label="Dismiss"><Icon name="x" size={14} /></button>}
              </li>
            ))}
          </ul>
        )}

        {loading && !docs.length ? <div className="center-pad"><Spinner /></div> : docs.length === 0 ? (
          <EmptyState icon="upload" title={dq ? 'No matching documents' : 'Nothing here yet'}>
            {dq ? 'Try a different search term.' : <>Drag files anywhere on this page, or use <strong>Upload</strong>. PDF, JPG and PNG up to 10 MB.</>}
          </EmptyState>
        ) : (
          <div className={view === 'grid' ? 'doc-grid' : 'doc-list'}>
            {docs.map((d) => (
              <article key={d.id} className={`doc ${selected.has(d.id) ? 'selected' : ''}`}>
                <label className="doc-check" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" checked={selected.has(d.id)} onChange={() => toggle(d.id)} aria-label={`Select ${d.title}`} />
                </label>
                <button className="doc-open" onClick={() => setOpenId(d.id)} aria-label={`Open ${d.title}`}>
                  <div className={`doc-icon ${d.mime === 'application/pdf' ? 'pdf' : 'img'}`}><Icon name={d.mime === 'application/pdf' ? 'file' : 'image'} size={22} /></div>
                  <div className="doc-text">
                    <div className="doc-title">{d.title}</div>
                    <div className="muted small">{[d.docType, d.issuer].filter(Boolean).join(' · ') || d.originalName}</div>
                    <div className="doc-meta"><span className="muted small">{formatBytes(d.size)}</span><ExpiryBadge status={d.expiryStatus} date={d.expiryDate} />{d.docNumberMasked && <span className="badge mono">{d.docNumberMasked}</span>}</div>
                  </div>
                </button>
              </article>
            ))}
          </div>
        )}

        {pages > 1 && (
          <nav className="pager" aria-label="Pagination">
            <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="muted small">Page {page} of {pages}</span>
            <button className="btn btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </nav>
        )}
      </section>

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div><Icon name="upload" size={36} /><p>Drop files to encrypt and upload{currentFolder ? ` to ${currentFolder.name}` : ''}</p></div>
        </div>
      )}
      {openId && <DocDrawer docId={openId} folders={folders} onClose={() => setOpenId(null)} onChanged={refresh} />}
    </div>
  );
}
