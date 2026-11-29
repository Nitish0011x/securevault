import { decryptField, decryptFile, encryptField, encryptFile, hashPassword, signToken, verifyPassword, verifyToken } from '../secure.js';
import {
  HttpError, bad, dateStr, likeEscape, notFound, now, randToken, sanitizeFilename, sha256, str, tagList, uid,
} from '../util.js';

const MIME_BY_MAGIC = [
  { mime: 'application/pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/png', test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
];
const sniffMime = (buf) => MIME_BY_MAGIC.find((m) => m.test(buf))?.mime ?? null;

const FILE_URL_TTL_MS = 60_000;
const SHARE_TTLS = { '1h': 3600_000, '24h': 86400_000, '7d': 7 * 86400_000 };
const SORTS = { title: 'title COLLATE NOCASE', created: 'created_at', expiry: 'expiry_date', size: 'size', updated: 'updated_at' };

export function registerVaultRoutes(router, { cfg, db, limit, auth, audit, storage }) {
  // ------------------------------------------------------------- helpers
  const mask = (n) => (n.length <= 4 ? 'X'.repeat(n.length) : 'X'.repeat(n.length - 4) + n.slice(-4));
  const todayIso = () => new Date().toISOString().slice(0, 10);

  function expiryStatus(d) {
    if (!d.expiry_date) return null;
    const t = todayIso();
    if (d.expiry_date < t) return 'expired';
    const days = (Date.parse(d.expiry_date) - Date.parse(t)) / 86400_000;
    return days <= 30 ? 'soon' : 'ok';
  }

  function toDto(d) {
    let numberMasked = null;
    if (d.doc_number_enc) {
      try { numberMasked = mask(decryptField(d.doc_number_enc, cfg.keys.field, d.user_id)); } catch { numberMasked = 'XXXX'; }
    }
    return {
      id: d.id, folderId: d.folder_id, title: d.title, docType: d.doc_type, issuer: d.issuer,
      docNumberMasked: numberMasked, issueDate: d.issue_date, expiryDate: d.expiry_date, expiryStatus: expiryStatus(d),
      notes: d.notes, tags: JSON.parse(d.tags || '[]'), originalName: d.original_name, mime: d.mime, size: d.size,
      createdAt: d.created_at, updatedAt: d.updated_at, deletedAt: d.deleted_at,
    };
  }

  /** Every document lookup is scoped by user_id, so another user's id is simply "not found" (no IDOR). */
  function ownDoc(ctx, id) {
    const d = db.prepare('SELECT * FROM documents WHERE id = ? AND user_id = ?').get(id, ctx.user.id);
    if (!d) throw notFound('Document not found');
    return d;
  }

  function ownFolder(ctx, id) {
    const f = db.prepare('SELECT * FROM folders WHERE id = ? AND user_id = ?').get(id, ctx.user.id);
    if (!f) throw bad('Folder not found');
    return f;
  }

  const usedBytes = (userId) => db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM documents WHERE user_id = ?').get(userId).n;

  async function destroyDoc(d) {
    await storage.remove(d.id);
    db.prepare('DELETE FROM documents WHERE id = ?').run(d.id);
  }

  // ------------------------------------------------------------- folders
  router.get('/api/folders', auth, async (ctx) => {
    const rows = db.prepare(`
      SELECT f.id, f.name, f.is_default, COUNT(d.id) AS count
      FROM folders f LEFT JOIN documents d ON d.folder_id = f.id AND d.deleted_at IS NULL
      WHERE f.user_id = ? GROUP BY f.id ORDER BY f.is_default DESC, f.name COLLATE NOCASE`).all(ctx.user.id);
    return ctx.json(200, { folders: rows.map((r) => ({ id: r.id, name: r.name, isDefault: !!r.is_default, count: r.count })) });
  });

  router.post('/api/folders', auth, async (ctx) => {
    const name = str(await ctx.readJson(), 'name', { max: 50 });
    if (db.prepare('SELECT 1 FROM folders WHERE user_id = ? AND name = ? COLLATE NOCASE').get(ctx.user.id, name)) throw new HttpError(409, 'conflict', 'A folder with that name already exists');
    const count = db.prepare('SELECT COUNT(*) n FROM folders WHERE user_id = ?').get(ctx.user.id).n;
    if (count >= 50) throw bad('Folder limit reached');
    const id = uid();
    db.prepare('INSERT INTO folders (id,user_id,name,is_default,created_at) VALUES (?,?,?,0,?)').run(id, ctx.user.id, name, now());
    return ctx.json(201, { folder: { id, name, isDefault: false, count: 0 } });
  });

  router.patch('/api/folders/:id', auth, async (ctx) => {
    const f = ownFolder(ctx, ctx.params.id);
    if (f.is_default) throw bad('Default folders cannot be renamed');
    const name = str(await ctx.readJson(), 'name', { max: 50 });
    if (db.prepare('SELECT 1 FROM folders WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?').get(ctx.user.id, name, f.id)) throw new HttpError(409, 'conflict', 'A folder with that name already exists');
    db.prepare('UPDATE folders SET name = ? WHERE id = ?').run(name, f.id);
    return ctx.json(200, { folder: { id: f.id, name } });
  });

  router.delete('/api/folders/:id', auth, async (ctx) => {
    const f = ownFolder(ctx, ctx.params.id);
    if (f.is_default) throw bad('Default folders cannot be deleted');
    const other = db.prepare("SELECT id FROM folders WHERE user_id = ? AND name = 'Other' AND is_default = 1").get(ctx.user.id);
    db.prepare('UPDATE documents SET folder_id = ? WHERE folder_id = ? AND user_id = ?').run(other?.id ?? null, f.id, ctx.user.id);
    db.prepare('DELETE FROM folders WHERE id = ?').run(f.id);
    return ctx.json(200, { message: 'Folder deleted. Its documents were moved to "Other".' });
  });

  // ---------------------------------------------------------- list / stats
  router.get('/api/documents', auth, async (ctx) => {
    const q = ctx.query;
    const trash = q.get('trash') === '1';
    const where = ['user_id = ?', trash ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'];
    const args = [ctx.user.id];
    if (q.get('folderId')) { where.push('folder_id = ?'); args.push(q.get('folderId')); }
    if (q.get('tag')) { where.push('EXISTS (SELECT 1 FROM json_each(documents.tags) WHERE value = ?)'); args.push(q.get('tag').toLowerCase()); }
    if (q.get('q')) {
      const like = `%${likeEscape(q.get('q').slice(0, 100))}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR issuer LIKE ? ESCAPE '\\' OR doc_type LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR original_name LIKE ? ESCAPE '\\')");
      args.push(like, like, like, like, like);
    }
    const sort = SORTS[q.get('sort')] || SORTS.created;
    const order = q.get('order') === 'asc' ? 'ASC' : 'DESC';
    const limitN = Math.min(Math.max(parseInt(q.get('limit') || '50', 10) || 50, 1), 100);
    const page = Math.max(parseInt(q.get('page') || '1', 10) || 1, 1);
    const total = db.prepare(`SELECT COUNT(*) n FROM documents WHERE ${where.join(' AND ')}`).get(...args).n;
    const rows = db.prepare(`SELECT * FROM documents WHERE ${where.join(' AND ')} ORDER BY ${sort} ${order}, id LIMIT ? OFFSET ?`)
      .all(...args, limitN, (page - 1) * limitN);
    return ctx.json(200, { documents: rows.map(toDto), total, page, limit: limitN });
  });

  router.get('/api/documents/expiring', auth, async (ctx) => {
    const horizon = new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10);
    const rows = db.prepare('SELECT * FROM documents WHERE user_id = ? AND deleted_at IS NULL AND expiry_date IS NOT NULL AND expiry_date <= ? ORDER BY expiry_date LIMIT 20')
      .all(ctx.user.id, horizon);
    return ctx.json(200, { documents: rows.map(toDto) });
  });

  router.get('/api/stats', auth, async (ctx) => {
    const u = ctx.user.id;
    const docCount = db.prepare('SELECT COUNT(*) n FROM documents WHERE user_id = ? AND deleted_at IS NULL').get(u).n;
    const trashCount = db.prepare('SELECT COUNT(*) n FROM documents WHERE user_id = ? AND deleted_at IS NOT NULL').get(u).n;
    const recent = db.prepare('SELECT * FROM documents WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 5').all(u);
    const horizon = new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10);
    const expiring = db.prepare('SELECT * FROM documents WHERE user_id = ? AND deleted_at IS NULL AND expiry_date IS NOT NULL AND expiry_date <= ? ORDER BY expiry_date LIMIT 5').all(u, horizon);
    const activeShares = db.prepare('SELECT COUNT(*) n FROM share_links WHERE user_id = ? AND revoked = 0 AND expires_at > ?').get(u, now()).n;
    return ctx.json(200, {
      usedBytes: usedBytes(u), quotaBytes: cfg.quotaBytes, docCount, trashCount, activeShares,
      recent: recent.map(toDto), expiring: expiring.map(toDto),
    });
  });

  // ---------------------------------------------------------------- upload
  router.post('/api/documents', auth, limit('upload', 60, 3600_000, (c) => c.user.id), async (ctx) => {
    const buf = await ctx.readRaw(cfg.maxUploadBytes);
    if (!buf.length) throw bad('The file is empty');
    const mime = sniffMime(buf);
    if (!mime) throw new HttpError(415, 'unsupported_type', 'Only PDF, JPG and PNG files are allowed');
    const declared = String(ctx.req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (declared && declared !== 'application/octet-stream' && declared !== mime) {
      throw new HttpError(415, 'type_mismatch', 'File content does not match its declared type');
    }
    if (usedBytes(ctx.user.id) + buf.length > cfg.quotaBytes) throw new HttpError(413, 'quota_exceeded', 'Storage quota exceeded');

    let rawName = 'document';
    try { rawName = decodeURIComponent(String(ctx.req.headers['x-file-name'] || 'document')); } catch { /* keep default */ }
    const originalName = sanitizeFilename(rawName);

    let folderId = ctx.query.get('folderId');
    if (folderId) ownFolder(ctx, folderId);
    else folderId = db.prepare("SELECT id FROM folders WHERE user_id = ? AND name = 'Other' AND is_default = 1").get(ctx.user.id)?.id ?? null;

    const title = (ctx.query.get('title') || originalName.replace(/\.[^.]+$/, '')).trim().slice(0, 200) || 'Untitled';
    const id = uid();
    const { blob, wrappedKey } = encryptFile(buf, cfg.masterKey, id);
    await storage.put(id, blob);
    try {
      db.prepare(`INSERT INTO documents (id,user_id,folder_id,title,original_name,mime,size,wrapped_key,created_at,updated_at)
                  VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, ctx.user.id, folderId, title, originalName, mime, buf.length, wrappedKey, now(), now());
    } catch (err) {
      await storage.remove(id);
      throw err;
    }
    audit(ctx, 'upload', { docId: id, detail: title });
    return ctx.json(201, { document: toDto(db.prepare('SELECT * FROM documents WHERE id = ?').get(id)) });
  });

  // ---------------------------------------------------------- bulk actions
  router.post('/api/documents/bulk', auth, async (ctx) => {
    const b = await ctx.readJson();
    const ids = Array.isArray(b.ids) ? b.ids.filter((x) => typeof x === 'string').slice(0, 100) : [];
    if (!ids.length) throw bad('ids is required');
    if (!['trash', 'restore', 'delete', 'move'].includes(b.action)) throw bad('Unknown action');
    let folderId = null;
    if (b.action === 'move') folderId = ownFolder(ctx, String(b.folderId)).id;
    let affected = 0;
    for (const id of ids) {
      const d = db.prepare('SELECT * FROM documents WHERE id = ? AND user_id = ?').get(id, ctx.user.id);
      if (!d) continue;
      if (b.action === 'trash' && !d.deleted_at) { db.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run(now(), id); audit(ctx, 'trash', { docId: id, detail: d.title }); affected++; }
      else if (b.action === 'restore' && d.deleted_at) { db.prepare('UPDATE documents SET deleted_at = NULL WHERE id = ?').run(id); audit(ctx, 'restore', { docId: id, detail: d.title }); affected++; }
      else if (b.action === 'delete' && d.deleted_at) { await destroyDoc(d); audit(ctx, 'delete_permanent', { detail: d.title }); affected++; }
      else if (b.action === 'move' && !d.deleted_at) { db.prepare('UPDATE documents SET folder_id = ?, updated_at = ? WHERE id = ?').run(folderId, now(), id); affected++; }
    }
    return ctx.json(200, { affected });
  });

  // ------------------------------------------------------- single document
  router.get('/api/documents/:id', auth, async (ctx) => ctx.json(200, { document: toDto(ownDoc(ctx, ctx.params.id)) }));

  router.patch('/api/documents/:id', auth, async (ctx) => {
    const d = ownDoc(ctx, ctx.params.id);
    const b = await ctx.readJson();
    const sets = [];
    const args = [];
    const set = (col, val) => { sets.push(`${col} = ?`); args.push(val); };

    if ('title' in b) set('title', str(b, 'title', { max: 200 }));
    if ('docType' in b) set('doc_type', str(b, 'docType', { max: 80, optional: true }));
    if ('issuer' in b) set('issuer', str(b, 'issuer', { max: 120, optional: true }));
    if ('notes' in b) set('notes', str(b, 'notes', { max: 2000, optional: true }));
    if ('docNumber' in b) {
      const n = str(b, 'docNumber', { max: 60, optional: true });
      set('doc_number_enc', n ? encryptField(n, cfg.keys.field, ctx.user.id) : null);
    }
    const issue = dateStr(b, 'issueDate');
    if (issue !== undefined) set('issue_date', issue);
    const expiry = dateStr(b, 'expiryDate');
    if (expiry !== undefined) {
      set('expiry_date', expiry);
      if (expiry !== d.expiry_date) { set('reminder30_sent', 0); set('reminder7_sent', 0); }
    }
    const tags = tagList(b.tags);
    if (tags !== undefined) set('tags', JSON.stringify(tags));
    if ('folderId' in b) set('folder_id', ownFolder(ctx, String(b.folderId)).id);

    if (!sets.length) throw bad('Nothing to update');
    set('updated_at', now());
    db.prepare(`UPDATE documents SET ${sets.join(', ')} WHERE id = ?`).run(...args, d.id);
    audit(ctx, 'update', { docId: d.id });
    return ctx.json(200, { document: toDto(db.prepare('SELECT * FROM documents WHERE id = ?').get(d.id)) });
  });

  router.get('/api/documents/:id/number', auth, limit('reveal', 30, 15 * 60_000, (c) => c.user.id), async (ctx) => {
    const d = ownDoc(ctx, ctx.params.id);
    if (!d.doc_number_enc) return ctx.json(200, { docNumber: null });
    audit(ctx, 'reveal_number', { docId: d.id, detail: d.title });
    return ctx.json(200, { docNumber: decryptField(d.doc_number_enc, cfg.keys.field, d.user_id) });
  });

  router.post('/api/documents/:id/trash', auth, async (ctx) => {
    const d = ownDoc(ctx, ctx.params.id);
    db.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run(now(), d.id);
    audit(ctx, 'trash', { docId: d.id, detail: d.title });
    return ctx.json(200, { message: 'Moved to trash' });
  });

  router.post('/api/documents/:id/restore', auth, async (ctx) => {
    const d = ownDoc(ctx, ctx.params.id);
    db.prepare('UPDATE documents SET deleted_at = NULL WHERE id = ?').run(d.id);
    audit(ctx, 'restore', { docId: d.id, detail: d.title });
    return ctx.json(200, { message: 'Restored' });
  });

  router.delete('/api/documents/:id', auth, async (ctx) => {
    const d = ownDoc(ctx, ctx.params.id);
    if (!d.deleted_at) throw new HttpError(409, 'not_in_trash', 'Move the document to trash before deleting it permanently');
    await destroyDoc(d);
    audit(ctx, 'delete_permanent', { detail: d.title });
    return ctx.json(200, { message: 'Permanently deleted' });
  });

  // ---------------------------------------------------- signed file access
  router.post('/api/documents/:id/file-url', auth, limit('fileurl', 120, 15 * 60_000, (c) => c.user.id), async (ctx) => {
    const d = ownDoc(ctx, ctx.params.id);
    if (d.deleted_at) throw notFound('Document not found');
    const b = await ctx.readJson();
    const token = signToken({ d: d.id, u: ctx.user.id, a: b.download ? 1 : 0, e: now() + FILE_URL_TTL_MS }, cfg.keys.file);
    return ctx.json(200, { url: `/api/files/${token}`, expiresIn: FILE_URL_TTL_MS / 1000 });
  });

  router.get('/api/files/:token', limit('file', 120, 60_000), async (ctx) => {
    const p = verifyToken(ctx.params.token, cfg.keys.file);
    if (!p || p.e < now()) throw new HttpError(401, 'link_expired', 'This link has expired');
    const d = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(p.d);
    if (!d || (p.u && d.user_id !== p.u)) throw notFound('Document not found');
    if (p.s) {
      const s = db.prepare('SELECT * FROM share_links WHERE id = ? AND doc_id = ?').get(p.s, d.id);
      if (!s || s.revoked || s.expires_at < now()) throw new HttpError(410, 'share_unavailable', 'This share link is no longer available');
    }
    let plain;
    try {
      plain = decryptFile(await storage.get(d.id), d.wrapped_key, cfg.masterKey, d.id);
    } catch {
      throw new HttpError(500, 'storage_error', 'The stored file could not be read');
    }
    const ascii = d.original_name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    ctx.res.writeHead(200, {
      'Content-Type': d.mime,
      'Content-Length': plain.length,
      'Content-Disposition': `${p.a ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(d.original_name)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Content-Security-Policy': "frame-ancestors 'self'",
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    ctx.res.end(plain);
    if (p.u) audit({ ...ctx, user: { id: p.u } }, p.a ? 'download' : 'view', { docId: d.id, detail: d.title });
    else if (p.s && p.a) audit({ ...ctx, user: { id: d.user_id } }, 'share_download', { docId: d.id, detail: d.title });
  });

  // ---------------------------------------------------------------- sharing
  router.post('/api/documents/:id/shares', auth, limit('shares', 30, 3600_000, (c) => c.user.id), async (ctx) => {
    const d = ownDoc(ctx, ctx.params.id);
    if (d.deleted_at) throw bad('Restore the document before sharing it');
    const b = await ctx.readJson();
    const ttl = SHARE_TTLS[b.expiresIn];
    if (!ttl) throw bad('expiresIn must be 1h, 24h or 7d');
    let pinHash = null;
    if (b.pin !== undefined && b.pin !== null && b.pin !== '') {
      if (!/^\d{4,8}$/.test(String(b.pin))) throw bad('PIN must be 4-8 digits');
      pinHash = await hashPassword(String(b.pin));
    }
    const token = randToken(24);
    const id = uid();
    db.prepare('INSERT INTO share_links (id,doc_id,user_id,token_hash,pin_hash,allow_download,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, d.id, ctx.user.id, sha256(token), pinHash, b.allowDownload ? 1 : 0, now() + ttl, now());
    audit(ctx, 'share_created', { docId: d.id, detail: `${d.title} (${b.expiresIn}${pinHash ? ', PIN' : ''})` });
    return ctx.json(201, { share: shareDto(db.prepare('SELECT s.*, d.title FROM share_links s JOIN documents d ON d.id = s.doc_id WHERE s.id = ?').get(id)), token, path: `/s/${token}` });
  });

  const shareDto = (s) => ({
    id: s.id, docId: s.doc_id, docTitle: s.title, hasPin: !!s.pin_hash, allowDownload: !!s.allow_download,
    expiresAt: s.expires_at, revoked: !!s.revoked, accessCount: s.access_count, createdAt: s.created_at,
    status: s.revoked ? 'revoked' : s.expires_at < now() ? 'expired' : 'active',
  });

  router.get('/api/shares', auth, async (ctx) => {
    const rows = db.prepare('SELECT s.*, d.title FROM share_links s JOIN documents d ON d.id = s.doc_id WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 200').all(ctx.user.id);
    return ctx.json(200, { shares: rows.map(shareDto) });
  });

  router.delete('/api/shares/:id', auth, async (ctx) => {
    const s = db.prepare('SELECT s.*, d.title FROM share_links s JOIN documents d ON d.id = s.doc_id WHERE s.id = ? AND s.user_id = ?').get(ctx.params.id, ctx.user.id);
    if (!s) throw notFound('Share link not found');
    db.prepare('UPDATE share_links SET revoked = 1 WHERE id = ?').run(s.id);
    audit(ctx, 'share_revoked', { docId: s.doc_id, detail: s.title });
    return ctx.json(200, { message: 'Share link revoked' });
  });

  router.get('/api/shares/:id/log', auth, async (ctx) => {
    const s = db.prepare('SELECT id FROM share_links WHERE id = ? AND user_id = ?').get(ctx.params.id, ctx.user.id);
    if (!s) throw notFound('Share link not found');
    const rows = db.prepare('SELECT ip, ua, success, at FROM share_access_log WHERE share_id = ? ORDER BY at DESC LIMIT 100').all(s.id);
    return ctx.json(200, { log: rows.map((r) => ({ ip: r.ip, userAgent: r.ua, success: !!r.success, at: r.at })) });
  });

  // ------------------------------------------------------- public share view
  function liveShare(token) {
    const s = db.prepare('SELECT * FROM share_links WHERE token_hash = ?').get(sha256(token));
    if (!s || s.revoked || s.expires_at < now()) return null;
    const d = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(s.doc_id);
    return d ? { s, d } : null;
  }
  const gone = () => new HttpError(404, 'share_unavailable', 'This link is invalid, expired or has been revoked');

  router.get('/api/public/share/:token', limit('pubshare', 60, 60_000), async (ctx) => {
    const live = liveShare(ctx.params.token);
    if (!live) throw gone();
    return ctx.json(200, { requiresPin: !!live.s.pin_hash, expiresAt: live.s.expires_at });
  });

  router.post(
    '/api/public/share/:token',
    limit('pubshare-open', 20, 15 * 60_000, (c) => `${c.ip}:${c.params.token.slice(0, 12)}`),
    async (ctx) => {
      const live = liveShare(ctx.params.token);
      if (!live) throw gone();
      const { s, d } = live;
      const ua = String(ctx.req.headers['user-agent'] || '').slice(0, 200);
      const log = (ok) => db.prepare('INSERT INTO share_access_log (id,share_id,ip,ua,success,at) VALUES (?,?,?,?,?,?)').run(uid(), s.id, ctx.ip, ua, ok ? 1 : 0, now());

      if (s.pin_hash) {
        // Global throttle per link, whoever is guessing: 10 wrong PINs per 15 minutes.
        const recentFails = db.prepare('SELECT COUNT(*) n FROM share_access_log WHERE share_id = ? AND success = 0 AND at > ?').get(s.id, now() - 15 * 60_000).n;
        if (recentFails >= 10) throw new HttpError(429, 'rate_limited', 'Too many wrong PINs. Try again later.');
        const b = await ctx.readJson();
        if (!(await verifyPassword(String(b.pin ?? ''), s.pin_hash))) {
          log(false);
          throw new HttpError(403, 'invalid_pin', 'Incorrect PIN');
        }
      }
      log(true);
      db.prepare('UPDATE share_links SET access_count = access_count + 1 WHERE id = ?').run(s.id);
      audit({ ...ctx, user: { id: d.user_id } }, 'share_viewed', { docId: d.id, detail: `${d.title} from ${ctx.ip}` });

      const exp = Math.min(now() + FILE_URL_TTL_MS, s.expires_at);
      const mk = (a) => `/api/files/${signToken({ d: d.id, s: s.id, a, e: exp }, cfg.keys.file)}`;
      return ctx.json(200, {
        document: { title: d.title, docType: d.doc_type, issuer: d.issuer, issueDate: d.issue_date, expiryDate: d.expiry_date, mime: d.mime, size: d.size, originalName: d.original_name },
        allowDownload: !!s.allow_download,
        viewUrl: mk(0),
        downloadUrl: s.allow_download ? mk(1) : null,
        expiresAt: s.expires_at,
      });
    }
  );
}
