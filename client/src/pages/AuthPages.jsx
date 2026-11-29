import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Link, navigate, useLocation } from '../router.jsx';
import { Field, Icon, Logo, useUI } from '../ui.jsx';

function Shell({ title, subtitle, children, footer }) {
  return (
    <div className="auth-wrap">
      <aside className="auth-aside">
        <div className="brand brand-lg"><Logo size={40} /><span>SecureVault</span></div>
        <h2>Your documents, locked down.</h2>
        <ul className="auth-points">
          <li><Icon name="lock" /> Every file encrypted with its own key</li>
          <li><Icon name="share" /> Share by expiring, revocable links</li>
          <li><Icon name="clock" /> Reminders before documents expire</li>
          <li><Icon name="activity" /> A full activity trail of every access</li>
        </ul>
      </aside>
      <main className="auth-main">
        <div className="auth-card">
          <div className="brand auth-mobile-brand"><Logo /><span>SecureVault</span></div>
          <h1>{title}</h1>
          {subtitle && <p className="muted">{subtitle}</p>}
          {children}
          {footer && <p className="auth-footer">{footer}</p>}
        </div>
      </main>
    </div>
  );
}

const ErrorLine = ({ error }) => (error ? <div className="form-error" role="alert"><Icon name="alert" size={16} /> {error}</div> : null);

export function LoginPage() {
  const { signIn } = useAuth();
  const { toast } = useUI();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needs2fa, setNeeds2fa] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await api('POST', '/api/auth/login', { email, password, ...(needs2fa ? { totp } : {}) }, { auth: false });
      if (data.requires2fa) { setNeeds2fa(true); return; }
      signIn(data);
      navigate('/', { replace: true });
    } catch (err) {
      if (err.code === 'email_not_verified') {
        toast('Please verify your email first', 'info');
        navigate(`/verify?email=${encodeURIComponent(email)}`);
        return;
      }
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell
      title={needs2fa ? 'Two-step verification' : 'Welcome back'}
      subtitle={needs2fa ? 'Enter the 6-digit code from your authenticator app.' : 'Sign in to open your vault.'}
      footer={<>New here? <Link to="/register">Create an account</Link></>}
    >
      <form onSubmit={submit} className="stack">
        {!needs2fa ? (
          <>
            <Field label="Email"><input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
            <Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
            <div className="row end"><Link to="/forgot" className="small">Forgot password?</Link></div>
          </>
        ) : (
          <Field label="Authentication code">
            <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))} autoFocus className="code-input" />
          </Field>
        )}
        <ErrorLine error={error} />
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Signing in…' : needs2fa ? 'Verify' : 'Sign in'}</button>
        {needs2fa && <button type="button" className="btn btn-ghost btn-block" onClick={() => { setNeeds2fa(false); setTotp(''); }}>Back</button>}
      </form>
    </Shell>
  );
}

export function RegisterPage() {
  const { toast } = useUI();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await api('POST', '/api/auth/register', form, { auth: false });
      toast('Account created. You can sign in now.', 'success');
      navigate('/login');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="Create your vault" subtitle="Free to start, with 100 MB of encrypted storage." footer={<>Already registered? <Link to="/login">Sign in</Link></>}>
      <form onSubmit={submit} className="stack">
        <Field label="Full name"><input required maxLength={100} autoComplete="name" value={form.name} onChange={set('name')} autoFocus /></Field>
        <Field label="Email"><input type="email" required autoComplete="username" value={form.email} onChange={set('email')} /></Field>
        <Field label="Password" hint="At least 10 characters with upper case, lower case and a digit.">
          <input type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={set('password')} />
        </Field>
        <ErrorLine error={error} />
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
      </form>
    </Shell>
  );
}

export function VerifyPage() {
  const { search } = useLocation();
  const email = new URLSearchParams(search).get('email') || '';
  const { toast } = useUI();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('POST', '/api/auth/verify-email', { email, code }, { auth: false });
      toast('Email verified. Please sign in.', 'success');
      navigate('/login');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    try {
      await api('POST', '/api/auth/resend-otp', { email }, { auth: false });
      toast('A new code is on its way', 'success');
    } catch (err) { toast(err.message, 'error'); }
  }

  return (
    <Shell title="Check your email" subtitle={`We sent a 6-digit code to ${email || 'your address'}.`} footer={<Link to="/login">Back to sign in</Link>}>
      <form onSubmit={submit} className="stack">
        <Field label="Verification code">
          <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus className="code-input" />
        </Field>
        <ErrorLine error={error} />
        <button className="btn btn-primary btn-block" disabled={busy || code.length !== 6}>{busy ? 'Verifying…' : 'Verify email'}</button>
        <button type="button" className="btn btn-ghost btn-block" onClick={resend}>Send a new code</button>
      </form>
    </Shell>
  );
}

export function ForgotPage() {
  const { toast } = useUI();
  const [step, setStep] = useState(1);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function requestCode(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('POST', '/api/auth/forgot', { email }, { auth: false });
      setStep(2);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function reset(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('POST', '/api/auth/reset', { email, code, newPassword }, { auth: false });
      toast('Password updated. Please sign in.', 'success');
      navigate('/login');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return (
    <Shell
      title="Reset your password"
      subtitle={step === 1 ? "Enter your email and we'll send you a code." : `Enter the code we sent to ${email} and choose a new password.`}
      footer={<Link to="/login">Back to sign in</Link>}
    >
      {step === 1 ? (
        <form onSubmit={requestCode} className="stack">
          <Field label="Email"><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
          <ErrorLine error={error} />
          <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Sending…' : 'Send code'}</button>
        </form>
      ) : (
        <form onSubmit={reset} className="stack">
          <Field label="Code"><input inputMode="numeric" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus className="code-input" /></Field>
          <Field label="New password" hint="At least 10 characters with upper case, lower case and a digit.">
            <input type="password" required minLength={10} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          </Field>
          <ErrorLine error={error} />
          <button className="btn btn-primary btn-block" disabled={busy || code.length !== 6}>{busy ? 'Saving…' : 'Update password'}</button>
        </form>
      )}
    </Shell>
  );
}
