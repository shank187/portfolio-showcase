// Access tokens for the MCP endpoint (/mcp): one per client (claude.ai, Claude Code, an agent), each
// with its own scopes, revocable on its own. Only a SHA-256 hash is stored, in the data volume; the
// token itself is printed once, when it is created. Usage:
//   node api/vps/mcp-token.js create <label> <read[,write][,messages]>
//   node api/vps/mcp-token.js list
//   node api/vps/mcp-token.js revoke <id>
'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { readFileSync, renameSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const SCOPES = ['read', 'write', 'messages'];
const TOKEN = /^mcp_([a-f0-9]{8})_([A-Za-z0-9_-]{43})$/;
const digest = (value) => createHash('sha256').update(value).digest();

function tokenStore(directory) {
  const file = join(directory, 'mcp-tokens.json');
  const load = () => {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(data.tokens) ? data.tokens : [];
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not read the MCP tokens');
      return [];
    }
  };
  const save = (tokens) => {
    const temp = `${file}.${randomBytes(6).toString('hex')}`;
    writeFileSync(temp, JSON.stringify({ tokens }, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  };

  return {
    /** The token's label and scopes, or null. Compared in constant time against the stored hash. */
    verify(authorization) {
      const match = /^Bearer (\S+)$/.exec(String(authorization || ''));
      const parts = match && TOKEN.exec(match[1]);
      if (!parts) return null;
      const entry = load().find((t) => t.id === parts[1]);
      if (!entry || !/^[a-f0-9]{64}$/.test(entry.hash)) return null;
      if (!timingSafeEqual(digest(match[1]), Buffer.from(entry.hash, 'hex'))) return null;
      return {
        id: entry.id,
        label: entry.label,
        scopes: entry.scopes.filter((s) => SCOPES.includes(s)),
      };
    },
    create(label, scopes) {
      const name = String(label || '').trim();
      if (!/^[\w .-]{1,40}$/.test(name))
        throw new Error('Use a label of 1-40 letters, digits, spaces, . _ -');
      const wanted = [
        ...new Set(
          String(scopes || '')
            .split(',')
            .map((s) => s.trim()),
        ),
      ];
      if (!wanted.includes('read') || wanted.some((s) => !SCOPES.includes(s))) {
        throw new Error(`Scopes: read, optionally with write and messages (e.g. read,write)`);
      }
      const tokens = load();
      if (tokens.length >= 20) throw new Error('20 tokens already exist: revoke one first');
      let id;
      do id = randomBytes(4).toString('hex');
      while (tokens.some((t) => t.id === id));
      const token = `mcp_${id}_${randomBytes(32).toString('base64url')}`;
      tokens.push({
        id,
        label: name,
        scopes: wanted,
        hash: digest(token).toString('hex'),
        created: new Date().toISOString(),
      });
      save(tokens);
      return { id, token };
    },
    list() {
      return load().map(({ id, label, scopes, created }) => ({ id, label, scopes, created }));
    },
    revoke(id) {
      const tokens = load();
      const rest = tokens.filter((t) => t.id !== id);
      if (rest.length === tokens.length) return false;
      save(rest);
      return true;
    },
  };
}

if (require.main === module) {
  const directory = process.env.PORTFOLIO_DATA_DIR;
  const [command, ...args] = process.argv.slice(2);
  try {
    if (!directory) throw new Error('Missing PORTFOLIO_DATA_DIR');
    const tokens = tokenStore(directory);
    if (command === 'create') {
      const { id, token } = tokens.create(args[0], args[1]);
      console.log(`Token ${id} created. It is shown only now; store it in the client:\n${token}`);
    } else if (command === 'list') {
      for (const t of tokens.list())
        console.log(`${t.id}  ${t.label}  [${t.scopes}]  ${t.created}`);
    } else if (command === 'revoke') {
      console.log(tokens.revoke(args[0]) ? `Token ${args[0]} revoked.` : 'No token with that id.');
    } else {
      throw new Error('Usage: mcp-token.js create <label> <scopes> | list | revoke <id>');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { tokenStore, SCOPES };
