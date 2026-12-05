'use strict';

const { createServer } = require('node:http');
const { createAuth } = require('./auth');
const { createMcp } = require('./mcp');
const { MAX_JSON } = require('../lib/content');
const { MAX_BYTES } = require('../lib/media');

const handlers = new Map([
  ['/api/admin-messages', require('../admin-messages')],
  ['/api/admin-stats', require('../admin-stats')],
  ['/api/admin-upload', require('../admin-upload')],
  ['/api/contact', require('../contact')],
  ['/api/content', require('../content')],
  ['/api/github-activity', require('../github-activity')],
  ['/api/settings', require('../settings')],
  ['/api/track', require('../track')],
]);
const readMedia = require('../media');
const loginPath = '/.auth/login';
const logoutPath = '/.auth/logout';
const unauthenticatedWrites = new Set(['/api/contact', '/api/track']);
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const pageHeaders = {
  ...noStore,
  'Content-Type': 'text/html; charset=utf-8',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

function send(res, status, headers = {}, body = '') {
  res.writeHead(status, headers);
  res.end(body);
}

function json(res, status, value) {
  send(
    res,
    status,
    { ...noStore, 'Content-Type': 'application/json; charset=utf-8' },
    JSON.stringify(value),
  );
}

function authPage(res, status = 200, feedback = '', signingOut = false) {
  const title = signingOut ? 'Sign out of the back office' : 'Back office sign-in';
  const form = signingOut
    ? `<form method="post" action="${logoutPath}"><button>Sign out</button></form>`
    : `<form method="post" action="${loginPath}">
      <label>Username<input name="username" autocomplete="username" maxlength="64" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" maxlength="256" required></label>
      <button>Sign in</button>
    </form>`;
  send(
    res,
    status,
    status === 429 ? { ...pageHeaders, 'Retry-After': '300' } : pageHeaders,
    `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${title} · Portfolio</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:20px;min-height:100vh;display:grid;place-items:center;background:#0a1e17;color:#f3e6cf;font:1rem system-ui,sans-serif}
  main{width:min(100%,420px);padding:clamp(18px,5vw,32px);border:1px solid #476455;border-radius:18px;background:#142b20}
  h1{margin:0 0 16px;font-size:clamp(1.4rem,6vw,2rem)}
  form,label{display:grid;gap:8px}
  form{gap:16px;margin:0 0 18px}
  input,button{width:100%;min-height:48px;border-radius:8px;font:inherit;padding:8px 12px}
  input{border:1px solid #668172;background:#0a1e17;color:inherit}
  button{border:0;background:#ffc43d;color:#181408;font-weight:700;cursor:pointer}
  :focus-visible{outline:2px solid #3ddc97;outline-offset:3px}
  [role=alert]{color:#ffd397}
  a{color:#cde5d7}
</style>
<main>
  <h1>${title}</h1>
  ${feedback ? `<p role="alert">${feedback}</p>` : ''}
  ${form}
  <a href="/">Back to the site</a>
</main>
</html>`,
  );
}

async function readBody(req, maximum) {
  if (Number(req.headers['content-length']) > maximum) {
    req.resume();
    return null;
  }
  let size = 0;
  let pieces = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= maximum) pieces.push(chunk);
    else pieces = [];
  }
  return size > maximum ? null : Buffer.concat(pieces);
}

