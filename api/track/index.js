// POST /api/track: a batch of anonymous page events from the browser.
// Privacy by design: no cookies, no IP address, no user agent string; a random per-tab session id,
// the page path, what was clicked (its label) and how long the page was in view. Visitors with
// Do Not Track / Global Privacy Control never send anything (checked in the browser).
'use strict';
const { store } = require('../lib/store');
const { reply, body, text, day, rowKey } = require('../lib/http');
const { limiter } = require('../lib/limit');

const TYPES = new Set(['view', 'click', 'time', 'room']);
const DEVICES = new Set(['m', 't', 'd']);
const MAX_EVENTS = 40;
// 60 batches per client per 10 minutes; 30 000 events per day in all (storage protection).
const allow = limiter({ perClient: 60, windowMs: 10 * 60 * 1000, perDay: 30000 });

function clean(event, session, device, referrer) {
  if (!event || typeof event !== 'object' || !TYPES.has(event.t)) return null;
  const path = text(event.p, 120);
  if (!path.startsWith('/') || path.startsWith('/admin')) return null;
  const value = Number(event.v);
  return {
    session,
    type: event.t,
    path,
    label: text(event.l, 80),
    value: Number.isFinite(value) ? Math.max(0, Math.min(Math.round(value), 3 * 3600 * 1000)) : 0,
    device,
    referrer: event.t === 'view' ? referrer : '',
  };
}

module.exports = async function (context, req) {
  const data = body(req);
  if (!data || !Array.isArray(data.e) || data.e.length === 0 || data.e.length > MAX_EVENTS) {
    reply(context, 400, { error: 'bad batch' });
    return;
  }
  const session = text(data.s, 24);
  if (!/^[a-z0-9]{8,24}$/.test(session)) {
    reply(context, 400, { error: 'bad session' });
    return;
  }
  const device = DEVICES.has(data.d) ? data.d : 'd';
  // Only the referring site's host name, never the full URL.
  const referrer = text(data.r, 80)
    .replace(/[^a-z0-9.-]/gi, '')
    .toLowerCase();
  const events = data.e.map((e) => clean(e, session, device, referrer)).filter(Boolean);
  if (!events.length) {
    reply(context, 204);
    return;
  }
  if (!allow(req, events.length)) {
    reply(context, 429, { error: 'slow down' });
    return;
  }
  const db = store();
  const partition = day();
  try {
    for (const e of events)
      await db.insert('events', { PartitionKey: partition, RowKey: rowKey(), ...e });
  } catch (error) {
    context.log.error('track: store failed', error.message);
    reply(context, 503, { error: 'unavailable' });
    return;
  }
  reply(context, 204);
};
