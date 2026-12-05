'use strict';

const { randomBytes, scrypt } = require('node:crypto');
const { mkdir, rename, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { promisify } = require('node:util');

const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const derive = promisify(scrypt);
const passwordHash = (password, salt) => derive(password, salt, 32, options);

async function setPassword(directory, password) {
  if (!directory) throw new Error('Missing PORTFOLIO_DATA_DIR');
  if (password.length < 16 || Buffer.byteLength(password) > 256) {
    throw new Error('Use a password of at least 16 characters and at most 256 bytes.');
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const salt = randomBytes(16);
  const hash = await passwordHash(password, salt);
  const path = join(directory, 'admin-credential.json');
  const temp = path + '.' + randomBytes(6).toString('hex');
  await writeFile(
    temp,
    JSON.stringify({ salt: salt.toString('hex'), hash: hash.toString('hex') }),
    {
      mode: 0o600,
      flag: 'wx',
    },
  );
  await rename(temp, path);
}

if (require.main === module) {
  const password = require('node:fs').readFileSync(0, 'utf8');
  setPassword(process.env.PORTFOLIO_DATA_DIR, password).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { passwordHash, setPassword };
