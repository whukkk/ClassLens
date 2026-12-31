import { authenticateToken } from '../services/authService.js';
import { logger } from '../utils/logger.js';

export const SESSION_COOKIE_NAME = 'classlens_sid';

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function extractToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME];
  return null;
}

export function setSessionCookie(res, token, maxAgeSec = 7 * 86400) {
  const secureFlag = process.env.CLASSLENS_COOKIE_SECURE === '1' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureFlag}`
  );
}

export function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}

export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  next();
}

export function requestLogger(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api/')) {
      logger.info(`${req.method} ${req.path}`, {
        status: res.statusCode,
        ms: Date.now() - start,
        user: req.user?.username || 'anonymous'
      });
    }
  });
  next();
}

export function requireAuth(req, res, next) {
  const token = extractToken(req);
  const authCtx = authenticateToken(token);
  if (!authCtx) {
    return res.status(401).json({ error: '登录状态已失效，请重新登录', code: 'UNAUTHORIZED' });
  }
  req.authToken = token;
  req.sessionId = authCtx.sessionId;
  req.user = authCtx.user;
  next();
}
