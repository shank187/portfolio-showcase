// Storage for the back office: Azure Table Storage over its REST API (SharedKeyLite), no npm
// dependencies. Configure ONE of these app settings in the Static Web App (never in the repo):
//   STORAGE_CONNECTION = DefaultEndpointsProtocol=https;AccountName=...;AccountKey=...;...
//   or STORAGE_ACCOUNT + STORAGE_KEY
// A VPS deployment uses a persistent local database. Local tests use an in-memory store.
'use strict';
const { createHmac } = require('node:crypto');

const VERSION = '2019-02-02';

function credentials() {
  const conn = process.env.STORAGE_CONNECTION || '';
  const pick = (key) => (conn.match(new RegExp(`(?:^|;)${key}=([^;]+)`)) || [])[1];
  const account = process.env.STORAGE_ACCOUNT || pick('AccountName');
  const key = process.env.STORAGE_KEY || pick('AccountKey');
  const suffix = pick('EndpointSuffix') || 'core.windows.net';
  return account && key ? { account, key, base: `https://${account}.table.${suffix}` } : null;
}

const escapeKey = (value) => String(value).replace(/'/g, "''");

function tableStore(creds) {
  const created = new Set();
  async function call(method, path, { body, query = '', headers = {} } = {}) {
    const date = new Date().toUTCString();
    // SharedKeyLite for the Table service: date + "\n" + canonical resource (path, no query).
    const resource = `/${creds.account}${path.split('?')[0]}`;
    const signature = createHmac('sha256', Buffer.from(creds.key, 'base64'))
      .update(`${date}\n${resource}`, 'utf8')
      .digest('base64');
    const res = await fetch(`${creds.base}${path}${query}`, {
      method,
      headers: {
        'x-ms-date': date,
        'x-ms-version': VERSION,
        Authorization: `SharedKeyLite ${creds.account}:${signature}`,
        Accept: 'application/json;odata=nometadata',
        DataServiceVersion: '3.0;NetFx',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return res;
  }
  async function ensure(table) {
    if (created.has(table)) return;
    const res = await call('POST', '/Tables', { body: { TableName: table } });
    if (!res.ok && res.status !== 409) throw new Error(`create table ${table}: ${res.status}`);
    created.add(table);
  }
  const entityPath = (table, pk, rk) =>
    `/${table}(PartitionKey='${encodeURIComponent(escapeKey(pk))}',RowKey='${encodeURIComponent(escapeKey(rk))}')`;
  return {
    async insert(table, entity) {
      await ensure(table);
      const res = await call('POST', `/${table}`, {
        body: entity,
        headers: { Prefer: 'return-no-content' },
      });
      if (!res.ok) throw new Error(`insert ${table}: ${res.status}`);
    },
    async upsert(table, entity) {
      await ensure(table);
      const res = await call('PUT', entityPath(table, entity.PartitionKey, entity.RowKey), {
        body: entity,
      });
      if (!res.ok) throw new Error(`upsert ${table}: ${res.status}`);
    },
    async remove(table, pk, rk) {
      await ensure(table);
      const res = await call('DELETE', entityPath(table, pk, rk), { headers: { 'If-Match': '*' } });
      if (!res.ok && res.status !== 404) throw new Error(`delete ${table}: ${res.status}`);
    },
    /** All entities matching an OData filter (follows continuation tokens, capped). */
    async query(table, filter, limit = 50000) {
      await ensure(table);
      const out = [];
      let next = '';
      do {
        const query = `?$filter=${encodeURIComponent(filter)}${next}`;
        const res = await call('GET', `/${table}()`, { query });
        if (!res.ok) throw new Error(`query ${table}: ${res.status}`);
        const data = await res.json();
        out.push(...(data.value || []));
        const pk = res.headers.get('x-ms-continuation-nextpartitionkey');
        const rk = res.headers.get('x-ms-continuation-nextrowkey');
        next = pk ? `&NextPartitionKey=${pk}${rk ? `&NextRowKey=${rk}` : ''}` : '';
      } while (next && out.length < limit);
      return out;
    },
  };
}

/** In-memory store for local tests; the same interface, filters limited to what the API uses. */
function memoryStore() {
  const tables = new Map();
  const get = (t) => tables.get(t) || tables.set(t, new Map()).get(t);
  const key = (e) => `${e.PartitionKey}\u0000${e.RowKey}`;
  return {
    async insert(t, e) {
      if (get(t).has(key(e))) throw new Error('conflict');
      get(t).set(key(e), { ...e });
    },
    async upsert(t, e) {
      get(t).set(key(e), { ...e });
    },
    async remove(t, pk, rk) {
      get(t).delete(`${pk}\u0000${rk}`);
    },
    async query(t, filter) {
      // Supports: PartitionKey ge 'a' and PartitionKey le 'b' / PartitionKey eq 'a'.
      const ge = (filter.match(/PartitionKey ge '([^']*)'/) || [])[1];
      const le = (filter.match(/PartitionKey le '([^']*)'/) || [])[1];
      const eq = (filter.match(/PartitionKey eq '([^']*)'/) || [])[1];
      return [...get(t).values()].filter(
        (e) =>
          (eq === undefined || e.PartitionKey === eq) &&
          (ge === undefined || e.PartitionKey >= ge) &&
          (le === undefined || e.PartitionKey <= le),
      );
    },
  };
}

let instance;
function store() {
  if (!instance) {
    const creds = credentials();
    const directory = process.env.PORTFOLIO_DATA_DIR;
    if (creds) {
      instance = tableStore(creds);
      instance.persistent = true;
    } else if (directory) {
      instance = require('../vps/storage').sqliteStore(directory);
    } else {
      instance = memoryStore();
      instance.persistent = false;
    }
  }
  return instance;
}

module.exports = { store, escapeKey };
