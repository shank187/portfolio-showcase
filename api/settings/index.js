// /api/settings
//   GET (public)          → the live site settings (availability, status line, announcement…)
//   PUT (admin only) {…}  → save them; unknown keys are dropped, values are type- and length-checked
'use strict';
const { store } = require('../lib/store');
const { reply, requireAdmin, body } = require('../lib/http');
const { DEFAULTS, sanitize } = require('../lib/settings');

async function read() {
  const [row] = await store().query('settings', "PartitionKey eq 'site'");
  if (!row || typeof row.json !== 'string') return { ...DEFAULTS };
  try {
    return sanitize(JSON.parse(row.json));
  } catch {
    return { ...DEFAULTS };
  }
}

module.exports = async function (context, req) {
  try {
    if (req.method === 'GET') {
      const settings = await read();
      context.res = {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=60',
          'X-Content-Type-Options': 'nosniff',
        },
        body: JSON.stringify(settings),
      };
      return;
    }
    if (req.method === 'PUT') {
      if (!requireAdmin(context, req)) return;
      const settings = sanitize(body(req));
      await store().upsert('settings', {
        PartitionKey: 'site',
        RowKey: 'current',
        json: JSON.stringify(settings),
        updated: new Date().toISOString(),
      });
      reply(context, 200, settings);
      return;
    }
    reply(context, 405, { error: 'method not allowed' });
  } catch (error) {
    context.log.error('settings', error.message);
    if (req.method === 'GET') reply(context, 200, { ...DEFAULTS });
    else reply(context, 503, { error: 'storage unavailable' });
  }
};
