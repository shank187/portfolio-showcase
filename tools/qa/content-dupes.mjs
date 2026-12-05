// Repetition check on a built static site's visible text. No dependencies.
//   node tools/qa/content-dupes.mjs [qa.config.json]
// A review signal, not an automatic delete list. Fails (exit 1) only when the configured name
// appears more than once in a page's visible text, or a sentence repeats inside one page.
// Sentences shared across pages are listed as warnings so a person can judge them.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const file = process.argv[2] ?? 'qa.config.json';
const config = JSON.parse(readFileSync(file, 'utf8'));
const DIST = resolve(dirname(file), config.dist ?? 'dist');
const NAME = config.name;
const SKIP = new Set(config.skip ?? []);
if (!existsSync(DIST)) {
  console.error(`${DIST} is missing: build the site first.`);
  process.exit(1);
}

const pages = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.html')) {
      let route = '/' + relative(DIST, p).split(sep).join('/');
      route = route.replace(/index\.html$/, '').replace(/\.html$/, '');
      if (route.length > 1) route = route.replace(/\/$/, '');
      if (!SKIP.has(route)) pages.push({ route, html: readFileSync(p, 'utf8') });
    }
  }
})(DIST);

// Visible text of <main> (the shared header, menu and footer are excluded on purpose).
const visibleText = (html) => {
  const main = html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? '';
  return main
    .replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]*\b(hidden|aria-hidden="true")[^>]*>[\s\S]*?<\/[a-z]+>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};
const sentences = (text) =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 45);

const errors = [];
const where = new Map();
for (const { route, html } of pages) {
  const text = visibleText(html);
  const names = text.split(NAME).length - 1;
  if (names > 1) errors.push(`${route}: the full name appears ${names}× in the page text`);
  const seenHere = new Set();
  for (const s of sentences(text)) {
    if (seenHere.has(s)) errors.push(`${route}: repeats "${s.slice(0, 70)}…"`);
    seenHere.add(s);
    where.set(s, [...(where.get(s) ?? []), route]);
  }
}
const shared = [...where].filter(([, routes]) => new Set(routes).size > 1);

console.log(`content-dupes: ${pages.length} pages checked`);
for (const [s, routes] of shared) {
  console.log(`  ! shared by ${[...new Set(routes)].join(', ')}: "${s.slice(0, 80)}…"`);
}
if (errors.length) {
  for (const e of errors) console.error('  ✗ ' + e);
  process.exit(1);
}
console.log(
  `  ✓ no repeated sentences inside a page, name at most once (${shared.length} shared across pages, listed above)`,
);
