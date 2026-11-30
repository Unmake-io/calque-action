// node --test action/test: route discovery for each framework convention, and inference from URLs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRoutes, inferRoutes, matchRoute } from '../src/routes.mjs';

function repo(deps, files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'calque-routes-'));
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ dependencies: deps }));
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), ''); }
  return d;
}
const list = (r) => r.map((x) => x.route + ' ' + x.file);

test('Next.js Pages Router', () => {
  const r = readRoutes(repo({ next: '15' }, ['pages/index.tsx', 'pages/about.tsx', 'pages/blog/[slug].tsx', 'pages/_app.tsx', 'pages/api/hello.ts', 'pages/docs/[...path].tsx']));
  assert.equal(r.framework, 'next');
  assert.deepEqual(list(r), ['/ pages/index.tsx', '/about pages/about.tsx', '/blog/[slug] pages/blog/[slug].tsx', '/docs/[...path] pages/docs/[...path].tsx']);
});

test('Astro', () => {
  const r = readRoutes(repo({ astro: '5' }, ['src/pages/index.astro', 'src/pages/pricing.md', 'src/pages/blog/[slug].astro', 'src/pages/rss.xml.ts', 'src/pages/_draft.astro']));
  assert.equal(r.framework, 'astro');
  assert.deepEqual(list(r), ['/ src/pages/index.astro', '/blog/[slug] src/pages/blog/[slug].astro', '/pricing src/pages/pricing.md']);
});

test('SvelteKit', () => {
  const r = readRoutes(repo({ '@sveltejs/kit': '2' }, ['src/routes/+page.svelte', 'src/routes/(marketing)/about/+page.svelte', 'src/routes/blog/[slug=word]/+page.svelte', 'src/routes/api/+server.ts', 'src/routes/+layout.svelte']));
  assert.equal(r.framework, 'sveltekit');
  assert.deepEqual(list(r).map((x) => x.split(' ')[0]), ['/', '/about', '/blog/[slug]']);
  assert.equal(matchRoute(r, '/blog/hello').route, '/blog/[slug]');
});

test('Nuxt', () => {
  const r = readRoutes(repo({ nuxt: '3' }, ['pages/index.vue', 'pages/pricing.vue', 'pages/blog/[slug].vue', 'pages/docs/[[section]].vue']));
  assert.equal(r.framework, 'nuxt');
  assert.deepEqual(list(r).map((x) => x.split(' ')[0]), ['/', '/blog/[slug]', '/docs/[[...section]]', '/pricing']);
  assert.equal(matchRoute(r, '/docs').route, '/docs/[[...section]]');
});

test('Remix app/ folder is not an App Router', () => {
  const r = readRoutes(repo({ '@remix-run/react': '2' }, ['app/root.tsx', 'app/routes/_index.tsx']));
  assert.equal(r.length, 0);
  assert.equal(r.framework, null);
});

test('routes inferred from URLs', () => {
  const items = (base, n, sub = '') => Array.from({ length: n }, (_, i) => `${base}/item-${i}${sub}`);
  const r = inferRoutes(['/pricing', '/blog', ...items('/blog', 10), '/docs', ...items('/docs', 3), '/vendors', ...items('/vendors', 9), ...items('/vendors', 9, '/alternatives'), '/vendors/category', ...items('/vendors/category', 4)]);
  assert.deepEqual(r.map((x) => x.route), ['/', '/blog', '/blog/[slug]', '/docs', '/docs/item-0', '/docs/item-1', '/docs/item-2', '/pricing', '/vendors', '/vendors/[slug]', '/vendors/[slug]/alternatives', '/vendors/category', '/vendors/category/item-0', '/vendors/category/item-1', '/vendors/category/item-2', '/vendors/category/item-3']);
  assert.equal(matchRoute(r, '/blog/zzz').route, '/blog/[slug]');
  assert.equal(matchRoute(r, '/vendors/category').route, '/vendors/category');
  assert.equal(matchRoute(r, '/vendors/x/alternatives').route, '/vendors/[slug]/alternatives');
});

test('site in a monorepo sub-folder', () => {
  const d = repo({}, ['web/app/page.tsx', 'web/app/pricing/page.tsx', 'supabase/x.sql']);
  fs.writeFileSync(path.join(d, 'web/package.json'), JSON.stringify({ dependencies: { next: '15' } }));
  const r = readRoutes(d);
  assert.equal(r.root, 'web');
  assert.deepEqual(list(r), ['/ web/app/page.tsx', '/pricing web/app/pricing/page.tsx']);
});

test('a Next.js route handler that answers with HTML is a page; an API one is not', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-'));
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ dependencies: { next: '15' } }));
  fs.mkdirSync(path.join(d, 'app/api/x'), { recursive: true });
  fs.writeFileSync(path.join(d, 'app/route.ts'), "export async function GET() { return new Response('<html>', { headers: { 'content-type': 'text/html' } }); }");
  fs.writeFileSync(path.join(d, 'app/api/x/route.ts'), "export async function GET() { return new Response('<p>', { headers: { 'content-type': 'text/html' } }); }");
  const { readRoutes } = await import('../src/routes.mjs');
  const r = readRoutes(d).map((x) => x.route);
  assert.deepEqual(r, ['/']);
});
