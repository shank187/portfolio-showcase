// Uploaded media (photos, covers, songs) in Azure Blob Storage, private container "media".
// Files are served back through /api/media/<name> on the site's own origin, so the CSP stays
// 'self' only. SharedKeyLite over the REST API, no npm dependencies; in-memory without credentials.
'use strict';
const { createHmac, randomBytes } = require('node:crypto');

const VERSION = '2021-08-06';
const CONTAINER = 'media';

/** What can be uploaded, by MIME type → file extension. */
const TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'application/pdf': 'pdf',
};
const MAX_BYTES = { image: 8 * 1024 * 1024, audio: 25 * 1024 * 1024, document: 10 * 1024 * 1024 };

function credentials() {
  const conn = process.env.STORAGE_CONNECTION || '';
  const pick = (key) => (conn.match(new RegExp(`(?:^|;)${key}=([^;]+)`)) || [])[1];
  const account = process.env.STORAGE_ACCOUNT || pick('AccountName');
  const key = process.env.STORAGE_KEY || pick('AccountKey');
  const suffix = pick('EndpointSuffix') || 'core.windows.net';
  return account && key ? { account, key, base: `https://${account}.blob.${suffix}` } : null;
}

function blobStore(creds) {
  let ready = false;
  async function call(method, path, { body, headers = {}, comp = '', query = '' } = {}) {
    const date = new Date().toUTCString();
    const ms = { 'x-ms-date': date, 'x-ms-version': VERSION };
    for (const [k, v] of Object.entries(headers)) if (k.startsWith('x-ms-')) ms[k] = v;
    const canonicalHeaders = Object.keys(ms)
      .sort()
      .map((k) => `${k}:${ms[k]}\n`)
      .join('');
    const type = headers['Content-Type'] || '';
    const resource = `/${creds.account}${path}${comp ? `?comp=${comp}` : ''}`;
    const sign = `${method}\n\n${type}\n\n${canonicalHeaders}${resource}`;
    const signature = createHmac('sha256', Buffer.from(creds.key, 'base64'))
      .update(sign, 'utf8')
      .digest('base64');
    return fetch(`${creds.base}${path}${query}`, {
      method,
      headers: { ...headers, ...ms, Authorization: `SharedKeyLite ${creds.account}:${signature}` },
      body,
    });
  }
  async function ensure() {
    if (ready) return;
    const res = await call('PUT', `/${CONTAINER}`, { query: '?restype=container' });
    if (!res.ok && res.status !== 409) throw new Error(`create container: ${res.status}`);
    ready = true;
  }
  return {
    async put(name, buffer, type) {
      await ensure();
      const res = await call('PUT', `/${CONTAINER}/${name}`, {
        body: buffer,
        headers: {
          'Content-Type': type,
          'x-ms-blob-type': 'BlockBlob',
          'x-ms-blob-content-type': type,
          'x-ms-blob-cache-control': 'public, max-age=31536000, immutable',
        },
      });
      if (!res.ok) throw new Error(`upload: ${res.status}`);
    },
    async get(name) {
      const res = await call('GET', `/${CONTAINER}/${name}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`download: ${res.status}`);
      return {
        type: res.headers.get('content-type') || 'application/octet-stream',
        buffer: Buffer.from(await res.arrayBuffer()),
      };
    },
  };
}

function memoryBlobs() {
  const files = new Map();
  return {
    async put(name, buffer, type) {
      files.set(name, { buffer, type });
    },
    async get(name) {
      return files.get(name) || null;
    },
  };
}

let instance;
function media() {
  if (!instance) {
    const creds = credentials();
    const directory = process.env.PORTFOLIO_DATA_DIR;
    if (creds) instance = blobStore(creds);
    else if (directory) instance = require('../vps/storage').fileMedia(directory, NAME, TYPES);
    else instance = memoryBlobs();
  }
  return instance;
}

/** Checks the bytes really are the claimed type (magic numbers), so nothing else can be served. */
function sniff(buffer, type) {
  const b = buffer;
  const starts = (...bytes) => bytes.every((v, i) => b[i] === v);
  switch (type) {
    case 'image/jpeg':
      return starts(0xff, 0xd8, 0xff);
    case 'image/png':
      return starts(0x89, 0x50, 0x4e, 0x47);
    case 'image/webp':
      return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
    case 'image/avif':
      return b.toString('ascii', 4, 8) === 'ftyp';
    case 'audio/mpeg':
      return b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    case 'audio/mp4':
      return b.toString('ascii', 4, 8) === 'ftyp';
    case 'audio/ogg':
      return b.toString('ascii', 0, 4) === 'OggS';
    case 'application/pdf':
      return b.toString('ascii', 0, 5) === '%PDF-';
    default:
      return false;
  }
}

/** A random, unguessable blob name with the right extension. */
function newName(type) {
  return `${Date.now().toString(36)}-${randomBytes(9).toString('hex')}.${TYPES[type]}`;
}

const NAME = /^[a-z0-9]+-[a-f0-9]{18}\.(jpg|png|webp|avif|mp3|m4a|ogg|pdf)$/;

module.exports = { media, sniff, newName, TYPES, MAX_BYTES, NAME };
