import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Router, applySecurityHeaders, createRateLimiter, readJson, readRaw } from './http.js';
import { createJobs } from './jobs.js';
import { createMailer } from './mailer.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerMiscRoutes } from './routes/misc.js';
import { registerVaultRoutes } from './routes/vault.js';
import { verifyJwt } from './secure.js';
import { createLocalStorage } from './storage.js';
import { HttpError, now, uid, unauthorized } from './util.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
};

export function createApp(overrides = {}) {
  const cfg = loadConfig(overrides);
  const db = openDb(cfg.dbPath);
  const storage = createLocalStorage(cfg.dataDir);
  const mailer = createMailer(cfg);
  const { limit, close: closeLimiter } = createRateLimiter(cfg);
  const router = new Router();

  // ---- middleware shared by routes
  const auth = async (ctx) => {
    const m = /^Bearer\s+(\S+)/i.exec(ctx.req.headers.authorization || '');
    if (!m) throw unauthorized();
    const p = verifyJwt(m[1], cfg.keys.jwt);
    if (!p) throw unauthorized('Session expired', 'token_expired');
    const session = db.prepare('SELECT id FROM sessions WHERE id = ? AND user_id = ? AND revoked = 0').get(p.sid, p.sub);
    const user = session && db.prepare('SELECT * FROM users WHERE id = ?').get(p.sub);
    if (!user) throw unauthorized('Session expired', 'token_expired');
    ctx.user = user;
    ctx.sid = p.sid;
  };
  const requireAdmin = async (ctx) => {
    if (ctx.user?.role !== 'admin') throw new HttpError(403, 'forbidden', 'Administrator access required');
  };
  const audit = (ctx, action, { userId, docId = null, detail = null } = {}) => {
    const uidValue = userId ?? ctx.user?.id;
    if (!uidValue) return;
    db.prepare('INSERT INTO audit_log (id,user_id,action,doc_id,detail,ip,ua,at) VALUES (?,?,?,?,?,?,?,?)').run(
      uid(), uidValue, action, docId, detail ? String(detail).slice(0, 300) : null, ctx.ip,
      String(ctx.req.headers['user-agent'] || '').slice(0, 200), now()
    );
  };

  const deps = { cfg, db, mailer, storage, limit, auth, requireAdmin, audit };
  registerMiscRoutes(router, deps);
  registerAuthRoutes(router, deps);
  registerVaultRoutes(router, deps);
  const jobs = createJobs({ cfg, db, mailer, storage });

  // ---- static single-page app (the built React client)
  function serveStatic(req, res, pathname) {
    const dist = cfg.clientDist;
    if (!fs.existsSync(dist)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('SecureVault API is running. Build the client (see README) or open the Vite dev server.');
      return;
    }
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { rel = '/'; }
    let file = path.normalize(path.join(dist, rel));
    if (!file.startsWith(dist + path.sep) && file !== dist) file = path.join(dist, 'index.html');
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html'); // SPA fallback
    const ext = path.extname(file);
    const immutable = file.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  // ---- main request handler
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const ip = cfg.trustProxy
      ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress
      : req.socket.remoteAddress;
    const ctx = {
      req, res, cfg, ip, query: url.searchParams, params: {}, user: null, sid: null,
      readJson: () => readJson(req),
      readRaw: (limitBytes) => readRaw(req, limitBytes),
      json(status, data) {
        const body = JSON.stringify(data);
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
        res.end(body);
      },
    };

    applySecurityHeaders(res, cfg);
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
        return serveStatic(req, res, url.pathname);
      }

      // CORS: only for explicitly allow-listed origins (same-origin needs none).
      const origin = req.headers.origin;
      if (origin && cfg.corsOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-File-Name, X-Requested-With');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      }
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

      const { route, params, pathMatched } = router.match(req.method, url.pathname);
      if (!route) throw pathMatched ? new HttpError(405, 'method_not_allowed', 'Method not allowed') : new HttpError(404, 'not_found', 'Not found');
      ctx.params = params;
      for (const handler of route.handlers) {
        await handler(ctx);
        if (res.writableEnded) break;
      }
      if (!res.writableEnded) ctx.json(204, {});
    } catch (err) {
      if (res.headersSent) { res.destroy(); return; }
      if (err instanceof HttpError) {
        if (err.status === 413) res.setHeader('Connection', 'close');
        return ctx.json(err.status, { error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
      }
      console.error('[error]', req.method, url.pathname, err.stack || err);
      ctx.json(500, { error: { code: 'internal_error', message: 'Something went wrong' } });
    }
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;

  return {
    cfg, db, mailer, server, jobs, router,
    listen: () => new Promise((resolve) => server.listen(cfg.port, cfg.host, () => resolve(server.address()))),
    async close() {
      jobs.stop();
      closeLimiter();
      await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
      db.close();
    },
  };
}
