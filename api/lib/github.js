// The owner's public GitHub contribution calendar (github.com/users/<user>/contributions), read
// without a token. The server refreshes it once a day (startDailyRefresh), so visitors only ever read
// the cached copy and never trigger a fetch.
'use strict';

const USER = process.env.GITHUB_USER || 'octocat';
const DAY_MS = 24 * 60 * 60 * 1000;
// A copy older than a day (the daily refresh failed) is fetched again on the next request.
const TTL_MS = DAY_MS + 60 * 60 * 1000;
let cache = null;

/** Parses the calendar HTML into days ({ date, count, level 0–4 }), oldest first. */
function parse(html) {
  const cells = new Map();
  for (const m of html.matchAll(/<td\b[^>]*\bdata-date="(\d{4}-\d{2}-\d{2})"[^>]*>/g)) {
    const tag = m[0];
    const id = (tag.match(/\bid="([^"]+)"/) || [])[1];
    const level = Number((tag.match(/\bdata-level="(\d)"/) || [])[1] || 0);
    if (id) cells.set(id, { date: m[1], count: 0, level });
  }
  for (const m of html.matchAll(/<tool-tip\b[^>]*\bfor="([^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)) {
    const cell = cells.get(m[1]);
    const n = m[2].match(/^(\d[\d,]*) contribution/);
    if (cell && n) cell.count = Number(n[1].replace(/,/g, ''));
  }
  return [...cells.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

async function contributions(user = USER, { force = false } = {}) {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.data;
  const res = await fetch(`https://github.com/users/${encodeURIComponent(user)}/contributions`, {
    headers: { 'User-Agent': 'portfolio-activity', Accept: 'text/html' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`github ${res.status}`);
  const days = parse(await res.text());
  if (!days.length) throw new Error('github: calendar not found');
  const data = {
    user,
    fetched: new Date().toISOString(),
    total: days.reduce((sum, d) => sum + d.count, 0),
    days,
  };
  cache = { at: Date.now(), data };
  return data;
}

/** Fetch now, then once every 24 h. A failed refresh keeps the last good calendar. */
function startDailyRefresh(log = console) {
  const run = () =>
    contributions(USER, { force: true }).then(
      (d) => log.info?.(`github-activity refreshed: ${d.total} contributions`),
      (e) => log.warn?.('github-activity refresh failed:', e.message),
    );
  void run();
  const timer = setInterval(run, DAY_MS);
  timer.unref?.();
  return timer;
}

module.exports = { contributions, parse, startDailyRefresh, USER };
