import { DEFAULT_FOLDERS } from '../db.js';
import { parseCookies, serializeCookie, readJson } from '../http.js';
import {
  DUMMY_HASH, decryptField, encryptField, hashPassword, newTotpSecret, signJwt, verifyPassword, verifyTotp, base32Decode,
} from '../secure.js';
import {
  HttpError, bad, code6, email, now, otpCode, randToken, safeEqual, sha256, str, strongPassword, uid, unauthorized,
} from '../util.js';

const OTP_TTL = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const RT_COOKIE = 'sv_rt';

export function registerAuthRoutes(router, { cfg, db, mailer, limit, auth, audit, storage }) {
  const publicUser = (u) => ({
    id: u.id, email: u.email, name: u.name, role: u.role,
    emailVerified: !!u.email_verified, twoFactorEnabled: !!u.totp_enabled, createdAt: u.created_at,
  });

  // CSRF guard for cookie-authenticated endpoints: SameSite=Strict cookie + custom header + Origin check.
  function csrfGuard(ctx) {
    if (ctx.req.headers['x-requested-with'] !== 'SecureVault') throw new HttpError(403, 'csrf', 'Missing CSRF header');
    const origin = ctx.req.headers.origin;
    if (origin) {
      const host = ctx.req.headers.host;
      let ok = false;
      try { ok = new URL(origin).host === host; } catch { /* invalid origin */ }
      if (!ok && !cfg.corsOrigins.includes(origin)) throw new HttpError(403, 'csrf', 'Cross-site request blocked');
    }
  }

  const setRefreshCookie = (ctx, token) =>
    ctx.res.setHeader('Set-Cookie', serializeCookie(RT_COOKIE, token, {
      maxAge: cfg.refreshDays * 86400, path: '/api/auth', secure: cfg.cookieSecure,
    }));
  const clearRefreshCookie = (ctx) =>
    ctx.res.setHeader('Set-Cookie', serializeCookie(RT_COOKIE, '', { maxAge: 0, path: '/api/auth', secure: cfg.cookieSecure }));

  function accessToken(user, sid) {
    return signJwt({ sub: user.id, sid }, cfg.keys.jwt, cfg.accessTokenSeconds);
  }

  function startSession(ctx, user) {
    const sid = uid();
    const refresh = randToken(32);
    const t = now();
    db.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,ua,ip,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?,?)'
    ).run(sid, user.id, sha256(refresh), String(ctx.req.headers['user-agent'] || '').slice(0, 200), ctx.ip, t, t, t + cfg.refreshDays * 86400_000);
    setRefreshCookie(ctx, refresh);
    return { accessToken: accessToken(user, sid), expiresIn: cfg.accessTokenSeconds, user: publicUser(user) };
  }

  async function issueOtp(user, purpose, subject, intro) {
    db.prepare('UPDATE otps SET used = 1 WHERE user_id = ? AND purpose = ? AND used = 0').run(user.id, purpose);
    const code = otpCode();
    db.prepare('INSERT INTO otps (id,user_id,purpose,code_hash,expires_at,created_at) VALUES (?,?,?,?,?,?)')
      .run(uid(), user.id, purpose, sha256(`${user.id}:${purpose}:${code}`), now() + OTP_TTL, now());
    await mailer.send({
      to: user.email, subject,
      text: `Hi ${user.name},\n\n${intro}\n\nYour code: ${code}\n\nIt expires in 10 minutes. If you did not request this, ignore this email.`,
    });
  }

  function consumeOtp(user, purpose, code) {
    const row = db.prepare('SELECT * FROM otps WHERE user_id = ? AND purpose = ? AND used = 0 ORDER BY created_at DESC LIMIT 1').get(user.id, purpose);
    if (!row || row.expires_at < now() || row.attempts >= OTP_MAX_ATTEMPTS) throw bad('Invalid or expired code');
    if (!safeEqual(row.code_hash, sha256(`${user.id}:${purpose}:${code}`))) {
      db.prepare('UPDATE otps SET attempts = attempts + 1 WHERE id = ?').run(row.id);
      throw bad('Invalid or expired code');
    }
    db.prepare('UPDATE otps SET used = 1 WHERE id = ?').run(row.id);
  }

  const byEmail = (e) => db.prepare('SELECT * FROM users WHERE email = ?').get(e);
  const revokeAllSessions = (userId, exceptSid = null) =>
    db.prepare('UPDATE sessions SET revoked = 1 WHERE user_id = ? AND id IS NOT ?').run(userId, exceptSid);

  // -------------------------------------------------------------- register
  router.post('/api/auth/register', limit('register', 10, 3600_000), async (ctx) => {
    const b = await ctx.readJson();
    const name = str(b, 'name', { max: 100 });
    const mail = email(b);
    const password = strongPassword(b);
    const generic = { message: 'If this address can be registered, the account is ready.', email: mail };

    const existing = byEmail(mail);
    if (existing) {
      // Do not reveal whether the address is already registered.
      db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(existing.id);
      return ctx.json(201, generic);
    }

    const id = uid();
    const role = cfg.adminEmail && mail === cfg.adminEmail ? 'admin' : 'user';
    const verified = cfg.requireEmailVerification ? 0 : 1;
    db.prepare('INSERT INTO users (id,email,name,pass_hash,role,email_verified,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, mail, name, await hashPassword(password), role, verified, now());
    const insertFolder = db.prepare('INSERT INTO folders (id,user_id,name,is_default,created_at) VALUES (?,?,?,1,?)');
    for (const f of DEFAULT_FOLDERS) insertFolder.run(uid(), id, f, now());

    const user = byEmail(mail);
    audit(ctx, 'register', { userId: id });
    if (cfg.requireEmailVerification) await issueOtp(user, 'verify', 'Verify your SecureVault email', 'Welcome to SecureVault! Use this code to verify your email address.');
    return ctx.json(201, { ...generic, verificationRequired: !!cfg.requireEmailVerification });
  });

  router.post('/api/auth/verify-email', limit('verify', 10, 15 * 60_000), async (ctx) => {
    const b = await ctx.readJson();
    const user = byEmail(email(b));
    const code = code6(b);
    if (!user) throw bad('Invalid or expired code');
    consumeOtp(user, 'verify', code);
    db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(user.id);
    audit(ctx, 'email_verified', { userId: user.id });
    return ctx.json(200, { message: 'Email verified. You can sign in now.' });
  });

  router.post('/api/auth/resend-otp', limit('resend', 5, 15 * 60_000), async (ctx) => {
    const user = byEmail(email(await ctx.readJson()));
    if (user && !user.email_verified) await issueOtp(user, 'verify', 'Your SecureVault verification code', 'Use this code to verify your email address.');
    return ctx.json(200, { message: 'If the account exists and is unverified, a new code was sent.' });
  });

  // ----------------------------------------------------------------- login
  router.post('/api/auth/login', limit('login', 20, 15 * 60_000), async (ctx) => {
    const b = await ctx.readJson();
    const mail = email(b);
    const password = typeof b.password === 'string' ? b.password : '';
    const user = byEmail(mail);

    if (!user) {
      await verifyPassword(password, DUMMY_HASH); // equalise timing
      throw unauthorized('Invalid email or password', 'invalid_credentials');
    }
    if (user.locked_until > now()) {
      throw new HttpError(423, 'account_locked', 'Too many failed attempts. Try again later.');
    }

    const fail = (reason) => {
      const attempts = user.failed_logins + 1;
      if (attempts >= cfg.maxFailedLogins) {
        db.prepare('UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?').run(now() + cfg.lockMinutes * 60_000, user.id);
        audit(ctx, 'account_locked', { userId: user.id });
      } else {
        db.prepare('UPDATE users SET failed_logins = ? WHERE id = ?').run(attempts, user.id);
      }
      audit(ctx, 'login_failed', { userId: user.id, detail: reason });
    };

    if (!(await verifyPassword(password, user.pass_hash))) {
      fail('bad_password');
      throw unauthorized('Invalid email or password', 'invalid_credentials');
    }

    if (user.totp_enabled) {
      const totp = typeof b.totp === 'string' ? b.totp.trim() : '';
      if (!totp) return ctx.json(200, { requires2fa: true });
      const step = /^\d{6}$/.test(totp)
        ? verifyTotp(decryptField(user.totp_secret_enc, cfg.keys.field, user.id), totp)
        : null;
      if (step === null || step <= user.totp_last_step) {
        fail('bad_totp');
        throw unauthorized('Invalid authentication code', 'invalid_code');
      }
      db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
    }

    db.prepare('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?').run(user.id);
    const result = startSession(ctx, user);
    audit(ctx, 'login', { userId: user.id });
    return ctx.json(200, result);
  });

  // --------------------------------------------------------------- refresh
  router.post('/api/auth/refresh', limit('refresh', 60, 15 * 60_000), async (ctx) => {
    csrfGuard(ctx);
    const token = parseCookies(ctx.req.headers.cookie)[RT_COOKIE];
    if (!token) throw unauthorized('No session');
    const h = sha256(token);
    const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND revoked = 0').get(h);

    if (!s) {
      // A rotated-out token being replayed means the cookie was stolen: kill that session.
      const reused = db.prepare('SELECT * FROM sessions WHERE prev_hash = ? AND revoked = 0').get(h);
      if (reused) {
        db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(reused.id);
        audit(ctx, 'refresh_reuse_detected', { userId: reused.user_id });
      }
      clearRefreshCookie(ctx);
      throw unauthorized('Session expired');
    }
    if (s.expires_at < now()) {
      db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(s.id);
      clearRefreshCookie(ctx);
      throw unauthorized('Session expired');
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
    if (!user) throw unauthorized('Session expired');

    const next = randToken(32);
    db.prepare('UPDATE sessions SET token_hash = ?, prev_hash = ?, last_used_at = ?, expires_at = ?, ip = ? WHERE id = ?')
      .run(sha256(next), h, now(), now() + cfg.refreshDays * 86400_000, ctx.ip, s.id);
    setRefreshCookie(ctx, next);
    return ctx.json(200, { accessToken: accessToken(user, s.id), expiresIn: cfg.accessTokenSeconds, user: publicUser(user) });
  });

  router.post('/api/auth/logout', async (ctx) => {
    csrfGuard(ctx);
    const token = parseCookies(ctx.req.headers.cookie)[RT_COOKIE];
    if (token) {
      const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token));
      if (s) {
        db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(s.id);
        audit(ctx, 'logout', { userId: s.user_id });
      }
    }
    clearRefreshCookie(ctx);
    return ctx.json(200, { message: 'Signed out' });
  });

  // -------------------------------------------------------- password reset
  router.post('/api/auth/forgot', limit('forgot', 5, 15 * 60_000), async (ctx) => {
    const user = byEmail(email(await ctx.readJson()));
    if (user) await issueOtp(user, 'reset', 'Reset your SecureVault password', 'Use this code to reset your password.');
    return ctx.json(200, { message: 'If the account exists, a reset code has been sent.' });
  });

  router.post('/api/auth/reset', limit('reset', 10, 15 * 60_000), async (ctx) => {
    const b = await ctx.readJson();
    const user = byEmail(email(b));
    const code = code6(b);
    const newPassword = strongPassword(b, 'newPassword');
    if (!user) throw bad('Invalid or expired code');
    consumeOtp(user, 'reset', code);
    db.prepare('UPDATE users SET pass_hash = ?, failed_logins = 0, locked_until = 0, email_verified = 1 WHERE id = ?')
      .run(await hashPassword(newPassword), user.id);
    revokeAllSessions(user.id);
    audit(ctx, 'password_reset', { userId: user.id });
    return ctx.json(200, { message: 'Password updated. Please sign in.' });
  });

  // ----------------------------------------------------------- my account
  router.get('/api/me', auth, async (ctx) => ctx.json(200, { user: publicUser(ctx.user) }));

  router.post('/api/me/password', auth, limit('chpw', 10, 15 * 60_000, (c) => c.user.id), async (ctx) => {
    const b = await ctx.readJson();
    const newPassword = strongPassword(b, 'newPassword');
    if (!(await verifyPassword(String(b.currentPassword || ''), ctx.user.pass_hash))) {
      throw new HttpError(403, 'invalid_password', 'Current password is incorrect');
    }
    db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(await hashPassword(newPassword), ctx.user.id);
    revokeAllSessions(ctx.user.id, ctx.sid); // sign out every other device
    audit(ctx, 'password_changed');
    return ctx.json(200, { message: 'Password changed. Other devices were signed out.' });
  });

  router.get('/api/me/sessions', auth, async (ctx) => {
    const rows = db.prepare('SELECT id, ua, ip, created_at, last_used_at FROM sessions WHERE user_id = ? AND revoked = 0 AND expires_at > ? ORDER BY last_used_at DESC')
      .all(ctx.user.id, now());
    return ctx.json(200, {
      sessions: rows.map((s) => ({ id: s.id, userAgent: s.ua, ip: s.ip, createdAt: s.created_at, lastUsedAt: s.last_used_at, current: s.id === ctx.sid })),
    });
  });

  router.delete('/api/me/sessions/:id', auth, async (ctx) => {
    const r = db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ? AND user_id = ?').run(ctx.params.id, ctx.user.id);
    if (!r.changes) throw new HttpError(404, 'not_found', 'Session not found');
    audit(ctx, 'session_revoked');
    return ctx.json(200, { message: 'Session revoked' });
  });

  // -------------------------------------------------------------------- 2FA
  router.post('/api/me/2fa/setup', auth, async (ctx) => {
    if (ctx.user.totp_enabled) throw new HttpError(409, 'already_enabled', 'Two-factor authentication is already on');
    const secret = newTotpSecret();
    db.prepare('UPDATE users SET totp_secret_enc = ? WHERE id = ?').run(encryptField(secret, cfg.keys.field, ctx.user.id), ctx.user.id);
    const otpauthUrl = `otpauth://totp/SecureVault:${encodeURIComponent(ctx.user.email)}?secret=${secret}&issuer=SecureVault`;
    return ctx.json(200, { secret, otpauthUrl });
  });

  router.post('/api/me/2fa/enable', auth, limit('2fa', 10, 15 * 60_000, (c) => c.user.id), async (ctx) => {
    const code = code6(await ctx.readJson());
    if (!ctx.user.totp_secret_enc) throw bad('Start setup first');
    const step = verifyTotp(decryptField(ctx.user.totp_secret_enc, cfg.keys.field, ctx.user.id), code);
    if (step === null) throw bad('Invalid authentication code');
    db.prepare('UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?').run(step, ctx.user.id);
    audit(ctx, '2fa_enabled');
    return ctx.json(200, { message: 'Two-factor authentication enabled' });
  });

  router.post('/api/me/2fa/disable', auth, limit('2fa', 10, 15 * 60_000, (c) => c.user.id), async (ctx) => {
    const b = await ctx.readJson();
    if (!(await verifyPassword(String(b.password || ''), ctx.user.pass_hash))) throw new HttpError(403, 'invalid_password', 'Password is incorrect');
    if (ctx.user.totp_enabled) {
      const step = verifyTotp(decryptField(ctx.user.totp_secret_enc, cfg.keys.field, ctx.user.id), code6(b));
      if (step === null || step <= ctx.user.totp_last_step) throw bad('Invalid authentication code');
    }
    db.prepare('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = 0 WHERE id = ?').run(ctx.user.id);
    audit(ctx, '2fa_disabled');
    return ctx.json(200, { message: 'Two-factor authentication disabled' });
  });

  // --------------------------------------------------------- delete account
  router.delete('/api/me', auth, limit('delme', 5, 3600_000, (c) => c.user.id), async (ctx) => {
    const b = await ctx.readJson();
    if (!(await verifyPassword(String(b.password || ''), ctx.user.pass_hash))) throw new HttpError(403, 'invalid_password', 'Password is incorrect');
    const docs = db.prepare('SELECT id FROM documents WHERE user_id = ?').all(ctx.user.id);
    for (const d of docs) await storage.remove(d.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(ctx.user.id); // cascades to everything else
    clearRefreshCookie(ctx);
    return ctx.json(200, { message: 'Account and all documents permanently deleted' });
  });
}
