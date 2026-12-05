// GET /api/admin-stats?days=30 (admin only): the raw anonymous events for the range, in a compact
// shape. The dashboard aggregates them, so the numbers are computed in one
// place for both the live site and the local preview.
'use strict';
const { store } = require('../lib/store');
const { reply, requireAdmin, day } = require('../lib/http');

module.exports = async function (context, req) {
  if (!requireAdmin(context, req)) return;
  const days = Math.max(1, Math.min(Number(req.query && req.query.days) || 30, 180));
  const from = day(new Date(Date.now() - (days - 1) * 86400000));
  const to = day();
  try {
    const rows = await store().query(
      'events',
      `PartitionKey ge '${from}' and PartitionKey le '${to}'`,
    );
    reply(context, 200, {
      from,
      to,
      persistent: store().persistent,
      events: rows.map((r) => ({
        day: r.PartitionKey,
        session: r.session,
        type: r.type,
        path: r.path,
        label: r.label || '',
        value: Number(r.value) || 0,
        device: r.device || 'd',
        referrer: r.referrer || '',
      })),
    });
  } catch (error) {
    context.log.error('admin-stats', error.message);
    reply(context, 503, { error: 'storage unavailable' });
  }
};
