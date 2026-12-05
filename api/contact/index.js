// POST /api/contact: the contact form. Messages land in
// the admin inbox. Spam guards: a hidden honeypot field, a minimum fill time, strict lengths.
'use strict';
const { store } = require('../lib/store');
const { reply, body, text, paragraph, day, rowKey } = require('../lib/http');
const { limiter } = require('../lib/limit');

// 5 messages per client per 10 minutes, 300 per day in all (storage protection).
const allow = limiter({ perClient: 5, windowMs: 10 * 60 * 1000, perDay: 300 });

const REASONS = new Set(['newsletter', 'job', 'collab', 'hello']);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;

module.exports = async function (context, req) {
  const data = body(req);
  if (!data) {
    reply(context, 400, { error: 'bad request' });
    return;
  }
  // Bots fill every field and post instantly: accept quietly, store nothing.
  if (text(data.website, 200) || (Number(data.elapsed) > 0 && Number(data.elapsed) < 2500)) {
    reply(context, 200, { ok: true });
    return;
  }
  const email = text(data.email, 254);
  const reason = REASONS.has(data.reason) ? data.reason : 'hello';
  const message = paragraph(data.message, 4000);
  if (!EMAIL.test(email) || (reason !== 'newsletter' && message.length < 2)) {
    reply(context, 422, { error: 'Please check your email and message.' });
    return;
  }
  if (!allow(req)) {
    reply(context, 429, { error: 'Too many messages. Please try again later or email me.' });
    return;
  }
  const db = store();
  // Never accept a message that would only live in memory: the form then opens the mail app.
  if (!db.persistent && !process.env.ALLOW_MEMORY_STORE) {
    reply(context, 503, { error: 'Messages are not set up yet. Please email me.' });
    return;
  }
  try {
    await db.insert('messages', {
      PartitionKey: 'inbox',
      RowKey: rowKey(),
      email,
      reason,
      message,
      day: day(),
      read: false,
    });
  } catch (error) {
    context.log.error('contact: store failed', error.message);
    reply(context, 503, { error: 'Could not send right now. Please email me instead.' });
    return;
  }
  reply(context, 200, { ok: true });
};
