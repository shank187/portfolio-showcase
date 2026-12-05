// Shared helpers for the back-office functions: JSON responses, the admin check and small validators.
'use strict';

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function reply(context, status, body) {
  context.res = {
    status,
    headers: JSON_HEADERS,
    body: body === undefined ? '' : JSON.stringify(body),
  };
}

/**
 * The signed-in user as Static Web Apps passes it (x-ms-client-principal, base64 JSON). The route
 * rules in staticwebapp.config.json already block non-admins; this check is the second lock.
 */
function principal(req) {
  const header = req.headers && req.headers['x-ms-client-principal'];
  if (!header) return null;
  try {
    return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function requireAdmin(context, req) {
  const user = principal(req);
  if (!user || !Array.isArray(user.userRoles) || !user.userRoles.includes('admin')) {
    reply(context, user ? 403 : 401, { error: user ? 'forbidden' : 'sign in required' });
    return null;
  }
  return user;
}

function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.length < 64 * 1024) {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  return null;
}

/** Replace control characters (except the ones listed in keep) with spaces. */
function stripControls(value, keep = '') {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += (code < 32 || code === 127) && !keep.includes(ch) ? ' ' : ch;
  }
  return out;
}

/** A trimmed string with control characters removed, at most `max` chars, or '' if not a string. */
function text(value, max) {
  if (typeof value !== 'string') return '';
  return stripControls(value).trim().slice(0, max);
}

/** Multi-line text: keeps newlines, strips other control characters. */
function paragraph(value, max) {
  if (typeof value !== 'string') return '';
  return stripControls(value, '\n').trim().slice(0, max);
}

function day(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/** Row keys that sort newest first and never collide. */
function rowKey(now = Date.now()) {
  return `${String(9999999999999 - now).padStart(13, '0')}-${Math.random().toString(36).slice(2, 10)}`;
}

module.exports = { reply, principal, requireAdmin, body, text, paragraph, day, rowKey };
