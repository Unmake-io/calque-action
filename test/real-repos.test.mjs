// Route discovery on real open-source sites (30 Nov 2026, after Calque's own home page left its list: it is served by
// a route handler). Each repository is fetched at a pinned commit and its routes must come out exactly as listed; a
// change of routes.mjs that drops or invents a page fails here before it reaches users. Needs the network, so it runs
// only with REAL_REPOS=1 (the "routes" job of .github/workflows/action-tests.yml, and weekly).
// To add a site: pin its commit, run with REAL_REPOS=1 PRINT=1, check the list against the files by hand, paste it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readRoutes } from '../src/routes.mjs';

const SITES = [
  // Next.js App Router, MDX pages
  { repo: 'leerob/site', sha: 'c9893c6bf4a53d21adf1df5bd4e0ca691a7eafc3', framework: 'next', routes: ['/', '/n/1', '/n/2', '/n/3'] },
  // Next.js App Router with route groups, catch-all and optional catch-all, private folders
  { repo: 'shadcn-ui/taxonomy', sha: '298a8857c7128a0d121e7f699dfd729f23b3966d', framework: 'next', routes: ['/', '/[...slug]', '/blog', '/blog/[...slug]', '/dashboard*', '/dashboard/billing*', '/dashboard/settings*', '/docs/[[...slug]]', '/editor/[postId]', '/guides', '/guides/[...slug]', '/login*', '/pricing', '/register*'] },
  // Next.js commerce: dynamic pages at the root
  { repo: 'vercel/commerce', sha: 'f7521d57d29f0eb3d23c1399cf9bb299d61fcd21', framework: 'next', routes: ['/', '/[page]', '/product/[handle]', '/search', '/search/[collection]'] },
  // Next.js multi-tenant (subdomains), admin folder private
  { repo: 'vercel/platforms', sha: 'ec12e65709c8263dd3462c4d33261851b8a3157d', framework: 'next', routes: ['/', '/admin*', '/s/[subdomain]'] },
  // Next.js blog with paginated tags
  { repo: 'timlrx/tailwind-nextjs-starter-blog', sha: 'b45bef66b40c63b6f57c15ee8cd090682238df4c', framework: 'next', routes: ['/', '/about', '/blog', '/blog/[...slug]', '/blog/page/[page]', '/projects', '/tags', '/tags/[tag]', '/tags/[tag]/page/[page]'] },
  // Turborepo: the site in apps/nextjs, API route handlers left out
  { repo: 't3-oss/create-t3-turbo', sha: '8f945b7bb3bfb3ca8358d48b1ff0214079bc11ee', framework: 'next', root: 'apps/nextjs', routes: ['/'] },
  // Astro: rest parameters, endpoints (rss.xml.ts, og.png.ts) left out, _components folders skipped
  { repo: 'satnaing/astro-paper', sha: '217c4e3362aa481951a6e1cc8ebde4a468f1074c', framework: 'astro', routes: ['/', '/404', '/about', '/archives', '/posts/[...page]', '/posts/[...slug]', '/search', '/tags', '/tags/[tag]/[...page]'] },
  // Nuxt pages/
  { repo: 'nuxt/movies', sha: '0922223bb4111a4ed317115ee9dbca792760bea8', framework: 'nuxt', routes: ['/', '/[type]', '/[type]/[id]', '/[type]/category/[query]', '/genre/[no]/movie', '/genre/[no]/tv', '/person/[id]', '/search'] },
  // SvelteKit with a literal prefix (@[user])
  { repo: 'sveltejs/realworld', sha: 'df796708040f5200ec572b28ab7f88ecee5794dd', framework: 'sveltekit', routes: ['/', '/article/[slug]', '/editor', '/editor/[slug]', '/login*', '/profile', '/profile/@[user]', '/profile/@[user]/favorites', '/register*', '/settings*'] },
  // Starlight: pages come from its integration and the content, not from files. Nothing can be read from the code:
  // the scanner's safety net (sitemap, home page links) finds them, so the list here must stay empty, never wrong.
  { repo: 'withastro/starlight', sha: 'a1a9a184440b3c1efcc482e407c7c63b6763e6cf', framework: null, routes: [] },
];

const on = process.env.REAL_REPOS === '1';
const cache = process.env.REAL_REPOS_DIR || path.join(os.tmpdir(), 'calque-real-repos');

function fetchAt(repo, sha) {
  const dir = path.join(cache, repo.replace('/', '_') + '@' + sha.slice(0, 12));
  if (fs.existsSync(path.join(dir, '.git'))) return dir;
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q'); git('remote', 'add', 'origin', `https://github.com/${repo}`);
  git('fetch', '-q', '--depth', '1', 'origin', sha); git('checkout', '-q', 'FETCH_HEAD');
  return dir;
}

for (const s of SITES) {
  test(`routes of ${s.repo}`, { skip: on ? false : 'set REAL_REPOS=1 (needs the network)' }, () => {
    const r = readRoutes(fetchAt(s.repo, s.sha));
    const got = r.map((x) => x.route + (x.isPrivate ? '*' : ''));
    if (process.env.PRINT) console.log(s.repo, r.framework, r.root, JSON.stringify(got));
    assert.equal(r.framework || null, s.framework, 'framework');
    assert.equal(r.root || '', s.root || '', 'app folder');
    assert.deepEqual(got, s.routes);
  });
}