function createApp({ directory, origin, username }) {
  const auth = createAuth({ directory, username });
  let contentWrite = Promise.resolve();

  /** Run an API handler; PUT /api/content waits its turn so two saves never interleave. */
  async function dispatch(handler, path, { method, headers, query, body, mediaName }) {
    const context = { log: console, bindingData: { name: mediaName } };
    const run = () => handler(context, { method, headers, query, body });
    if (path === '/api/content' && method === 'PUT') {
      const task = contentWrite.then(run);
      contentWrite = task.catch(() => undefined);
      await task;
    } else {
      await run();
    }
    return context.res;
  }

  // The MCP tools act as the owner through the same handlers as the editor (vps/mcp.js).
  const owner = Buffer.from(
    JSON.stringify({ userDetails: username, identityProvider: 'mcp', userRoles: ['admin'] }),
  ).toString('base64');
  const mcp = createMcp({
    directory,
    origin,
    async invoke(path, { method = 'GET', query = {}, body, headers = {} } = {}) {
      const result = await dispatch(handlers.get(path), path, {
        method,
        headers: { ...headers, 'x-ms-client-principal': owner },
        query,
        body,
      });
      if (!result) return { status: 500 };
      let value = result.body;
      if (typeof value === 'string') {
        try {
          value = JSON.parse(value);
        } catch {
          /* Not JSON: kept as text. */
        }
      }
      return { status: result.status, body: value };
    },
  });

  return createServer({ requestTimeout: 30_000 }, async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return json(res, 400, { error: 'invalid host' });
      const path = url.pathname;
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      const reading = method === 'GET';
      const signedIn = auth.session(req);
      const sameOrigin = req.headers.origin === origin;

      if (path === '/mcp') return await mcp(req, res, url, readBody);
      if (path === '/_session') return send(res, signedIn ? 204 : 401, noStore);
      if (path === '/.auth/me' && reading) return json(res, 200, { clientPrincipal: signedIn });
      if (path === '/.auth/login/github' && reading) {
        return send(res, 303, { ...noStore, Location: loginPath });
      }
      if (path === loginPath) {
        if (signedIn && reading) return send(res, 303, { ...noStore, Location: '/admin/' });
        if (reading) return authPage(res);
        if (method !== 'POST' || !sameOrigin) return json(res, 403, { error: 'request refused' });
        if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'unsupported content type' });
        }
        const buffer = await readBody(req, 4096);
        if (!buffer) return json(res, 413, { error: 'request too large' });
        const fields = new URLSearchParams(buffer.toString('utf8'));
        const client = String(req.headers['x-portfolio-client'] || req.socket.remoteAddress);
        const result = await auth.login(fields.get('username'), fields.get('password'), client);
        if (result.status === 303) {
          return send(res, 303, { ...noStore, Location: '/admin/', 'Set-Cookie': result.cookie });
        }
        const messages = {
          401: 'The username or password is incorrect.',
          429: 'Too many attempts. Try again in five minutes.',
          503: 'The owner still needs to set a password.',
        };
        return authPage(res, result.status, messages[result.status]);
      }
      if (path === logoutPath) {
        if (reading) return authPage(res, 200, '', true);
        if (method !== 'POST' || !sameOrigin) return json(res, 403, { error: 'request refused' });
        return send(res, 303, { ...noStore, Location: '/', 'Set-Cookie': auth.logout(req) });
      }

      const mediaName = /^\/api\/media\/([^/]+)$/.exec(path)?.[1];
      const handler = mediaName && reading ? readMedia : handlers.get(path);
      if (!handler) return json(res, 404, { error: 'not found' });
      const protectedRoute =
        path.startsWith('/api/admin-') || (!reading && !unauthenticatedWrites.has(path));
      if (protectedRoute && !signedIn) return json(res, 401, { error: 'sign in required' });
      if (protectedRoute && !reading && !sameOrigin)
        return json(res, 403, { error: 'request refused' });

      const headers = { ...req.headers };
      // Only a server-verified session can become the principal consumed by the existing handlers.
      delete headers['x-ms-client-principal'];
      if (signedIn)
        headers['x-ms-client-principal'] = Buffer.from(JSON.stringify(signedIn)).toString('base64');
      let body;
      if (!reading) {
        const limit =
          path === '/api/admin-upload'
            ? MAX_BYTES.audio
            : path === '/api/content'
              ? MAX_JSON * 2
              : 256 * 1024;
        body = await readBody(req, limit);
        if (!body) return json(res, 413, { error: 'request too large' });
        if (path !== '/api/admin-upload') {
          body = body.toString('utf8');
          try {
            body = JSON.parse(body);
          } catch {
            /* The handler returns its usual validation response. */
          }
        }
      }
      const result = await dispatch(handler, path, {
        method,
        headers,
        query: Object.fromEntries(url.searchParams),
        body,
        mediaName,
      });
      if (!result) return json(res, 500, { error: 'request failed' });
      const output =
        typeof result.body === 'string' || Buffer.isBuffer(result.body)
          ? result.body
          : JSON.stringify(result.body ?? '');
      send(res, result.status, result.headers, output);
    } catch (error) {
      console.error('Portfolio request failed:', error.message);
      if (!res.headersSent) json(res, 500, { error: 'request failed' });
      else res.end();
    }
  });
}

if (require.main === module) {
  const directory = process.env.PORTFOLIO_DATA_DIR;
  const origin = process.env.PORTFOLIO_ORIGIN;
  const username = process.env.PORTFOLIO_ADMIN_USER;
  if (!directory || !origin || !username || new URL(origin).origin !== origin) {
    throw new Error('Set PORTFOLIO_DATA_DIR, PORTFOLIO_ORIGIN and PORTFOLIO_ADMIN_USER');
  }
  createApp({ directory, origin, username }).listen(8080, '0.0.0.0');
  // The room's GitHub wall: refreshed here once a day, not by visitors (api/lib/github.js).
  require('../lib/github').startDailyRefresh();
}

module.exports = { createApp };
