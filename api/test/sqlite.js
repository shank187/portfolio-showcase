// The SQLite adapter the VPS runs on: keys, ranges, ordering and persistence.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

async function checks(directory) {
  const { sqliteStore } = require('../vps/storage');
  const { escapeKey } = require('../lib/store');
  const db = sqliteStore(directory);
  const row = (PartitionKey, RowKey, value) => ({ PartitionKey, RowKey, value });
  const values = async (filter, limit, from = db) =>
    (await from.query('t', filter, limit)).map((e) => e.value);

  await db.insert('t', row('2026-01-02', 'b', 3));
  await db.insert('t', row('2026-01-01', 'b', 2));
  await db.insert('t', row('2026-01-01', 'a', 1));
  await db.insert('t', row("o'neil", 'a', 9));
  await assert.rejects(db.insert('t', row('2026-01-01', 'a', 0)), /UNIQUE/);

  // A day range comes back ordered by partition, then row; the limit keeps the first rows.
  const range = "PartitionKey ge '2026-01-01' and PartitionKey le '2026-01-02'";
  assert.deepEqual(await values(range), [1, 2, 3]);
  assert.deepEqual(await values(range, 2), [1, 2]);
  assert.deepEqual(await values(`PartitionKey eq '${escapeKey("o'neil")}'`), [9]);

  await db.upsert('t', row('2026-01-01', 'a', 10));
  await db.remove('t', '2026-01-01', 'b');
  // A second connection sees what the first one wrote.
  assert.deepEqual(await values(range, 100, sqliteStore(directory)), [10, 3]);
  console.log('sqlite store test: all checks passed');
}

if (process.argv[2]) {
  checks(process.argv[2]);
} else {
  // In a child process, so the database is closed before the folder is removed (Windows).
  const directory = mkdtempSync(join(tmpdir(), 'portfolio-sqlite-'));
  try {
    execFileSync(process.execPath, [__filename, directory], { stdio: 'inherit' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
