import crypto from 'node:crypto';
import fs from 'node:fs';

export const CSRF_COOKIE = 'crate_csrf';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

export function cleanText(value, maxLength = 200) {
  return String(value ?? '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function parseCookies(header = '') {
  const cookies = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      cookies[name] = part.slice(index + 1).trim();
    }
  }
  return cookies;
}

export function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? '/'}`);
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * A CSRF token is kept in a cookie and mirrored into every upload form.
 * There are no user sessions in Crate; this only protects the one
 * state-changing endpoint from cross-site form submissions.
 */
export function ensureCsrfCookie(req, res) {
  const existing = req.cookies?.[CSRF_COOKIE];
  if (typeof existing === 'string' && /^[a-f0-9]{64}$/.test(existing)) return existing;
  const token = crypto.randomBytes(32).toString('hex');
  res.append(
    'Set-Cookie',
    serializeCookie(CSRF_COOKIE, token, {
      httpOnly: true,
      secure: req.app?.locals?.secureCookies ?? false,
      maxAge: 24 * 60 * 60,
    }),
  );
  if (req.cookies) req.cookies[CSRF_COOKIE] = token;
  return token;
}

export function isValidCsrf(req) {
  const cookie = req.cookies?.[CSRF_COOKIE];
  const submitted = req.body?._csrf;
  return (
    typeof cookie === 'string' &&
    typeof submitted === 'string' &&
    cookie.length === submitted.length &&
    /^[a-f0-9]{64}$/.test(cookie) &&
    crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(submitted))
  );
}

export function csrfCheck(req, _res, next) {
  if (isValidCsrf(req)) return next();
  if (req.file?.path) {
    fs.rm(req.file.path, { force: true }, () => {});
  }
  const error = new Error('Your security token was missing or expired.');
  error.status = 403;
  error.title = 'Request expired';
  error.hint = 'Go back, reload the page and try again.';
  return next(error);
}
