// Turns raw scan output into Calque data: page tree, page settings, issues (deterministic rules only).
// usage: node analyze.mjs <repoDir> <outDir>
import { codeRedirects } from './site-settings.mjs';
import { aiDirectives } from './agent-ready.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fingerprint } from './fingerprint.mjs';
import { buildSourceIndex } from './source-index.mjs';
import { langChecks, langFolders } from './i18n.mjs';

const [repo, outDir] = process.argv.slice(2);
const raw = JSON.parse(fs.readFileSync(path.join(outDir, 'raw.json'), 'utf8'));
const pages = raw.pages.filter((p) => !p.error);
const REVIEW = !!raw.review;
const prodHost = (() => { try { return new URL(process.env.PAGEWISE_PRODUCTION_URL || raw.origin).host; } catch { return ''; } })();
const isProd = !REVIEW && /^prod/i.test(process.env.PAGEWISE_ENVIRONMENT || 'production');

// ---------- source hints (grep, no AI) ----------
// Source folders and files of the usual frameworks (Next.js, Astro, SvelteKit, Nuxt, Remix, plain sites); build output
// and dependencies are left out.
const ROOT = raw.appRoot || ''; // the site's folder in a monorepo (web/, apps/web…), '' at the root
const inRoot = (f) => (ROOT ? ROOT + '/' : '') + f;
const SRC_DIRS = ['app', 'src', 'components', 'lib', 'pages', 'layouts', 'styles', 'assets', 'content'].map(inRoot).filter((d) => fs.existsSync(path.join(repo, d)));
if (!SRC_DIRS.length) SRC_DIRS.push(ROOT || '.');
const SRC_INCLUDE = ['css', 'scss', 'tsx', 'ts', 'jsx', 'js', 'mjs', 'astro', 'svelte', 'vue', 'html', 'md', 'mdx'].map((e) => `--include=*.${e}`);
const SRC_EXCLUDE = ['node_modules', '.next', 'dist', 'build', 'out', '.svelte-kit', '.nuxt', '.output', '.astro', '.vercel', 'coverage'].map((d) => `--exclude-dir=${d}`);
// Routes inferred from URLs have no file: a static page whose heading appears in exactly one source file gets that file.
function fileOfText(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length < 8) return '';
  try {
    const hits = execFileSync('grep', ['-rlF', ...SRC_INCLUDE, ...SRC_EXCLUDE, '-e', t.slice(0, 80), ...SRC_DIRS], { cwd: repo, encoding: 'utf8', maxBuffer: 1e7 }).split('\n').filter(Boolean).map((f) => f.replace(/^\.\//, ''));
    return hits.length === 1 ? hits[0] : '';
  } catch { return ''; }
}
for (const r of raw.routes) if (r.inferred && !r.dynamic) {
  const pg = raw.pages.find((p) => p.route === r.route && !p.error);
  const f = pg && (fileOfText((pg.h1 || [])[0]) || fileOfText(pg.title));
  if (f) { r.file = f; r.fileFrom = 'text'; }
}
const routeInfo = new Map([...(raw.privateRoutes || []).map((r) => [r.route, r]), ...raw.routes.map((r) => [r.route, r])]);

const grepCache = new Map();
function grep(pattern) {
  if (grepCache.has(pattern)) return grepCache.get(pattern);
  let out = [];
  try {
    out = execFileSync('grep', ['-rnE', ...SRC_INCLUDE, ...SRC_EXCLUDE, '-e', pattern, ...SRC_DIRS], { cwd: repo, encoding: 'utf8', maxBuffer: 1e7 })
      .split('\n').filter(Boolean).slice(0, 3).map((l) => { const [f, n, ...rest] = l.split(':'); return { file: f, line: Number(n), code: rest.join(':').trim().slice(0, 140) }; });
  } catch { out = []; }
  grepCache.set(pattern, out);
  return out;
}
function hintsFor(selector, summary) {
  const hints = [];
  const classes = [...(selector || '').matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]).filter((c) => !/^(available|active|open)$/.test(c));
  for (const c of classes.slice(-2).reverse()) {
    const h = grep(`\\.${c}([^a-zA-Z0-9_-]|$)`).filter((x) => x.file.endsWith('.css'));
    if (h.length) { hints.push(...h.slice(0, 2)); break; }
  }
  const fg = summary && summary.match(/foreground color: (#[0-9a-f]{6})/i);
  if (fg && hints.length < 2) {
    const v = grep(`--[a-zA-Z0-9-]+: *${fg[1]}`).filter((x) => x.file.endsWith('.css'));
    hints.push(...(v.length ? v : grep(fg[1]).filter((x) => x.file.endsWith('.css'))).slice(0, 1));
  }
  return hints.slice(0, 2);
}

const fileHint = (url) => { try { const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '').replace(/[-_.][0-9a-f]{8,}(?=\.)/, ''); return name.length > 3 ? grep(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).slice(0, 1) : []; } catch { return []; } };

// ---------- links graph ----------
const inbound = new Map();
for (const p of pages) for (const l of p.links || []) if (l !== p.path) { if (!inbound.has(l)) inbound.set(l, new Set()); inbound.get(l).add(p.path); }

// ---------- issues ----------
const issues = []; // {id, kind, severity, title, detail, pages[], selector, file, hints[], expected}
let n = 0;
const add = (o) => issues.push({ id: 'i' + (++n), ...o });
const pl = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;

const sitemapFile = ['app/sitemap.ts', 'app/sitemap.js', 'app/sitemap.xml', 'public/sitemap.xml', 'src/app/sitemap.ts', 'static/sitemap.xml', 'src/pages/sitemap.xml.ts', 'src/routes/sitemap.xml/+server.ts', 'astro.config.mjs', 'nuxt.config.ts'].map(inRoot).find((f) => fs.existsSync(path.join(repo, f))) || 'the sitemap';
const robotsFile = ['app/robots.ts', 'app/robots.js', 'public/robots.txt', 'src/app/robots.ts', 'static/robots.txt', 'src/pages/robots.txt.ts'].map(inRoot).find((f) => fs.existsSync(path.join(repo, f))) || 'robots.txt';
const linkHints = (target) => grep(`href=[{"'\`]*${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\`#?]`).slice(0, 2);

// SEO + structure, per page
const byTitle = {}, byDesc = {};
const noindexPage = (p) => /noindex/i.test(p.robots || '') || (!REVIEW && /noindex/i.test(p.xRobots || ''));
for (const p of pages) {
  if (p.redirected || p.signedIn || noindexPage(p)) continue;
  if (p.title) (byTitle[p.title] ||= []).push(p.path);
  if (p.description) (byDesc[p.description] ||= []).push(p.path);
}
const perPageStart = issues.length;
// A page that sends signed-out visitors to the sign-in page is a private page doing its job, not a redirect to fix.
const LOGIN_PATH = (() => { try { return process.env.PAGEWISE_LOGIN_URL ? new URL(process.env.PAGEWISE_LOGIN_URL, raw.origin).pathname : null; } catch { return null; } })();
const toSignIn = (to) => { let path = to; try { const u = new URL(to, raw.origin); if (u.host !== new URL(raw.origin).host) return false; path = u.pathname; } catch {} return path === LOGIN_PATH || /^\/(login|signin|sign-in|auth)(\/|$)/.test(path || ''); };
for (const p of pages) {
  if (p.signedIn) continue; // product pages: no SEO, sitemap or sharing rules, only accessibility, design and performance
  const file = routeInfo.get(p.route)?.file;
  if (p.redirected && !toSignIn(p.finalPath)) {
    add({ kind: 'Structure', severity: 'medium', title: `Route ${p.path} redirects to ${p.finalPath}`, detail: `${file} exists but renders nothing: it only redirects. If that is intended, a redirect in the site's config (next.config, vercel.json, netlify.toml, _redirects) is clearer; otherwise the page is dead.`, pages: [p.path], file, expected: 'Redirect declared in config, or the file removed' });
    continue;
  }
  const noindex = /noindex/i.test(p.robots || '') || (!REVIEW && /noindex/i.test(p.xRobots || ''));
  // A noindex page (unsubscribe, a connect or welcome step, a page reached from an email) is not for search engines or
  // visitors browsing the site: no description, title, H1, sitemap or orphan rules.
  if (noindex) continue;
  if (!p.description) add({ kind: 'SEO', severity: 'high', title: 'Missing meta description', pages: [p.path], file, expected: 'A unique description of 70 to 160 characters' });
  else if (p.description.length < 70 || p.description.length > 165) add({ kind: 'SEO', severity: 'low', title: `Meta description is ${p.description.length} characters`, detail: `"${p.description}"`, pages: [p.path], file, expected: 'Between 70 and 160 characters' });
  if (p.title && p.title.length > 65) add({ kind: 'SEO', severity: 'low', title: `Title is ${p.title.length} characters, truncated in Google`, detail: `"${p.title}"`, pages: [p.path], file, expected: '65 characters max' });
  if (!p.canonical && !noindex) add({ kind: 'SEO', severity: 'medium', title: 'No canonical tag', pages: [p.path], file, expected: 'link rel="canonical" pointing to the page URL' });
  if ((p.h1 || []).length !== 1) add({ kind: 'SEO', severity: 'medium', title: `${(p.h1 || []).length} H1 headings on the page`, pages: [p.path], file, expected: 'Exactly one H1' });
  if (!p.inSitemap && !noindex && raw.site?.sitemapFound !== false) add({ kind: 'Indexing', severity: 'medium', title: 'Indexable page missing from the sitemap', pages: [p.path], file: sitemapFile, expected: 'Listed in the sitemap, or marked noindex' });
  // Orphans need the whole link graph: only judged on full scans.
  if (!raw.partial && !p.route.includes('[') && !(inbound.get(p.path)?.size) ) add({ kind: 'Structure', severity: noindex ? 'low' : 'medium', title: 'Orphan page: no internal links', detail: 'None of the scanned pages link to it. Visitors only find it if they know the URL.', pages: [p.path], file, expected: 'At least one link from the nav, the footer or a related page' });
}
// The same per-page finding on 3 pages or more usually has one cause (a layout, a shared metadata helper): one issue.
{
  const GROUP = /^(No canonical tag|Missing meta description|Indexable page missing from the sitemap|\d+ H1 headings on the page)$/;
  const mine = issues.splice(perPageStart), byT = new Map();
  for (const i of mine) { if (GROUP.test(i.title)) { if (!byT.has(i.title)) byT.set(i.title, []); byT.get(i.title).push(i); } }
  for (const i of mine) {
    const g = byT.get(i.title);
    if (!g || g.length < 3) { issues.push(i); continue; }
    if (g[0] !== i) continue;
    const files = [...new Set(g.map((x) => x.file).filter(Boolean))];
    const layout = ['app/layout.tsx', 'app/layout.jsx', 'src/app/layout.tsx', 'src/layouts/Layout.astro', 'src/routes/+layout.svelte', 'app.vue', 'layouts/default.vue'].map(inRoot).find((f) => fs.existsSync(path.join(repo, f)));
    issues.push({ ...i, title: `${i.title} on ${g.length} pages`, pages: g.flatMap((x) => x.pages), detail: `${g.length} pages share this. It is usually set in one place for every page${layout ? ` (${layout})` : ''}, with a page-level value where needed.`, file: i.file === sitemapFile ? sitemapFile : layout || files[0], files: files.slice(0, 20) });
  }
}
if (!raw.partial) for (const [t, ps] of Object.entries(byTitle)) if (ps.length > 1) add({ kind: 'SEO', severity: 'high', title: 'Duplicate title across pages', detail: `"${t}"`, pages: ps, expected: 'A unique title per page' });
if (!raw.partial) for (const [d, ps] of Object.entries(byDesc)) if (ps.length > 1) add({ kind: 'SEO', severity: 'medium', title: `Same meta description on ${ps.length} pages`, detail: `"${d.slice(0, 120)}…"`, pages: ps, expected: 'A description specific to each page' });

// ---------- Mobile: each page narrowed to 375 px in the scan (scan.mjs `mobile`) ----------
{
  const mob = pages.filter((p) => p.mobile);
  const layoutFile = ['app/layout.tsx', 'app/layout.jsx', 'src/app/layout.tsx', 'pages/_document.tsx', 'pages/_app.tsx', 'src/layouts/Layout.astro', 'src/app.html', 'app.vue', 'nuxt.config.ts', 'index.html'].map(inRoot).find((f) => fs.existsSync(path.join(repo, f)));
  const noVp = mob.filter((p) => !/width\s*=\s*device-width/i.test(p.mobile.viewport || ''));
  if (noVp.length) add({ kind: 'Mobile', severity: 'high', title: noVp.length === mob.length ? 'No mobile viewport: phones show the desktop page zoomed out' : `No mobile viewport on ${pl(noVp.length, 'page')}`, detail: 'Without width=device-width, phones lay the page out at about 980 px and shrink it: text is tiny and Google rates the page as not mobile-friendly.', pages: noVp.map((p) => p.path), file: layoutFile, hints: grep('name=["\']viewport').slice(0, 1), expected: '<meta name="viewport" content="width=device-width, initial-scale=1"> in the root layout', rule: 'mobile-viewport' });
  const noZoom = mob.filter((p) => /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*(0?\.\d+|1(\.0+)?)\b/i.test(p.mobile.viewport || ''));
  if (noZoom.length) add({ kind: 'Mobile', severity: 'medium', title: 'Zoom is blocked on mobile', detail: `The viewport says "${noZoom[0].mobile.viewport}". People who need larger text cannot pinch to zoom (WCAG 1.4.4).`, pages: noZoom.map((p) => p.path), file: layoutFile, hints: grep('user-scalable|maximum-scale').slice(0, 1), expected: 'No user-scalable=no and no maximum-scale under 2 in the viewport', rule: 'mobile-zoom' });
  // Elements reaching past the right edge, grouped by selector across pages.
  const over = new Map();
  for (const p of mob) for (const o of p.mobile.overflow || []) { if (!over.has(o.s)) over.set(o.s, { ...o, pages: [] }); const x = over.get(o.s); if (!x.pages.includes(p.path)) x.pages.push(p.path); }
  for (const o of [...over.values()].sort((a, b) => b.pages.length - a.pages.length).slice(0, 5)) add({ kind: 'Mobile', severity: 'high', title: `The page scrolls sideways on mobile: ${o.s} is ${o.width} px wide`, detail: `At 375 px, this element reaches ${o.right} px${o.text ? ` ("${o.text}")` : ''}: the whole page can be dragged sideways and looks broken.`, pages: o.pages, selector: o.s, hints: hintsFor(o.s), expected: 'Fits in 375 px: max-width: 100%, flex-wrap, a smaller fixed width under a breakpoint, or overflow-x: auto on the element that must scroll (a table, a code block)', rule: 'mobile-overflow' });
  // Tap targets too small and too close to another one.
  const taps = new Map();
  for (const p of mob) for (const t of p.mobile.small || []) { if (!taps.has(t.s)) taps.set(t.s, { ...t, pages: [], n: 0 }); const x = taps.get(t.s); x.n++; if (!x.pages.includes(p.path)) x.pages.push(p.path); }
  const tapList = [...taps.values()].sort((a, b) => b.pages.length - a.pages.length);
  for (const t of tapList.slice(0, 6)) add({ kind: 'Mobile', severity: 'medium', title: `Tap target too small: ${t.s} is ${t.w}×${t.h} px`, detail: `${t.n > t.pages.length ? `${t.n} of them. ` : ''}${t.text ? `"${t.text}". ` : ''}Under 24×24 px with another target next to it: on a phone, people tap the wrong one.`, pages: t.pages, selector: t.s, hints: hintsFor(t.s), expected: 'At least 24×24 px (44×44 px is better), or 24 px of space around it: padding or min-height / min-width', rule: 'tap-target' });
  // Legible text: Lighthouse's rule, at least 60% of the page's text in 12 px or more.
  const tinyPages = mob.filter((p) => p.mobile.textChars > 200 && p.mobile.tinyChars / p.mobile.textChars > 0.4);
  if (tinyPages.length) {
    const els = new Map(); for (const p of tinyPages) for (const e of p.mobile.tiny || []) { const x = els.get(e.s) || { ...e, chars: 0 }; x.chars += e.chars; els.set(e.s, x); }
    const top = [...els.values()].sort((a, b) => b.chars - a.chars);
    add({ kind: 'Mobile', severity: 'medium', title: `Most of the text is under 12 px on mobile (${pl(tinyPages.length, 'page')})`, detail: `More than 40% of the text is smaller than 12 px at 375 px wide. Mostly: ${top.slice(0, 3).map((e) => `${e.s} (${e.size})`).join(', ')}.`, pages: tinyPages.map((p) => p.path), selector: top[0]?.s, hints: hintsFor(top[0]?.s), expected: 'Body text of 16 px on mobile, nothing under 12 px', rule: 'small-text' });
  }
}

// ---------- Indexing: what search engines are told, and whether it holds ----------
const site = raw.site || {};
const checked = site.checked || {};
const live0 = pages.filter((p) => !p.redirected && !p.signedIn);
const isNoindex = (p) => /noindex/i.test(p.robots || '') || (!REVIEW && /noindex/i.test(p.xRobots || ''));
if (site.robotsBlocksAll && !REVIEW) add({ kind: 'Indexing', severity: 'high', title: 'robots.txt blocks every search engine', detail: '"User-agent: *" is followed by "Disallow: /": no page of the site can be crawled.', pages: ['/'], file: robotsFile, expected: 'Disallow only private paths (/app, /api…), or nothing', rule: 'robots-blocks-all' });
const hidden = live0.filter(isNoindex);
if (isProd && live0.length >= 5 && hidden.length / live0.length > 0.5) add({ kind: 'Indexing', severity: 'high', title: `Most of the production site is set to noindex (${hidden.length} of ${live0.length} pages)`, detail: 'Usually a staging setting left on in production (a NOINDEX environment variable, a robots meta in the root layout, an X-Robots-Tag header).', pages: hidden.map((p) => p.path), hints: grep('noindex').slice(0, 2), expected: 'index on public pages in production; noindex only on previews', rule: 'site-noindex' });
else {
  const contradict = hidden.filter((p) => p.inSitemap);
  if (contradict.length) add({ kind: 'Indexing', severity: 'high', title: `Pages in the sitemap are set to noindex (${contradict.length})`, detail: 'The sitemap asks search engines to index them, the page tells them not to. One of the two is wrong.', pages: contradict.map((p) => p.path), file: sitemapFile, hints: grep('noindex').slice(0, 1), expected: 'Indexed and in the sitemap, or noindex and out of it', rule: 'sitemap-noindex' });
}
const smChecked = Object.entries(checked).filter(([, c]) => c.fromSitemap);
const smMissing = smChecked.filter(([, c]) => c.status === 404 || c.status === 410);
const smRedirect = smChecked.filter(([, c]) => c.chain?.length);
const smFailing = smChecked.filter(([, c]) => c.status === 0 || c.status >= 500);
const smNoindex = smChecked.filter(([, c]) => c.status === 200 && !REVIEW && /noindex/i.test((c.xRobots || '') + ' ' + (c.robots || '')));
// Canonical of a sitemap URL read from its head: another domain, or another page (the sitemap should list the canonical).
const canonOf = (c) => { try { return new URL(c.canonical, c.final); } catch { return null; } };
const smCanon = smChecked.filter(([p, c]) => { if (c.status !== 200 || !c.canonical) return false; const u = canonOf(c); return u && (u.host !== prodHost || (u.pathname.replace(/\/$/, '') || '/') !== p); });
// Many items of one template failing the same way is one fix: name the template.
const byTpl = (list) => { const m = new Map(); for (const [, c] of list) if (c.route?.includes('[')) m.set(c.route, (m.get(c.route) || 0) + 1); return [...m].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]); };
const tplNote = (list) => { const t = byTpl(list); return t.length ? ` (${t.map(([r, n]) => `${pl(n, 'item')} of ${r}`).join(', ')})` : ''; };
const ex = (list) => list.slice(0, 5).map(([p, c]) => p + (c.chain?.length ? ' → ' + new URL(c.final).pathname : '')).join(' · ') + tplNote(list);
if (smMissing.length) add({ kind: 'Indexing', severity: 'high', title: `Sitemap lists ${pl(smMissing.length, 'page')} that do not exist`, detail: ex(smMissing), pages: smMissing.map(([p]) => p), file: sitemapFile, expected: 'Only URLs that answer 200', rule: 'sitemap-404' });
if (smRedirect.length) add({ kind: 'Indexing', severity: 'medium', title: `Sitemap lists ${pl(smRedirect.length, 'redirecting URL')}`, detail: ex(smRedirect), pages: smRedirect.map(([p]) => p), file: sitemapFile, expected: 'The final URL of each page, not the one that redirects', rule: 'sitemap-redirect' });
if (smFailing.length) add({ kind: 'Indexing', severity: 'medium', title: `Sitemap URLs failing (${smFailing.length})`, detail: smFailing.slice(0, 5).map(([p, c]) => `${p} ${c.status || 'no answer'}`).join(' · '), pages: smFailing.map(([p]) => p), file: sitemapFile, expected: 'Every sitemap URL answers 200', rule: 'sitemap-error' });
if (smNoindex.length) add({ kind: 'Indexing', severity: 'high', title: `Sitemap URLs set to noindex (${smNoindex.length})`, detail: ex(smNoindex), pages: smNoindex.map(([p]) => p), file: sitemapFile, expected: 'No noindex (robots meta or X-Robots-Tag) on pages listed in the sitemap', rule: 'sitemap-noindex-header' });
if (smCanon.length && !REVIEW) add({ kind: 'Indexing', severity: 'medium', title: `Sitemap URLs whose canonical is another page (${smCanon.length})`, detail: smCanon.slice(0, 5).map(([p, c]) => { const u = canonOf(c); return `${p} → ${u.host === prodHost ? u.pathname : u.href}`; }).join(' · ') + tplNote(smCanon) + '. Search engines index the canonical, not the URL in the sitemap.', pages: smCanon.map(([p]) => p), file: sitemapFile, expected: 'Each sitemap URL is its own canonical', rule: 'sitemap-canonical' });
const otherHosts = Object.entries(site.sitemapHosts || {}).filter(([h]) => h !== prodHost);
// robots.txt naming a sitemap on another domain (example.com, a staging host): Site settings said so, Optimize said
// "All clear" (persona vibe 10). One finding, read by both.
const smElsewhere = (site.settings?.sitemap?.declared ? site.settings.sitemap.files || [] : []).filter((u) => { try { return new URL(u).host !== prodHost; } catch { return false; } });
if (smElsewhere.length && !otherHosts.length && !REVIEW) add({ kind: 'Indexing', severity: 'high', title: `robots.txt points to a sitemap on another domain: ${new URL(smElsewhere[0]).host}`, detail: `${smElsewhere.slice(0, 3).join(' · ')}. Search engines read the sitemap of ${prodHost} from robots.txt: this one is not on your site.`, pages: ['/'], file: sitemapFile, hints: grep(new URL(smElsewhere[0]).host.replace(/\./g, '\\.')).slice(0, 2), expected: `Sitemap: https://${prodHost}/sitemap.xml in robots.txt`, rule: 'sitemap-host' });
if (otherHosts.length && !REVIEW) add({ kind: 'Indexing', severity: 'high', title: `Sitemap lists URLs on another domain: ${otherHosts.map(([h]) => h).join(', ')}`, detail: otherHosts.map(([h, n]) => `${pl(n, 'URL')} on ${h}`).join(' · ') + `. Search engines ignore sitemap URLs outside ${prodHost}.`, pages: ['/'], file: sitemapFile, hints: grep(otherHosts[0][0].replace(/\./g, '\\.')).slice(0, 2), expected: `Every URL on https://${prodHost}`, rule: 'sitemap-host' });
// a sitemap listing another domain is said by the issue above, not as "no sitemap" too (persona vibe 8: Optimize and
// Site settings disagreed)
if (!otherHosts.length && !smElsewhere.length && site.sitemapFound === false && !raw.partial) add({ kind: 'Indexing', severity: 'medium', title: 'No sitemap found', detail: 'Neither robots.txt nor /sitemap.xml points to one.', pages: ['/'], expected: 'app/sitemap.ts, declared in robots.txt', rule: 'no-sitemap' });
// Languages (4 Dec 2026, i18n.mjs): hreflang alternates, x-default, return links, <html lang> per language folder and
// each language in the sitemap, from the rendered pages and the heads of the sitemap URLs read above.
{
  const ent = new Map();
  for (const [p, c] of Object.entries(checked).filter(([, c]) => c.fromSitemap || c.read)) ent.set(p, { path: p, status: c.status, noindex: /noindex/i.test((c.xRobots || '') + ' ' + (c.robots || '')), inSitemap: !!c.fromSitemap, lang: c.status === 200 ? (c.lang || '') : undefined, hreflang: c.status === 200 ? (c.hreflang || []) : undefined });
  for (const p of live0) ent.set(p.path, { path: p.path, status: p.status || 200, noindex: isNoindex(p), inSitemap: !!p.inSitemap, lang: p.lang ?? undefined, hreflang: Array.isArray(p.hreflang) ? p.hreflang : undefined });
  const head = grep('hreflang|alternates\\s*:|languages\\s*:').slice(0, 2);
  const layout = ['app/layout.tsx', 'app/layout.jsx', 'src/app/layout.tsx', 'app/[lang]/layout.tsx', 'app/[locale]/layout.tsx', 'pages/_document.tsx', 'src/layouts/Layout.astro', 'src/app.html', 'app.vue', 'nuxt.config.ts'].map(inRoot).find((f) => fs.existsSync(path.join(repo, f)));
  for (const i of langChecks([...ent.values()], { host: prodHost, sitemapRead: site.sitemapFound !== false })) {
    add({ kind: 'Indexing', ...i, ...(i.rule === 'sitemap-language' ? { file: sitemapFile } : head.length ? { hints: head } : layout ? { file: layout } : {}) });
  }
}
// Internal links, grouped by target: one broken target is one fix, wherever it is linked from.
for (const [target, c] of Object.entries(checked)) {
  if (!c.from?.length) continue;
  if (c.status === 404 || c.status === 410) add({ kind: 'Indexing', severity: 'high', title: `Broken link to ${target}`, detail: `Linked from ${pl(c.from.length, 'page')}, answers ${c.status}.`, pages: c.from, selector: `a[href="${target}"]`, hints: linkHints(target), expected: 'Link to an existing page, or remove it', rule: 'broken-link' });
  else if (c.chain?.length && !target.startsWith('/api/') && !toSignIn(c.final)) {
    const fin = (() => { try { const u = new URL(c.final); return u.host === new URL(raw.origin).host ? u.pathname : c.final; } catch { return c.final; } })();
    add({ kind: 'Indexing', severity: 'low', title: `Links go through a redirect: ${target} → ${fin}`, detail: `Linked from ${pl(c.from.length, 'page')}.` + (c.chain.length > 1 ? ` ${c.chain.length} redirects in a row.` : ''), pages: c.from, selector: `a[href="${target}"]`, hints: linkHints(target), expected: `Link straight to ${fin}`, rule: 'link-redirect', from: target, to: fin });
  }
}
// Redirect chains (two hops or more) wherever they were met.
const chains = new Map();
for (const p of pages) if ((p.hops || []).length > 1) chains.set(p.path, [...p.hops.map((h) => new URL(h).pathname), p.finalPath]);
for (const [p, c] of Object.entries(checked)) if ((c.chain || []).length > 1) chains.set(p, [...c.chain.map((h) => new URL(h).pathname), (() => { try { return new URL(c.final).pathname; } catch { return c.final; } })()]);
for (const [p, ch] of chains) add({ kind: 'Indexing', severity: 'medium', title: `Redirect chain: ${ch.join(' → ')}`, detail: `${ch.length - 1} redirects before the page. Each one slows visitors and dilutes search ranking.`, pages: [p], hints: grep(ch[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter((x) => /next\.config|vercel\.json|middleware|proxy/.test(x.file)).slice(0, 2), expected: `One redirect, straight to ${ch[ch.length - 1]}`, rule: 'redirect-chain' });
// Canonicals pointing elsewhere.
const canonOther = new Map(), canonPage = [];
for (const p of live0) {
  if (!p.canonical || isNoindex(p)) continue;
  let u; try { u = new URL(p.canonical); } catch { continue; }
  if (u.host !== prodHost) { if (!canonOther.has(u.host)) canonOther.set(u.host, []); canonOther.get(u.host).push(p.path); }
  else if ((u.pathname.replace(/\/$/, '') || '/') !== p.path && !p.route.includes('[')) canonPage.push([p.path, u.pathname]);
}
for (const [h, ps] of canonOther) add({ kind: 'Indexing', severity: 'high', title: `Canonical points to another domain: ${h}`, detail: `${pl(ps.length, 'page')} tell search engines that the real page lives on ${h}.`, pages: ps, hints: grep(h.replace(/\./g, '\\.')).slice(0, 2), expected: `Canonical on https://${prodHost}`, rule: 'canonical-host' });
if (canonPage.length) add({ kind: 'Indexing', severity: 'low', title: `Canonical points to another page on ${pl(canonPage.length, 'page')}`, detail: canonPage.slice(0, 5).map(([a, b]) => `${a} → ${b}`).join(' · ') + '. Fine for duplicates, a mistake for real pages: they will not appear in search.', pages: canonPage.map(([a]) => a), expected: 'Each page canonical to itself unless it duplicates another', rule: 'canonical-other' });

// ---------- Security: headers, transport, exposed files, secrets in client code, cookies before consent ----------
const secHint = (re) => ['next.config.ts', 'next.config.js', 'next.config.mjs', 'vercel.json', 'middleware.ts', 'proxy.ts', 'src/middleware.ts', 'netlify.toml', 'public/_headers', '_headers', 'static/_headers', 'astro.config.mjs', 'svelte.config.js', 'src/hooks.server.ts', 'nuxt.config.ts'].map(inRoot).filter((f) => fs.existsSync(path.join(repo, f))).map((f) => {
  const lines = fs.readFileSync(path.join(repo, f), 'utf8').split('\n'); const n = lines.findIndex((l) => re.test(l));
  return n >= 0 ? { file: f, line: n + 1, code: lines[n].trim().slice(0, 140) } : null;
}).filter(Boolean).slice(0, 2);
const headerWhere = () => { const h = secHint(/headers\s*\(|"headers"|\.headers\.set/); return h.length ? h : secHint(/./).slice(0, 1).map((x) => ({ ...x, line: 1, code: 'add a headers() entry for all routes' })); };
if (isProd) {
  const withHdr = live0.filter((p) => p.headers && p.status === 200);
  const missing = (name, test = (v) => !!v) => withHdr.filter((p) => !test(p.headers[name], p.headers)).map((p) => p.path);
  const site = (ps) => (ps.length === withHdr.length ? 'every page' : `${pl(ps.length, 'page')}`);
  const sec = site;
  const hsts = missing('strict-transport-security', (v) => v && (+(v.match(/max-age=(\d+)/i)?.[1] || 0)) >= 15552000);
  if (hsts.length) add({ kind: 'Security', severity: 'medium', title: `HSTS missing or shorter than 6 months on ${sec(hsts)}`, detail: 'Strict-Transport-Security tells browsers to always use HTTPS, so a first visit cannot be downgraded.', pages: hsts, hints: headerWhere(), expected: 'Strict-Transport-Security: max-age=63072000; includeSubDomains; preload', rule: 'hsts' });
  const csp = (h) => h['content-security-policy'] || '';
  const noCsp = withHdr.filter((p) => !csp(p.headers)).map((p) => p.path);
  if (noCsp.length) { const ro = withHdr.filter((p) => !csp(p.headers) && p.headers['content-security-policy-report-only']).length;
    add({ kind: 'Security', severity: 'medium', title: `No Content-Security-Policy on ${sec(noCsp)}`, detail: (ro ? 'Only a report-only policy is sent, so nothing is enforced. ' : '') + 'A CSP limits which scripts can run, the main defence against injected scripts (XSS).', pages: noCsp, hints: headerWhere(), expected: "Content-Security-Policy with at least default-src 'self', script-src with nonces or hashes, frame-ancestors 'self', object-src 'none'", rule: 'csp-missing' }); }
  const weak = withHdr.filter((p) => { const c = csp(p.headers); const src = (c.match(/script-src([^;]*)/) || c.match(/default-src([^;]*)/) || [])[1] || ''; return c && /'unsafe-inline'/.test(src) && !/'nonce-|'sha(256|384|512)-|'strict-dynamic'/.test(src); }).map((p) => p.path);
  if (weak.length) add({ kind: 'Security', severity: 'low', title: `CSP allows any inline script on ${sec(weak)}`, detail: "script-src has 'unsafe-inline' without nonces or hashes, so the policy does not stop injected scripts.", pages: weak, hints: secHint(/unsafe-inline/), expected: "Nonces or hashes for inline scripts (Next.js supports CSP nonces in middleware), no 'unsafe-inline'", rule: 'csp-unsafe-inline' });
  const frame = withHdr.filter((p) => !/frame-ancestors/.test(csp(p.headers)) && !/deny|sameorigin/i.test(p.headers['x-frame-options'] || '')).map((p) => p.path);
  if (frame.length) add({ kind: 'Security', severity: 'medium', title: `Pages can be framed by any site on ${sec(frame)}`, detail: 'Without X-Frame-Options or a CSP frame-ancestors rule, another site can load the page in a hidden frame and trick visitors into clicking (clickjacking).', pages: frame, hints: headerWhere(), expected: "X-Frame-Options: SAMEORIGIN, or CSP frame-ancestors 'self' (list the domains that may embed it, if any)", rule: 'clickjacking' });
  const sniff = missing('x-content-type-options', (v) => /nosniff/i.test(v || ''));
  if (sniff.length) add({ kind: 'Security', severity: 'low', title: `X-Content-Type-Options missing on ${sec(sniff)}`, detail: 'Browsers may guess file types and run a file as a script.', pages: sniff, hints: headerWhere(), expected: 'X-Content-Type-Options: nosniff', rule: 'nosniff' });
  const ref = missing('referrer-policy', (v) => v && !/unsafe-url|no-referrer-when-downgrade/i.test(v));
  if (ref.length) add({ kind: 'Security', severity: 'low', title: `No strict Referrer-Policy on ${sec(ref)}`, detail: 'Full URLs (with their query strings) can leak to the sites your pages link to.', pages: ref, hints: headerWhere(), expected: 'Referrer-Policy: strict-origin-when-cross-origin', rule: 'referrer-policy' });
  const perm = missing('permissions-policy');
  if (perm.length) add({ kind: 'Security', severity: 'low', title: `No Permissions-Policy on ${sec(perm)}`, detail: 'Embedded content can ask for the camera, microphone or location.', pages: perm, hints: headerWhere(), expected: 'Permissions-Policy: camera=(), microphone=(), geolocation=()', rule: 'permissions-policy' });
  const powered = withHdr.filter((p) => p.headers['x-powered-by']).map((p) => p.path);
  if (powered.length) add({ kind: 'Security', severity: 'low', title: `X-Powered-By header reveals the stack on ${sec(powered)}`, detail: `"${withHdr.find((p) => p.headers['x-powered-by']).headers['x-powered-by']}". Free information for anyone probing the site.`, pages: powered, hints: secHint(/poweredByHeader/), expected: 'poweredByHeader: false in next.config', rule: 'x-powered-by' });
}
const S = site.security || {};
if (S.httpRedirect && !(S.httpRedirect.status >= 300 && S.httpRedirect.status < 400 && /^https:/.test(S.httpRedirect.location || ''))) add({ kind: 'Security', severity: 'high', title: 'http:// does not redirect to https://', detail: `http://${prodHost}/ answers ${S.httpRedirect.status || 'nothing'} instead of redirecting.`, pages: ['/'], expected: '301 or 308 from http:// to https://', rule: 'https-redirect' });
const insecure = new Map();
for (const p of live0) for (const u of p.perf?.insecure || []) { if (!insecure.has(u)) insecure.set(u, []); insecure.get(u).push(p.path); }
if (insecure.size) add({ kind: 'Security', severity: 'high', title: `Insecure http:// resources on ${pl(new Set([...insecure.values()].flat()).size, 'page')}`, detail: [...insecure.keys()].slice(0, 4).join(' · ') + '. Browsers block or flag them (mixed content).', pages: [...new Set([...insecure.values()].flat())], hints: fileHint([...insecure.keys()][0]), expected: 'https:// for every image, script, style and frame', rule: 'mixed-content' });
for (const f of S.exposed || []) add({ kind: 'Security', severity: 'high', title: `${f} is publicly readable`, detail: f.startsWith('/.env') ? 'It holds environment variables, often API keys and database passwords. Rotate every secret it contains.' : f.startsWith('/.git') ? 'The git repository can be downloaded, with its whole history.' : 'This file should never be served.', pages: ['/'], expected: `${f} answers 404: remove it from public/ or block it`, rule: 'exposed-file', selector: f });
for (const a of S.adminLogin || []) add({ kind: 'Security', severity: 'low', title: `Admin login page reachable at ${a}`, detail: 'A public sign-in form on a predictable path draws password-guessing bots.', pages: ['/'], expected: 'Admin behind SSO or an allowlist, or on an unlisted path with rate limiting', rule: 'admin-path', selector: a });
if (S.cors && S.cors.allowOrigin === 'https://calque-cors-check.example' && /true/i.test(S.cors.credentials || '')) add({ kind: 'Security', severity: 'high', title: 'CORS trusts any website, with credentials', detail: 'The site echoes back any Origin and allows credentials: another site can read signed-in visitors’ responses.', pages: ['/'], hints: secHint(/Access-Control-Allow-Origin|allowOrigin|cors/i), expected: 'Access-Control-Allow-Origin limited to your own domains', rule: 'cors' });
else if (S.cors && S.cors.allowOrigin === '*') {
  // Only a config line that sets this header on every page explains it; a rule scoped to other paths (an API, a registry)
  // does not, and the host or its cache may add the header itself.
  const h = secHint(/Access-Control-Allow-Origin/i).filter((x) => { const lines = fs.readFileSync(path.join(repo, x.file), 'utf8').split('\n').slice(Math.max(0, x.line - 8), x.line); const src = lines.reverse().map((l) => l.match(/source\s*:\s*['"]([^'"]+)['"]/)?.[1]).find(Boolean); return !src || /^\/(\(\.\*\)|:path\*|\*\*?)?$/.test(src) || src === '/(.*)'; });
  add({ kind: 'Security', severity: 'low', title: 'Pages allow cross-origin reads from any site', detail: `Access-Control-Allow-Origin: * on HTML pages is rarely needed.${h.length ? '' : ' No rule in the site\'s config sets it on pages: the host or its cache adds it, so it is low risk on public pages.'}`, pages: ['/'], hints: h, expected: h.length ? 'No CORS header on pages, or your own domains only' : 'Nothing to change in the code; check the host settings if pages should not carry it', rule: 'cors-wildcard' });
}
if ((S.sourceMaps || []).length) add({ kind: 'Security', severity: 'low', title: 'Source maps are public', detail: `${S.sourceMaps[0]}${S.sourceMaps.length > 1 ? ` and ${S.sourceMaps.length - 1} more` : ''}. Anyone can read the original source code of the front end.`, pages: ['/'], hints: secHint(/productionBrowserSourceMaps|sourcemap/i), expected: 'productionBrowserSourceMaps off, or maps uploaded to your error tracker only', rule: 'source-maps' });
const secretsBy = new Map();
for (const x of S.secrets || []) { if (!secretsBy.has(x.type)) secretsBy.set(x.type, []); secretsBy.get(x.type).push(x); }
for (const [type, xs] of secretsBy) add({ kind: 'Security', severity: /test/i.test(type) ? 'medium' : 'high', title: `${type} exposed in the site’s code`, detail: `${pl(xs.length, 'occurrence')}, for example ${xs[0].value} in ${xs[0].where.replace(raw.origin, '')}. Anyone can read it in the browser: move it to the server and rotate it now.`, pages: ['/'], hints: grep(type.includes('Supabase') ? 'SERVICE_ROLE|sb_secret' : type.includes('Stripe') ? 'sk_live|sk_test|STRIPE_SECRET' : 'NEXT_PUBLIC_[A-Z_]*(SECRET|KEY|TOKEN)').slice(0, 2), expected: 'Secrets only in server code and server-only environment variables (never NEXT_PUBLIC_)', rule: 'secret-exposed', selector: type });
// Cookies set before any consent (the scanner never answers banners).
const TRACKERS = [[/^_ga($|_)|^_gid$|^_gat/, 'Google Analytics'], [/^_gcl_/, 'Google Ads'], [/^(IDE|test_cookie|NID|ANID)$/, 'Google advertising'], [/^_fbp$|^_fbc$|^fr$/, 'Meta'], [/^_hj/, 'Hotjar'], [/^_clck$|^_clsk$|^MUID$|^CLID$/, 'Microsoft Clarity'], [/^_uet/, 'Microsoft Ads'], [/^li_|^bcookie$|^lidc$|^UserMatchHistory$|^AnalyticsSyncHistory$/, 'LinkedIn'], [/^_ttp$|^_tt_/, 'TikTok'], [/^hubspotutk$|^__hs/, 'HubSpot'], [/^ajs_/, 'Segment'], [/^mp_.*mixpanel/, 'Mixpanel'], [/^_pk_/, 'Matomo'], [/^intercom-/, 'Intercom'], [/^_scid|^sc_at$/, 'Snapchat'], [/^_pin_unauth$/, 'Pinterest'], [/^ph_.*_posthog$/, 'PostHog'], [/^amp_/, 'Amplitude']];
const tracked = new Map();
for (const p of live0) for (const c of p.cookies || []) { const t = TRACKERS.find(([re]) => re.test(c.name)); if (!t) continue; if (!tracked.has(t[1])) tracked.set(t[1], { names: new Set(), pages: new Set() }); tracked.get(t[1]).names.add(c.name); tracked.get(t[1]).pages.add(p.path); }
if (tracked.size && isProd) add({ kind: 'Security', severity: 'high', title: `Tracking cookies set before consent: ${[...tracked.keys()].join(', ')}`, detail: [...tracked].map(([k, v]) => `${k} (${[...v.names].slice(0, 3).join(', ')})`).join(' · ') + '. Calque never answers the cookie banner, so these were set without consent (GDPR / ePrivacy).', pages: [...new Set([...tracked.values()].flatMap((v) => [...v.pages]))], hints: grep('gtag|googletagmanager|fbq|hotjar|clarity').slice(0, 2), expected: 'Analytics and ad cookies only after the visitor accepts (consent mode, or load the tags after consent)', rule: 'cookies-before-consent' });
const firstParty = live0.flatMap((p) => (p.cookies || []).filter((c) => prodHost.endsWith(c.domain.replace(/^\./, ''))).map((c) => ({ ...c, page: p.path })));
const weakCookies = firstParty.filter((c) => !c.secure || !c.sameSite);
if (weakCookies.length && isProd) add({ kind: 'Security', severity: 'low', title: `Cookies without Secure or SameSite: ${[...new Set(weakCookies.map((c) => c.name))].slice(0, 4).join(', ')}`, detail: 'Cookies should only travel over HTTPS and not with requests from other sites.', pages: [...new Set(weakCookies.map((c) => c.page))], expected: 'Secure; SameSite=Lax (HttpOnly for session cookies)', rule: 'cookie-flags' });
const home = live0.find((p) => p.path === '/');
if (home && isProd && !(home.legal || []).some((l) => /privacy|confidentialit|datenschutz|privacidad/i.test(l.text + ' ' + l.href))) add({ kind: 'Security', severity: 'medium', title: 'No privacy policy link on the home page', detail: 'Visitors (and the GDPR) expect it one click away, usually in the footer.', pages: ['/'], file: routeInfo.get('/')?.file, expected: 'A privacy policy link in the footer of every page', rule: 'privacy-link' });

// Dependencies with published vulnerabilities (lockfile against OSV.dev): one issue per critical or high package, the
// rest grouped. The fix is an upgrade of that package, in the lockfile Calque read.
if (S.deps?.vulnerable?.length) {
  const lockLine = (name) => { try { const pat = [`"node_modules/${name}"`, `${name}@`, `"${name}`].find((p) => { try { execFileSync('grep', ['-qF', p, S.deps.file], { cwd: repo }); return true; } catch { return false; } }) || name; const out = execFileSync('grep', ['-nF', '-m1', pat, S.deps.file], { cwd: repo, encoding: 'utf8' }).split('\n')[0]; const [n, ...rest] = out.split(':'); return [{ file: S.deps.file, line: Number(n), code: rest.join(':').trim().slice(0, 140) }]; } catch { return [{ file: S.deps.file }]; } };
  const pkgFile = fs.existsSync(path.join(repo, inRoot('package.json'))) ? inRoot('package.json') : 'package.json';
  const ids = (v) => v.vulns.slice(0, 3).map((x) => x.id).join(', ') + (v.vulns.length > 3 ? ` and ${v.vulns.length - 3} more` : '');
  const upgrade = (v) => v.fixed ? `${v.name} ${v.fixed} or later${v.direct ? ` in ${pkgFile}` : ` (it comes with another package: update that one, or add an override for ${v.name})`}, then reinstall so ${S.deps.file} changes` : `No fixed version yet: check ${v.vulns[0].id} for a workaround, or replace ${v.name}`;
  const big = S.deps.vulnerable.filter((v) => v.severity === 'critical' || v.severity === 'high').slice(0, 10);
  for (const v of big) add({ kind: 'Security', severity: 'high', title: `${v.name} ${v.version} has a ${v.severity === 'critical' ? 'critical' : 'serious'} known vulnerability`, detail: `${ids(v)}${v.vulns[0].summary ? `: ${v.vulns[0].summary}` : ''}. ${v.direct ? 'Your project depends on it directly.' : 'It is installed by another package.'} Source: OSV.dev.`, pages: ['/'], hints: lockLine(v.name), file: v.direct ? pkgFile : S.deps.file, expected: upgrade(v), rule: 'dep-vulnerable', selector: v.name });
  const rest = S.deps.vulnerable.filter((v) => !big.includes(v));
  if (rest.length) add({ kind: 'Security', severity: rest.some((v) => v.severity !== 'low') ? 'medium' : 'low', title: `${pl(rest.length, 'package')} with known vulnerabilities of lower severity`, detail: rest.slice(0, 8).map((v) => `${v.name} ${v.version} (${v.vulns[0].id}${v.fixed ? `, fixed in ${v.fixed}` : ''})`).join(' · ') + (rest.length > 8 ? ` and ${rest.length - 8} more` : '') + '. Source: OSV.dev.', pages: ['/'], hints: lockLine(rest[0].name), file: S.deps.file, expected: 'Upgrade each package to its fixed version (npm update, or the matching command of your package manager), then reinstall', rule: 'dep-vulnerable-minor' });
}
// Data anyone can read with the public key the site ships: row counts only, never the rows.
for (const d of S.openData || []) {
  if (d.kind === 'supabase' && d.open?.length) {
    const hint = grep('createClient|supabase\\.from\\(').slice(0, 1);
    const sens = d.open.filter((t) => t.sensitive), other = d.open.filter((t) => !t.sensitive);
    for (const t of sens.slice(0, 6)) add({ kind: 'Security', severity: 'high', title: `Table ${t.table} is readable by anyone`, detail: `With the public key in the site's code, anyone can read its ${t.rows.toLocaleString('en-US')} row${t.rows === 1 ? '' : 's'} without signing in (Calque only asked for the count). Row Level Security is off, or a policy allows everyone.`, pages: ['/'], hints: hint, expected: `Row Level Security on for public.${t.table}, with policies that only return a signed-in user's own rows (for example using auth.uid())`, rule: 'open-table', selector: t.table });
    if (other.length) add({ kind: 'Security', severity: 'medium', title: `${pl(other.length, 'table')} readable by anyone: ${other.slice(0, 4).map((t) => t.table).join(', ')}${other.length > 4 ? '…' : ''}`, detail: `Anyone can read ${other.map((t) => `${t.table} (${t.rows.toLocaleString('en-US')} rows)`).slice(0, 6).join(', ')} with the public key, without signing in. Fine for public content (posts, plans); not for anything private.`, pages: ['/'], hints: hint, expected: 'Row Level Security on for each table, with a read policy only where the content is meant to be public', rule: 'open-tables', selector: other.map((t) => t.table).join(',') });
  }
  if (d.kind === 'firebase' && d.open) add({ kind: 'Security', severity: 'high', title: 'Firebase Realtime Database is readable by anyone', detail: `${d.url} answers without signing in${d.keys?.length ? ` (top-level keys: ${d.keys.join(', ')})` : ''}. Calque only read the key names.`, pages: ['/'], hints: grep('databaseURL').slice(0, 1), expected: 'Database rules with ".read": "auth != null" (or narrower), never true at the root', rule: 'open-firebase' });
}
// Certificate expiry (hosts that renew by themselves never come close)
if (S.cert?.validTo && isProd) {
  const days = Math.floor((Date.parse(S.cert.validTo) - Date.now()) / 864e5);
  if (days < 21) add({ kind: 'Security', severity: days < 7 ? 'high' : 'medium', title: days < 0 ? 'The HTTPS certificate has expired' : `The HTTPS certificate expires in ${pl(days, 'day')}`, detail: `Valid until ${S.cert.validTo.slice(0, 10)}${S.cert.issuer ? `, issued by ${S.cert.issuer}` : ''}. Browsers block the site once it expires.`, pages: ['/'], expected: 'A renewed certificate (automatic renewal on, or renew it with your host or registrar)', rule: 'cert-expiry' });
}
// Email authentication of the domain that receives mail
if (S.email && isProd) {
  const where = `DNS records of ${S.email.domain} (your registrar or DNS host)`;
  if (!S.email.spf) add({ kind: 'Security', severity: 'medium', title: `No SPF record for ${S.email.domain}`, detail: `Without SPF, anyone can send email that claims to come from @${S.email.domain}, and your own mail is more likely to land in spam.`, pages: ['/'], expected: `A TXT record on ${S.email.domain}: v=spf1 include:<your email provider> -all (set in the ${where})`, rule: 'spf-missing' });
  if (!S.email.dmarc) add({ kind: 'Security', severity: 'medium', title: `No DMARC record for ${S.email.domain}`, detail: 'DMARC tells mail servers what to do with email that fails SPF or DKIM: without it, spoofed email from your domain is delivered.', pages: ['/'], expected: `A TXT record on _dmarc.${S.email.domain}: v=DMARC1; p=quarantine; rua=mailto:<your address> (set in the ${where})`, rule: 'dmarc-missing' });
  else if (S.email.dmarcPolicy === 'none') add({ kind: 'Security', severity: 'low', title: `DMARC only monitors for ${S.email.domain} (p=none)`, detail: 'Spoofed email from your domain is still delivered; p=none is meant for a first few weeks of reports.', pages: ['/'], expected: `p=quarantine, then p=reject, on _dmarc.${S.email.domain} once the reports show your own mail passes`, rule: 'dmarc-none' });
}
if (S.securityTxt && !S.securityTxt.found && isProd) add({ kind: 'Security', severity: 'low', title: 'No security.txt', detail: 'Researchers who find a vulnerability have no published way to reach you (RFC 9116).', pages: ['/'], file: inRoot(fs.existsSync(path.join(repo, inRoot('public'))) ? 'public/.well-known/security.txt' : 'static/.well-known/security.txt'), expected: 'A /.well-known/security.txt with Contact: mailto:<address> and Expires: <date within a year>', rule: 'security-txt' });
{ // CDN files without Subresource Integrity, grouped by file
  const bySrc = new Map(); for (const p of pages) for (const u of p.perf?.noSri || []) (bySrc.get(u) || bySrc.set(u, []).get(u)).push(p.path);
  if (bySrc.size) { const first = [...bySrc.keys()][0]; add({ kind: 'Security', severity: 'low', title: `${pl(bySrc.size, 'file')} from a public CDN without integrity check`, detail: [...bySrc.keys()].slice(0, 4).join(' · ') + '. If the CDN were compromised, its code would run on your pages.', pages: [...new Set([...bySrc.values()].flat())], hints: grep(first.split('?')[0].split('/').slice(-1)[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).slice(0, 2), expected: 'integrity="sha384-…" and crossorigin="anonymous" on each tag (or serve the file from your own site)', rule: 'no-sri' }); }
}

// ---------- Sharing: how each page looks when posted on X, LinkedIn or Slack ----------
const imgInfo = site.shareImages || {};
const pageFile = (pth) => routeInfo.get(pages.find((p) => p.path === pth)?.route)?.file;
const shareOf = (p) => {
  const s = p.share || {};
  const img = s.twImage || s.ogImage;
  const info = img ? imgInfo[img] || null : null;
  return { title: s.twTitle || s.ogTitle || p.title, description: s.twDescription || s.ogDescription || p.description, image: img && /^https?:/.test(img) ? img : null, imageRaw: img, info, card: s.card, siteName: s.ogSiteName, icon: s.icon, ogTitle: s.ogTitle, ogDescription: s.ogDescription };
};
const noImg = [], relImg = new Map(), broken = new Map(), small = new Map(), ratio = new Map(), heavy = new Map(), noCard = [], noOgText = [];
const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
for (const p of live0) {
  if (isNoindex(p)) continue; // not shared from search; a link to it from an email does not unfurl a preview that matters
  const sh = shareOf(p);
  if (!sh.imageRaw) noImg.push(p.path);
  else if (!sh.image) push(relImg, sh.imageRaw, p.path);
  else if (sh.info) {
    const i = sh.info;
    if (i.status !== 200 || !/^image\//.test(i.type || '')) push(broken, sh.image, p.path);
    else {
      if (i.w && i.h && (i.w < 600 || i.h < 315)) push(small, sh.image, p.path);
      else if (i.w && i.h && Math.abs(i.w / i.h - 1.91) > 0.3) push(ratio, sh.image, p.path);
      if (i.bytes > 5 * 1024 * 1024) push(heavy, sh.image, p.path);
    }
  }
  if (sh.image && !/summary_large_image/.test(sh.card || '')) noCard.push(p.path);
  if (!sh.ogTitle || !sh.ogDescription) noOgText.push(p.path);
}
const nm = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop() || u).slice(0, 50) || u; } catch { return String(u).slice(0, 50); } };
if (noImg.length) add({ kind: 'Sharing', severity: 'medium', title: `No share image on ${pl(noImg.length, 'page')}`, detail: 'Posted on X, LinkedIn or Slack, these pages show a bare link with no picture.', pages: noImg, file: noImg.length === 1 ? pageFile(noImg[0]) : undefined, expected: 'og:image of 1200×630 (an opengraph-image file next to the page works)', rule: 'og-image-missing' });
for (const [u, ps] of relImg) add({ kind: 'Sharing', severity: 'high', title: `Share image URL is relative: ${u.slice(0, 60)}`, detail: 'Social networks need a full https:// URL: they ignore this image.', pages: ps, hints: grep('metadataBase').slice(0, 1), expected: 'An absolute URL (set metadataBase in the root layout)', rule: 'og-image-relative' });
for (const [u, ps] of broken) add({ kind: 'Sharing', severity: 'high', title: `Share image does not load: ${nm(u)}`, detail: `${imgInfo[u]?.status || 'no answer'}${imgInfo[u]?.type ? ', ' + imgInfo[u].type : ''}. The preview falls back to no image.`, pages: ps, hints: fileHint(u), expected: 'The image answers 200 with an image content type', rule: 'og-image-broken', src: u });
for (const [u, ps] of small) add({ kind: 'Sharing', severity: 'medium', title: `Share image too small: ${nm(u)} (${imgInfo[u].w}×${imgInfo[u].h})`, detail: 'X and LinkedIn show small images as a thumbnail, or not at all.', pages: ps, hints: fileHint(u), expected: '1200×630', rule: 'og-image-small', src: u });
for (const [u, ps] of ratio) add({ kind: 'Sharing', severity: 'low', title: `Share image is not landscape 1.91:1: ${nm(u)} (${imgInfo[u].w}×${imgInfo[u].h})`, detail: 'X, LinkedIn and Slack crop it to 1.91:1. When the image is a screenshot or capture that must stay whole, keep it on the page and give the share preview its own image instead.', pages: ps, hints: fileHint(u), expected: 'A share image of 1200×630 (generated, for example with an opengraph-image route), not a crop of the original', rule: 'og-image-ratio', src: u });
for (const [u, ps] of heavy) add({ kind: 'Sharing', severity: 'medium', title: `Share image over 5 MB: ${nm(u)}`, detail: 'X and LinkedIn drop images this heavy.', pages: ps, hints: fileHint(u), expected: 'Under 1 MB', rule: 'og-image-heavy', src: u });
if (noCard.length) add({ kind: 'Sharing', severity: 'medium', title: `No large card on X for ${pl(noCard.length, 'page')}`, detail: 'Without twitter:card = summary_large_image, X shows a small square thumbnail instead of the full image.', pages: noCard, hints: grep('twitter').slice(0, 1), expected: 'twitter:card set to summary_large_image', rule: 'twitter-card' });
if (noOgText.length) add({ kind: 'Sharing', severity: 'low', title: `Share title or description missing on ${pl(noOgText.length, 'page')}`, detail: 'Networks fall back to the page title and description, or show nothing (LinkedIn).', pages: noOgText, file: noOgText.length === 1 ? pageFile(noOgText[0]) : undefined, expected: 'og:title and og:description on every page', rule: 'og-text' });

// Accessibility, grouped by rule + selector across pages
const axeGroups = new Map();
for (const p of pages) if (!p.redirected) for (const v of p.axe || []) for (const nd of (v.nodes || v.targets.map((t) => ({ t, s: v.sample })))) {
  const t = nd.t.replace(/\[[^\]]*\]/g, '').replace(/:nth-child\(\d+\)/g, '').replace(/\s+/g, ' ').trim();
  const colors = (nd.s.match(/foreground color: (#\w+), background color: (#\w+)/) || []).slice(1).join('/');
  const key = v.id + '::' + t + '::' + colors;
  if (!axeGroups.has(key)) axeGroups.set(key, { v, selector: t, pages: new Set(), count: 0, summary: nd.s });
  const g = axeGroups.get(key); g.pages.add(p.path); g.count++;
}
const AXE_FR = { 'color-contrast': 'Low text contrast', label: 'Form field without a label', 'link-in-text-block': 'Link in text told apart by colour only', 'scrollable-region-focusable': 'Scrollable area not reachable by keyboard', 'nested-interactive': 'Interactive element nested in another', 'aria-prohibited-attr': 'aria-label not allowed on this element' };
const sevOf = (i) => (i === 'critical' || i === 'serious' ? 'high' : i === 'moderate' ? 'medium' : 'low');
// Contrast: one issue per foreground colour (usually one token), listing every element that uses it.
const byFg = new Map();
for (const g of axeGroups.values()) {
  if (g.v.id !== 'color-contrast') continue;
  const fg = g.summary?.match(/foreground color: (#\w+)/)?.[1] || '?';
  if (!byFg.has(fg)) byFg.set(fg, []);
  byFg.get(fg).push(g);
}
for (const [fg, gs] of [...byFg.entries()].sort((a, b) => new Set(b[1].flatMap((g) => [...g.pages])).size - new Set(a[1].flatMap((g) => [...g.pages])).size)) {
  const all = new Set(gs.flatMap((g) => [...g.pages]));
  const els = gs.sort((a, b) => b.pages.size - a.pages.size).map((g) => {
    const r = g.summary.match(/contrast of ([\d.]+)/)?.[1], bg = g.summary.match(/background color: (#\w+)/)?.[1], exp = g.summary.match(/Expected contrast ratio of ([\d.]+:1)/)?.[1];
    return { selector: g.selector, pages: [...g.pages], ratio: r, bg, expected: exp, hints: hintsFor(g.selector, null) };
  });
  const ratios = els.map((e) => parseFloat(e.ratio)).filter(Boolean);
  const token = grep(`--[a-zA-Z0-9-]+: *${fg}`).filter((x) => x.file.endsWith('.css'));
  const tokName = token[0]?.code.match(new RegExp(`(--[a-zA-Z0-9-]+): *${fg}`))?.[1];
  add({ kind: 'Accessibility', severity: 'high', title: `Text in ${tokName ? tokName + ' ' : ''}${fg} is too light`, detail: `${els.length} elements on ${all.size} pages, contrast ${Math.min(...ratios)} to ${Math.max(...ratios)}:1 depending on the background. Fixing the colour at its source fixes all of them at once.`, pages: [...all], color: fg, token: tokName, hints: token.slice(0, 1), elements: els, expected: 'Contrast ≥ 4.5:1 (body text) or 3:1 (large text)', rule: 'color-contrast' });
}
for (const g of [...axeGroups.values()].filter((g) => g.v.id !== 'color-contrast').sort((a, b) => b.pages.size - a.pages.size)) {
  const m1 = g.summary?.match(/contrast of ([\d.]+)/), m2 = g.summary?.match(/foreground color: (#\w+)/), m3 = g.summary?.match(/background color: (#\w+)/), m4 = g.summary?.match(/Expected contrast ratio of ([\d.]+:1)/);
  const ratio = m1 && m2 && m3 && m4 ? [null, m1[1], m2[1], m3[1], m4[1]] : null;
  add({ kind: 'Accessibility', severity: sevOf(g.v.impact), title: AXE_FR[g.v.id] || g.v.help, detail: ratio ? `${ratio[1]}:1 (${ratio[2]} on ${ratio[3]}), expected ${ratio[4]}` : g.v.help, pages: [...g.pages], selector: g.selector, hints: hintsFor(g.selector, g.summary), expected: ratio ? `Contrast ≥ ${ratio[4]}` : `axe rule "${g.v.id}" passes`, rule: g.v.id });
}

// Forms that send nowhere (3 Dec 2026): no action and, on a React page, no submit handler. The visitor types a message
// and it is lost. One issue per form, however many pages carry it (a footer form is on every page).
{
  const lost = new Map();
  for (const p of pages) if (!p.redirected) for (const f of p.forms || []) if (f.to === 'none') {
    const k = (f.name || '') + '|' + f.fields.join(','); if (!lost.has(k)) lost.set(k, { f, pages: [] }); lost.get(k).pages.push(p.path);
  }
  for (const { f, pages: ps } of lost.values()) add({ kind: 'Structure', severity: 'high', title: `${f.name ? `Form "${f.name}"` : 'A form'} sends nowhere`, detail: `Fields ${f.fields.join(', ')}${ps.length > 1 ? `, on ${ps.length} pages` : ''}: the form has no action and no submit handler, so what a visitor types is lost. Point it at Calque Forms (the site's Forms page gives the address) or at your own endpoint.`, pages: ps, selector: 'form', hints: grep('<form').slice(0, 2), expected: 'The form posts somewhere: an action, or a handler that sends it', rule: 'form-nowhere' });
}

// UI consistency: primary buttons (most common filled, non-white colour), header variants
const sigs = new Map();
for (const p of pages) if (!p.redirected) for (const b of p.buttons || []) {
  if (b.bg === 'rgb(255, 255, 255)' || b.bg === 'rgba(0, 0, 0, 0)') continue;
  if (!sigs.has(b.bg)) sigs.set(b.bg, new Map());
  const k = `${b.radius}|${b.height}|${b.size}|${b.weight}`;
  const m = sigs.get(b.bg); if (!m.has(k)) m.set(k, { pages: new Set(), texts: new Set() });
  m.get(k).pages.add(p.path); m.get(k).texts.add(b.text.replace(/\s+/g, ' '));
}
const primaryBg = [...sigs.entries()].sort((a, b) => [...b[1].values()].reduce((s, x) => s + x.pages.size, 0) - [...a[1].values()].reduce((s, x) => s + x.pages.size, 0))[0];
let designSystem = null;
if (primaryBg) {
  const [bg, variants] = primaryBg;
  const sorted = [...variants.entries()].sort((a, b) => b[1].pages.size - a[1].pages.size);
  designSystem = { primary: bg, variants: sorted.map(([k, v]) => { const [radius, height, size, weight] = k.split('|'); return { radius, height, size, weight, pages: v.pages.size, texts: [...v.texts].slice(0, 3) }; }) };
  const refs = sorted.filter(([, v]) => v.pages.size >= 10);
  for (const [k, v] of sorted) {
    if (v.pages.size >= 10 || !refs.length) continue;
    const [radius, height, size] = k.split('|');
    const near = refs.map(([rk]) => rk.split('|')).sort((a, b) => Math.abs(parseFloat(a[1]) - parseFloat(height)) - Math.abs(parseFloat(b[1]) - parseFloat(height)))[0];
    add({ kind: 'UI consistency', severity: 'medium', title: 'Primary button off the site’s variants', detail: `"${[...v.texts][0]}": radius ${radius}, height ${height}, text ${size}. The site’s primary buttons use radius ${near[0]}, height ${near[1]}, text ${near[2]}.`, pages: [...v.pages], expected: `Radius ${near[0]}, height ${near[1]}, text ${near[2]} (colour ${bg})`, hints: grep('min-height: ?' + parseFloat(height) + 'px').filter((x) => x.file.endsWith('.css')).slice(0, 2) });
  }
}
// ---------- Performance (deterministic: weights, sizes and structure; timings only past generous limits) ----------
const live = pages.filter((p) => !p.redirected && p.perf);
const kb = (n) => Math.round(n / 1024);
const imgs = new Map();
for (const p of live) for (const im of p.perf.images || []) { const k = im.src.split('?')[0]; if (!imgs.has(k)) imgs.set(k, { ...im, pages: new Set() }); imgs.get(k).pages.add(p.path); }
// Images with the same problem from the same component (same selector, same folder of the same host) are one fix:
// three or more become one issue; the others stay one per image.
const imgFindings = { heavy: [], oversized: [], dims: [] };
for (const [src, im] of imgs) {
  if (im.bytes > 250 * 1024) imgFindings.heavy.push([src, im]);
  if (im.natural > 800 && im.natural > im.shown * 2.5) imgFindings.oversized.push([src, im]);
  if (im.noDims && !im.lazy) imgFindings.dims.push([src, im]);
}
const imgGroups = (list) => {
  const g = new Map();
  for (const [src, im] of list) { let k; try { const u = new URL(src); k = (im.sel || '') + '|' + u.host + u.pathname.replace(/[^/]+$/, ''); } catch { k = (im.sel || '') + '|' + src; } if (!g.has(k)) g.set(k, []); g.get(k).push([src, im]); }
  return [...g.values()];
};
const folder = (src) => { try { const u = new URL(src); const d = u.pathname.replace(/[^/]+$/, ''); return (u.host === prodHost ? '' : u.host) + (d.length > 40 ? d.slice(0, 18) + '…' + d.slice(-18) : d); } catch { return 'one folder'; } };
const span = (xs) => { const a = Math.min(...xs), b = Math.max(...xs); return a === b ? `${a}` : `${a}–${b}`; };
const allPages = (grp) => [...new Set(grp.flatMap(([, im]) => [...im.pages]))];
for (const grp of imgGroups(imgFindings.heavy)) {
  if (grp.length >= 3) { const big = Math.max(...grp.map(([, im]) => im.bytes)); add({ kind: 'Performance', severity: big > 800 * 1024 ? 'high' : 'medium', title: `${grp.length} heavy images from ${folder(grp[0][0])} (${span(grp.map(([, im]) => kb(im.bytes)))} KB)`, detail: `${grp.slice(0, 3).map(([src]) => src.split('/').pop().slice(0, 40)).join(', ')}… on ${pl(allPages(grp).length, 'page')}.`, pages: allPages(grp), selector: grp[0][1].sel, hints: fileHint(grp[0][0]), expected: 'Under 200 KB each: compressed, WebP or AVIF, sized to how they are shown', rule: 'heavy-image', src: grp[0][0], srcs: grp.map(([s0]) => s0).slice(0, 40) }); continue; }
  for (const [src, im] of grp) add({ kind: 'Performance', severity: im.bytes > 800 * 1024 ? 'high' : 'medium', title: `Heavy image: ${src.split('/').pop().slice(0, 60)} (${kb(im.bytes)} KB)`, detail: `Loaded on ${pl(im.pages.size, 'page')}, shown ${im.shown}px wide.`, pages: [...im.pages], selector: im.sel, hints: fileHint(src), expected: 'Under 200 KB: compressed, WebP or AVIF, sized to how it is shown', rule: 'heavy-image', src });
}
for (const grp of imgGroups(imgFindings.oversized)) {
  if (grp.length >= 3) { const shown = Math.max(...grp.map(([, im]) => im.shown)); add({ kind: 'Performance', severity: 'low', title: `${grp.length} oversized images from ${folder(grp[0][0])}`, detail: `${span(grp.map(([, im]) => im.natural))}px wide for ${span(grp.map(([, im]) => im.shown))}px on screen, on ${pl(allPages(grp).length, 'page')}. One image size or loader setting serves them all.`, pages: allPages(grp), selector: grp[0][1].sel, hints: fileHint(grp[0][0]), expected: `About ${shown * 2}px wide (srcset / sizes, or the image loader's width)`, rule: 'oversized-image', src: grp[0][0], srcs: grp.map(([s0, im]) => [s0, im.shown * 2]).slice(0, 40) }); continue; }
  for (const [src, im] of grp) add({ kind: 'Performance', severity: 'low', title: `Oversized image: ${src.split('/').pop().slice(0, 60)}`, detail: `${im.natural}px wide for ${im.shown}px on screen.`, pages: [...im.pages], selector: im.sel, hints: fileHint(src), expected: `About ${im.shown * 2}px wide (srcset / sizes, or next/image with sizes)`, rule: 'oversized-image', src, width: im.shown * 2 });
}
for (const grp of imgGroups(imgFindings.dims)) {
  if (grp.length >= 3) { add({ kind: 'Performance', severity: 'low', title: `${grp.length} images without width and height, from ${folder(grp[0][0])}`, detail: `On ${pl(allPages(grp).length, 'page')}. The page shifts when they load, which also disturbs agents clicking on the page.`, pages: allPages(grp), selector: grp[0][1].sel, hints: fileHint(grp[0][0]), expected: 'width and height attributes, or a CSS aspect-ratio, where these images are rendered', rule: 'image-dimensions', src: grp[0][0], srcs: grp.map(([s0, im]) => [s0, im.natural, im.nh || 0]).slice(0, 40) }); continue; }
  for (const [src, im] of grp) add({ kind: 'Performance', severity: 'low', title: `Image without width and height: ${src.split('/').pop().slice(0, 60)}`, detail: 'The page shifts when it loads, which also disturbs agents clicking on the page.', pages: [...im.pages], selector: im.sel, hints: fileHint(src), expected: 'width and height attributes, or a CSS aspect-ratio', rule: 'image-dimensions', src, size: [im.natural, im.nh || 0] });
}
const blockers = new Map();
// Consent managers have to run before any other tag to hold it back: loading them async would defeat their purpose.
const CONSENT = /privacyboard|cookiebot|consent\.cookiebot|onetrust|cookielaw|otSDKStub|didomi|axeptio|tarteaucitron|iubenda|usercentrics|cookieyes|osano|termly|klaro|quantcast|consentmanager|cookie-?script|complianz|sourcepoint|trustarc|cmp/i;
for (const p of live) for (const b of p.perf.blocking || []) { if (CONSENT.test(b)) continue; if (!blockers.has(b)) blockers.set(b, new Set()); blockers.get(b).add(p.path); }
for (const [src, ps] of blockers) add({ kind: 'Performance', severity: 'medium', title: `Render-blocking script: ${src.split('/').pop().slice(0, 50)}`, detail: 'Loaded in <head> without async or defer: the page waits for it before showing anything.', pages: [...ps], hints: fileHint(src), expected: 'async or defer, or next/script with strategy="afterInteractive"', rule: 'render-blocking', src });
const total = (p) => Object.values(p.perf.bytes).reduce((a, b) => a + b, 0);
const heavyPages = live.filter((p) => total(p) > 2.5 * 1024 * 1024);
if (heavyPages.length) add({ kind: 'Performance', severity: 'medium', title: `${pl(heavyPages.length, 'page')} weigh more than 2.5 MB`, detail: heavyPages.slice(0, 6).map((p) => `${p.path} ${kb(total(p))} KB`).join(' · '), pages: heavyPages.map((p) => p.path), expected: 'Under 2.5 MB per page (images, scripts and fonts included)', rule: 'page-weight' });
const jsPages = live.filter((p) => !p.signedIn && p.perf.bytes.script > 500 * 1024); // an app behind a sign-in is expected to ship more script
if (jsPages.length) add({ kind: 'Performance', severity: 'medium', title: `${pl(jsPages.length, 'page')} load more than 500 KB of JavaScript`, detail: jsPages.slice(0, 6).map((p) => `${p.path} ${kb(p.perf.bytes.script)} KB`).join(' · '), pages: jsPages.map((p) => p.path), expected: 'Under 500 KB of JavaScript: split heavy components, load them on demand', rule: 'js-weight' });
const shiftsBy = new Map();
for (const p of live) if (p.perf.cls > 0.1) { const top = Object.entries(p.perf.shifts || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || 'page'; if (!shiftsBy.has(top)) shiftsBy.set(top, { pages: [], max: 0 }); const g = shiftsBy.get(top); g.pages.push(p.path); g.max = Math.max(g.max, p.perf.cls); }
for (const [el, g] of shiftsBy) add({ kind: 'Performance', severity: g.max > 0.25 ? 'high' : 'medium', title: 'Layout shifts while the page loads', detail: `Cumulative layout shift up to ${g.max.toFixed(2)}, mostly caused by ${el}.`, pages: g.pages, selector: el, hints: hintsFor(el, null), expected: 'CLS under 0.1: reserve space for images, embeds and late content', rule: 'cls' });
const slow = live.filter((p) => p.perf.lcp > 4000);
if (slow.length) add({ kind: 'Performance', severity: 'low', title: `Main content shows late on ${pl(slow.length, 'page')}`, detail: slow.slice(0, 5).map((p) => `${p.path} ${(p.perf.lcp / 1000).toFixed(1)} s (${p.perf.lcpEl || 'element'})`).join(' · ') + '. Measured in CI, so compare between scans rather than to the second.', pages: slow.map((p) => p.path), expected: 'Largest contentful paint under 2.5 s', rule: 'lcp' });

// The main image: lazy-loaded or without priority, the browser fetches it late
{ const lazyLcp = new Map(), noPrio = new Map();
  for (const p of live) { const li = p.perf.lcpImg; if (!li?.src || /^data:/.test(li.src)) continue; const k = li.src.split('?')[0]; const m = li.lazy ? lazyLcp : li.priority !== 'high' ? noPrio : null; if (!m) continue; if (!m.has(k)) m.set(k, { ...li, pages: [] }); m.get(k).pages.push(p.path); }
  const imgHint = (src) => { const base = decodeURIComponent(src.split('?')[0].split('/').pop() || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return base.length > 3 ? grep(base).slice(0, 2) : []; };
  for (const [src, li] of lazyLcp) add({ kind: 'Performance', severity: 'medium', title: `The main image is lazy-loaded: ${src.split('/').pop().slice(0, 50)}`, detail: `It is the largest element on screen (LCP) on ${pl(li.pages.length, 'page')}, but loading="lazy" makes the browser wait before fetching it.`, pages: li.pages, selector: li.sel, hints: imgHint(src), file: routeInfo.get(li.pages[0])?.file, expected: 'No loading="lazy" on this image, and fetchpriority="high" (next/image: priority, or preload in Next.js 16)', rule: 'lcp-lazy', src });
  for (const [src, li] of noPrio) if (li.pages.length) add({ kind: 'Performance', severity: 'low', title: `The main image has no priority: ${src.split('/').pop().slice(0, 50)}`, detail: `The largest element on screen (LCP) on ${pl(li.pages.length, 'page')} is fetched with normal priority, after scripts and fonts.`, pages: li.pages, selector: li.sel, hints: imgHint(src), file: routeInfo.get(li.pages[0])?.file, expected: 'fetchpriority="high" on this image (next/image: priority, or preload in Next.js 16)', rule: 'lcp-priority', src });
}
// Images far below the first screen, fetched at once
{ const eager = []; for (const [src, im] of imgs) if (!im.lazy && im.top > 1600 && im.bytes > 30 * 1024) eager.push([src, im]);
  for (const grp of imgGroups(eager)) { const pages = allPages(grp); add({ kind: 'Performance', severity: 'low', title: grp.length > 1 ? `${grp.length} images below the fold load right away, from ${folder(grp[0][0])}` : `Image below the fold loads right away: ${grp[0][0].split('/').pop().slice(0, 50)}`, detail: `${kb(grp.reduce((n, [, im]) => n + im.bytes, 0))} KB fetched before the visitor scrolls, on ${pl(pages.length, 'page')}.`, pages, selector: grp[0][1].sel, hints: hintsFor(grp[0][1].sel), expected: 'loading="lazy" on images below the first screen (next/image does it by default)', rule: 'offscreen-eager', srcs: grp.map(([s0]) => s0).slice(0, 40) }); }
}
// JPEG and PNG photos that a modern format would cut by half or more
{ const legacy = []; for (const [src, im] of imgs) if (/\.(jpe?g|png)(\?|$)/i.test(src) && !/\/_next\/image|\/_vercel\/image|\/cdn-cgi\/image|[?&](fm|format|auto)=/.test(src) && im.bytes > 100 * 1024) legacy.push([src, im]);
  for (const grp of imgGroups(legacy)) { const pages = allPages(grp); add({ kind: 'Performance', severity: 'medium', title: grp.length > 1 ? `${grp.length} JPEG or PNG images from ${folder(grp[0][0])} could be AVIF or WebP` : `JPEG or PNG image could be AVIF or WebP: ${grp[0][0].split('/').pop().slice(0, 50)}`, detail: `${kb(grp.reduce((n, [, im]) => n + im.bytes, 0))} KB in all, on ${pl(pages.length, 'page')}. AVIF or WebP are usually 30 to 60% smaller at the same quality.`, pages, selector: grp[0][1].sel, hints: hintsFor(grp[0][1].sel), expected: 'Serve these through next/image (or your framework\'s image component), or convert the files to AVIF or WebP', rule: 'image-format', srcs: grp.map(([s0]) => s0).slice(0, 40) }); }
}
// Main thread blocked during the load (a proxy for slow interactions)
{ const blocked = live.filter((p) => !p.signedIn && p.perf.tbt > 300).sort((a, b) => b.perf.tbt - a.perf.tbt);
  if (blocked.length) { const top = new Map(); for (const p of blocked) for (const [u, d] of p.perf.tbtScripts || []) top.set(u, (top.get(u) || 0) + d);
    const culprits = [...top].sort((a, b) => b[1] - a[1]).slice(0, 3);
    add({ kind: 'Performance', severity: blocked[0].perf.tbt > 600 ? 'high' : 'medium', title: `JavaScript blocks the page for ${blocked[0].perf.tbt} ms while it loads${blocked.length > 1 ? ` (${pl(blocked.length, 'page')})` : ''}`, detail: `${blocked.slice(0, 5).map((p) => `${p.path} ${p.perf.tbt} ms`).join(' · ')}. Clicks and typing wait until it ends.${culprits.length ? ` Most of it: ${culprits.map(([u]) => u.replace(raw.origin, '').split('/').pop() || u).join(', ')}.` : ''}`, pages: blocked.map((p) => p.path), hints: culprits.flatMap(([u]) => { try { return new URL(u).host === prodHost ? [] : grep(new URL(u).host.replace(/[.]/g, '\\.')).slice(0, 1); } catch { return []; } }).slice(0, 2), expected: 'Under 200 ms of blocking: load third-party scripts after the page (next/script strategy="lazyOnload"), split heavy client components, move work off the first load', rule: 'tbt' }); }
}
// Slow first byte, measured from GitHub's runner (so only past a generous limit, on several pages)
{ const slowSrv = live.filter((p) => !p.signedIn && p.perf.ttfb > 1200);
  if (slowSrv.length && slowSrv.length >= Math.min(2, live.length)) add({ kind: 'Performance', severity: 'medium', title: `The server answers slowly on ${pl(slowSrv.length, 'page')}`, detail: `First byte after ${slowSrv.slice(0, 5).map((p) => `${(p.perf.ttfb / 1000).toFixed(1)} s on ${p.path}`).join(', ')} (measured from GitHub's runner, so add or remove a little for distance).`, pages: slowSrv.map((p) => p.path), file: routeInfo.get(slowSrv[0].path)?.file, expected: 'Under 800 ms: render these pages statically or cache them (ISR, revalidate), and keep database calls out of the first render', rule: 'slow-server' });
}
// Compression and caching
{ const D = raw.site?.delivery || {};
  const raw0 = [...(D.html && !D.html.encoding ? ['the HTML'] : []), ...(D.assets || []).filter((a) => !a.encoding && a.bytes > 1024).map((a) => a.url.replace(raw.origin, ''))];
  if (raw0.length) add({ kind: 'Performance', severity: 'high', title: 'Text files are sent without compression', detail: `${raw0.slice(0, 4).join(', ')} came back without gzip or Brotli. Compression usually cuts HTML, JavaScript and CSS to a quarter of their size.`, pages: ['/'], hints: headerWhere(), expected: 'Content-Encoding: br (or gzip) on HTML, JavaScript and CSS: turn compression on in your host or server', rule: 'no-compression' });
  const hashed = (D.assets || []).filter((a) => /\/_next\/static\/|\/_astro\/|\/_app\/immutable\/|\/_nuxt\/|[.-][0-9a-f]{8,}\.(m?js|css)(\?|$)/.test(a.url));
  const short = hashed.filter((a) => !/immutable/.test(a.cache) && (+(a.cache.match(/max-age=(\d+)/)?.[1] || 0)) < 2592000);
  if (short.length) add({ kind: 'Performance', severity: 'medium', title: 'Built files are not cached for long', detail: `${short.slice(0, 3).map((a) => `${a.url.replace(raw.origin, '')} (${a.cache || 'no Cache-Control'})`).join(', ')}. Their names change with each build, so browsers can keep them for a year.`, pages: ['/'], hints: headerWhere(), expected: 'Cache-Control: public, max-age=31536000, immutable on hashed build files', rule: 'cache-static' });
}
// Fonts: invisible text while they load, and weight
{ const fams = new Map(); for (const p of live) for (const f of p.perf.blockFonts || []) { if (!fams.has(f)) fams.set(f, []); fams.get(f).push(p.path); }
  if (fams.size) add({ kind: 'Performance', severity: 'low', title: `Text stays invisible while ${[...fams.keys()].slice(0, 3).join(', ')} loads`, detail: `font-display is auto or block for ${pl(fams.size, 'font family')}: on a slow connection the text is blank for up to 3 seconds.`, pages: [...new Set([...fams.values()].flat())], hints: grep('@font-face|next/font|font-display').slice(0, 2), expected: 'font-display: swap in each @font-face (next/font sets it by default; Google Fonts: &display=swap)', rule: 'font-display', fonts: [...fams.keys()].slice(0, 20) });
  const heavyF = live.map((p) => ({ p, n: (p.perf.fontFiles || []).length, b: (p.perf.fontFiles || []).reduce((s, [, x]) => s + x, 0) })).filter((x) => x.n > 4 || x.b > 200 * 1024).sort((a, b) => b.b - a.b);
  if (heavyF.length) add({ kind: 'Performance', severity: 'low', title: `${heavyF[0].n} font files (${kb(heavyF[0].b)} KB) on ${heavyF[0].p.path}${heavyF.length > 1 ? ` and ${pl(heavyF.length - 1, 'other page')}` : ''}`, detail: 'Each weight and style is a separate download that delays the text.', pages: heavyF.map((x) => x.p.path), hints: grep('@font-face|next/font').slice(0, 2), expected: 'Two or three files at most: a variable font, or only the weights the design uses, in WOFF2', rule: 'font-weight' });
}
// Third-party scripts by host
{ const byHost = new Map(); for (const t of raw.site?.delivery?.third || []) { const h = byHost.get(t.host) || { bytes: 0, files: 0, pages: new Set() }; h.bytes += t.bytes; h.files++; t.pages.forEach((x) => h.pages.add(x)); byHost.set(t.host, h); }
  for (const [host, h] of [...byHost].filter(([, h]) => h.bytes > 300 * 1024).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 4))
    add({ kind: 'Performance', severity: 'medium', title: `Scripts from ${host} weigh ${kb(h.bytes)} KB`, detail: `${pl(h.files, 'file')} on ${pl(h.pages.size, 'page')}, downloaded and run by every visitor.`, pages: [...h.pages], hints: grep(host.replace(/[.]/g, '\\.')).slice(0, 2), expected: 'Load it after the page (next/script strategy="lazyOnload", or on interaction), only on the pages that need it, or a lighter alternative', rule: 'third-party-heavy', selector: host });
}
// Very large pages (DOM) and animated GIFs
{ const big = live.filter((p) => p.perf.domSize > 1500).sort((a, b) => b.perf.domSize - a.perf.domSize);
  if (big.length) add({ kind: 'Performance', severity: big[0].perf.domSize > 3000 ? 'medium' : 'low', title: `${big[0].perf.domSize.toLocaleString('en-US')} elements on ${big[0].path}${big.length > 1 ? ` and ${pl(big.length - 1, 'other page')}` : ''}`, detail: 'A large page takes longer to lay out and to react to each click or scroll.', pages: big.map((p) => p.path), file: routeInfo.get(big[0].path)?.file, expected: 'Under 1,500 elements: paginate or virtualise long lists, render hidden tabs and menus only when opened, remove wrapper divs', rule: 'dom-size' });
  const gifs = [...imgs].filter(([src, im]) => /\.gif(\?|$)/i.test(src) && im.bytes > 1024 * 1024);
  for (const [src, im] of gifs.slice(0, 3)) add({ kind: 'Performance', severity: 'medium', title: `Animated GIF of ${kb(im.bytes)} KB: ${src.split('/').pop().slice(0, 50)}`, detail: 'A video of the same animation is usually ten times lighter.', pages: [...im.pages], selector: im.sel, hints: hintsFor(im.sel), expected: '<video autoplay muted loop playsinline> with an MP4 or WebM file instead of the GIF', rule: 'gif-video' });
}

// ---------- Agents: can an AI agent read and use the site? ----------
// Agent readiness (8 Dec 2026, agent-ready.mjs): robots.txt read per AI crawler (own group, else *), partial blocks,
// a firewall that refuses their user agent, the llms.txt's links, Markdown for agents, heavy HTML, AI directives.
{
  const ai = raw.site?.ai, robotsHint = grep('robots').filter((x) => /robots/.test(x.file)).slice(0, 1);
  const label = (b) => `${b.key} (${b.operator}, ${b.type === 'training' ? 'training' : b.type === 'search' ? 'AI search' : 'acts for a user'})`;
  if (ai) {
    const blocked = ai.bots.filter((b) => b.status === 'blocked' && !(ai.starBlocksAll && b.via === 'star'));
    if (blocked.length && !REVIEW) add({ kind: 'Agents', severity: blocked.some((b) => b.type !== 'training') ? 'high' : 'medium', title: `AI crawlers blocked in robots.txt: ${blocked.map((b) => b.key).join(', ')}`, detail: `${blocked.map(label).join(' · ')}. ${blocked.some((b) => b.type !== 'training') ? 'Assistants that search or read pages for their users cannot read the site, so they will not cite or recommend it.' : 'These crawlers collect pages to train models; blocking them is a choice, but they will not learn about the site.'}`, pages: ['/'], hints: robotsHint, expected: 'An Allow (or no Disallow: /) for the AI crawlers you want to be found by, in robots.txt', rule: 'ai-blocked' });
    const partial = ai.bots.filter((b) => b.status === 'partial');
    if (partial.length && !REVIEW) {
      const byPath = new Map(); for (const b of partial) for (const pth of b.paths) { if (!byPath.has(pth)) byPath.set(pth, []); byPath.get(pth).push(b.key); }
      const pagesUnder = live.filter((p) => [...byPath.keys()].some((pth) => p.path.startsWith(pth.replace(/\*$/, '')))).map((p) => p.path);
      add({ kind: 'Agents', severity: 'medium', title: `Parts of the site closed to AI crawlers: ${[...byPath.keys()].slice(0, 3).join(', ')}`, detail: [...byPath].slice(0, 5).map(([pth, bots]) => `${pth}: ${bots.slice(0, 4).join(', ')}${bots.length > 4 ? ` and ${bots.length - 4} more` : ''}`).join(' · ') + '. Pages under these paths are not read by those crawlers.', pages: pagesUnder.length ? pagesUnder : ['/'], hints: robotsHint, expected: 'Disallow only folders that are not pages (API, admin), or keep the block if it is on purpose', rule: 'ai-partial' });
    }
    if (ai.refused?.length) add({ kind: 'Agents', severity: 'medium', title: `The site refuses AI crawlers: ${ai.refused.map(([b]) => b).join(', ')}`, detail: `Asked for the home page with their user agent, the site answered ${ai.refused.map(([b, st]) => `${b} ${st || 'no answer'}`).join(', ')}, while a browser gets the page. A firewall or host setting blocks them (Vercel Firewall bot rules, Cloudflare "Block AI bots", a security plugin). Calque asks from GitHub's servers: a firewall that checks the crawlers' own addresses may let the real ones through.`, pages: ['/'], expected: 'Allow the AI crawlers you want to be found by in the host or firewall settings', rule: 'ai-firewall' });
    if (ai.llmsBroken?.length) add({ kind: 'Agents', severity: 'low', title: `${pl(ai.llmsBroken.length, 'broken link')} in llms.txt`, detail: ai.llmsBroken.slice(0, 6).map(([pth, st]) => `${pth} (${st || 'no answer'})`).join(' · ') + '. Few agents read llms.txt, but a broken link there sends the ones that do to an error.', pages: ['/'], hints: grep('llms').filter((x) => /llms/.test(x.file)).slice(0, 1), expected: 'Every link in /llms.txt answers 200', rule: 'llms-links' });
    if (!raw.partial && !REVIEW && ai.mdNegotiation === false) add({ kind: 'Agents', severity: 'medium', title: 'Pages answer HTML when an agent asks for Markdown', detail: 'Asked for the home page with Accept: text/markdown, the site answers HTML. Coding agents ask that way (Claude Code, the first agent by volume, does on every page it reads) and read Markdown faster and more reliably, with no menus or scripts in the way.' + (ai.mdLink ? ' The page links a Markdown version, but agents ask for the address they were given, not a link inside it.' : ''), pages: ['/'], expected: 'The same URL answers Markdown when the request sends Accept: text/markdown (content negotiation in middleware or the route, from the same content as the page, with Vary: Accept), and HTML otherwise. No separate pages or subdomain for agents: they read the normal URLs', rule: 'markdown-agents' });
  }
  const heavy = live.filter((p) => !p.signedIn && (p.agents?.rawBytes || 0) > 1024 * 1024);
  if (heavy.length) add({ kind: 'Agents', severity: 'low', title: `HTML over 1 MB on ${pl(heavy.length, 'page')}`, detail: heavy.slice(0, 5).map((p) => `${p.path}: ${kb(p.agents.rawBytes)} KB`).join(' · ') + '. Crawlers read a limited amount of each page and may stop before the content.', pages: heavy.map((p) => p.path), file: pageFile(heavy[0].path), expected: 'Under 1 MB of HTML: inline data and SVG moved to files, long lists paginated', rule: 'html-heavy' });
  const nosnip = live.filter((p) => !p.signedIn && !isNoindex(p) && aiDirectives(p.robots, REVIEW ? '' : p.xRobots).length);
  if (nosnip.length) add({ kind: 'Agents', severity: 'medium', title: `Pages kept out of AI answers on ${pl(nosnip.length, 'page')}`, detail: nosnip.slice(0, 5).map((p) => `${p.path}: ${aiDirectives(p.robots, p.xRobots).join(', ')}`).join(' · ') + '. With nosnippet, max-snippet:0 or noai, search engines and assistants may not quote the page.', pages: nosnip.map((p) => p.path), file: pageFile(nosnip[0].path), expected: 'No nosnippet, max-snippet:0 or noai in the robots meta or the X-Robots-Tag header, unless on purpose', rule: 'ai-nosnippet' });
}
if (raw.site && !raw.site.llmsTxt && !raw.partial) add({ kind: 'Agents', severity: 'low', title: 'No llms.txt', detail: 'A short index of the site for language models. Optional: agents rarely read it and go to the normal pages, so it weighs little; the content in the server HTML and Markdown at the same URL matter far more.', pages: ['/'], expected: '/llms.txt listing the main pages with one line each (optional)', rule: 'llms-txt' });
const jsOnly = live.filter((p) => !p.signedIn && p.agents && p.agents.renderedText > 500 && (p.agents.rawText || 0) < p.agents.renderedText * 0.5);
if (jsOnly.length) add({ kind: 'Agents', severity: 'high', title: `Content only visible with JavaScript on ${pl(jsOnly.length, 'page')}`, detail: jsOnly.slice(0, 5).map((p) => `${p.path}: ${Math.round(100 * (p.agents.rawText || 0) / p.agents.renderedText)}% of the text in the HTML`).join(' · ') + '. AI crawlers and agents read the HTML the server sends and do not run JavaScript: they see an almost empty page.', pages: jsOnly.map((p) => p.path), expected: 'The text in the HTML the server sends (server components, static generation or server rendering) at the same URL', rule: 'js-only-content' });
const fakes = new Map();
for (const p of live) for (const [k, n] of Object.entries(p.agents?.fakeButtons || {})) { if (!fakes.has(k)) fakes.set(k, { pages: new Set(), n: 0 }); const g = fakes.get(k); g.pages.add(p.path); g.n += n; }
for (const [k, g] of fakes) add({ kind: 'Agents', severity: 'medium', title: 'Clickable element that is not a button or a link', detail: `${k}: pointer cursor but no button, link or role, ${pl(g.n, 'time')}. Agents and keyboard users do not see it as something to click.`, pages: [...g.pages], selector: k, hints: hintsFor(k, null), expected: '<button> or <a href>, or role="button" with tabindex and keyboard support', rule: 'fake-button' });
const badLd = live.filter((p) => (p.agents?.jsonld || []).some((x) => !x.ok));
if (badLd.length) add({ kind: 'Agents', severity: 'high', title: 'Invalid structured data (JSON-LD)', detail: 'The JSON-LD block does not parse, so search engines and agents ignore it.', pages: badLd.map((p) => p.path), expected: 'Valid JSON in every application/ld+json script', rule: 'jsonld-invalid' });
const noLd = live.filter((p) => !p.signedIn && !isNoindex(p) && !p.route.includes('[') && !(p.agents?.jsonld || []).length);
if (noLd.length && !raw.partial) add({ kind: 'Agents', severity: 'low', title: `No structured data on ${pl(noLd.length, 'page')}`, detail: 'Structured data tells agents what a page is (product, article, FAQ, organisation).', pages: noLd.map((p) => p.path), expected: 'A JSON-LD block describing the page (Organization, Product, Article, FAQPage…)', rule: 'jsonld-missing' });

// Tailwind (30 Nov 2026): values off the theme scale and classes that fight on one element, only on sites that use it.
const deps = (() => { const n = {}; for (const d of [repo, ROOT ? path.join(repo, ROOT) : null].filter(Boolean)) { try { const pj = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')); Object.assign(n, pj.devDependencies, pj.dependencies); } catch {} } return n; })();
const twVer = deps.tailwindcss || deps['@tailwindcss/postcss'] || deps['@tailwindcss/vite'] || null;
// the dependency alone is not enough: create-next-app adds it to sites written with plain CSS (Framer migration test,
// 30 Nov 2026), so the pages must use utility classes too (40 at least, counted by the scanner)
// and most of the class names must be utilities (2 Dec 2026): sites written in plain CSS with a few utilities here and
// there (Privacyboard, 16% of its class names, Calque's site 10%) were taken for Tailwind sites; tailwindcss.com is at
// 65%, shadcn's site 74%. Results saved before the total was counted keep the old rule.
const twN = pages.reduce((n, p) => n + (p.design?.twN || 0), 0), twAll = pages.reduce((n, p) => n + (p.design?.twAll || 0), 0);
const twNew = pages.filter((p) => p.design?.twAll).reduce((n, p) => n + (p.design.twN || 0), 0);
const twUsed = twN >= 40 && (!twAll || twNew / twAll >= 0.3);
const tailwind = twVer && twUsed ? { version: /^[\^~]?4|^4|@4|next/.test(String(twVer)) || deps['@tailwindcss/postcss'] || deps['@tailwindcss/vite'] ? 4 : 3 } : null;
if (tailwind) {
  const arb = new Map(), conf = new Map();
  for (const p of pages) {
    for (const [c, k] of Object.entries(p.design?.twArb || {})) { const x = arb.get(c) || { n: 0, pages: new Set() }; x.n += k; x.pages.add(p.path); arb.set(c, x); }
    for (const [c, k] of Object.entries(p.design?.twConf || {})) { const x = conf.get(c) || { n: 0, pages: new Set() }; x.n += k; x.pages.add(p.path); conf.set(c, x); }
  }
  const famOf = (c) => c.replace(/-\[[^\]]+\]$/, '').replace(/^-/, '');
  const FAM = { text: 'text size or colour', bg: 'background colour', p: 'padding', px: 'horizontal padding', py: 'vertical padding', m: 'margin', mt: 'space above', mb: 'space below', gap: 'gap', w: 'width', h: 'height', 'max-w': 'max width', rounded: 'corner radius', leading: 'line height', tracking: 'letter spacing', shadow: 'shadow', border: 'border' };
  const byFam = new Map(); for (const [c, x] of arb) { const f = famOf(c); (byFam.get(f) || byFam.set(f, []).get(f)).push([c, x]); }
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [f, list] of [...byFam].sort((a, b) => b[1].length - a[1].length)) {
    const uses = list.reduce((n, [, x]) => n + x.n, 0); if (list.length < 2 && uses < 4) continue;
    const allPages = [...new Set(list.flatMap(([, x]) => [...x.pages]))];
    const top = list.sort((a, b) => b[1].n - a[1].n).slice(0, 6).map(([c]) => c);
    add({ kind: 'UI consistency', severity: list.length >= 4 ? 'medium' : 'low', title: `${list.length} ${FAM[f] || f} value${list.length === 1 ? '' : 's'} off the Tailwind scale (${f}-[…])`, detail: `${top.join(', ')}${list.length > top.length ? ` and ${list.length - top.length} more` : ''}: arbitrary values, ${pl(uses, 'use')} on ${pl(allPages.length, 'page')}. Each one is a value no token holds, so the next change has to find them all.`, pages: allPages, hints: grep(esc(top[0])).slice(0, 2), expected: `Classes from the theme scale (${f}-4, ${f}-6…), or one token added to the theme${tailwind.version === 4 ? ' (@theme in the CSS)' : ' (theme.extend in tailwind.config)'} for a value the design really needs`, rule: 'tw-arbitrary', tailwind: true, classes: list.map(([c]) => c).slice(0, 60) });
    if (issues.filter((i) => i.rule === 'tw-arbitrary').length >= 6) break;
  }
  const confList = [...conf].sort((a, b) => b[1].n - a[1].n);
  if (confList.length) {
    const ex = confList.slice(0, 5).map(([k]) => { const [cls, tag] = k.split('|'); return `<${tag} class="… ${cls} …">`; });
    const allPages = [...new Set(confList.flatMap(([, x]) => [...x.pages]))];
    const [first] = confList[0][0].split('|'); const [c1, c2] = first.split(' ');
    add({ kind: 'UI consistency', severity: 'medium', title: `${pl(confList.length, 'pair')} of Tailwind classes that fight on one element`, detail: `${ex.join(', ')}. Only one of each pair applies, decided by the order of the generated CSS, not by the class list: the result can change with the next build.`, pages: allPages, hints: grep(`${esc(c1)}[^"'\n]*${esc(c2)}|${esc(c2)}[^"'\n]*${esc(c1)}`).slice(0, 2), expected: 'One class per property and breakpoint on each element (merge conditional classes with tailwind-merge or cn() when they come from props)', rule: 'tw-conflict', tailwind: true });
  }
}

// fonts
const fonts = {};
for (const p of pages) for (const [f, c] of Object.entries(p.fonts || {})) fonts[f] = (fonts[f] || 0) + c;

// ---------- DESIGN.md: the rules an agent reads before touching the UI ----------
// Everything comes from what the live site uses, counted; nothing is invented. The most common variant becomes the
// rule, the others are listed as drift.
const toRgb = (v) => {
  v = String(v || '').trim().toLowerCase();
  let m = v.match(/^#([0-9a-f]{3,8})$/);
  if (m) { let h = m[1]; if (h.length <= 4) h = [...h].map((c) => c + c).join(''); const n = (i) => parseInt(h.slice(i, i + 2), 16); return `${n(0)},${n(2)},${n(4)}` + (h.length === 8 && n(6) !== 255 ? ',' + +(n(6) / 255).toFixed(2) : ''); }
  m = v.match(/^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (m) { const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4]; return `${m[1]},${m[2]},${m[3]}` + (a !== 1 ? ',' + +a.toFixed(2) : ''); }
  return null;
};
const hex = (rgb) => { const [r, g, b, a] = rgb.split(',').map(Number); return '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('') + (a !== undefined ? ` at ${Math.round(a * 100)}%` : ''); };
const defs = new Map(); // token -> "file:line"
// Where each token is declared: only the site's own source folders (not tools, fixtures or mockups elsewhere in the
// repo), and when it is declared more than once, the declaration holding the value the site actually serves.
const declared = new Map(); // token -> [{ at, value }]
try {
  for (const l of execFileSync('grep', ['-rnoE', '--include=*.css', '--include=*.scss', ...SRC_EXCLUDE, '-e', '--[a-zA-Z0-9-]+ *:[^;}]+', ...SRC_DIRS], { cwd: repo, encoding: 'utf8', maxBuffer: 5e7 }).split('\n')) {
    const m = l.match(/^(?:\.\/)?(.+?):(\d+):(--[\w-]+) *:(.+)$/); if (!m) continue;
    if (!declared.has(m[3])) declared.set(m[3], []);
    declared.get(m[3]).push({ at: `${m[1]}:${m[2]}`, value: m[4].trim().toLowerCase().replace(/\s+/g, ' ') });
  }
} catch {}
const defFor = (name, value) => { const c = declared.get(name); if (!c) return undefined; const v = String(value || '').trim().toLowerCase().replace(/\s+/g, ' '); return (c.find((x) => x.value === v) || c[0]).at; };
// Tokens the repo declares itself (framework internals such as --tw-* are left out when the repo has its own).
const tok = Object.entries(raw.tokens || {}).filter(([n, t]) => t.uses > 0 && Object.keys(t.values).length && !n.startsWith('--tw-') && (!declared.size || declared.has(n)));
const kindOf = (name, v) => toRgb(v) || /^(oklch|hsl|color-mix|lab|lch)\(/.test(v) ? 'colour' : /radius|round/.test(name) ? 'radius' : /font|family/.test(name) && !/size|weight/.test(name) ? 'font' : /space|gap|pad|margin|gutter|actions/.test(name) ? 'spacing' : /shadow/.test(name) ? 'shadow' : /size|text|leading|line/.test(name) ? 'type' : 'other';
const groups = {};
const colourToken = new Map(); // rgb -> token
for (const [name, t] of tok.sort((a, b) => b[1].uses - a[1].uses)) {
  const [scope, value] = Object.entries(t.values)[0];
  const k = kindOf(name, value);
  (groups[k] ||= []).push({ name, value, scope, uses: t.uses, def: defFor(name, value) });
  const rgb = toRgb(value); if (rgb && !colourToken.has(rgb)) colourToken.set(rgb, name);
}
const sum = (key) => { const m = {}; for (const p of pages) for (const [k, n] of Object.entries(p.design?.[key] || {})) m[k] = (m[k] || 0) + n; return Object.entries(m).sort((a, b) => b[1] - a[1]); };
const share = (list) => { const t = list.reduce((a, [, n]) => a + n, 0) || 1; return (n) => Math.round((100 * n) / t); };
const textC = sum('text'), bgC = sum('bg'), sizes = sum('size'), radii = sum('radius');
const fileCache = {};
let hardcoded = [];
try {
  const out = execFileSync('grep', ['-rnoE', '--include=*.css', '--include=*.scss', ...SRC_EXCLUDE, '-e', '#[0-9a-fA-F]{3,8}\\b|rgba?\\([^)]*\\)', ...SRC_DIRS], { cwd: repo, encoding: 'utf8', maxBuffer: 5e7 });
  const byFile = new Map();
  for (const l of out.split('\n')) { const m = l.match(/^(?:\.\/)?(.+?):(\d+):(.+)$/); if (!m || m[1].includes('node_modules')) continue; const line = execLine(m[1], +m[2]); if (/^\s*--/.test(line)) continue; if (!byFile.has(m[1])) byFile.set(m[1], { n: 0, first: `${m[1]}:${m[2]}`, sample: m[3] }); byFile.get(m[1]).n++; }
  hardcoded = [...byFile.entries()].sort((a, b) => b[1].n - a[1].n);
} catch {}
function execLine(file, n) { try { return (fileCache[file] ||= fs.readFileSync(path.join(repo, file), 'utf8').split('\n'))[n - 1] || ''; } catch { return ''; } }
const name = (rgb) => colourToken.get(rgb) ? `\`${colourToken.get(rgb)}\`` : 'no token';

// ---------- the rest of the design system: palette, type scale, other buttons, links, fields ----------
const ds = designSystem || (designSystem = { primary: null, variants: [] });
// Tokens by kind (colour, radius, spacing, type…), for the viewer's edit mode: it offers them as values.
ds.tokens = Object.fromEntries(Object.entries(groups).map(([k, l]) => [k, l.slice(0, 24).map(({ name, value, def }) => ({ name, value, def }))]));
ds.radii = radii.slice(0, 8).map(([r]) => r);
const pageCount = (key) => { const m = new Map(); for (const p of pages) for (const k of Object.keys(p.design?.[key] || {})) m.set(k, (m.get(k) || 0) + 1); return m; };
// Palette: every colour the pages show (text and backgrounds), with the token that holds it, or none (hard-coded).
{
  const all = new Map();
  for (const [c, n] of textC) { const r = toRgb(c); if (!r || /,0$/.test(r)) continue; const e = all.get(r) || { text: 0, bg: 0 }; e.text += n; all.set(r, e); }
  for (const [c, n] of bgC) { const r = toRgb(c); if (!r || /,0$/.test(r)) continue; const e = all.get(r) || { text: 0, bg: 0 }; e.bg += n; all.set(r, e); }
  const list = [...all].map(([rgb, e]) => ({ hex: hex(rgb), rgb, text: e.text, bg: e.bg, token: colourToken.get(rgb) || null })).sort((a, b) => (b.text + b.bg) - (a.text + a.bg));
  const total = list.reduce((a, x) => a + x.text + x.bg, 0) || 1;
  ds.palette = list.slice(0, 24);
  ds.paletteStats = { colours: list.length, tokenised: Math.round(100 * list.filter((x) => x.token).reduce((a, x) => a + x.text + x.bg, 0) / total) };
}
// Type scale: text styles by size, with the roles that use them and a sample.
{
  const m = new Map(), pc = pageCount('styles');
  for (const p of pages) for (const [k, n] of Object.entries(p.design?.styles || {})) {
    const [role, size, weight, lh, family, ls] = k.split('|');
    const key = [size, weight, lh, family].join('|');
    const e = m.get(key) || { size, weight, lineHeight: lh, family, letterSpacing: ls, n: 0, roles: {}, sample: '', pages: 0 };
    e.n += n; e.roles[role] = (e.roles[role] || 0) + n; if (!e.sample) e.sample = p.design.samples?.[k] || ''; e.pages = Math.max(e.pages, pc.get(k) || 0);
    m.set(key, e);
  }
  const list = [...m.values()].filter((e) => e.n >= 3);
  // the most used styles, shown largest first
  const isHead = (e) => Object.keys(e.roles).some((r) => /^h\d$/.test(r) && e.roles[r] >= e.n / 2);
  const heads = [...new Set(['h1', 'h2', 'h3', 'h4'].flatMap((h) => list.filter((e) => (e.roles[h] || 0) >= e.n / 2).sort((a, b) => b.roles[h] - a.roles[h]).slice(0, 2)))].slice(0, 8), body = list.filter((e) => !isHead(e)).sort((a, b) => b.n - a.n).slice(0, 10);
  ds.typeScale = [...heads, ...body].sort((a, b) => parseFloat(b.size) - parseFloat(a.size) || b.n - a.n).map((e) => ({ ...e, roles: Object.entries(e.roles).sort((a, b) => b[1] - a[1]).map(([r]) => r).slice(0, 3) }));
  const distinct = new Set(list.map((e) => e.size));
  ds.typeStats = { styles: list.length, sizes: distinct.size, half: [...distinct].filter((x) => /\.\d/.test(x)).length };
}
// Other buttons: filled buttons in other colours and outlined ones, grouped by look; the most used is each kind's rule.
{
  const kinds = { filled: new Map(), outline: new Map() };
  const primaryRgb = toRgb(ds.primary || '');
  const borderHex = (b) => { const c = (b || '').match(/rgba?\([^)]*\)/)?.[0]; const r = c && toRgb(c); if (!b || (r && /,0$/.test(r))) return ''; return r ? b.replace(c, hex(r)) : b; };
  for (const p of pages) if (!p.redirected) for (const b of p.buttons || []) {
    const bg = toRgb(b.bg) || ''; const clear = !bg || /,0$/.test(bg) || bg === '255,255,255';
    if (bg === primaryRgb) continue;
    const kind = clear ? (borderHex(b.border) ? 'outline' : null) : 'filled'; if (!kind) continue;
    const k = [clear ? '' : hex(bg), b.color ? hex(toRgb(b.color) || '0,0,0') : '', borderHex(b.border), b.radius, b.height, b.size, b.weight].join('|');
    const e = kinds[kind].get(k) || { bg: clear ? null : hex(bg), color: b.color ? hex(toRgb(b.color) || '0,0,0') : null, border: borderHex(b.border) || null, radius: b.radius, height: b.height, size: b.size, weight: b.weight, pages: new Set(), text: b.text };
    e.pages.add(p.path); kinds[kind].set(k, e);
  }
  const out = (m) => [...m.values()].map((e) => ({ ...e, height: /^[\d.]+px$/.test(e.height || '') ? +parseFloat(e.height).toFixed(1) + 'px' : e.height, pages: e.pages.size })).sort((a, b) => b.pages - a.pages).slice(0, 6);
  ds.secondary = out(kinds.filled); ds.outline = out(kinds.outline);
}
// Inline links and form fields.
{
  const agg = (key, fields) => { const m = new Map(), pc = pageCount(key); for (const p of pages) for (const [k, n] of Object.entries(p.design?.[key] || {})) { const e = m.get(k) || { n: 0, pages: 0 }; e.n += n; e.pages = pc.get(k) || 0; m.set(k, e); } return [...m].sort((a, b) => b[1].pages - a[1].pages || b[1].n - a[1].n).slice(0, 6).map(([k, e]) => ({ ...Object.fromEntries(k.split('|').map((v, i) => [fields[i], v])), n: e.n, pages: e.pages })); };
  ds.links = agg('links', ['color', 'decoration', 'weight']).map((l) => ({ ...l, color: toRgb(l.color) ? hex(toRgb(l.color)) : l.color, token: colourToken.get(toRgb(l.color)) || null }));
  const px = (v) => /^[\d.]+px$/.test(v || '') ? +parseFloat(v).toFixed(1) + 'px' : v;
  ds.fields = agg('fields', ['height', 'radius', 'border', 'bg', 'size']).filter((f) => f.height === 'auto' || parseFloat(f.height) >= 20).map((f) => ({ ...f, height: px(f.height), border: f.border === 'none' ? null : toRgb(f.border) ? hex(toRgb(f.border)) : f.border, bg: toRgb(f.bg) ? hex(toRgb(f.bg)) : f.bg }));
}
const md = [];
const host = (() => { try { return new URL(raw.origin).host; } catch { return raw.origin; } })();
md.push(`# Design rules: ${host}`, '', `Measured by Calque on ${pages.length} pages of ${raw.origin} (${raw.scannedAt.slice(0, 10)}). Read this before changing any page. Every value below is what the site already uses most; when a change needs something new, add a token first.`, '');
md.push('## Rules', '');
md.push('- Colours, radii, spacing and fonts come from the tokens below (`var(--…)`), never from a literal value.');
if (designSystem?.variants?.length) { const v = designSystem.variants[0]; md.push(`- A primary action uses the primary button: background ${toRgb(designSystem.primary) ? hex(toRgb(designSystem.primary)) : designSystem.primary} (${name(toRgb(designSystem.primary))}), radius ${v.radius}, height ${v.height}, text ${v.size} weight ${v.weight}. Other variants below are drift unless they belong to a separate part of the site (app vs marketing).`); }
if (sizes.length) md.push(`- Text sizes: ${sizes.slice(0, 6).map(([s]) => s).join(', ')}. Use one of these before adding a new size.`);
md.push('- Body text contrast at least 4.5:1, large text 3:1.', '- One H1 per page; a title under 65 characters; a meta description of 70 to 160 characters; a canonical URL.', '- Every page has a share image of 1200×630 and twitter:card summary_large_image.', '- Images have alt text and width/height; links and buttons are real `<a href>` and `<button>` elements.');
const fail = issues.filter((i) => i.rule === 'color-contrast' && i.token);
if (fail.length) md.push(`- Do not use ${fail.map((i) => `\`${i.token}\``).join(', ')} for body text on light backgrounds: it fails contrast today.`);
md.push('');
const tokTable = (k, title, n = 24) => { const g = groups[k]; if (!g?.length) return; md.push(`## ${title}`, '', '| Token | Value | Uses | Declared in |', '|---|---|---|---|'); for (const t of g.slice(0, n)) md.push(`| \`${t.name}\` | \`${t.value.replace(/\|/g, '\\|')}\`${t.scope !== ':root' ? ` (${t.scope})` : ''} | ${t.uses} | ${t.def || '–'} |`); md.push(''); };
tokTable('colour', 'Colour tokens'); 
if (textC.length) { const pc = share(textC); md.push('### Text colours in use', '', '| Colour | Share of text | Token |', '|---|---|---|'); for (const [c, n] of textC.slice(0, 8)) { const r = toRgb(c); md.push(`| ${r ? hex(r) : c} | ${pc(n)}% | ${r ? name(r) : '–'} |`); } md.push(''); }
if (bgC.length) { const pc = share(bgC); md.push('### Backgrounds in use', '', '| Colour | Share | Token |', '|---|---|---|'); for (const [c, n] of bgC.slice(0, 6)) { const r = toRgb(c); md.push(`| ${r ? hex(r) : c} | ${pc(n)}% | ${r ? name(r) : '–'} |`); } md.push(''); }
md.push('## Typography', '');
const fontList = Object.entries(fonts).sort((a, b) => b[1] - a[1]).slice(0, 4);
if (fontList.length) md.push(`Fonts: ${fontList.map(([f, n], i) => `${f}${i === 0 ? ' (main)' : ''}`).join(', ')}.`, '');
if (sizes.length) { const pc = share(sizes); md.push('| Size | Share of text |', '|---|---|'); for (const [z, n] of sizes.slice(0, 8)) md.push(`| ${z} | ${pc(n)}% |`); md.push(''); }
tokTable('font', 'Font tokens'); tokTable('type', 'Type tokens', 16);
if (designSystem?.variants?.length) {
  md.push('## Buttons', '', '| | Radius | Height | Text | Pages | Example |', '|---|---|---|---|---|---|');
  designSystem.variants.slice(0, 6).forEach((v, i) => md.push(`| ${i === 0 ? '**Primary (rule)**' : 'Other variant'} | ${v.radius} | ${v.height} | ${v.size} / ${v.weight} | ${v.pages} | ${(v.texts[0] || '').replace(/\|/g, '')} |`));
  md.push('');
}
if (ds.typeScale?.length) {
  md.push('## Type scale', '', 'The most used text styles, largest first. Reuse one of these for new text.', '', '| Size / line height | Weight | Font | Used for | Elements |', '|---|---|---|---|---|');
  for (const t of ds.typeScale) md.push(`| ${t.size} / ${t.lineHeight} | ${t.weight} | ${t.family} | ${t.roles.join(', ')} | ${t.n} |`);
  md.push('');
}
const btnRow = (b) => `| ${b.bg || 'none'} | ${b.color || ''} | ${b.border || 'none'} | ${b.radius} | ${b.height} | ${b.size} / ${b.weight} | ${b.pages} | ${(b.text || '').replace(/\|/g, '')} |`;
if (ds.secondary?.length || ds.outline?.length) {
  md.push('## Secondary and outline buttons', '', 'The first row of each kind is its rule.', '', '| Background | Text | Border | Radius | Height | Text size | Pages | Example |', '|---|---|---|---|---|---|---|---|');
  for (const b of [...(ds.secondary || []).slice(0, 3), ...(ds.outline || []).slice(0, 3)]) md.push(btnRow(b));
  md.push('');
}
if (ds.links?.length) { const l = ds.links[0]; md.push(`## Links in text`, '', `Inline links: ${l.color}${l.token ? ` (\`${l.token}\`)` : ''}, ${l.decoration === 'none' ? 'no underline' : 'underlined'}, weight ${l.weight}.${ds.links.length > 1 ? ` Other styles seen: ${ds.links.slice(1, 4).map((x) => `${x.color} ${x.decoration} ${x.weight} (${x.pages} page${x.pages === 1 ? '' : 's'})`).join(', ')}.` : ''}`, ''); }
if (ds.fields?.length) { const f = ds.fields[0]; md.push('## Form fields', '', `Inputs: height ${f.height}, radius ${f.radius}, border ${f.border || 'none'}, background ${f.bg}, text ${f.size}.${ds.fields.length > 1 ? ` ${ds.fields.length - 1} other style(s) seen.` : ''}`, ''); }
tokTable('radius', 'Radius tokens', 12);
if (radii.length) md.push(`Radii in use: ${radii.slice(0, 6).map(([r]) => r).join(', ')}.`, '');
tokTable('spacing', 'Spacing tokens', 16); tokTable('shadow', 'Shadow tokens', 8);
if (hardcoded.length) { md.push('## Hard-coded colours in the CSS', '', 'Literal colours outside token declarations. Replace them with the matching token when you touch these files.', '', '| File | Count | First one |', '|---|---|---|'); for (const [f, h] of hardcoded.slice(0, 10)) md.push(`| ${f} | ${h.n} | ${h.first} \`${h.sample}\` |`); md.push(''); }
const drift = issues.filter((i) => ['UI consistency', 'Accessibility'].includes(i.kind)).slice(0, 12);
if (drift.length) { md.push('## Known drift', '', 'Open Calque findings that break these rules today.', ''); for (const i of drift) md.push(`- ${i.title}${i.expected ? `: expected ${i.expected}` : ''}`); md.push(''); }
const designRules = md.join('\n');
fs.writeFileSync(path.join(outDir, 'DESIGN.md'), designRules);

const navCount = {};
for (const p of pages) if (!p.redirected) { const k = (p.navLinks || []).length; navCount[k] = (navCount[k] || 0) + 1; }


// ---------- Content: facts that should read the same on every page ----------
// Plan prices: the reference is the pricing page (/pricing, /plans, /tarifs…), so a plan is only one of the site's own
// plans, never a competitor's quoted on a comparison page. A page showing the same plan, currency and period at another
// price disagrees with it. A page that already shows two prices for one plan (a discount, seats) is left out.
if (!raw.partial) {
  const notComment = (h) => !/^\s*(\/\/|\/?\*|#|<!--)/.test(h.code);
  const PRICING = /^\/((\w{2})\/)?(pricing|plans|prices|tarifs|prix|preise|precios)$/;
  const planKey = (s) => String(s || '').toLowerCase().replace(/\b(plan|forfait|offre)\b/g, '').replace(/[^\p{L}\p{N} ]/gu, '').trim();
  const fmt = (f) => `${{ USD: '$', EUR: '€', GBP: '£' }[f.cur] ?? f.cur + ' '}${f.amount}${f.period ? '/' + (f.period === 'year' ? 'year' : 'month') : ''}`;
  const live = pages.filter((p) => !p.redirected && !p.signedIn && p.facts);
  const refPages = live.filter((p) => PRICING.test(p.path));
  const ref = new Map(); // plan|cur|period -> Set(amount)
  for (const p of refPages) for (const f of p.facts.prices) { const k = planKey(f.plan); if (!k || k.split(' ').length > 3) continue; const key = `${k}|${f.cur}|${f.period}`; if (!ref.has(key)) ref.set(key, new Set()); ref.get(key).add(f.amount); }
  const off = new Map(); // key -> { want, seen: Map(amount -> [pages]) }
  for (const p of live) {
    if (PRICING.test(p.path)) continue;
    const mine = new Map();
    for (const f of p.facts.prices) { const key = `${planKey(f.plan)}|${f.cur}|${f.period}`; if (!ref.has(key)) continue; if (!mine.has(key)) mine.set(key, { f, amounts: new Set() }); mine.get(key).amounts.add(f.amount); }
    for (const [key, { f, amounts }] of mine) {
      if (amounts.size > 1) continue;
      const a = [...amounts][0];
      if (ref.get(key).has(a)) continue;
      if (!off.has(key)) off.set(key, { f, want: [...ref.get(key)], seen: new Map() });
      const o = off.get(key); if (!o.seen.has(a)) o.seen.set(a, []); o.seen.get(a).push(p.path);
    }
  }
  for (const [, o] of off) {
    const plan = o.f.plan.split('\n')[0].trim();
    const wrong = [...o.seen].map(([a, ps]) => `${fmt({ ...o.f, amount: a })} on ${ps.slice(0, 4).join(', ')}${ps.length > 4 ? ` +${ps.length - 4}` : ''}`).join(' · ');
    const all = [...o.seen.values()].flat();
    add({ kind: 'Content', severity: 'high', title: `Plan ${plan} has another price than on the pricing page`, detail: `Pricing page: ${o.want.map((a) => fmt({ ...o.f, amount: a })).join(' or ')}. Elsewhere: ${wrong}. Visitors see two prices for the same plan.`, pages: [...new Set([...all, ...refPages.map((p) => p.path)])], hints: grep(`[$€£]\\s?${[...o.seen.keys()][0]}\\b|\\b${[...o.seen.keys()][0]}\\s?[€£]`).filter(notComment).slice(0, 3), expected: `${fmt({ ...o.f, amount: o.want[0] })} everywhere, read from one place (the plans data) on every page`, rule: 'price-mismatch' });
  }
  // Free trial length: one number for the whole site.
  const trials = new Map();
  for (const p of live) for (const d of p.facts.trials || []) { if (!trials.has(d)) trials.set(d, []); trials.get(d).push(p.path); }
  if (trials.size > 1) {
    const list = [...trials].sort((a, b) => b[1].length - a[1].length);
    add({ kind: 'Content', severity: 'medium', title: `Free trial length differs across pages: ${list.map(([d]) => d).join(' and ')} days`, detail: list.map(([d, ps]) => `${d} days on ${pl(ps.length, 'page')} (${ps.slice(0, 3).join(', ')})`).join(' · ') + '.', pages: [...new Set(list.flatMap(([, ps]) => ps))], hints: grep(`${list[1][0]}[- ]day|${list[1][0]} jours`).filter(notComment).slice(0, 3), expected: `${list[0][0]} days everywhere, or the one that is true`, rule: 'trial-mismatch' });
  }
}

for (const i of issues) i.fingerprint = fingerprint(i);

// ---------- tree ----------
const pageIssues = (pathName) => issues.filter((i) => i.pages.includes(pathName));
const scanned = new Map(pages.map((p) => [p.path, p]));
const tree = [];
const statics = raw.routes.filter((r) => !r.dynamic).sort((a, b) => a.route.localeCompare(b.route));
const dyn = raw.routes.filter((r) => r.dynamic).sort((a, b) => a.route.localeCompare(b.route));
for (const r of statics) {
  const p = scanned.get(r.route);
  tree.push({ type: 'page', group: p?.redirected ? 'Redirects' : 'Static pages', route: r.route, file: r.file, path: r.route, title: p?.title || r.route, issues: p ? pageIssues(r.route).length : 0 });
}
for (const r of dyn) {
  const samples = raw.pages.filter((p) => p.route === r.route);
  tree.push({ type: 'collection', group: 'Dynamic pages', route: r.route, file: r.file, count: r.sitemapUrls.length, hasStaticParams: r.hasStaticParams, samples: samples.map((s) => ({ path: s.path, title: s.title, issues: pageIssues(s.path).length })), issues: samples.reduce((s, x) => s + pageIssues(x.path).length, 0) });
}

// Product pages scanned with the test account.
for (const p of pages.filter((x) => x.signedIn)) tree.push({ type: 'page', group: 'Signed-in pages', route: p.route, file: routeInfo.get(p.route)?.file, path: p.path, title: p.title || p.path, issues: pageIssues(p.path).length });

// The site's language folders (4 Dec 2026): the viewer lists them apart from the primary language's pages.
const allPaths = [...new Set([...pages.filter((p) => !p.signedIn).map((p) => p.path), ...smChecked.filter(([, c]) => c.status === 200).map(([p]) => p)])];
const languages = langFolders(allPaths).map((code) => ({ code, count: allPaths.filter((p) => p === `/${code}` || p.startsWith(`/${code}/`)).length }));
const out = {
  languages,
  site: raw.origin, repo: process.env.GITHUB_REPOSITORY || (process.env.PAGEWISE_PUBLIC === '1' ? null : path.basename(path.resolve(repo))), scannedAt: raw.scannedAt,
  stats: { routes: raw.routes.length + raw.privateRoutes.length, publicRoutes: raw.routes.length, privateRoutes: raw.privateRoutes.length, sitemapUrls: raw.sitemapCount, scanned: pages.length, issues: issues.length, notInCode: (raw.notInCode || []).length },
  tree, privateRoutes: raw.privateRoutes.map((r) => ({ ...r, scanned: pages.some((p) => p.signedIn && p.route === r.route) })), signedIn: raw.site?.signedIn || null,
  pages: Object.fromEntries(pages.map((p) => [p.path, {
    path: p.path, route: p.route, file: routeInfo.get(p.route)?.file, id: p.id, status: p.status, finalPath: p.finalPath, redirected: p.redirected,
    title: p.title, description: p.description, canonical: p.canonical, robots: p.robots, ogTitle: p.ogTitle, ogImage: p.ogImage, lang: p.lang, h1: p.h1,
    signedIn: !!p.signedIn, xRobots: p.xRobots, headers: p.headers || null, cookies: (p.cookies || []).map((c) => c.name), share: p.redirected ? null : (() => { const sh = shareOf(p); return { title: sh.title, description: sh.description, image: sh.image, w: sh.info?.w || null, h: sh.info?.h || null, ok: sh.info ? sh.info.status === 200 : null, card: sh.card || null, siteName: sh.siteName || null, icon: sh.icon || null }; })(),
    inSitemap: p.inSitemap, inbound: [...(inbound.get(p.path) || [])].length, outbound: (p.links || []).length, linksTo: [...new Set(p.links || [])].slice(0, 150), height: p.height,
    snapshot: !!p.snapshot, image: !!p.image, css: p.css || [], timing: p.timing,
    perf: p.perf ? { ttfb: p.perf.ttfb, lcp: p.perf.lcp, cls: p.perf.cls, requests: p.perf.requests, bytes: p.perf.bytes, thirdParty: (p.perf.thirdParty || []).length } : null,
    agents: p.agents ? { rawText: p.agents.rawText, renderedText: p.agents.renderedText, jsonld: (p.agents.jsonld || []).flatMap((x) => x.types) } : null,
    qa: p.qa || null, outHosts: p.outHosts || [], forms: p.forms || [],
    issues: pageIssues(p.path).map((i) => i.id),
  }])),
  // the site's dependencies (names only), so Opportunities can tell which tools it works with
  tailwind,
  // analytics, chat, consent… the site loads (scan.mjs, scripts.mjs)
  services: site.services || [],
  stack: (() => { const names = new Set(); for (const d of [repo, ROOT ? path.join(repo, ROOT) : null].filter(Boolean)) { try { const pj = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')); Object.keys({ ...pj.dependencies, ...pj.devDependencies }).forEach((n) => names.add(n)); } catch {} } return [...names].slice(0, 400); })(),
  // where each visible text and class list lives in the code, for visual edits (not for sites scanned from an address)
  srcIndex: process.env.PAGEWISE_PUBLIC === '1' ? null : (() => { try { return buildSourceIndex(repo, ROOT, new Set(raw.pages.flatMap((p) => p.seen || []))); } catch { return null; } })(),
  // the media library (3 Dec 2026): each picture the pages show, by its original address (Next's optimizer unwrapped),
  // with its alt texts and where it is shown
  media: (() => { const m = new Map(); const origin = raw.origin; for (const p of live) for (const im of p.perf?.images || []) { let k = im.src; try { const u = new URL(im.src); const inner = u.pathname.startsWith('/_next/image') ? u.searchParams.get('url') : null; const v = inner ? new URL(inner, origin) : u; k = v.origin === new URL(origin).origin ? v.pathname : v.origin + v.pathname; } catch {} if (!m.has(k)) m.set(k, { src: k, url: im.src, alts: new Set(), noAlt: 0, uses: 0, pages: new Set(), natural: im.natural || 0, bytes: im.bytes || 0, sel: im.sel }); const e = m.get(k); e.uses++; e.pages.add(p.path); if (im.alt === null) e.noAlt++; else if (typeof im.alt === "string") e.alts.add(im.alt); else e.unknown = true; e.bytes = Math.max(e.bytes, im.bytes || 0); } return [...m.values()].sort((a, b) => b.pages.size - a.pages.size).slice(0, 400).map((e) => ({ src: e.src, url: e.url, alts: [...e.alts].slice(0, 5), noAlt: e.noAlt, unknown: !!e.unknown && !e.noAlt && !e.alts.size, uses: e.uses, pages: e.pages.size, sample: [...e.pages].slice(0, 3), natural: e.natural, bytes: e.bytes, sel: e.sel })); })(),
  issues, designSystem, designRules, fonts, navCount, agentReadiness: raw.site ? { llmsTxt: raw.site.llmsTxt, aiBlocked: raw.site.aiBlocked, ai: raw.site.ai || null } : null, settings: raw.site?.settings ? { ...raw.site.settings, inCode: (() => { try { const dirs = [ROOT ? path.join(repo, ROOT) : null, repo].filter(Boolean); const files = []; for (const d of dirs) for (const f of ['next.config.ts', 'next.config.mjs', 'next.config.js', 'vercel.json']) { const fp = path.join(d, f); if (fs.existsSync(fp)) files.push({ file: path.relative(repo, fp), text: fs.readFileSync(fp, 'utf8') }); } return codeRedirects(files); } catch { return []; } })() } : null,
};
fs.writeFileSync(path.join(outDir, 'data.json'), JSON.stringify(out));
const k = {}; issues.forEach((i) => (k[i.kind] = (k[i.kind] || 0) + 1));
console.log('issues', issues.length, k);
