import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const bad = (message, details) => new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Authentication required', code = 'unauthorized') =>
  new HttpError(401, code, message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const uid = () => crypto.randomUUID();
export const now = () => Date.now();
export const randToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const otpCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------- tiny validation helpers ----------
export function str(obj, key, { min = 1, max = 200, optional = false } = {}) {
  let v = obj?.[key];
  if (v === undefined || v === null || v === '') {
    if (optional) return null;
    throw bad(`${key} is required`);
  }
  if (typeof v !== 'string') throw bad(`${key} must be a string`);
  v = v.trim();
  if (v.length === 0 && optional) return null;
  if (v.length < min || v.length > max) throw bad(`${key} must be ${min}-${max} characters`);
  return v;
}

export function email(obj, key = 'email') {
  const v = str(obj, key, { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw bad('Invalid email address');
  return v;
}

export function strongPassword(obj, key = 'password') {
  const v = obj?.[key];
  if (typeof v !== 'string' || v.length < 10 || v.length > 128)
    throw bad('Password must be 10-128 characters');
  if (!/[a-z]/.test(v) || !/[A-Z]/.test(v) || !/\d/.test(v))
    throw bad('Password needs an uppercase letter, a lowercase letter and a digit');
  return v;
}

export function code6(obj, key = 'code') {
  const v = typeof obj?.[key] === 'string' || typeof obj?.[key] === 'number' ? String(obj[key]).trim() : '';
  if (!/^\d{6}$/.test(v)) throw bad('Code must be 6 digits');
  return v;
}

export function dateStr(obj, key) {
  const v = obj?.[key];
  if (v === undefined) return undefined; // not provided
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)))
    throw bad(`${key} must be a date (YYYY-MM-DD)`);
  return v;
}

export function tagList(v) {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 10) throw bad('tags must be an array of up to 10 items');
  const out = [];
  for (const t of v) {
    if (typeof t !== 'string') throw bad('tags must be strings');
    const s = t.trim().toLowerCase();
    if (!s) continue;
    if (!/^[\p{L}\p{N} _-]{1,30}$/u.test(s)) throw bad('Tags may contain letters, numbers, spaces, - and _ (max 30)');
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

export function sanitizeFilename(name) {
  const cleaned = String(name || '')
    .replace(/[\\/\0-\x1f\x7f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || 'document';
}

export function likeEscape(s) {
  return s.replace(/[\\%_]/g, (m) => '\\' + m);
}
