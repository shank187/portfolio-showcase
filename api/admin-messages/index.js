// /api/admin-messages (admin only)
//   GET                      → the inbox, newest first
//   PATCH  { id, read }      → mark read / unread
//   DELETE ?id=<RowKey>      → delete one message
'use strict';
const { store } = require('../lib/store');
const { reply, requireAdmin, body, text } = require('../lib/http');

const ID = /^[0-9]{13}-[a-z0-9]{1,12}$/;

module.exports = async function (context, req) {
  if (!requireAdmin(context, req)) return;
  const db = store();
  try {
    if (req.method === 'GET') {
      const rows = await db.query('messages', "PartitionKey eq 'inbox'");
      rows.sort((a, b) => (a.RowKey < b.RowKey ? -1 : 1));
      reply(context, 200, {
        messages: rows.map((m) => ({
          id: m.RowKey,
          day: m.day,
          email: m.email,
          reason: m.reason,
          message: m.message,
          read: m.read === true || m.read === 'true',
        })),
      });
      return;
    }
    if (req.method === 'PATCH') {
      const data = body(req);
      const id = text(data && data.id, 40);
      if (!ID.test(id)) return reply(context, 400, { error: 'bad id' });
      const [current] = (await db.query('messages', "PartitionKey eq 'inbox'")).filter(
        (m) => m.RowKey === id,
      );
      if (!current) return reply(context, 404, { error: 'not found' });
      await db.upsert('messages', { ...current, read: Boolean(data.read) });
      reply(context, 200, { ok: true });
      return;
    }
    if (req.method === 'DELETE') {
      const id = text(req.query && req.query.id, 40);
      if (!ID.test(id)) return reply(context, 400, { error: 'bad id' });
      await db.remove('messages', 'inbox', id);
      reply(context, 200, { ok: true });
      return;
    }
    reply(context, 405, { error: 'method not allowed' });
  } catch (error) {
    context.log.error('admin-messages', error.message);
    reply(context, 503, { error: 'storage unavailable' });
  }
};
