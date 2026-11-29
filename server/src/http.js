import { HttpError, bad } from './util.js';

// ------------------------------------------------------------------- router
export class Router {
  routes = [];

  add(method, pattern, ...handlers) {
    const keys = [];
    const source = pattern.replace(/\/:([A-Za-z]+)/g, (_, k) => {
      keys.push(k);
      return '/([^/]+)';
    });
    this.routes.push({ method, re: new RegExp(`^${source}/?$`), keys, handlers });
  }
  get(p, ...h) { this.add('GET', p, ...h); }
  post(p, ...h) { this.add('POST', p, ...h); }
  patch(p, ...h) { this.add('PATCH', p, ...h); }
  delete(p, ...h) { this.add('DELETE', p, ...h); }

  match(method, pathname) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      try {
        r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      } catch {
        throw bad('Malformed URL');
      }
      return { route: r, params };
    }
    return { pathMatched };
  }
}

// ------------------------------------------------------------ body readers
export function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (declared > limit) {
      reject(new HttpError(413, 'too_large', `Body exceeds ${limit} bytes`));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(new HttpError(413, 'too_large', `Body exceeds ${limit} bytes`));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => !done && resolve(Buffer.concat(chunks)));
    req.on('error', (e) => !done && reject(e));
  });
}

export async function readJson(req, limit = 100 * 1024) {
  const buf = await readRaw(req, limit);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v;
  } catch {
    throw bad('Request body must be a JSON object');
  }
}

// ----------------------------------------------------------------- cookies
export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function serializeCookie(name, value, { maxAge, path = '/', secure, httpOnly = true, sameSite = 'Strict' } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=${path}; SameSite=${sameSite}`;
  if (httpOnly) c += '; HttpOnly';
  if (secure) c += '; Secure';
  if (maxAge !== undefined) c += `; Max-Age=${maxAge}`;
  return c;
}

// ------------------------------------------------------------ rate limiting
export function createRateLimiter(cfg) {
  const buckets = new Map();
  const timer = setInterval(() => {
    const t = Date.now();
    for (const [k, v] of buckets) if (v.resetAt <= t) buckets.delete(k);
  }, 60_000);
  timer.unref();

  /** Returns a middleware allowing `max` hits per `windowMs` for each key (default: client IP). */
  function limit(name, max, windowMs, keyFn = (ctx) => ctx.ip) {
    const allowed = Math.max(1, Math.round(max * cfg.rateLimitScale));
    return async (ctx) => {
      const key = `${name}:${keyFn(ctx)}`;
      const t = Date.now();
      let b = buckets.get(key);
      if (!b || b.resetAt <= t) {
        b = { count: 0, resetAt: t + windowMs };
        buckets.set(key, b);
      }
      b.count++;
      if (b.count > allowed) {
        const retry = Math.ceil((b.resetAt - t) / 1000);
        ctx.res.setHeader('Retry-After', String(retry));
        throw new HttpError(429, 'rate_limited', `Too many requests. Try again in ${retry}s.`);
      }
    };
  }
  return { limit, close: () => clearInterval(timer) };
}

// -------------------------------------------------------- security headers
export function applySecurityHeaders(res, cfg) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  );
  if (cfg.isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
