import crypto from 'node:crypto';
import fs from 'node:fs';

export const CSRF_COOKIE = 'crate_csrf';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;
const CSRF_TOKEN_RE = /^[a-f0-9]{64}$/;

export function cleanText(value, maxLength = 200) {
  return String(value ?? '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function parseCookies(header = '') {
  // No prototype: a cookie called "__proto__" must stay a normal key.
  const cookies = Object.create(null);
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
  if (typeof existing === 'string' && CSRF_TOKEN_RE.test(existing)) return existing;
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

  // Both values must be exactly 64 lowercase hex characters. Checking the
  // submitted value too keeps Buffer.from() from producing a different byte
  // length (for example a multi-byte character) and timingSafeEqual() from
  // throwing instead of returning false.
  if (
    typeof cookie !== 'string' ||
    typeof submitted !== 'string' ||
    !CSRF_TOKEN_RE.test(cookie) ||
    !CSRF_TOKEN_RE.test(submitted)
  ) {
    return false;
  }

  const cookieBytes = Buffer.from(cookie, 'hex');
  const submittedBytes = Buffer.from(submitted, 'hex');
  return (
    cookieBytes.length === submittedBytes.length &&
    crypto.timingSafeEqual(cookieBytes, submittedBytes)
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
