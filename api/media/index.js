// /api/media/<name>: serves an uploaded photo, cover, song or PDF from the private container.
// Visitors get only files that published content links to (hidden items and drafts don't count); the
// signed-in admin gets every upload, never cached. Names are random and immutable, so public responses
// cache for a year (a file that gets unpublished can stay in a browser cache that long). Range requests let the audio
// player seek without downloading the whole song again.
'use strict';
const { media, NAME } = require('../lib/media');
const { store } = require('../lib/store');
const { principal } = require('../lib/http');
const { fromEntity, publishedMedia, publishedCache } = require('../lib/content');

/** Names linked from published content, re-read at most every 30 s. */
async function isPublished(name) {
  const published = publishedCache;
  if (Date.now() - published.at > 30000) {
    const [row] = await store().query('content', "PartitionKey eq 'site'");
    published.at = Date.now();
    published.names = publishedMedia(fromEntity(row) || {});
  }
  return published.names.has(name);
}
const isAdmin = (req) => {
  const user = principal(req);
  return !!user && Array.isArray(user.userRoles) && user.userRoles.includes('admin');
};

module.exports = async function (context, req) {
  const name = String((context.bindingData && context.bindingData.name) || '');
  if (!NAME.test(name)) {
    context.res = { status: 404, body: '' };
    return;
  }
  try {
    const admin = isAdmin(req);
    if (!admin && !(await isPublished(name))) {
      context.res = { status: 404, body: '' };
      return;
    }
    const file = await media().get(name);
    if (!file) {
      context.res = { status: 404, body: '' };
      return;
    }
    const headers = {
      'Content-Type': file.type,
      'Cache-Control': admin ? 'private, no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': 'inline',
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec((req.headers && req.headers.range) || '');
    if (range && (range[1] || range[2])) {
      const size = file.buffer.length;
      let start = range[1] ? Number(range[1]) : size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : size - 1;
      start = Math.max(0, start);
      end = Math.min(size - 1, end);
      if (start > end) {
        context.res = { status: 416, headers: { 'Content-Range': `bytes */${size}` }, body: '' };
        return;
      }
      context.res = {
        status: 206,
        isRaw: true,
        headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}` },
        body: file.buffer.subarray(start, end + 1),
      };
      return;
    }
    context.res = { status: 200, isRaw: true, headers, body: file.buffer };
  } catch (error) {
    context.log.error('media', error.message);
    context.res = { status: 503, body: '' };
  }
};
