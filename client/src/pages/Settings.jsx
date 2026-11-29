import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Field, Icon, Spinner, describeAgent, formatDateTime, useTheme, useUI } from '../ui.jsx';

function PasswordCard() {
  const { toast } = useUI();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '' });
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const d = await api('POST', '/api/me/password', form);
      toast(d.message, 'success');
      setForm({ currentPassword: '', newPassword: '' });
    } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  }
  return (
    <section className="card pad">
      <h2>Password</h2>
      <form onSubmit={submit} className="stack narrow">
        <Field label="Current password"><input type="password" autoComplete="current-password" required value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} /></Field>
        <Field label="New password" hint="At least 10 characters with upper case, lower case and a digit. Other devices are signed out."><input type="password" autoComplete="new-password" required minLength={10} value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} /></Field>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
      </form>
    </section>
  );
}

function TwoFactorCard() {
  const { user, reloadUser } = useAuth();
  const { toast } = useUI();
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [disabling, setDisabling] = useState(false);

  async function start() {
    try { setSetup(await api('POST', '/api/me/2fa/setup')); } catch (e) { toast(e.message, 'error'); }
  }
  async function enable(e) {
    e.preventDefault();
    try { await api('POST', '/api/me/2fa/enable', { code }); toast('Two-step verification is on', 'success'); setSetup(null); setCode(''); reloadUser(); } catch (err) { toast(err.message, 'error'); }
  }
  async function disable(e) {
    e.preventDefault();
    try { await api('POST', '/api/me/2fa/disable', { password, code }); toast('Two-step verification is off', 'success'); setDisabling(false); setCode(''); setPassword(''); reloadUser(); } catch (err) { toast(err.message, 'error'); }
  }

  return (
    <section className="card pad">
      <div className="card-head"><h2>Two-step verification</h2><span className={`badge ${user.twoFactorEnabled ? 'badge-ok' : ''}`}>{user.twoFactorEnabled ? 'On' : 'Off'}</span></div>
      <p className="muted">Require a code from an authenticator app (Google Authenticator, Authy, 1Password…) when you sign in.</p>
      {!user.twoFactorEnabled && !setup && <button className="btn btn-primary" onClick={start}><Icon name="shield" size={16} /> Set up</button>}
      {setup && (
        <form onSubmit={enable} className="stack narrow">
          <p>In your authenticator app, add an account manually with this key:</p>
          <code className="secret">{setup.secret}</code>
          <p className="muted small">Account: {user.email} · Type: time-based</p>
          <Field label="Enter the 6-digit code to confirm"><input inputMode="numeric" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="code-input" /></Field>
          <div className="row gap"><button className="btn btn-primary" disabled={code.length !== 6}>Turn on</button><button type="button" className="btn" onClick={() => setSetup(null)}>Cancel</button></div>
        </form>
      )}
      {user.twoFactorEnabled && !disabling && <button className="btn btn-danger-ghost" onClick={() => setDisabling(true)}>Turn off…</button>}
      {disabling && (
        <form onSubmit={disable} className="stack narrow">
          <Field label="Password"><input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="Current authentication code"><input inputMode="numeric" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="code-input" /></Field>
          <div className="row gap"><button className="btn btn-danger" disabled={code.length !== 6}>Turn off</button><button type="button" className="btn" onClick={() => setDisabling(false)}>Cancel</button></div>
        </form>
      )}
    </section>
  );
}

function SessionsCard() {
  const { toast, confirm } = useUI();
  const [sessions, setSessions] = useState(null);
  const load = useCallback(() => api('GET', '/api/me/sessions').then((d) => setSessions(d.sessions)).catch((e) => toast(e.message, 'error')), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  async function revoke(s) {
    if (!(await confirm({ title: 'Sign out this device?', message: `${describeAgent(s.userAgent)} will need to sign in again.`, confirmLabel: 'Sign out device', danger: true }))) return;
    try { await api('DELETE', `/api/me/sessions/${s.id}`); toast('Device signed out', 'success'); load(); } catch (e) { toast(e.message, 'error'); }
  }

  return (
    <section className="card pad">
      <h2>Signed-in devices</h2>
      {!sessions ? <Spinner /> : (
        <ul className="plain-list">
          {sessions.map((s) => (
            <li key={s.id} className="list-row">
              <div>
                <div className="strong">{describeAgent(s.userAgent)} {s.current && <span className="badge badge-ok">This device</span>}</div>
                <div className="muted small">{s.ip} · last active {formatDateTime(s.lastUsedAt)}</div>
              </div>
              {!s.current && <button className="btn btn-sm btn-danger-ghost" onClick={() => revoke(s)}>Sign out</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DangerCard() {
  const { signOut } = useAuth();
  const { toast, confirm } = useUI();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');

  async function remove(e) {
    e.preventDefault();
    if (!(await confirm({ title: 'Delete your account?', message: 'All documents, share links and activity are permanently erased. This cannot be undone.', confirmLabel: 'Delete everything', danger: true }))) return;
    try {
      await api('DELETE', '/api/me', { password });
      toast('Your account was deleted', 'success');
      await signOut();
    } catch (err) { toast(err.message, 'error'); }
  }

  return (
    <section className="card pad danger-zone">
      <h2>Delete account</h2>
      <p className="muted">Permanently erase your account and every document in it.</p>
      {!open ? <button className="btn btn-danger-ghost" onClick={() => setOpen(true)}>Delete my account…</button> : (
        <form onSubmit={remove} className="stack narrow">
          <Field label="Confirm with your password"><input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <div className="row gap"><button className="btn btn-danger">Delete account</button><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      )}
    </section>
  );
}

export function SettingsPage() {
  const { user } = useAuth();
  const [theme, setTheme] = useTheme();
  return (
    <div className="page">
      <h1>Settings</h1>
      <section className="card pad">
        <h2>Profile</h2>
        <dl className="kv"><dt>Name</dt><dd>{user.name}</dd><dt>Email</dt><dd>{user.email}</dd><dt>Member since</dt><dd>{formatDateTime(user.createdAt)}</dd></dl>
        <Field label="Appearance">
          <select value={theme} onChange={(e) => setTheme(e.target.value)} className="narrow">
            <option value="system">Match my device</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </Field>
      </section>
      <PasswordCard />
      <TwoFactorCard />
      <SessionsCard />
      <DangerCard />
    </div>
  );
}
