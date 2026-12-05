// Smoke test for the back-office functions against the in-memory store (no Azure needed):
//   node api/test/smoke.js
'use strict';
delete process.env.STORAGE_CONNECTION;
delete process.env.STORAGE_ACCOUNT;
process.env.ALLOW_MEMORY_STORE = '1';
const assert = require('node:assert/strict');

const track = require('../track');
const contact = require('../contact');
const stats = require('../admin-stats');
const messages = require('../admin-messages');
const settings = require('../settings');
const content = require('../content');
const upload = require('../admin-upload');
const mediaFn = require('../media');
assert.equal(
  require('../lib/settings').sanitize({ announcementLink: '/\\evil.example' }).announcementLink,
  '',
);

const log = Object.assign(() => {}, { error: () => {} });
async function call(fn, req) {
  const context = { log, res: undefined };
  await fn(context, { headers: {}, query: {}, method: 'GET', ...req });
  const res = context.res;
  return { status: res.status, json: res.body ? JSON.parse(res.body) : undefined };
}
const admin = {
  'x-ms-client-principal': Buffer.from(
    JSON.stringify({
      identityProvider: 'github',
      userDetails: 'owner',
      userRoles: ['anonymous', 'authenticated', 'admin'],
    }),
  ).toString('base64'),
};
const visitor = {
  'x-ms-client-principal': Buffer.from(
    JSON.stringify({
      identityProvider: 'github',
      userDetails: 'someone',
      userRoles: ['anonymous', 'authenticated'],
    }),
  ).toString('base64'),
};

