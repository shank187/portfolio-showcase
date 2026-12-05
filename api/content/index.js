// /api/content
//   GET (public)          → the published site content: hidden items and draft chapters removed (the site
//                           falls back to its built-in data for collections never saved)
//   GET ?view=admin       → the whole document, admin only (the editor)
//   PUT (admin only) {…}  → replace it; every collection and field is checked against
//                           content-schema.json, unknown keys are dropped
//   PUT with ?expect=<updated> refuses (409) when someone saved a newer version meanwhile.
'use strict';
const { store } = require('../lib/store');
const { reply, requireAdmin } = require('../lib/http');
const {
  sanitize,
  toEntity,
  fromEntity,
  publicView,
  publishedCache,
  MAX_JSON,
} = require('../lib/content');

async function read() {
  const [row] = await store().query('content', "PartitionKey eq 'site'");
  return fromEntity(row) || null;
}

function parse(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : req.body;
  if (typeof raw !== 'string' || raw.length > MAX_JSON * 2) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

module.exports = async function (context, req) {
  try {
    if (req.method === 'GET') {
      // ?view=admin: the whole document (hidden items, draft chapters) for the editor, admin only.
      const admin = req.query && req.query.view === 'admin';
      if (admin && !requireAdmin(context, req)) return;
      const content = (await read()) || {};
      context.res = {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          // Public: short cache, edits show within a minute and the CDN absorbs traffic spikes.
          'Cache-Control': admin
            ? 'private, no-store'
            : 'public, max-age=60, stale-while-revalidate=300',
          'X-Content-Type-Options': 'nosniff',
        },
        body: JSON.stringify(admin ? content : publicView(content)),
      };
      return;
    }
    if (req.method === 'PUT') {
      if (!requireAdmin(context, req)) return;
      const input = parse(req);
      if (!input) return reply(context, 400, { error: 'invalid JSON' });
      const expect = req.query && req.query.expect;
      if (expect) {
        const current = await read();
        if (current && current.updated && current.updated !== expect) {
          return reply(context, 409, { error: 'changed elsewhere', updated: current.updated });
        }
      }
      const content = sanitize(input);
      try {
        await store().upsert('content', toEntity(content));
      } catch (error) {
        if (/too large/.test(error.message))
          return reply(context, 413, { error: 'content too large' });
        throw error;
      }
      publishedCache.at = 0; // the next media request re-reads what is published
      reply(context, 200, content);
      return;
    }
    reply(context, 405, { error: 'method not allowed' });
  } catch (error) {
    context.log.error('content', error.message);
    if (req.method === 'GET') reply(context, 200, {});
    else reply(context, 503, { error: 'storage unavailable' });
  }
};
