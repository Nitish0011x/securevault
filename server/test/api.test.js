import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { createApp } from '../src/app.js';
import { base32Decode, hotp, signToken } from '../src/secure.js';

const PW = 'Str0ngPassw0rd!';
const MARKER = 'TOP-SECRET-MARKER-98765';
const PDF = Buffer.from(`%PDF-1.4\n% ${MARKER}\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n`);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

async function boot(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-test-'));
  const app = createApp({ DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', RATE_LIMIT_SCALE: '1000', RUN_JOBS: 'false', ...extra });
  const addr = await app.listen();
  const base = `http://127.0.0.1:${addr.port}`;

  const req = async (method, url, { token, body, raw, headers = {}, cookie, csrf = false } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    if (cookie) h.cookie = cookie;
    if (csrf) h['x-requested-with'] = 'SecureVault';
    let payload;
    if (raw) payload = raw;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + url, { method, headers: h, body: payload });
    const buf = Buffer.from(await res.arrayBuffer());
    let json = null;
    if ((res.headers.get('content-type') || '').includes('json')) { try { json = JSON.parse(buf.toString()); } catch { /* ignore */ } }
    return { status: res.status, body: json, buf, headers: res.headers, cookie: (res.headers.getSetCookie?.()[0] || '').split(';')[0] };
  };

  const lastCode = (email) => {
    const m = [...app.mailer.outbox].reverse().find((x) => x.to === email);
    return /Your code: (\d{6})/.exec(m.text)[1];
  };

  const signup = async (email, name = 'Test User') => {
    await req('POST', '/api/auth/register', { body: { name, email, password: PW } });
    const r = await req('POST', '/api/auth/login', { body: { email, password: PW } });
    assert.equal(r.status, 200, 'login should succeed');
    return { email, token: r.body.accessToken, cookie: r.cookie, user: r.body.user };
  };

  const upload = (token, buf = PDF, { name = 'passport.pdf', type = 'application/pdf', query = '' } = {}) =>
    req('POST', `/api/documents${query}`, { token, raw: buf, headers: { 'content-type': type, 'x-file-name': encodeURIComponent(name) } });

  return { app, dir, req, lastCode, signup, upload, close: () => app.close() };
}

describe('auth', () => {
  let t;
  before(async () => { t = await boot(); });
  after(() => t.close());

  test('health endpoint and security headers', async () => {
    const r = await t.req('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(r.headers.get('content-security-policy').includes("default-src 'self'"));
  });

  test('registration validates input and never leaks account existence', async () => {
    const weak = await t.req('POST', '/api/auth/register', { body: { name: 'A', email: 'a@x.com', password: 'short' } });
    assert.equal(weak.status, 400);
    const first = await t.req('POST', '/api/auth/register', { body: { name: 'A', email: 'dup@x.com', password: PW } });
    const second = await t.req('POST', '/api/auth/register', { body: { name: 'A', email: 'dup@x.com', password: PW } });
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(first.body.message, second.body.message);
  });

  test('registration and login do not require email verification', async () => {
    await t.req('POST', '/api/auth/register', { body: { name: 'V', email: 'v@x.com', password: PW } });
    const login = await t.req('POST', '/api/auth/login', { body: { email: 'v@x.com', password: PW } });
    assert.equal(login.status, 200);
    assert.ok(login.body.accessToken);
    assert.ok(login.cookie.startsWith('sv_rt='));
  });

  test('account locks after repeated wrong passwords', async () => {
    await t.signup('lock@x.com');
    for (let i = 0; i < 5; i++) {
      const r = await t.req('POST', '/api/auth/login', { body: { email: 'lock@x.com', password: 'Wrong-password1' } });
      assert.equal(r.status, 401);
    }
    const locked = await t.req('POST', '/api/auth/login', { body: { email: 'lock@x.com', password: PW } });
    assert.equal(locked.status, 423);
  });

  test('refresh rotates the token, rejects replay and kills the session', async () => {
    const u = await t.signup('rot@x.com');
    const noCsrf = await t.req('POST', '/api/auth/refresh', { cookie: u.cookie });
    assert.equal(noCsrf.status, 403);

    const r1 = await t.req('POST', '/api/auth/refresh', { cookie: u.cookie, csrf: true });
    assert.equal(r1.status, 200);
    assert.notEqual(r1.cookie, u.cookie);

    const replay = await t.req('POST', '/api/auth/refresh', { cookie: u.cookie, csrf: true }); // old token
    assert.equal(replay.status, 401);
    const afterReplay = await t.req('POST', '/api/auth/refresh', { cookie: r1.cookie, csrf: true }); // legit token now revoked
    assert.equal(afterReplay.status, 401);
  });

  test('protected routes need a valid token; logout revokes it', async () => {
    const none = await t.req('GET', '/api/me');
    assert.equal(none.status, 401);
    const bad = await t.req('GET', '/api/me', { token: 'abc.def.ghi' });
    assert.equal(bad.status, 401);
    const u = await t.signup('out@x.com');
    assert.equal((await t.req('GET', '/api/me', { token: u.token })).status, 200);
    await t.req('POST', '/api/auth/logout', { cookie: u.cookie, csrf: true });
    assert.equal((await t.req('GET', '/api/me', { token: u.token })).status, 401, 'access token must die with its session');
  });

  test('password reset by code revokes existing sessions', async () => {
    const u = await t.signup('reset@x.com');
    await t.req('POST', '/api/auth/forgot', { body: { email: 'reset@x.com' } });
    const NEW = 'BrandNewPass9!';
    const r = await t.req('POST', '/api/auth/reset', { body: { email: 'reset@x.com', code: t.lastCode('reset@x.com'), newPassword: NEW } });
    assert.equal(r.status, 200);
    assert.equal((await t.req('GET', '/api/me', { token: u.token })).status, 401);
    assert.equal((await t.req('POST', '/api/auth/login', { body: { email: 'reset@x.com', password: PW } })).status, 401);
    assert.equal((await t.req('POST', '/api/auth/login', { body: { email: 'reset@x.com', password: NEW } })).status, 200);
  });

  test('changing password signs out other devices but keeps this one', async () => {
    const a = await t.signup('chg@x.com');
    const b = await t.req('POST', '/api/auth/login', { body: { email: 'chg@x.com', password: PW } });
    const r = await t.req('POST', '/api/me/password', { token: a.token, body: { currentPassword: PW, newPassword: 'AnotherPass77!' } });
    assert.equal(r.status, 200);
    assert.equal((await t.req('GET', '/api/me', { token: a.token })).status, 200);
    assert.equal((await t.req('GET', '/api/me', { token: b.body.accessToken })).status, 401);
    const wrong = await t.req('POST', '/api/me/password', { token: a.token, body: { currentPassword: 'nope', newPassword: 'AnotherPass88!' } });
    assert.equal(wrong.status, 403);
  });

  test('sessions can be listed and revoked', async () => {
    const a = await t.signup('sess@x.com');
    const b = await t.req('POST', '/api/auth/login', { body: { email: 'sess@x.com', password: PW } });
    const list = await t.req('GET', '/api/me/sessions', { token: a.token });
    assert.equal(list.body.sessions.length, 2);
    const other = list.body.sessions.find((s) => !s.current);
    assert.equal((await t.req('DELETE', `/api/me/sessions/${other.id}`, { token: a.token })).status, 200);
    assert.equal((await t.req('GET', '/api/me', { token: b.body.accessToken })).status, 401);
  });

  test('2FA: enable, required at login, replay of a used code is rejected, disable', async () => {
    const u = await t.signup('2fa@x.com');
    const setup = await t.req('POST', '/api/me/2fa/setup', { token: u.token });
    assert.equal(setup.status, 200);
    const secret = base32Decode(setup.body.secret);
    const codeAt = (offsetSteps) => hotp(secret, Math.floor(Date.now() / 30000) + offsetSteps);

    assert.equal((await t.req('POST', '/api/me/2fa/enable', { token: u.token, body: { code: '000000' } })).status, 400);
    assert.equal((await t.req('POST', '/api/me/2fa/enable', { token: u.token, body: { code: codeAt(0) } })).status, 200);

    const step1 = await t.req('POST', '/api/auth/login', { body: { email: '2fa@x.com', password: PW } });
    assert.equal(step1.body.requires2fa, true);
    assert.equal(step1.body.accessToken, undefined);

    // the code used to enable is the same step: replay must fail
    const replay = await t.req('POST', '/api/auth/login', { body: { email: '2fa@x.com', password: PW, totp: codeAt(0) } });
    assert.equal(replay.status, 401);
    const good = await t.req('POST', '/api/auth/login', { body: { email: '2fa@x.com', password: PW, totp: codeAt(1) } });
    assert.equal(good.status, 200);

    const off = await t.req('POST', '/api/me/2fa/disable', { token: good.body.accessToken, body: { password: PW, code: codeAt(1) } });
    assert.equal(off.status, 400, 'a code from an already-used step cannot disable 2FA');
  });

  test('account deletion wipes data and files', async () => {
    const u = await t.signup('gone@x.com');
    const up = await t.upload(u.token);
    const file = path.join(t.dir, 'files', `${up.body.document.id}.enc`);
    assert.ok(fs.existsSync(file));
    assert.equal((await t.req('DELETE', '/api/me', { token: u.token, body: { password: 'wrong' } })).status, 403);
    assert.equal((await t.req('DELETE', '/api/me', { token: u.token, body: { password: PW } })).status, 200);
    assert.ok(!fs.existsSync(file));
    assert.equal((await t.req('POST', '/api/auth/login', { body: { email: 'gone@x.com', password: PW } })).status, 401);
  });
});

describe('vault', () => {
  let t, alice, bob;
  before(async () => {
    t = await boot({ ADMIN_EMAIL: 'admin@x.com' });
    alice = await t.signup('alice@x.com');
    bob = await t.signup('bob@x.com');
  });
  after(() => t.close());

  test('default folders exist; custom folders CRUD', async () => {
    const f = await t.req('GET', '/api/folders', { token: alice.token });
    assert.deepEqual(f.body.folders.filter((x) => x.isDefault).map((x) => x.name).sort(), ['Education', 'Finance', 'Health', 'Identity', 'Other', 'Vehicle']);
    const c = await t.req('POST', '/api/folders', { token: alice.token, body: { name: 'Travel' } });
    assert.equal(c.status, 201);
    assert.equal((await t.req('POST', '/api/folders', { token: alice.token, body: { name: 'travel' } })).status, 409);
    assert.equal((await t.req('PATCH', `/api/folders/${c.body.folder.id}`, { token: alice.token, body: { name: 'Trips' } })).status, 200);
    const identity = f.body.folders.find((x) => x.name === 'Identity');
    assert.equal((await t.req('DELETE', `/api/folders/${identity.id}`, { token: alice.token })).status, 400);
    assert.equal((await t.req('DELETE', `/api/folders/${c.body.folder.id}`, { token: alice.token })).status, 200);
  });

  test('upload accepts PDF/PNG, rejects everything else', async () => {
    assert.equal((await t.upload(alice.token, PDF)).status, 201);
    assert.equal((await t.upload(alice.token, PNG, { name: 'scan.png', type: 'image/png' })).status, 201);
    const txt = await t.upload(alice.token, Buffer.from('hello, i am plain text'), { name: 'x.pdf', type: 'application/pdf' });
    assert.equal(txt.status, 415);
    const html = await t.upload(alice.token, Buffer.from('<html><script>alert(1)</script></html>'), { name: 'evil.png', type: 'image/png' });
    assert.equal(html.status, 415, 'magic bytes must be checked, not the extension');
    const mismatch = await t.upload(alice.token, PDF, { name: 'a.pdf', type: 'image/png' });
    assert.equal(mismatch.status, 415);
    assert.equal((await t.upload(alice.token, Buffer.alloc(0))).status, 400);
    const huge = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]);
    assert.equal((await t.upload(alice.token, huge)).status, 413);
    assert.equal((await t.req('POST', '/api/documents', { raw: PDF })).status, 401);
  });

  test('path traversal in file names is neutralised', async () => {
    const r = await t.upload(alice.token, PDF, { name: '../../etc/passwd.pdf' });
    assert.equal(r.status, 201);
    assert.ok(!r.body.document.originalName.includes('/'));
    assert.ok(!r.body.document.originalName.startsWith('.'));
  });

  test('files are encrypted at rest: no plaintext on disk, wrapped key per file', async () => {
    const r = await t.upload(alice.token, PDF, { name: 'enc-check.pdf' });
    const onDisk = fs.readFileSync(path.join(t.dir, 'files', `${r.body.document.id}.enc`));
    assert.ok(!onDisk.includes(MARKER), 'plaintext marker must not appear on disk');
    assert.ok(!onDisk.subarray(0, 12).toString('latin1').includes('%PDF'));
    const row = t.app.db.prepare('SELECT wrapped_key FROM documents WHERE id = ?').get(r.body.document.id);
    assert.equal(row.wrapped_key.length, 60);
    const other = await t.upload(alice.token, PDF, { name: 'enc-check2.pdf' });
    const row2 = t.app.db.prepare('SELECT wrapped_key FROM documents WHERE id = ?').get(other.body.document.id);
    assert.notDeepEqual(Buffer.from(row.wrapped_key), Buffer.from(row2.wrapped_key), 'each file gets its own data key');
  });

  test('signed URL returns the original bytes; tampered or expired URLs fail', async () => {
    const up = await t.upload(alice.token, PDF, { name: 'dl.pdf' });
    const id = up.body.document.id;
    const u = await t.req('POST', `/api/documents/${id}/file-url`, { token: alice.token, body: { download: true } });
    assert.equal(u.status, 200);
    const file = await t.req('GET', u.body.url);
    assert.equal(file.status, 200);
    assert.ok(file.buf.equals(PDF));
    assert.ok(file.headers.get('content-disposition').startsWith('attachment'));
    assert.equal(file.headers.get('content-type'), 'application/pdf');

    const tampered = await t.req('GET', u.body.url.slice(0, -3) + 'AAA');
    assert.equal(tampered.status, 401);
    const expired = signToken({ d: id, u: alice.user.id, a: 0, e: Date.now() - 1000 }, t.app.cfg.keys.file);
    assert.equal((await t.req('GET', `/api/files/${expired}`)).status, 401);
    const foreign = signToken({ d: id, u: bob.user.id, a: 0, e: Date.now() + 60000 }, t.app.cfg.keys.file);
    assert.equal((await t.req('GET', `/api/files/${foreign}`)).status, 404, 'token for the wrong user must not work');
  });

  test('IDOR: user B cannot read, change, share or delete user A documents', async () => {
    const up = await t.upload(alice.token, PDF, { name: 'private.pdf' });
    const id = up.body.document.id;
    const probes = [
      ['GET', `/api/documents/${id}`],
      ['PATCH', `/api/documents/${id}`, { title: 'hacked' }],
      ['GET', `/api/documents/${id}/number`],
      ['POST', `/api/documents/${id}/file-url`, {}],
      ['POST', `/api/documents/${id}/shares`, { expiresIn: '1h' }],
      ['POST', `/api/documents/${id}/trash`],
      ['POST', `/api/documents/${id}/restore`],
      ['DELETE', `/api/documents/${id}`],
    ];
    for (const [method, url, body] of probes) {
      const r = await t.req(method, url, { token: bob.token, body });
      assert.equal(r.status, 404, `${method} ${url} should be 404 for another user, got ${r.status}`);
    }
    const list = await t.req('GET', '/api/documents', { token: bob.token });
    assert.equal(list.body.total, 0);
    const bulk = await t.req('POST', '/api/documents/bulk', { token: bob.token, body: { action: 'trash', ids: [id] } });
    assert.equal(bulk.body.affected, 0);
    const still = await t.req('GET', `/api/documents/${id}`, { token: alice.token });
    assert.equal(still.body.document.title, 'private');
    const folders = await t.req('GET', '/api/folders', { token: alice.token });
    const move = await t.req('PATCH', `/api/documents/${id}`, { token: bob.token, body: { folderId: folders.body.folders[0].id } });
    assert.equal(move.status, 404);
    const bobFolders = await t.req('GET', '/api/folders', { token: bob.token });
    const toForeign = await t.req('PATCH', `/api/documents/${id}`, { token: alice.token, body: { folderId: bobFolders.body.folders[0].id } });
    assert.equal(toForeign.status, 400, 'cannot move into someone else\'s folder');
  });

  test('metadata: document number encrypted in DB, masked in API, revealed on demand and audited', async () => {
    const up = await t.upload(alice.token, PDF, { name: 'aadhaar.pdf' });
    const id = up.body.document.id;
    const p = await t.req('PATCH', `/api/documents/${id}`, {
      token: alice.token,
      body: { title: 'Aadhaar', docType: 'Identity', issuer: 'UIDAI', docNumber: '1234 5678 9012', expiryDate: '2031-01-01', notes: 'n', tags: ['ID', 'govt', 'id'] },
    });
    assert.equal(p.status, 200);
    assert.equal(p.body.document.docNumberMasked, 'XXXXXXXXXX9012');
    assert.deepEqual(p.body.document.tags, ['id', 'govt']);
    const raw = t.app.db.prepare('SELECT doc_number_enc FROM documents WHERE id = ?').get(id);
    assert.ok(!raw.doc_number_enc.includes('1234'));
    const rev = await t.req('GET', `/api/documents/${id}/number`, { token: alice.token });
    assert.equal(rev.body.docNumber, '1234 5678 9012');
    const act = await t.req('GET', '/api/activity', { token: alice.token });
    assert.ok(act.body.events.some((e) => e.action === 'reveal_number'));
    assert.equal((await t.req('PATCH', `/api/documents/${id}`, { token: alice.token, body: { expiryDate: 'tomorrow' } })).status, 400);
  });

  test('search, tag filter, sort and pagination', async () => {
    const before = await t.req('GET', '/api/documents?q=aadhaar', { token: alice.token });
    assert.equal(before.body.total, 1);
    assert.equal((await t.req('GET', '/api/documents?q=%25', { token: alice.token })).body.total, 0, 'wildcards are escaped');
    assert.equal((await t.req('GET', '/api/documents?tag=govt', { token: alice.token })).body.total, 1);
    const sorted = await t.req('GET', '/api/documents?sort=title&order=asc&limit=2&page=1', { token: alice.token });
    assert.equal(sorted.body.documents.length, 2);
    assert.ok(sorted.body.total > 2);
    const inj = await t.req('GET', "/api/documents?sort=title;DROP TABLE users&q=' OR 1=1 --", { token: alice.token });
    assert.equal(inj.status, 200);
  });

  test('trash -> restore -> permanent delete removes the encrypted file', async () => {
    const up = await t.upload(alice.token, PNG, { name: 'trashme.png', type: 'image/png' });
    const id = up.body.document.id;
    const file = path.join(t.dir, 'files', `${id}.enc`);
    assert.equal((await t.req('DELETE', `/api/documents/${id}`, { token: alice.token })).status, 409, 'must be trashed first');
    await t.req('POST', `/api/documents/${id}/trash`, { token: alice.token });
    assert.equal((await t.req('GET', '/api/documents?trash=1', { token: alice.token })).body.documents.some((d) => d.id === id), true);
    assert.equal((await t.req('GET', '/api/documents?q=trashme', { token: alice.token })).body.total, 0);
    assert.equal((await t.req('POST', `/api/documents/${id}/file-url`, { token: alice.token, body: {} })).status, 404);
    await t.req('POST', `/api/documents/${id}/restore`, { token: alice.token });
    assert.equal((await t.req('GET', '/api/documents?q=trashme', { token: alice.token })).body.total, 1);
    await t.req('POST', `/api/documents/${id}/trash`, { token: alice.token });
    assert.ok(fs.existsSync(file));
    assert.equal((await t.req('DELETE', `/api/documents/${id}`, { token: alice.token })).status, 200);
    assert.ok(!fs.existsSync(file));
  });

  test('bulk move / trash / restore / delete', async () => {
    const a = (await t.upload(alice.token, PDF, { name: 'b1.pdf' })).body.document.id;
    const b = (await t.upload(alice.token, PDF, { name: 'b2.pdf' })).body.document.id;
    const folders = (await t.req('GET', '/api/folders', { token: alice.token })).body.folders;
    const fin = folders.find((f) => f.name === 'Finance').id;
    assert.equal((await t.req('POST', '/api/documents/bulk', { token: alice.token, body: { action: 'move', ids: [a, b], folderId: fin } })).body.affected, 2);
    assert.equal((await t.req('GET', `/api/documents?folderId=${fin}`, { token: alice.token })).body.total, 2);
    assert.equal((await t.req('POST', '/api/documents/bulk', { token: alice.token, body: { action: 'trash', ids: [a, b] } })).body.affected, 2);
    assert.equal((await t.req('POST', '/api/documents/bulk', { token: alice.token, body: { action: 'restore', ids: [a] } })).body.affected, 1);
    assert.equal((await t.req('POST', '/api/documents/bulk', { token: alice.token, body: { action: 'delete', ids: [a, b] } })).body.affected, 1, 'only trashed items can be deleted');
    assert.equal((await t.req('POST', '/api/documents/bulk', { token: alice.token, body: { action: 'explode', ids: [a] } })).status, 400);
  });

  test('sharing: PIN, view-only vs download, access count, revoke, expiry', async () => {
    const up = await t.upload(alice.token, PDF, { name: 'share.pdf' });
    const id = up.body.document.id;
    await t.req('PATCH', `/api/documents/${id}`, { token: alice.token, body: { docNumber: 'SECRET-NUMBER-1', notes: 'private note' } });

    assert.equal((await t.req('POST', `/api/documents/${id}/shares`, { token: alice.token, body: { expiresIn: '5y' } })).status, 400);
    assert.equal((await t.req('POST', `/api/documents/${id}/shares`, { token: alice.token, body: { expiresIn: '1h', pin: 'abc' } })).status, 400);

    const s = await t.req('POST', `/api/documents/${id}/shares`, { token: alice.token, body: { expiresIn: '24h', pin: '4821', allowDownload: false } });
    assert.equal(s.status, 201);
    const token = s.body.token;

    const meta = await t.req('GET', `/api/public/share/${token}`);
    assert.equal(meta.body.requiresPin, true);
    assert.equal(meta.body.title, undefined, 'nothing about the document before the PIN');

    assert.equal((await t.req('POST', `/api/public/share/${token}`, { body: { pin: '0000' } })).status, 403);
    const open = await t.req('POST', `/api/public/share/${token}`, { body: { pin: '4821' } });
    assert.equal(open.status, 200);
    assert.equal(open.body.document.title, 'share');
    assert.equal(open.body.downloadUrl, null);
    assert.ok(!JSON.stringify(open.body).includes('SECRET-NUMBER'));
    assert.ok(!JSON.stringify(open.body).includes('private note'));

    const view = await t.req('GET', open.body.viewUrl);
    assert.equal(view.status, 200);
    assert.ok(view.headers.get('content-disposition').startsWith('inline'));
    assert.ok(view.buf.equals(PDF));

    const list = await t.req('GET', '/api/shares', { token: alice.token });
    const mine = list.body.shares.find((x) => x.id === s.body.share.id);
    assert.equal(mine.accessCount, 1);
    assert.equal(mine.hasPin, true);
    const log = await t.req('GET', `/api/shares/${mine.id}/log`, { token: alice.token });
    assert.equal(log.body.log.length, 2);
    assert.equal((await t.req('GET', `/api/shares/${mine.id}/log`, { token: bob.token })).status, 404);
    assert.equal((await t.req('DELETE', `/api/shares/${mine.id}`, { token: bob.token })).status, 404);

    // revoke: both the page and any already-issued file URL stop working
    assert.equal((await t.req('DELETE', `/api/shares/${mine.id}`, { token: alice.token })).status, 200);
    assert.equal((await t.req('GET', `/api/public/share/${token}`)).status, 404);
    assert.equal((await t.req('GET', open.body.viewUrl)).status, 410);

    // download-enabled, no PIN
    const s2 = await t.req('POST', `/api/documents/${id}/shares`, { token: alice.token, body: { expiresIn: '1h', allowDownload: true } });
    const open2 = await t.req('POST', `/api/public/share/${s2.body.token}`, { body: {} });
    assert.equal(open2.status, 200);
    const dl = await t.req('GET', open2.body.downloadUrl);
    assert.ok(dl.headers.get('content-disposition').startsWith('attachment'));

    // expiry
    t.app.db.prepare('UPDATE share_links SET expires_at = ? WHERE id = ?').run(Date.now() - 1, s2.body.share.id);
    assert.equal((await t.req('GET', `/api/public/share/${s2.body.token}`)).status, 404);
    assert.equal((await t.req('GET', open2.body.downloadUrl)).status, 410);

    // trashing the document kills its links
    const s3 = await t.req('POST', `/api/documents/${id}/shares`, { token: alice.token, body: { expiresIn: '1h' } });
    await t.req('POST', `/api/documents/${id}/trash`, { token: alice.token });
    assert.equal((await t.req('GET', `/api/public/share/${s3.body.token}`)).status, 404);
  });

  test('PIN brute force is throttled per link', async () => {
    const up = await t.upload(alice.token, PDF, { name: 'brute.pdf' });
    const s = await t.req('POST', `/api/documents/${up.body.document.id}/shares`, { token: alice.token, body: { expiresIn: '1h', pin: '1234' } });
    let last;
    for (let i = 0; i < 12; i++) last = await t.req('POST', `/api/public/share/${s.body.token}`, { body: { pin: String(1000 + i) } });
    assert.equal(last.status, 429);
    const right = await t.req('POST', `/api/public/share/${s.body.token}`, { body: { pin: '1234' } });
    assert.equal(right.status, 429, 'even the right PIN is refused while throttled');
  });

  test('expiry: dashboard list and reminder emails are sent once', async () => {
    const up = await t.upload(alice.token, PDF, { name: 'licence.pdf' });
    const id = up.body.document.id;
    const soon = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
    const r = await t.req('PATCH', `/api/documents/${id}`, { token: alice.token, body: { title: 'Driving licence', expiryDate: soon } });
    assert.equal(r.body.document.expiryStatus, 'soon');
    const exp = await t.req('GET', '/api/documents/expiring', { token: alice.token });
    assert.ok(exp.body.documents.some((d) => d.id === id));

    const before = t.app.mailer.outbox.length;
    const sent = await t.app.jobs.sendReminders();
    assert.ok(sent >= 1);
    const mail = t.app.mailer.outbox.slice(before).find((m) => m.subject.includes('Driving licence'));
    assert.ok(mail && mail.to === 'alice@x.com');
    assert.equal(await t.app.jobs.sendReminders(), 0, 'no duplicate reminders');
    const later = new Date(Date.now() + 6 * 86400_000).toISOString().slice(0, 10);
    await t.req('PATCH', `/api/documents/${id}`, { token: alice.token, body: { expiryDate: later } });
    assert.ok((await t.app.jobs.sendReminders()) >= 1, 'changing the expiry date re-arms reminders');
  });

  test('old trash is purged by the job', async () => {
    const up = await t.upload(alice.token, PDF, { name: 'old.pdf' });
    const id = up.body.document.id;
    await t.req('POST', `/api/documents/${id}/trash`, { token: alice.token });
    t.app.db.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run(Date.now() - 31 * 86400_000, id);
    assert.ok((await t.app.jobs.purgeTrash()) >= 1);
    assert.ok(!fs.existsSync(path.join(t.dir, 'files', `${id}.enc`)));
  });

  test('stats and activity log', async () => {
    const s = await t.req('GET', '/api/stats', { token: alice.token });
    assert.equal(s.status, 200);
    assert.ok(s.body.usedBytes > 0);
    assert.equal(s.body.quotaBytes, 100 * 1024 * 1024);
    const a = await t.req('GET', '/api/activity?limit=5', { token: alice.token });
    assert.ok(a.body.events.length > 0);
    assert.ok(a.body.events.every((e) => e.ip));
    const bobActs = await t.req('GET', '/api/activity', { token: bob.token });
    assert.ok(!bobActs.body.events.some((e) => e.action === 'upload'), 'activity is per-user');
  });

  test('admin sees aggregate stats only; regular users are refused', async () => {
    assert.equal((await t.req('GET', '/api/admin/stats', { token: alice.token })).status, 403);
    const admin = await t.signup('admin@x.com');
    assert.equal(admin.user.role, 'admin');
    const r = await t.req('GET', '/api/admin/stats', { token: admin.token });
    assert.equal(r.status, 200);
    assert.ok(r.body.users >= 3);
    assert.deepEqual(Object.keys(r.body).filter((k) => /title|name|email|doc.*number/i.test(k)), []);
    assert.equal((await t.req('GET', `/api/documents?q=`, { token: admin.token })).body.total, 0, 'admin cannot list others\' documents');
  });

  test('unknown routes and wrong methods', async () => {
    assert.equal((await t.req('GET', '/api/nope')).status, 404);
    assert.equal((await t.req('PUT', '/api/folders', { token: alice.token })).status, 405);
    const bad = await t.req('POST', '/api/folders', { token: alice.token, raw: Buffer.from('{not json'), headers: { 'content-type': 'application/json' } });
    assert.equal(bad.status, 400);
  });
});