(async () => {
  // Tracking: valid batch stored; bad input refused; admin pages never recorded.
  let r = await call(track, {
    method: 'POST',
    body: {
      s: 'abc123def456',
      d: 'm',
      r: 'www.linkedin.com',
      e: [
        { t: 'view', p: '/' },
        { t: 'click', p: '/', l: 'See my projects' },
        { t: 'time', p: '/', v: 42000 },
        { t: 'view', p: '/admin' },
        { t: 'hack', p: '/' },
      ],
    },
  });
  assert.equal(r.status, 204);
  assert.equal(
    (await call(track, { method: 'POST', body: { s: 'x', e: [{ t: 'view', p: '/' }] } })).status,
    400,
  );
  assert.equal(
    (
      await call(track, {
        method: 'POST',
        body: { s: 'abc123def456', e: new Array(41).fill({ t: 'view', p: '/' }) },
      })
    ).status,
    400,
  );

  // Stats: locked to admins.
  assert.equal((await call(stats, {})).status, 401);
  assert.equal((await call(stats, { headers: visitor })).status, 403);
  r = await call(stats, { headers: admin });
  assert.equal(r.status, 200);
  assert.equal(r.json.events.length, 3, 'only the three valid events are kept');
  assert.equal(
    r.json.events[0].referrer === 'www.linkedin.com' ||
      r.json.events.some((e) => e.referrer === 'www.linkedin.com'),
    true,
  );

  // Contact: validation, honeypot, then the inbox.
  assert.equal(
    (await call(contact, { method: 'POST', body: { email: 'nope', message: 'hi there' } })).status,
    422,
  );
  r = await call(contact, {
    method: 'POST',
    body: { email: 'bot@x.io', message: 'spam', website: 'http://spam' },
  });
  assert.equal(r.status, 200);
  r = await call(contact, {
    method: 'POST',
    body: { email: 'recruiter@example.com', reason: 'job', message: 'Hello' },
  });
  assert.equal(r.status, 200);
  assert.equal((await call(messages, { headers: visitor })).status, 403);
  r = await call(messages, { headers: admin });
  assert.equal(r.json.messages.length, 1, 'the honeypot message is not stored');
  const id = r.json.messages[0].id;
  assert.equal(
    (await call(messages, { method: 'PATCH', headers: admin, body: { id, read: true } })).status,
    200,
  );
  r = await call(messages, { headers: admin });
  assert.equal(r.json.messages[0].read, true);
  assert.equal(
    (await call(messages, { method: 'DELETE', headers: admin, query: { id: "x' or 1=1" } })).status,
    400,
  );
  assert.equal(
    (await call(messages, { method: 'DELETE', headers: admin, query: { id } })).status,
    200,
  );
  assert.equal((await call(messages, { headers: admin })).json.messages.length, 0);
  // Rate limit: 5 messages per client per 10 minutes (one already sent above).
  const flood = { 'x-azure-clientip': '203.0.113.9' };
  for (let i = 0; i < 5; i++)
    assert.equal(
      (
        await call(contact, {
          method: 'POST',
          headers: flood,
          body: { email: 'a@b.co', message: 'hi' },
        })
      ).status,
      200,
    );
  assert.equal(
    (
      await call(contact, {
        method: 'POST',
        headers: flood,
        body: { email: 'a@b.co', message: 'hi' },
      })
    ).status,
    429,
  );

  // Settings: public read, admin-only write, sanitized.
  r = await call(settings, {});
  assert.equal(r.json.available, true);
  assert.equal((await call(settings, { method: 'PUT', body: { available: false } })).status, 401);
  r = await call(settings, {
    method: 'PUT',
    headers: admin,
    body: {
      available: false,
      status: 'Interning at X',
      announcementLink: 'javascript:alert(1)',
      evil: 1,
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.announcementLink, '');
  assert.equal('evil' in r.json, false);
  r = await call(settings, {});
  assert.equal(r.json.available, false);
  assert.equal(r.json.status, 'Interning at X');

  // Content: public read, admin-only write, schema-checked.
  r = await call(content, {});
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, {});
  assert.equal((await call(content, { method: 'PUT', body: { tracks: [] } })).status, 401);
  assert.equal(
    (await call(content, { method: 'PUT', headers: visitor, body: { tracks: [] } })).status,
    403,
  );
  r = await call(content, {
    method: 'PUT',
    headers: admin,
    body: {
      musicCategories: [{ id: 'Focus Mix', name: 'Focus' }],
      tracks: [
        {
          title: 'Late Deploy',
          category: 'focus-mix',
          src: '/music/late.mp3',
          duration: 9999999,
          note: 'line one\nline two',
        },
        { title: 'Bad link', src: 'javascript:alert(1)', category: 'gone' },
        { src: '/music/no-title.mp3' },
      ],
      photos: [{ title: 'Night', alt: 'A desk at night', src: 'photo.jpg' }],
      projects: [
        {
          title: 'Example project',
          links: [
            { label: 'App', href: 'data:text/html,x' },
            { label: 'Site', href: 'https://x.dev' },
            { label: 'Backslash', href: '/\\evil.example' }, // browsers read /\ as //
          ],
        },
      ],
      laptopApps: [{ title: 'Blog', url: 'https://blog.example.com', dock: true }],
      cvFiles: [
        { label: 'Download my CV', file: '/api/media/abc-0123456789abcdef01.pdf' },
        { label: 'Bad', file: 'javascript:alert(1)' },
      ],
      timeline: [{ when: '2024 – now', title: 'School', detail: 'C, Unix' }, { title: 'no date' }],
      passions: [{ title: 'Running', href: 'data:text/html,x' }],
      contacts: [
        { id: 'email', label: 'Email', display: 'a@b.co', href: 'mailto:a@b.co' },
        { id: 'phone', label: 'Phone', display: '+1 555', href: 'tel:+1 555 01' },
        { id: 'bad', label: 'Bad', display: 'x', href: 'javascript:alert(1)' },
      ],
      copy: [{ id: 'home-lede', text: '<b>plain text only</b>' }],
      roomObjects: [
        { id: 'shelf', label: 'About me', story: 'Books', action: 'Read more', hidden: true, x: 1 },
        { id: 'cinema', story: 'no label' },
      ],
      evil: [{ a: 1 }],
    },
  });
  assert.equal(r.status, 200);
  assert.equal('evil' in r.json, false);
  assert.equal(r.json.tracks.length, 2); // the untitled song is dropped
  assert.equal(r.json.tracks[0].id, 'late-deploy');
  assert.equal(r.json.tracks[0].duration, 7200);
  assert.equal(r.json.tracks[0].note, 'line one\nline two');
  assert.equal(r.json.tracks[1].src, undefined); // javascript: refused
  assert.equal(r.json.tracks[1].category, undefined); // ref to a missing category cleared
  assert.equal(r.json.photos[0].src, 'photo.jpg');
  assert.deepEqual(r.json.projects[0].links, [{ label: 'Site', href: 'https://x.dev' }]);
  assert.equal(r.json.cvFiles.length, 1); // the javascript: CV has no file left, so it is dropped
  assert.equal(r.json.cvFiles[0].file, '/api/media/abc-0123456789abcdef01.pdf');
  assert.equal(r.json.timeline.length, 1); // "when" is required
  assert.equal(r.json.passions[0].href, undefined);
  assert.deepEqual(
    r.json.contacts.map((c) => c.href),
    ['mailto:a@b.co', 'tel:+1 555 01'],
  ); // the javascript: contact is dropped (href is required)
  assert.equal(r.json.copy[0].id, 'home-lede');
  assert.deepEqual(r.json.roomObjects, [
    { id: 'shelf', label: 'About me', story: 'Books', action: 'Read more', hidden: true },
  ]); // unknown field dropped; label is required
  const updated = r.json.updated;
  r = await call(content, {});
  assert.equal(r.json.tracks[0].title, 'Late Deploy');
  // Public view: hidden room objects keep only id + label + hidden; the admin view keeps everything.
  assert.deepEqual(r.json.roomObjects, [{ id: 'shelf', label: 'About me', hidden: true }]);
  assert.equal((await call(content, { query: { view: 'admin' } })).status, 401);
  assert.equal((await call(content, { headers: visitor, query: { view: 'admin' } })).status, 403);
  r = await call(content, { headers: admin, query: { view: 'admin' } });
  assert.equal(r.json.roomObjects[0].story, 'Books');
  // Optimistic concurrency: a stale version is refused.
  r = await call(content, { method: 'PUT', headers: admin, query: { expect: 'old' }, body: {} });
  assert.equal(r.status, 409);
  r = await call(content, {
    method: 'PUT',
    headers: admin,
    query: { expect: updated },
    body: { tracks: [] },
  });
  assert.equal(r.status, 200);

  // Uploads: admin only, type and magic number checked, then served back.
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  assert.equal(
    (await call(upload, { method: 'POST', headers: { 'content-type': 'image/png' }, body: png }))
      .status,
    401,
  );
  r = await call(upload, {
    method: 'POST',
    headers: { ...admin, 'content-type': 'image/png' },
    body: Buffer.from('<svg>'),
  });
  assert.equal(r.status, 415);
  r = await call(upload, {
    method: 'POST',
    headers: { ...admin, 'content-type': 'text/html' },
    body: png,
  });
  assert.equal(r.status, 415);
  r = await call(upload, {
    method: 'POST',
    headers: { ...admin, 'content-type': 'image/png' },
    body: png,
  });
  assert.equal(r.status, 201);
  const name = r.json.url.split('/').pop();
  const served = { log, res: undefined, bindingData: { name } };
  // Not linked from published content yet: visitors get 404, the admin gets it (never cached).
  await mediaFn(served, { headers: {}, method: 'GET' });
  assert.equal(served.res.status, 404);
  await mediaFn(served, { headers: admin, method: 'GET' });
  assert.equal(served.res.status, 200);
  assert.equal(served.res.headers['Cache-Control'], 'private, no-store');
  assert.equal(served.res.headers['Content-Type'], 'image/png');
  // PDFs (the CV): checked by magic number too.
  r = await call(upload, {
    method: 'POST',
    headers: { ...admin, 'content-type': 'application/pdf' },
    body: Buffer.from('<html>not a pdf'),
  });
  assert.equal(r.status, 415);
  r = await call(upload, {
    method: 'POST',
    headers: { ...admin, 'content-type': 'application/pdf' },
    body: Buffer.from('%PDF-1.7\n%test'),
  });
  assert.equal(r.status, 201);
  assert.match(r.json.url, /\.pdf$/);
  const pdf = { log, res: undefined, bindingData: { name: r.json.url.split('/').pop() } };
  await mediaFn(pdf, { headers: admin, method: 'GET' });
  assert.equal(pdf.res.headers['Content-Type'], 'application/pdf');
  // Once linked from visible content it is public; a hidden item's file stays private.
  await call(content, {
    method: 'PUT',
    headers: admin,
    body: {
      photos: [
        { title: 'Live', alt: 'a', src: '/api/media/' + name },
        { title: 'Draft', alt: 'b', src: '/api/media/' + pdf.bindingData.name, hidden: true },
      ],
    },
  });
  const live = { log, res: undefined, bindingData: { name } };
  await mediaFn(live, { headers: {}, method: 'GET' });
  assert.equal(live.res.status, 200);
  assert.match(live.res.headers['Cache-Control'], /^public/);
  const hiddenFile = { log, res: undefined, bindingData: { name: pdf.bindingData.name } };
  await mediaFn(hiddenFile, { headers: {}, method: 'GET' });
  assert.equal(hiddenFile.res.status, 404);
  const missing = { log, res: undefined, bindingData: { name: '../secret' } };
  await mediaFn(missing, { headers: {}, method: 'GET' });
  assert.equal(missing.res.status, 404);

  // GitHub calendar parser (no network): days, levels and counts from GitHub's markup.
  const { parse } = require('../lib/github');
  const days = parse(
    '<td data-date="2026-01-02" id="c-0-1" data-level="2"></td>' +
      '<td data-date="2026-01-01" id="c-0-0" data-level="0"></td>' +
      '<tool-tip for="c-0-1">3 contributions on January 2nd.</tool-tip>' +
      '<tool-tip for="c-0-0">No contributions on January 1st.</tool-tip>',
  );
  assert.deepEqual(days, [
    { date: '2026-01-01', count: 0, level: 0 },
    { date: '2026-01-02', count: 3, level: 2 },
  ]);

  await mcpChecks();
  console.log('api smoke test: all checks passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

// MCP endpoint (/mcp) through the real VPS server: tokens and scopes, dry runs, saves with history,
// conflict checks, restore, uploads and revocation. Storage is the in-memory store.
async function mcpChecks() {
  const { mkdtempSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { createApp } = require('../vps/server');
  const { tokenStore } = require('../vps/mcp-token');
  const directory = mkdtempSync(join(tmpdir(), 'portfolio-mcp-'));
  const tokens = tokenStore(directory);
  const reader = tokens.create('reader', 'read');
  const writer = tokens.create('writer', 'read,write');
  assert.throws(() => tokens.create('bad', 'write'), /Scopes/);
  assert.match(
    require('node:fs').readFileSync(join(directory, 'mcp-tokens.json'), 'utf8'),
    /"hash"/,
  );
  assert.doesNotMatch(
    require('node:fs').readFileSync(join(directory, 'mcp-tokens.json'), 'utf8'),
    new RegExp(writer.token),
  );

  const app = createApp({ directory, origin: 'https://example.com', username: 'owner' });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}/mcp`;
  let id = 0;
  const post = (method, params, token, extra = {}) =>
    fetch(base, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...extra,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
  const rpc = async (method, params, token = writer.token) => {
    const res = await post(method, params, token);
    assert.equal(res.status, 200);
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data: '));
    return JSON.parse(line ? line.slice(6) : text);
  };
  const call = async (name, args = {}, token) => {
    const { result, error } = await rpc('tools/call', { name, arguments: args }, token);
    if (error) return { error: true, text: error.message, data: null };
    const text = result.content[0].text;
    return { error: !!result.isError, text, data: result.isError ? null : JSON.parse(text).data };
  };

  try {
    // Access: no token, a wrong token, a foreign Origin.
    assert.equal((await post('tools/list', {})).status, 401);
    assert.equal((await post('tools/list', {}, 'mcp_00000000_' + 'a'.repeat(43))).status, 401);
    assert.equal(
      (await post('tools/list', {}, writer.token, { origin: 'https://evil.example' })).status,
      403,
    );

    // Scopes decide the tool list.
    const names = async (token) =>
      (await rpc('tools/list', {}, token)).result.tools.map((t) => t.name);
    const readTools = await names(reader.token);
    assert.ok(readTools.includes('get_profile') && !readTools.includes('add_update'));
    assert.ok(!readTools.includes('list_messages'));
    const writeTools = await names(writer.token);
    for (const t of [
      'update_profile_fields',
      'upsert_project',
      'add_update',
      'set_links',
      'upload_media',
      'restore_version',
    ])
      assert.ok(writeTools.includes(t), t);
    assert.equal(
      (await call('add_update', { when: '2026', title: 'x' }, reader.token)).error,
      true,
    );

    // A dry run changes nothing; a save keeps the previous version and an audit entry.
    const start = (await call('get_profile')).data;
    const dry = (
      await call('add_update', { when: 'Dec 2026', title: 'Shipped the MCP server', dry_run: true })
    ).data;
    assert.equal(dry.dry_run, true);
    assert.equal(dry.changes[0].change, 'added');
    assert.equal((await call('get_recent_updates')).data.timeline.length, start.timeline.length);
    const saved = (
      await call('add_update', {
        when: 'Dec 2026',
        title: 'Shipped the MCP server',
        expect: dry.expect,
      })
    ).data;
    assert.equal(saved.saved, true);
    const after = (await call('get_recent_updates')).data;
    assert.equal(after.timeline[0].title, 'Shipped the MCP server');
    assert.equal((await call('list_versions')).data.length, 1);
    assert.match(
      (await call('get_audit_log')).data[0].summary,
      /added timeline\/shipped-the-mcp-server/,
    );
    assert.equal((await call('get_audit_log')).data[0].token, 'writer');

    // A stale expect is refused.
    const stale = await call('add_update', {
      when: '2026',
      title: 'Late',
      expect: '2000-01-01T00:00:00.000Z',
    });
    assert.equal(stale.error, true);
    assert.match(stale.text, /Changed elsewhere/);

    // Projects: create, partial update, and what validation refused is reported.
    let r = await call('upsert_project', {
      title: 'Portfolio MCP',
      oneLine: 'Agents update the site',
      links: [{ label: 'Docs', href: 'javascript:alert(1)' }],
    });
    assert.equal(r.data.saved, true);
    assert.ok(r.data.warnings.some((w) => /links/.test(w)));
    r = await call('upsert_project', { id: 'portfolio-mcp', status: 'Live' });
    assert.deepEqual(r.data.changes[0].fields.status, { before: null, after: 'Live' });
    assert.equal(
      (await call('get_project', { id: 'portfolio-mcp' })).data.project.oneLine,
      'Agents update the site',
    );
    assert.equal((await call('upsert_project', { id: 'nope', status: 'x' })).error, true);

    // Links and settings.
    r = await call('set_links', {
      socials: [{ id: 'github', label: 'GitHub', href: 'https://github.com/owner' }],
    });
    assert.equal(r.data.saved, true);
    assert.equal(
      (await call('get_links')).data.socials.find((s) => s.id === 'github').href,
      'https://github.com/owner',
    );
    r = await call('update_profile_fields', { status: 'Open to junior roles', available: true });
    assert.equal(r.data.settings.saved, true);
    assert.equal((await call('get_profile')).data.settings.status, 'Open to junior roles');

    // Restore: the first version (before the timeline entry) comes back, and is undoable.
    const versions = (await call('list_versions')).data;
    const first = versions.filter((v) => v.kind === 'content').at(-1);
    const preview = (await call('restore_version', { id: first.id })).data;
    assert.equal(preview.dry_run, true);
    await call('restore_version', { id: first.id, dry_run: false });
    assert.equal((await call('get_recent_updates')).data.timeline.length, start.timeline.length);
    assert.equal(
      (await call('list_projects')).data.projects.some((p) => p.id === 'portfolio-mcp'),
      false,
    );

    // Upload: bytes must match the declared type.
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    r = await call('upload_media', {
      content_type: 'image/png',
      data_base64: png.toString('base64'),
    });
    assert.match(r.data.url, /^\/api\/media\/[a-z0-9]+-[a-f0-9]{18}\.png$/);
    assert.equal(
      (await call('upload_media', { content_type: 'image/png', data_base64: 'aGVsbG8=' })).error,
      true,
    );

    // The inbox comes newest first, and a visit's referrer is the one it arrived with.
    const { store } = require('../lib/store');
    const { day, rowKey } = require('../lib/http');
    const now = Date.now();
    const reader2 = tokens.create('inbox', 'read,messages');
    for (const [message, at] of [
      ['older', now - 1000],
      ['newer', now],
    ])
      await store().upsert('messages', { PartitionKey: 'inbox', RowKey: rowKey(at), message });
    assert.equal((await call('list_messages', {}, reader2.token)).data[0].message, 'newer');
    // Stored newest first, as SQLite and Azure return them.
    for (const [type, referrer, at] of [
      ['click', '', now],
      ['view', 'search.example', now - 1000],
    ])
      await store().upsert('events', {
        PartitionKey: day(),
        RowKey: rowKey(at),
        session: 'refcheck1',
        type,
        path: '/',
        device: 'd',
        referrer,
      });
    const stats = (await call('get_site_stats', { days: 1 })).data;
    assert.ok(stats.topReferrers.some((x) => x.key === 'search.example'));

    // Revoked tokens stop working at once.
    assert.equal(tokens.revoke(writer.id), true);
    assert.equal((await post('tools/list', {}, writer.token)).status, 401);
  } finally {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
