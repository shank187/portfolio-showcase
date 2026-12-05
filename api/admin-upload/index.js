// /api/admin-upload (admin only: the /api/admin-* route rule, and requireAdmin again here)
//   POST raw file bytes with Content-Type image/jpeg|png|webp|avif or audio/mpeg|mp4|ogg
//   → { url: "/api/media/<random name>" }
// The bytes must match the declared type (magic number), and each kind has a size limit.
'use strict';
const { reply, requireAdmin } = require('../lib/http');
const { media, sniff, newName, TYPES, MAX_BYTES } = require('../lib/media');

module.exports = async function (context, req) {
  try {
    if (req.method !== 'POST') return reply(context, 405, { error: 'method not allowed' });
    if (!requireAdmin(context, req)) return;
    const type = String((req.headers && req.headers['content-type']) || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!TYPES[type]) return reply(context, 415, { error: 'unsupported file type' });
    const buffer = Buffer.isBuffer(req.body)
      ? req.body
      : typeof req.body === 'string'
        ? Buffer.from(req.body, 'binary')
        : null;
    if (!buffer || buffer.length === 0) return reply(context, 400, { error: 'empty file' });
    const kind = type.startsWith('image/')
      ? 'image'
      : type === 'application/pdf'
        ? 'document'
        : 'audio';
    if (buffer.length > MAX_BYTES[kind]) return reply(context, 413, { error: 'file too large' });
    if (!sniff(buffer, type)) return reply(context, 415, { error: 'file does not match its type' });
    const name = newName(type);
    await media().put(name, buffer, type);
    reply(context, 201, { url: `/api/media/${name}`, bytes: buffer.length, type });
  } catch (error) {
    context.log.error('upload', error.message);
    reply(context, 503, { error: 'storage unavailable' });
  }
};
