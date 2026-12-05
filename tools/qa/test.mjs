// Runs both QA checks on a tiny generated site: it must pass, then fail once a link is broken.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'qa-'));
const here = dirname(fileURLToPath(import.meta.url));
const put = (path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const run = (script) =>
  spawnSync(process.execPath, [join(here, script), join(root, 'qa.config.json')], {
    encoding: 'utf8',
  });

try {
  put(
    'qa.config.json',
    JSON.stringify({
      dist: 'dist',
      name: 'Jane Doe',
      required: ['/work', '/work/a'],
      sequences: [['/work/a', '/work/b']],
      redirects: { '/old': '/work' },
      noindex: ['/admin'],
    }),
  );
  put('dist/index.html', '<main><a href="/work">Work</a></main>');
  put('dist/work/index.html', '<main><a href="/work/a">A</a></main>');
  put('dist/work/a/index.html', '<main><a href="/work/b" rel="next">B</a></main>');
  put('dist/work/b/index.html', '<main><a href="/work/a" rel="prev">A</a></main>');
  put('dist/old/index.html', '<meta http-equiv="refresh" content="0;url=/work">');
  put('dist/admin/index.html', '<meta name="robots" content="noindex">');

  for (const script of ['nav-graph.mjs', 'content-dupes.mjs']) {
    const result = run(script);
    assert.equal(result.status, 0, result.stderr);
  }
  put('dist/index.html', '<main><a href="/work">Work</a><a href="/missing">x</a></main>');
  assert.match(run('nav-graph.mjs').stderr, /broken link \/missing/);
  put('dist/work/index.html', '<main><p>Jane Doe and Jane Doe.</p><a href="/work/a">A</a></main>');
  assert.match(run('content-dupes.mjs').stderr, /appears 2/);
  console.log('qa tools test: all checks passed');
} finally {
  rmSync(root, { recursive: true, force: true });
}
