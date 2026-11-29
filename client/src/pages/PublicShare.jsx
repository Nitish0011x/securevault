import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Icon, Logo, Spinner, formatBytes, formatDate, formatDateTime } from '../ui.jsx';

/** Public page for /s/:token: no sign-in needed. */
export function PublicSharePage({ token }) {
  const [state, setState] = useState({ phase: 'loading' });
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function open(withPin) {
    setBusy(true);
    setError('');
    try {
      const data = await api('POST', `/api/public/share/${encodeURIComponent(token)}`, withPin ? { pin: withPin } : {}, { auth: false });
      setState({ phase: 'open', data });
    } catch (err) {
      if (err.code === 'invalid_pin' || err.code === 'rate_limited') setError(err.message);
      else setState({ phase: 'gone' });
    } finally { setBusy(false); }
  }

  useEffect(() => {
    api('GET', `/api/public/share/${encodeURIComponent(token)}`, undefined, { auth: false })
      .then((m) => (m.requiresPin ? setState({ phase: 'pin' }) : open('')))
      .catch(() => setState({ phase: 'gone' }));
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  function download(url, name) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const { phase, data } = state;
  return (
    <div className="public">
      <header className="public-head"><div className="brand"><Logo /><span>SecureVault</span></div><span className="badge"><Icon name="lock" size={12} /> Shared securely</span></header>
      <main className="public-main">
        {phase === 'loading' && <div className="center-pad"><Spinner /></div>}
        {phase === 'gone' && (
          <div className="card pad center-card">
            <div className="empty-icon"><Icon name="alert" size={28} /></div>
            <h1>Link unavailable</h1>
            <p className="muted">This link is invalid, has expired, or was revoked by its owner.</p>
          </div>
        )}
        {phase === 'pin' && (
          <form className="card pad center-card stack" onSubmit={(e) => { e.preventDefault(); open(pin); }}>
            <div className="empty-icon"><Icon name="lock" size={28} /></div>
            <h1>Enter PIN</h1>
            <p className="muted">The owner protected this document with a PIN.</p>
            <input inputMode="numeric" maxLength={8} autoFocus value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} className="code-input" aria-label="PIN" />
            {error && <div className="form-error" role="alert"><Icon name="alert" size={16} /> {error}</div>}
            <button className="btn btn-primary btn-block" disabled={busy || pin.length < 4}>{busy ? 'Checking…' : 'View document'}</button>
          </form>
        )}
        {phase === 'open' && (
          <div className="card pad">
            <div className="toolbar">
              <div>
                <h1>{data.document.title}</h1>
                <p className="muted">{[data.document.docType, data.document.issuer && `Issued by ${data.document.issuer}`, formatBytes(data.document.size)].filter(Boolean).join(' · ')}</p>
              </div>
              {data.allowDownload && data.downloadUrl && <button className="btn btn-primary" onClick={() => download(data.downloadUrl, data.document.originalName)}><Icon name="download" size={16} /> Download</button>}
            </div>
            <div className="preview preview-lg">
              {data.document.mime === 'application/pdf'
                ? <iframe title={data.document.title} src={data.viewUrl} />
                : <img src={data.viewUrl} alt={data.document.title} />}
            </div>
            <p className="muted small">
              {data.document.expiryDate ? `Document expires ${formatDate(data.document.expiryDate)}. ` : ''}
              This link stops working on {formatDateTime(data.expiresAt)}. {data.allowDownload ? '' : 'View-only: the owner did not allow downloads.'}
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
