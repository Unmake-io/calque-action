// Lists a site's page routes with their files: from the code (Next.js, Astro, SvelteKit, Nuxt), or from its URLs.
import fs from 'node:fs';
import path from 'node:path';

const PAGE_FILES = ['page.tsx', 'page.ts', 'page.jsx', 'page.js', 'page.mdx'];

// Routes that are part of the product or private flows, not the public site.
// Routes behind sign-in (or that should never be audited as public pages). Common names by default; a project adds its
// own with the private-routes input (PAGEWISE_PRIVATE, comma separated).
const PRIVATE_PREFIXES = ['/app', '/dashboard', '/account', '/settings', '/admin', '/login', '/signin', '/sign-in', '/signup', '/sign-up', '/register', '/auth', '/oauth', '/onboarding', '/invite', '/preview',
  ...(process.env.PAGEWISE_PRIVATE || '').split(',').map((x) => x.trim().replace(/\/$/, '')).filter((x) => x.startsWith('/'))];

// Page routes from the code, for the frameworks whose routes are files. Each convention says where pages live, which
// files are pages and how a file name becomes a URL segment; all of them use [param], [...rest] and [[...optional]]
// (Nuxt and SvelteKit's [[optional]] too). When none applies, the scanner infers routes from the sitemap (inferRoutes).
const SCRIPT = /\.(tsx|ts|jsx|js|mdx)$/;
const CONVENTIONS = [
  // Next.js App Router: a folder per segment, page.* inside; (group) folders, _private and @slots are not URLs.
  { framework: 'next', dirs: ['app', 'src/app'], mode: 'dir', page: (n) => /^page\.(tsx|ts|jsx|js|mdx)$/.test(n), skipDir: (n) => n.startsWith('_') || n.startsWith('@') || n === 'api' },
  // Next.js Pages Router: a file per page, index for the folder; _app, _document, _error and api/ are not pages.
  { framework: 'next', dirs: ['pages', 'src/pages'], mode: 'file', needs: 'next', page: (n) => SCRIPT.test(n) && !n.startsWith('_') && !/\.(test|spec|d)\./.test(n), skipDir: (n) => n === 'api' || n.startsWith('_') },
  // Astro: src/pages, .astro / .md / .mdx / .html files (.ts and .js there are endpoints); _ files are ignored.
  { framework: 'astro', dirs: ['src/pages'], mode: 'file', needs: 'astro', page: (n) => /\.(astro|md|mdx|markdoc|html)$/.test(n) && !n.startsWith('_'), skipDir: (n) => n.startsWith('_') },
  // SvelteKit: a folder per segment, +page.svelte inside; (group) folders; [slug=matcher] params.
  { framework: 'sveltekit', dirs: ['src/routes'], mode: 'dir', needs: '@sveltejs/kit', page: (n) => /^\+page(@[\w-]*)?\.(svelte|md|svx)$/.test(n), skipDir: (n) => n.startsWith('_') },
  // Nuxt: pages/ (app/pages in Nuxt 4), .vue files, index.vue for the folder.
  { framework: 'nuxt', dirs: ['pages', 'app/pages', 'src/pages'], mode: 'file', needs: 'nuxt', page: (n) => /\.vue$/.test(n), skipDir: (n) => n.startsWith('_') || n === 'components' },
];

function deps(repo) {
  try { const p = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')); return { ...p.dependencies, ...p.devDependencies }; } catch { return {}; }
}
// A segment as written in the code, in the shared [param] notation: SvelteKit's [slug=int] loses its matcher, Nuxt's
// [[slug]] (optional) becomes [[...slug]] for the matcher below. Returns null for a segment that is not part of the URL.
function urlSeg(s) {
  if (s.startsWith('(') && s.endsWith(')')) return null;
  return s.replace(/\[([^\]=]+)=[^\]]+\]/g, '[$1]').replace(/^\[\[(?!\.\.\.)([^\]]+)\]\]$/, '[[...$1]]');
}