describe('quota and rate limiting', () => {
  test('storage quota is enforced', async () => {
    const t = await boot({ QUOTA_BYTES: String(PDF.length * 2 + 10) });
    const u = await t.signup('q@x.com');
    assert.equal((await t.upload(u.token)).status, 201);
    assert.equal((await t.upload(u.token)).status, 201);
    const over = await t.upload(u.token);
    assert.equal(over.status, 413);
    assert.equal(over.body.error.code, 'quota_exceeded');
    await t.close();
  });

  test('auth endpoints are rate limited', async () => {
    const t = await boot({ RATE_LIMIT_SCALE: '1' });
    let last;
    for (let i = 0; i < 6; i++) last = await t.req('POST', '/api/auth/forgot', { body: { email: 'nobody@x.com' } });
    assert.equal(last.status, 429);
    assert.ok(last.headers.get('retry-after'));
    await t.close();
  });

  test('CORS allows only listed origins', async () => {
    const t = await boot({ CORS_ORIGINS: 'https://app.example.com' });
    const ok = await t.req('GET', '/api/health', { headers: { origin: 'https://app.example.com' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://app.example.com');
    const no = await t.req('GET', '/api/health', { headers: { origin: 'https://evil.example.com' } });
    assert.equal(no.headers.get('access-control-allow-origin'), null);
    await t.close();
  });
});
