// Local demo: the real API and MCP server on SQLite, filled with placeholder content.
// Listens on 127.0.0.1 only: behind a real proxy the client address header must be set by the proxy.
'use strict';
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');

const directory = join(__dirname, '..', '.data');
const port = Number(process.env.PORT) || 8080;
const origin = `http://localhost:${port}`;
process.env.PORTFOLIO_DATA_DIR = directory;
delete process.env.STORAGE_CONNECTION;
delete process.env.STORAGE_ACCOUNT;

const { store } = require('../api/lib/store');
const { sanitize, toEntity } = require('../api/lib/content');
const { tokenStore } = require('../api/vps/mcp-token');
const { createApp } = require('../api/vps/server');

async function main() {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = store();
  if (!(await db.query('content', "PartitionKey eq 'site'")).length) {
    await db.upsert('content', toEntity(sanitize(require('./content.json'))));
  }
  // A fresh demo token on every start; the one from the last run stops working.
  const tokens = tokenStore(directory);
  for (const t of tokens.list()) if (t.label === 'demo') tokens.revoke(t.id);
  const { token } = tokens.create('demo', 'read,write');

  createApp({ directory, origin, username: 'owner' }).listen(port, '127.0.0.1', () => {
    console.log(`API       ${origin}/api/content`);
    console.log(`MCP       ${origin}/mcp`);
    console.log(`Token     ${token}`);
    console.log('\nConnect Claude Code:');
    console.log(
      `claude mcp add --transport http portfolio-demo ${origin}/mcp --header "Authorization: Bearer ${token}"`,
    );
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