// In a monorepo the site lives in a sub-folder (web/, apps/web…): with no routes at the root, the usual places are tried,
// names that say "site" first. Files stay relative to the repo root; routes.root says where the app is.
const APP_DIRS = ['web', 'site', 'www', 'website', 'marketing', 'frontend', 'apps/web', 'apps/site', 'apps/www', 'apps/website', 'apps/marketing', 'apps/landing'];
export function readRoutes(repo) {
  const here = readRoutesAt(repo, repo);
  if (here.length) return Object.assign(here, { root: '' });
  const extra = [];
  for (const base of ['apps', 'packages']) try { for (const e of fs.readdirSync(path.join(repo, base), { withFileTypes: true })) if (e.isDirectory()) extra.push(base + '/' + e.name); } catch {}
  for (const sub of [...APP_DIRS, ...extra.filter((x) => !APP_DIRS.includes(x))]) {
    const dir = path.join(repo, sub);
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue;
    const r = readRoutesAt(repo, dir);
    if (r.length) return Object.assign(r, { root: sub });
  }
  return Object.assign(here, { root: '' });
}

function readRoutesAt(repo, appRoot) {
  const d = deps(appRoot);
  const out = [];
  const seen = new Set();
  let framework = null;
  for (const c of CONVENTIONS) {
    if (c.needs && !d[c.needs]) continue;
    // The Pages Router only counts in a Next.js project; the App Router folder counts on its own (older checkouts).
    if (c.framework === 'next' && c.mode === 'dir' && !d.next && !fs.existsSync(path.join(appRoot, 'next.config.js')) && !fs.existsSync(path.join(appRoot, 'next.config.ts')) && !fs.existsSync(path.join(appRoot, 'next.config.mjs'))) {
      // A bare app/ folder without Next.js (Remix, React Router) is not an App Router.
      if (d['@remix-run/react'] || d['react-router'] || d['@react-router/dev']) continue;
    }
    for (const base of c.dirs) {
      const root = path.join(appRoot, base);
      if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue;
      const before = out.length;
      walk(repo, root, [], c, out, seen);
      if (out.length > before) framework = framework || c.framework;
    }
  }
  const sorted = out.sort((a, b) => a.route.localeCompare(b.route));
  sorted.framework = framework;
  return sorted;
}

function walk(repo, dir, segs, c, out, seen) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name === 'node_modules' || c.skipDir(e.name)) continue;
    walk(repo, path.join(dir, e.name), [...segs, e.name], c, out, seen);
  }
  const files = entries.filter((e) => e.isFile() && c.page(e.name)).map((e) => e.name);
  if (c.mode === 'dir') {
    if (files[0]) { add(repo, path.join(dir, files[0]), segs, out, seen); return; }
    // Next.js App Router: a route handler that answers with HTML is a page too (Calque's own home page is app/route.ts
    // serving the designed HTML, 30 Nov 2026: / had left the list). API folders and handlers without HTML stay out.
    if (c.framework === 'next' && !segs.includes('api')) {
      const rh = entries.find((e) => e.isFile() && /^route\.(ts|js|mjs|tsx|jsx)$/.test(e.name));
      if (rh) { let src = ''; try { src = fs.readFileSync(path.join(dir, rh.name), 'utf8'); } catch {}
        if (/export\s+(async\s+)?(function|const)\s+GET\b/.test(src) && /text\/html/.test(src)) add(repo, path.join(dir, rh.name), segs, out, seen); }
    }
    return;
  }
  for (const f of files) {
    const stem = f.replace(/\.[^.]+$/, '');
    add(repo, path.join(dir, f), stem === 'index' ? segs : [...segs, stem], out, seen);
  }
}

