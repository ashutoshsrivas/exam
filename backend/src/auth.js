import bcryptjs from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

// Secrets that are public knowledge — they ship in .env.example, in this repo's
// history, or in every tutorial. A token signed with one of these can be forged
// by anyone, so they are never usable, not even as a fallback.
const PUBLIC_SECRETS = new Set([
  'replace-me-with-a-long-random-string',
  'dev-secret-change-me',
  'changeme',
  'change-me',
  'secret',
  'jwt-secret',
]);

const MIN_SECRET_LENGTH = 32;

// Prefer the native `bcrypt` binding: it hashes on libuv's thread pool, so a burst
// of logins (every faculty member at once when bookings open) doesn't freeze the
// event loop the way pure-JS bcryptjs does. Hashes are interchangeable, so fall
// back to bcryptjs when the native module isn't installed or fails to load.
const bcrypt = await import('bcrypt')
  .then((m) => m.default ?? m)
  .catch(() => {
    console.warn('native bcrypt unavailable — falling back to bcryptjs (slower under load)');
    return bcryptjs;
  });

// Returns a human-readable problem with the configured secret, or null if it is
// fit to sign with. index.js calls this at boot and refuses to start on it.
export function jwtSecretProblem() {
  const s = process.env.JWT_SECRET || '';
  if (!s) return 'JWT_SECRET is not set.';
  if (PUBLIC_SECRETS.has(s)) return 'JWT_SECRET is still the placeholder from .env.example — it is public knowledge.';
  if (s.length < MIN_SECRET_LENGTH) return `JWT_SECRET is ${s.length} characters; use at least ${MIN_SECRET_LENGTH}.`;
  return null;
}

// No fallback value. Signing with a known secret is worse than not signing at
// all, because it looks like it works.
const SECRET = () => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not configured.');
  return s;
};
const EXPIRES = () => process.env.JWT_EXPIRES_IN || '7d';

export function signToken(user) {
  return jwt.sign(
    { sub: user.id, name: user.name, role: user.role },
    SECRET(),
    { expiresIn: EXPIRES() }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, SECRET());
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Verifies a plaintext password against a stored hash, supporting both the
// legacy sha256 column values (64 hex chars) and modern bcrypt ($2…).
// Returns { ok, needsUpgrade } so callers can transparently re-hash with bcrypt.
export async function verifyPassword(plain, stored) {
  if (!stored) return { ok: false, needsUpgrade: false };
  if (stored.startsWith('$2')) {
    const ok = await bcrypt.compare(plain, stored);
    return { ok, needsUpgrade: false };
  }
  // legacy sha256
  const ok = sha256(plain) === stored;
  return { ok, needsUpgrade: ok };
}

export async function hashPassword(plain) {
  return bcrypt.hash(plain, 10);
}

// A bcrypt comparison against a fixed hash of a random value. Used when no
// account matched, so a failed login costs the same time whether or not the
// identifier exists. The result is always false and is deliberately discarded.
const DUMMY_HASH = bcryptjs.hashSync('login-timing-equaliser', 10);

export async function dummyVerify(plain) {
  try {
    await bcrypt.compare(String(plain ?? ''), DUMMY_HASH);
  } catch {
    // never surfaces — this exists only to burn the same time as a real check
  }
  return false;
}
