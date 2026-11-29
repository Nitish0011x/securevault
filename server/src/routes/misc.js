import { now } from '../util.js';

export function registerMiscRoutes(router, { db, auth, requireAdmin }) {
  router.get('/api/health', async (ctx) => ctx.json(200, { status: 'ok', time: new Date().toISOString() }));

  router.get('/api/activity', auth, async (ctx) => {
    const limitN = Math.min(Math.max(parseInt(ctx.query.get('limit') || '25', 10) || 25, 1), 100);
    const page = Math.max(parseInt(ctx.query.get('page') || '1', 10) || 1, 1);
    const total = db.prepare('SELECT COUNT(*) n FROM audit_log WHERE user_id = ?').get(ctx.user.id).n;
    const rows = db.prepare('SELECT id, action, doc_id, detail, ip, ua, at FROM audit_log WHERE user_id = ? ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?')
      .all(ctx.user.id, limitN, (page - 1) * limitN);
    return ctx.json(200, {
      total, page, limit: limitN,
      events: rows.map((r) => ({ id: r.id, action: r.action, docId: r.doc_id, detail: r.detail, ip: r.ip, userAgent: r.ua, at: r.at })),
    });
  });

  // Aggregate numbers only. The admin API has no route that reads document contents or metadata.
  router.get('/api/admin/stats', auth, requireAdmin, async (ctx) => {
    const n = (sql, ...a) => db.prepare(sql).get(...a).n;
    const week = now() - 7 * 86400_000;
    return ctx.json(200, {
      users: n('SELECT COUNT(*) n FROM users'),
      verifiedUsers: n('SELECT COUNT(*) n FROM users WHERE email_verified = 1'),
      newUsersLast7Days: n('SELECT COUNT(*) n FROM users WHERE created_at > ?', week),
      twoFactorUsers: n('SELECT COUNT(*) n FROM users WHERE totp_enabled = 1'),
      documents: n('SELECT COUNT(*) n FROM documents WHERE deleted_at IS NULL'),
      documentsInTrash: n('SELECT COUNT(*) n FROM documents WHERE deleted_at IS NOT NULL'),
      storageBytes: n('SELECT COALESCE(SUM(size),0) n FROM documents'),
      activeSessions: n('SELECT COUNT(*) n FROM sessions WHERE revoked = 0 AND expires_at > ?', now()),
      activeShareLinks: n('SELECT COUNT(*) n FROM share_links WHERE revoked = 0 AND expires_at > ?', now()),
    });
  });
}