function add(repo, file, segs, out, seen) {
  const urlSegs = segs.map(urlSeg).filter((s) => s !== null && s !== '');
  const route = '/' + urlSegs.join('/');
  if (seen.has(route)) return;
  seen.add(route);
  const src = fs.readFileSync(file, 'utf8');
  out.push({
    route,
    file: path.relative(repo, file),
    dynamic: urlSegs.some((s) => s.startsWith('[')),
    isPrivate: PRIVATE_PREFIXES.some((p) => route === p || route.startsWith(p + '/')),
    // Next.js declares titles in code (metadata); elsewhere the head is written in the page or its layout, so the
    // page is assumed to have one and the scan judges the result.
    hasMetadata: /\.(tsx|ts|jsx|js|mdx)$/.test(file) && /[\\/](page\.|pages[\\/])/.test(file) ? /export\s+(const\s+metadata|async\s+function\s+generateMetadata|function\s+generateMetadata)|<Head\b|next\/head/.test(src) : true,
    hasStaticParams: /generateStaticParams|getStaticPaths|entries\s*=|export\s+(const|function)\s+entries|prerender/.test(src),
    matcher: toRegex(urlSegs),
    specificity: specificity(urlSegs),
  });
}
const specificity = (urlSegs) => urlSegs.reduce((n, s) => n + (s.startsWith('[[...') ? 0 : s.startsWith('[...') ? 1 : s.startsWith('[') ? 2 : 3), 0) * 10 + urlSegs.length;

// Routes inferred from the site's own URLs when the code gives none (any framework, or a static site). Under one
// folder, siblings that have at most a couple of sub-pages each are items of one template when there are at least 8 of
// them (fewer cost no more to scan one by one): they become /folder/[slug], and their own sub-pages follow
// (/vendors/[slug]/alternatives). A sibling with several sub-pages of its own (/vendors/category) is a section and
// stays as it is. There is no source file: findings point to the page and its selectors.
const MIN_ITEMS = 8;
export function inferRoutes(paths) {
  const root = { kids: new Map(), page: false };
  for (const p of new Set(['/', ...paths])) {
    let n = root;
    for (const seg of p.split('/').filter(Boolean)) { if (!n.kids.has(seg)) n.kids.set(seg, { kids: new Map(), page: false }); n = n.kids.get(seg); }
    n.page = true;
  }
  const merge = (a, b) => { a.page = a.page || b.page; for (const [k, v] of b.kids) a.kids.set(k, a.kids.has(k) ? merge(a.kids.get(k), v) : v); return a; };
  const out = [];
  const visit = (n, segs, depth) => {
    if (n.page) out.push(segs);
    const items = depth > 0 ? [...n.kids].filter(([, c]) => c.kids.size < 3) : [];
    let kids = [...n.kids];
    if (items.length >= MIN_ITEMS) {
      const param = `[${segs.filter((s) => s.startsWith('[')).length ? 'slug' + (segs.filter((s) => s.startsWith('[')).length + 1) : 'slug'}]`;
      const merged = items.reduce((m, [, c]) => merge(m, c), { kids: new Map(), page: false });
      kids = [...kids.filter(([k]) => !items.some(([i]) => i === k)), [param, merged]];
    }
    for (const [k, c] of kids) visit(c, [...segs, k], depth + 1);
  };
  visit(root, [], 0);
  return out.map((segs) => {
    const route = '/' + segs.join('/');
    const dynamic = segs.some((s) => s.startsWith('['));
    return { route, file: '', inferred: true, dynamic, isPrivate: PRIVATE_PREFIXES.some((x) => route === x || route.startsWith(x + '/')), hasMetadata: true, hasStaticParams: false, matcher: toRegex(segs), specificity: specificity(segs) };
  }).sort((a, b) => a.route.localeCompare(b.route));
}

function toRegex(segs) {
  let re = '';
  for (const s of segs) {
    if (s.startsWith('[[...')) re += '(?:/.*)?';
    else if (s.startsWith('[...')) re += '/.+';
    else if (s.startsWith('[')) re += '/[^/]+';
    else re += '/' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return '^' + (re || '/') + '/?$';
}

export function matchRoute(routes, pathname) {
  const p = pathname === '' ? '/' : pathname;
  const hits = routes.filter((r) => new RegExp(r.matcher).test(p));
  hits.sort((a, b) => b.specificity - a.specificity);
  return hits[0] || null;
}
