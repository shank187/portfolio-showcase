'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { passwordHash } = require('./password');

const COOKIE = '__Host-portfolio_admin';
const SESSION_SECONDS = 8 * 60 * 60;
const WINDOW = 5 * 60 * 1000;
const cookie = (value, age) =>
  `${COOKIE}=${value}; Max-Age=${age}; Path=/; Secure; HttpOnly; SameSite=Lax`;
const digest = (value) => createHash('sha256').update(value).digest('hex');

function createAuth({ directory, username }) {
  const credentialFile = join(directory, 'admin-credential.json');
  const sessions = new Map();
  const attempts = new Map();
  let pending = 0;

  const credential = () => {
    try {
      const { salt, hash } = JSON.parse(readFileSync(credentialFile, 'utf8'));
      if (/^[0-9a-f]{32}$/.test(salt) && /^[0-9a-f]{64}$/.test(hash)) return { salt, hash };
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not read the admin credential');
    }
    return null;
  };
  const token = (req) =>
    req.headers.cookie?.match(/(?:^|;\s*)__Host-portfolio_admin=([a-f0-9]{64})(?:;|$)/)?.[1];
  const session = (req) => {
    const id = token(req);
    if (!id) return null;
    const key = digest(id);
    const entry = sessions.get(key);
    if (!entry) return null;
    if (entry.expiry > Date.now() && entry.credential === credential()?.hash) return entry.user;
    sessions.delete(key);
    return null;
  };
  const logout = (req) => {
    const id = token(req);
    if (id) sessions.delete(digest(id));
    return cookie('', 0);
  };
  const login = async (name, password, client) => {
    const now = Date.now();
    for (const [key, attempt] of attempts) if (attempt.until <= now) attempts.delete(key);
    const attempt = attempts.get(client) ?? { count: 0, until: now + WINDOW };
    if (attempt.count >= 8 || attempts.size >= 1500 || pending >= 2) return { status: 429 };
    attempt.count++;
    attempts.set(client, attempt);
    const record = credential();
    if (!record) return { status: 503 };
    if (typeof password !== 'string' || Buffer.byteLength(password) > 256) return { status: 401 };

    pending++;
    try {
      const actual = await passwordHash(password, Buffer.from(record.salt, 'hex'));
      if (!timingSafeEqual(actual, Buffer.from(record.hash, 'hex')) || name !== username) {
        return { status: 401 };
      }
    } finally {
      pending--;
    }
    attempts.delete(client);
    for (const [key, entry] of sessions) if (entry.expiry <= now) sessions.delete(key);
    if (sessions.size >= 128) sessions.delete(sessions.keys().next().value);
    const id = randomBytes(32).toString('hex');
    const user = { userDetails: username, identityProvider: 'password', userRoles: ['admin'] };
    sessions.set(digest(id), {
      user,
      credential: record.hash,
      expiry: Date.now() + SESSION_SECONDS * 1000,
    });
    return { status: 303, cookie: cookie(id, SESSION_SECONDS) };
  };

  return { session, login, logout };
}

module.exports = { createAuth };
