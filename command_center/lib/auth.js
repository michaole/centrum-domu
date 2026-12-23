import { createHmac, timingSafeEqual } from 'node:crypto';

// Password login for when the app is reachable from the internet. The session cookie is an
// HMAC of the password, so changing CC_PASSWORD signs everyone out.

export const COOKIE = 'cc_session';
const MAX_FAILURES = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

export function sessionToken(password) {
  return createHmac('sha256', password).update('centrum-domu-session-v1').digest('hex');
}

const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

export function hasSession(cookieHeader, password) {
  const token = parseCookies(cookieHeader)[COOKIE];
  return Boolean(token) && same(token, sessionToken(password));
}

export function passwordMatches(given, password) {
  return same(given ?? '', password);
}

export function sessionCookie(password, secure) {
  return `${COOKIE}=${sessionToken(password)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure ? '; Secure' : ''}`;
}

export const clearCookie = `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

// Per-address lockout after repeated wrong passwords.
export function createLimiter(now = () => Date.now()) {
  const failures = new Map(); // ip -> { count, until }
  return {
    blocked(ip) {
      const f = failures.get(ip);
      return Boolean(f && f.count >= MAX_FAILURES && now() < f.until);
    },
    fail(ip) {
      const f = failures.get(ip);
      const fresh = !f || now() >= f.until;
      failures.set(ip, { count: fresh ? 1 : f.count + 1, until: now() + LOCKOUT_MS });
    },
    reset(ip) {
      failures.delete(ip);
    },
  };
}
