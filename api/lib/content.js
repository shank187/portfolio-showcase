// Editable site content (music, photos, projects, notebook chapters, episodes, laptop apps):
// validation from content-schema.json and storage as one JSON document split across table
// properties (a table property holds at most 64 KB, an entity 1 MB).
'use strict';
const schema = require('./content-schema.json');
const { text, paragraph } = require('./http');

const CHUNK = 30000; // characters per property (UTF-16: 60 KB)
const MAX_CHUNKS = 15;
const MAX_JSON = CHUNK * MAX_CHUNKS;

/** Site paths ("/music/x.mp3"), https links, or this site's upload store; never javascript: / data:. */
function safeUrl(value, max = 500) {
  const link = text(value, max);
  if (!link) return '';
  return /^(\/(?![/\\])[^\s]*|https:\/\/[^\s]+|mailto:[^\s<>"@]+@[^\s<>"]+|tel:\+?[0-9 ()-]{3,24})$/.test(
    link,
  )
    ? link
    : '';
}

/** A built-in media file name (assets/media) is also accepted for photos. */
function safeMedia(value) {
  const link = safeUrl(value);
  if (link) return link;
  const name = text(value, 80);
  return /^[\w.-]+\.(jpe?g|png|webp|avif)$/i.test(name) ? name : '';
}

function slug(value) {
  return text(value, 60)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function field(def, value) {
  switch (def.type) {
    case 'id':
      return slug(value);
    case 'text':
      return text(value, def.max || 120);
    case 'paragraph':
      return paragraph(value, def.max || 1000);
    case 'url':
    case 'audio':
    case 'document':
      return safeUrl(value);
    case 'image':
      return safeMedia(value);
    case 'number': {
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) return def.default ?? 0;
      return Math.min(def.max ?? Infinity, Math.max(def.min ?? -Infinity, n));
    }
    case 'boolean':
      return value === true;
    case 'ref':
      return slug(value);
    case 'lines':
      return (Array.isArray(value) ? value : [])
        .slice(0, def.max || 50)
        .map((line) => text(line, def.lineMax || 400))
        .filter(Boolean);
    case 'links':
      return (Array.isArray(value) ? value : [])
        .slice(0, def.max || 6)
        .map((l) => ({ label: text(l && l.label, 40), href: safeUrl(l && l.href) }))
        .filter((l) => l.label && l.href);
    default:
      return undefined;
  }
}

/**
 * Keep only known collections and fields, with checked types and lengths. Items without a
 * required field are dropped; ids are made unique; refs to missing categories are cleared.
 */
function sanitize(input) {
  const out = { version: schema.version, updated: new Date().toISOString() };
  if (!input || typeof input !== 'object') return out;
  for (const [name, def] of Object.entries(schema.collections)) {
    if (!Array.isArray(input[name])) continue;
    const seen = new Set();
    const items = [];
    for (const raw of input[name].slice(0, def.max || 100)) {
      if (!raw || typeof raw !== 'object') continue;
      const item = {};
      let ok = true;
      for (const [key, f] of Object.entries(def.fields)) {
        const value = field(f, raw[key]);
        if (f.required && (value === '' || value === undefined)) ok = false;
        if (value !== '' && value !== undefined && value !== false) item[key] = value;
      }
      if (!ok) continue;
      let id =
        item.id || slug(item[def.title || 'name'] || '') || `${def.item}-${items.length + 1}`;
      while (seen.has(id)) id = `${id}-2`;
      seen.add(id);
      item.id = id;
      items.push(item);
    }
    out[name] = items;
  }
  // Clear refs that point at categories that no longer exist.
  for (const [name, def] of Object.entries(schema.collections)) {
    if (!out[name]) continue;
    for (const [key, f] of Object.entries(def.fields)) {
      if (f.type !== 'ref' || !out[f.to]) continue;
      const ids = new Set(out[f.to].map((c) => c.id));
      for (const item of out[name]) if (item[key] && !ids.has(item[key])) delete item[key];
    }
  }
  return out;
}

/** Split the JSON over properties json0..jsonN of one entity. */
function toEntity(content) {
  const json = JSON.stringify(content);
  if (json.length > MAX_JSON) throw new Error('content too large');
  const entity = { PartitionKey: 'site', RowKey: 'content', parts: 0, updated: content.updated };
  for (let i = 0; i * CHUNK < json.length; i++) {
    entity[`json${i}`] = json.slice(i * CHUNK, (i + 1) * CHUNK);
    entity.parts = i + 1;
  }
  return entity;
}

function fromEntity(row) {
  if (!row || !row.parts) return null;
  let json = '';
  for (let i = 0; i < row.parts; i++) json += row[`json${i}`] || '';
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * What visitors may see: hidden items and draft chapters are removed on the server, not only in the
 * browser. Room objects keep a hidden entry (id + hidden) so the room still knows to leave the
 * built-in object out; their text is dropped.
 */
function publicView(content) {
  if (!content || typeof content !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(content)) {
    if (!Array.isArray(value)) {
      out[key] = value;
      continue;
    }
    out[key] =
      key === 'roomObjects'
        ? value.map((item) =>
            item.hidden ? { id: item.id, label: item.label, hidden: true } : item,
          )
        : value.filter((item) => !item.hidden && !item.draft);
  }
  return out;
}

const MEDIA_URL = /\/api\/media\/([a-z0-9]+-[a-f0-9]{18}\.[a-z0-9]+)/g;
/** Upload names referenced by the public view: the only uploads visitors may load. */
function publishedMedia(content) {
  const names = new Set();
  for (const m of JSON.stringify(publicView(content)).matchAll(MEDIA_URL)) names.add(m[1]);
  return names;
}

/** Shared within this process: /api/content clears it on save, /api/media fills it (30 s). */
const publishedCache = { at: 0, names: new Set() };

module.exports = {
  schema,
  slug,
  publishedCache,
  sanitize,
  toEntity,
  fromEntity,
  safeUrl,
  publicView,
  publishedMedia,
  MAX_JSON,
};
