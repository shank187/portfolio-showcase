// Navigation graph check on a built static site. No dependencies.
//   node tools/qa/nav-graph.mjs [qa.config.json]
// Fails (exit 1) when: an internal link points nowhere, a required page is unreachable from the home
// page, a page sequence has a wrong or wrapping previous / next link, an old address stops
// redirecting, or a private page can be indexed.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const file = process.argv[2] ?? 'qa.config.json';
const config = JSON.parse(readFileSync(file, 'utf8'));
const dist = resolve(dirname(file), config.dist ?? 'dist');
if (!existsSync(dist)) {
  console.error(`${dist} is missing: build the site first.`);
  process.exit(1);
}

const pages = new Map(); // route -> html
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.html')) {
      let route = '/' + relative(dist, p).split(sep).join('/');
      route = route.replace(/index\.html$/, '').replace(/\.html$/, '');
      if (route.length > 1) route = route.replace(/\/$/, '');
      pages.set(route, readFileSync(p, 'utf8'));
    }
  }
})(dist);

const errors = [];
const clean = (href) => href.split('#')[0].split('?')[0].replace(/\/$/, '') || '/';
// Pages, or plain files such as a CV or an image.
const resolves = (href) => pages.has(clean(href)) || existsSync(join(dist, decodeURI(clean(href))));
// Served by the API, not by the build.
const external = (href) => /^\/(api|\.auth)\//.test(href);
const hrefsOf = (html) =>
  [...html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));

const graph = new Map();
for (const [route, html] of pages) {
  const links = hrefsOf(html).filter((h) => h.startsWith('/') && !h.startsWith('//'));
  graph.set(route, links.map(clean));
  for (const h of links) {
    if (!external(h) && !resolves(h)) errors.push(`${route}: broken link ${h}`);
  }
}

// Breadth-first search over internal links from the home page.
const seen = new Set(['/']);
const queue = ['/'];
while (queue.length) {
  for (const next of graph.get(queue.shift()) ?? []) {
    if (pages.has(next) && !seen.has(next)) {
      seen.add(next);
      queue.push(next);
    }
  }
}
for (const r of config.required ?? []) {
  if (!pages.has(r)) errors.push(`missing page ${r}`);
  else if (!seen.has(r)) errors.push(`${r} is not reachable from the home page`);
}

for (const order of config.sequences ?? []) {
  order.forEach((route, i) => {
    const html = pages.get(route);
    if (!html) return errors.push(`sequence page ${route} is missing`);
    const rel = (kind) => html.match(new RegExp(`<a[^>]*href="([^"]+)"[^>]*rel="${kind}"`))?.[1];
    for (const [kind, want] of [
      ['prev', order[i - 1]],
      ['next', order[i + 1]],
    ]) {
      if (rel(kind) !== want) errors.push(`${route}: ${kind} is ${rel(kind)}, expected ${want}`);
    }
  });
}

for (const [from, to] of Object.entries(config.redirects ?? {})) {
  if (!pages.get(from)?.includes(`url=${to}`)) errors.push(`${from} does not redirect to ${to}`);
}

for (const route of config.noindex ?? []) {
  if (!/<meta[^>]+name="robots"[^>]+noindex/.test(pages.get(route) ?? ''))
    errors.push(`${route} has no noindex`);
}

console.log(`nav-graph: ${pages.size} pages, ${seen.size} reachable from /`);
if (errors.length) {
  for (const e of errors) console.error('  ✗ ' + e);
  process.exit(1);
}
console.log('  ✓ links resolve, sequences are correct, no dead ends found');
