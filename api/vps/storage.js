'use strict';

const { mkdirSync } = require('node:fs');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function sqliteStore(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'portfolio.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS entities (
      collection TEXT NOT NULL,
      partition_key TEXT NOT NULL,
      row_key TEXT NOT NULL,
      entity TEXT NOT NULL,
      PRIMARY KEY (collection, partition_key, row_key)
    ) STRICT;
  `);
  const insert = db.prepare('INSERT INTO entities VALUES (?, ?, ?, ?)');
  const upsert = db.prepare(`
    INSERT INTO entities VALUES (?, ?, ?, ?)
    ON CONFLICT(collection, partition_key, row_key) DO UPDATE SET entity = excluded.entity
  `);
  const remove = db.prepare(
    'DELETE FROM entities WHERE collection = ? AND partition_key = ? AND row_key = ?',
  );
  const query = db.prepare(`
    SELECT entity FROM entities
    WHERE collection = ?
      AND partition_key >= ?
      AND partition_key <= ?
    ORDER BY partition_key, row_key LIMIT ?
  `);
  const save = (statement, collection, entity) =>
    statement.run(collection, entity.PartitionKey, entity.RowKey, JSON.stringify(entity));

  return {
    persistent: true,
    async insert(collection, entity) {
      save(insert, collection, entity);
    },
    async upsert(collection, entity) {
      save(upsert, collection, entity);
    },
    async remove(collection, partition, row) {
      remove.run(collection, partition, row);
    },
    async query(collection, filter, limit = 50000) {
      const value = (operator) =>
        new RegExp(`PartitionKey ${operator} '((?:[^']|'')*)'`)
          .exec(filter)?.[1]
          ?.replace(/''/g, "'");
      const exact = value('eq');
      const first = exact ?? value('ge') ?? '';
      const last = exact ?? value('le') ?? '\u{10ffff}';
      return query.all(collection, first, last, limit).map(({ entity }) => JSON.parse(entity));
    },
  };
}

function fileMedia(directory, namePattern, types) {
  const files = join(directory, 'media');
  const mime = Object.fromEntries(
    Object.entries(types).map(([type, extension]) => [extension, type]),
  );
  return {
    async put(name, buffer) {
      if (!namePattern.test(name)) throw new Error('Invalid media name');
      await mkdir(files, { recursive: true, mode: 0o700 });
      const target = join(files, name);
      await writeFile(target + '.part', buffer, { mode: 0o600, flag: 'wx' });
      await rename(target + '.part', target);
    },
    async get(name) {
      if (!namePattern.test(name)) return null;
      try {
        return {
          type: mime[name.split('.').at(-1)],
          buffer: await readFile(join(files, name)),
        };
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
  };
}

module.exports = { sqliteStore, fileMedia };
