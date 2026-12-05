// Abuse limits for the public write endpoints (/api/contact, /api/track), in memory per instance.
// A client is keyed by a salted hash of its address that lives only in this process's memory: nothing
// about it is stored or logged, so the analytics stay free of IP addresses (README "Engineering decisions").
// Two locks: a per-client sliding window, and a daily cap for the whole instance (storage protection).
'use strict';
const { createHash, randomBytes } = require('crypto');

const SALT = randomBytes(16);

// x-portfolio-client is set (overwritten) only by the VPS Nginx. Elsewhere (Azure) a visitor could send it
// themself and get a fresh key per request, so it is trusted only when running on the VPS.
const ON_VPS = !!process.env.PORTFOLIO_DATA_DIR;

/** Client address from the trusted proxy: the VPS Nginx (x-portfolio-client) or Azure (x-azure-clientip / x-forwarded-for). */
function clientKey(req) {
  const h = (req && req.headers) || {};
  const raw =
    (ON_VPS && h['x-portfolio-client']) ||
    h['x-azure-clientip'] ||
    String(h['x-forwarded-for'] || '')
      .split(',')
      .pop()
      .trim() ||
    'unknown';
  const address = String(raw).replace(/:\d+$/, '');
  return createHash('sha256').update(SALT).update(address).digest('base64url').slice(0, 16);
}

/**
 * limiter({ perClient, windowMs, perDay }) â†’ (req) => true when allowed.
 * Counting happens on the check, so a refused request only counts against its own window.
 */
function limiter({ perClient, windowMs, perDay }) {
  const hits = new Map(); // key -> timestamps in the window
  let today = '';
  let dayCount = 0;
  return function allow(req, cost = 1) {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== today) {
      today = day;
      dayCount = 0;
    }
    if (dayCount + cost > perDay) return false;
    const key = clientKey(req);
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= perClient) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    dayCount += cost;
    // Keep memory bounded: forget idle clients.
    if (hits.size > 5000)
      for (const [k, list] of hits) if (!list.some((t) => now - t < windowMs)) hits.delete(k);
    return true;
  };
}

module.exports = { limiter, clientKey };
