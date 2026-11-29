import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { safeEqual } from './util.js';

const scrypt = promisify(crypto.scrypt);

// ---------------------------------------------------------------- passwords
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, 64);
  return `scrypt$${salt.toString('base64url')}$${Buffer.from(hash).toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, saltB64, hashB64] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64url');
  const actual = Buffer.from(await scrypt(String(password).normalize('NFKC'), Buffer.from(saltB64, 'base64url'), expected.length));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// A throwaway hash so unknown-email logins take about as long as real ones.
export const DUMMY_HASH =
  'scrypt$AAAAAAAAAAAAAAAAAAAAAA$' + Buffer.alloc(64).toString('base64url');

// -------------------------------------------------------------- signed tokens
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest('base64url');

/** HS256 JWT (access tokens). */
export function signJwt(payload, key, ttlSeconds) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlSeconds })
  ).toString('base64url');
  return `${header}.${body}.${hmac(key, `${header}.${body}`)}`;
}

export function verifyJwt(token, key) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const [h, b, s] = parts;
  if (!safeEqual(hmac(key, `${h}.${b}`), s)) return null;
  try {
    const header = JSON.parse(Buffer.from(h, 'base64url').toString());
    if (header.alg !== 'HS256') return null;
    const payload = JSON.parse(Buffer.from(b, 'base64url').toString());
    if (!payload.exp || payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Compact signed token used for short-lived file URLs. */
export function signToken(payload, key) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${hmac(key, body)}`;
}

export function verifyToken(token, key) {
  const [body, sig] = String(token).split('.');
  if (!body || !sig || !safeEqual(hmac(key, body), sig)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString());
  } catch {
    return null;
  }
}

// ------------------------------------------------------ envelope encryption
// File layout on disk:  iv(12) | tag(16) | ciphertext
// Wrapped data key:     iv(12) | tag(16) | encrypted 32-byte key   (60 bytes, stored in DB)
// Every file gets its own random data key; the data key is wrapped with the master key.
export function encryptFile(plain, masterKey, fileId) {
  const aad = Buffer.from(fileId);
  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', dek, iv);
  c.setAAD(aad);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  const blob = Buffer.concat([iv, c.getAuthTag(), ct]);

  const wiv = crypto.randomBytes(12);
  const w = crypto.createCipheriv('aes-256-gcm', masterKey, wiv);
  w.setAAD(aad);
  const wrapped = Buffer.concat([w.update(dek), w.final()]);
  const wrappedKey = Buffer.concat([wiv, w.getAuthTag(), wrapped]);
  dek.fill(0);
  return { blob, wrappedKey };
}

export function decryptFile(blob, wrappedKey, masterKey, fileId) {
  const aad = Buffer.from(fileId);
  const wk = Buffer.from(wrappedKey);
  const w = crypto.createDecipheriv('aes-256-gcm', masterKey, wk.subarray(0, 12));
  w.setAAD(aad);
  w.setAuthTag(wk.subarray(12, 28));
  const dek = Buffer.concat([w.update(wk.subarray(28)), w.final()]);

  const b = Buffer.from(blob);
  const d = crypto.createDecipheriv('aes-256-gcm', dek, b.subarray(0, 12));
  d.setAAD(aad);
  d.setAuthTag(b.subarray(12, 28));
  const plain = Buffer.concat([d.update(b.subarray(28)), d.final()]);
  dek.fill(0);
  return plain;
}

// Small text fields (document number, TOTP secret) -> base64url(iv|tag|ct), bound to an owner id.
export function encryptField(text, key, ownerId) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(ownerId));
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}

export function decryptField(encoded, key, ownerId) {
  const buf = Buffer.from(encoded, 'base64url');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAAD(Buffer.from(ownerId));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

// -------------------------------------------------------------------- TOTP
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of str.replace(/=+$/, '').toUpperCase()) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

export function hotp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', secret).update(msg).digest();
  const off = h[19] & 0xf;
  const code = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(code % 1_000_000).padStart(6, '0');
}

export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));

/** Returns the matched 30s time-step (so it can be stored to block replays) or null. */
export function verifyTotp(secretB32, code, nowMs = Date.now(), window = 1) {
  const secret = base32Decode(secretB32);
  const step = Math.floor(nowMs / 30000);
  for (let i = -window; i <= window; i++) {
    if (safeEqual(hotp(secret, step + i), String(code))) return step + i;
  }
  return null;
}
