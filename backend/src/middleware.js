import { verifyToken } from './auth.js';

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    const payload = verifyToken(token);
    req.user = { id: payload.sub, name: payload.name, role: payload.role };
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user || String(req.user.role).toLowerCase() !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }
  next();
}

export function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

// ---------------------------------------------------------------------------
// Login brute-force guard.
//
// The login route is the one unauthenticated write in the API, and passwords in
// this system are chosen by admins (bulk imports even share a default), so
// guessing is cheap without a limit. Fixed windows, in memory (per process).
//
// Two buckets:
//   - per account (IP + identifier): the real brute-force guard, 10 tries.
//   - per IP: a much higher ceiling. A whole campus can sit behind one NAT
//     address, so a low per-IP limit locks every faculty member out as soon as a
//     few of them mistype a password during a booking rush.
// Behind a proxy, set TRUST_PROXY so req.ip is the real client.
const loginAttempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_ACCOUNT = 10;
const MAX_PER_IP = 500;

// Keep the map from growing without bound on a long-lived process.
setInterval(() => {
  const now = Date.now();
  for (const [key, rec] of loginAttempts) {
    if (now > rec.reset) loginAttempts.delete(key);
  }
}, WINDOW_MS).unref();

const ipKey = (req) => 'ip:' + (req.ip || req.socket?.remoteAddress || 'unknown');
const accountKey = (req) =>
  'acct:' + (req.ip || req.socket?.remoteAddress || 'unknown') + ':' +
  String(req.body?.identifier ?? '').trim().toLowerCase();

// Increments the bucket and reports whether it is over `max`.
function hit(key, max, now) {
  const rec = loginAttempts.get(key);
  if (!rec || now > rec.reset) {
    loginAttempts.set(key, { count: 1, reset: now + WINDOW_MS });
    return null;
  }
  rec.count += 1;
  return rec.count > max ? rec : null;
}

export function loginRateLimit(req, res, next) {
  const now = Date.now();
  const blocked = hit(ipKey(req), MAX_PER_IP, now) || hit(accountKey(req), MAX_PER_ACCOUNT, now);
  if (blocked) {
    const retryAfter = Math.ceil((blocked.reset - now) / 1000);
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
      error: `Too many login attempts. Try again in ${Math.ceil(retryAfter / 60)} minute(s).`,
    });
  }
  next();
}

// A successful login clears that account's counter, so a user who mistyped a few
// times and then got in is not left throttled. It is also taken back off the
// per-IP bucket, so a campus of successful logins never approaches that ceiling.
export function clearLoginAttempts(req) {
  loginAttempts.delete(accountKey(req));
  const rec = loginAttempts.get(ipKey(req));
  if (rec && rec.count > 0) rec.count -= 1;
}
