// Calque prototype scanner: repo routes x live site.
// usage: node scan.mjs <repoDir> <siteOrigin> <outDir>
// env: PAGEWISE_ONLY (comma-separated routes to rescan), PAGEWISE_SAMPLES, PAGEWISE_CONCURRENCY, PAGEWISE_CHROME, VERCEL_BYPASS_SECRET
import { readHead, readNotFound, readRobots } from './site-settings.mjs';
import { robotsAi, contentSignal, llmsLinks, BOT_UA, refused, markdownAnswer } from './agent-ready.mjs';
import { scriptsOf } from './scripts.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { oidcToken, OIDC_HEADER } from './oidc.mjs';
import puppeteer from 'puppeteer-core';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readRoutes, matchRoute, inferRoutes } from './routes.mjs';
import { measureEdits } from './edit-check.mjs';
import { readLockfile, osvCheck, findBackends, supabaseOpen, firebaseOpen, certExpiry, emailAuth } from './security-extra.mjs';

const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const [repo, origin, outDir] = process.argv.slice(2);
const SAMPLES_PER_DYNAMIC = Number(process.env.PAGEWISE_SAMPLES || 4);
// A site on the same host as the Calque API (Calque scanning itself): fewer tabs, so the host's traffic protection does
// not take the runner for an attack and then turn away its uploads (28 Nov 2026: every getcalque.com scan was lost).
const sameHost = (() => { try { return new URL(origin).host === new URL(process.env.PAGEWISE_API_URL || process.env.CALQUE_API_URL || '').host; } catch { return false; } })();
const CONCURRENCY = Number(process.env.PAGEWISE_CONCURRENCY || (sameHost ? 2 : 8));
// Reuse: a page whose HTML (and the CSS and JS files it loads) is the same as at the previous scan keeps that scan's
// results instead of being rendered again, for up to a week (then it is rendered anyway). PAGEWISE_PREV is a JSON
// map path -> previous capture ({ fp, at, blocks, html… }); mode "full" renders everything.
// Visual edits waiting for a change (from Calque, written by run.mjs): their elements are measured on each page rendered.
const EDITS = (() => { try { return JSON.parse(fs.readFileSync(process.env.PAGEWISE_EDITS || '', 'utf8')); } catch { return []; } })();
const PREV = (() => { try { return JSON.parse(fs.readFileSync(process.env.PAGEWISE_PREV || '', 'utf8')); } catch { return {}; } })();
const REUSE = process.env.PAGEWISE_MODE !== 'full' && !!Object.keys(PREV).length;
const REUSE_MAX_AGE = 7 * 864e5;
const MAX_CAPTURE_HEIGHT = 16000; // px: longer pages are captured down to this height
const ONLY = process.env.PAGEWISE_ONLY ? new Set(process.env.PAGEWISE_ONLY.split(',').filter(Boolean)) : null;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36 CalqueBot/0.1 (+https://github.com/Unmake-io/calque)';
const HEADERS = process.env.VERCEL_BYPASS_SECRET ? { 'x-vercel-protection-bypass': process.env.VERCEL_BYPASS_SECRET, 'x-vercel-set-bypass-cookie': 'true' } : {};
// Plain requests (HTML fingerprints, stylesheets) send the bypass only: asking Vercel to set its bypass cookie answers
// with a redirect that a cookie-less fetch follows in a loop, and the request fails (snapshots then lost their CSS).
const fetchOpts = { headers: { 'user-agent': UA, ...(process.env.VERCEL_BYPASS_SECRET ? { 'x-vercel-protection-bypass': process.env.VERCEL_BYPASS_SECRET } : {}) } };
// A Vercel share link's access cookie (set by run.mjs when there is no bypass): sent only to the preview's own host.
const SHARE = process.env.VERCEL_SHARE_COOKIE || '', SHARE_HOST = process.env.VERCEL_SHARE_HOST || '';
if (SHARE) { const f0 = globalThis.fetch; globalThis.fetch = (u, o = {}) => { try { if (new URL(typeof u === 'string' ? u : u.url).host === SHARE_HOST) o = { ...o, headers: { ...(o.headers || {}), cookie: SHARE } }; } catch {} return f0(u, o); }; }
// Trusted Sources (run.mjs set VERCEL_OIDC_PREVIEW): the job's OIDC token, only to the site's own host.
const OIDC_HOST = process.env.VERCEL_OIDC_PREVIEW ? (() => { try { return new URL(process.argv[3]).host; } catch { return ''; } })() : '';
if (OIDC_HOST) { const f1 = globalThis.fetch; globalThis.fetch = async (u, o = {}) => { try { if (new URL(typeof u === 'string' ? u : u.url).host === OIDC_HOST) { const t = await oidcToken(); if (t) o = { ...o, headers: { ...(o.headers || {}), [OIDC_HEADER]: t } }; } } catch {} return f1(u, o); }; }
const shareCookies = SHARE ? SHARE.split('; ').map((kv) => { const i = kv.indexOf('='); return { name: kv.slice(0, i), value: kv.slice(i + 1), domain: SHARE_HOST, path: '/', secure: true, httpOnly: true }; }) : [];
const { createHash: sha } = await import('node:crypto');
// The page as served, reduced to what decides how it renders: build ids, Vercel's ?dpl= and nonces change on every
// deploy without changing the page. Script and stylesheet names stay in: Next.js renames them when their code changes.
export function fingerprint(status, url, html) {
  const t = String(html)
    .replace(/<script[^>]*vercel\.live[^>]*><\/script>/g, '') // Vercel's preview toolbar, previews only
    .replace(/[?&]dpl=[\w-]+/g, '')
    .replace(/\snonce="[^"]*"/g, '')
    .replace(/\/_next\/static\/[\w-]+\/_(buildManifest|ssgManifest)\.js/g, '/_next/static/BUILD/_$1.js')
    .replace(/"buildId":"[^"]*"/g, '"buildId":""');
  return sha('sha1').update(status + ' ' + new URL(url).pathname + '\n' + t).digest('hex').slice(0, 20);
}
async function served(pathname) {
  const r = await fetch(origin + pathname, { ...fetchOpts, redirect: 'follow', signal: AbortSignal.timeout(15000) });
  const html = (r.headers.get('content-type') || '').includes('html') ? await r.text() : '';
  return { status: r.status, url: r.url, html };
}
// Review of a preview deployment: the site's own absolute URLs (sitemap, robots) point at production, so they are
// read on the preview instead, by path.
const REVIEW = process.env.PAGEWISE_KIND === 'review';
// A scan of a pasted address (getcalque.com's "Try it on your site", run on Calque's own runners): nobody has shown the
// site is theirs, so no probe beyond what a visitor's browser loads (no exposed files, admin pages, data or DNS checks),
// and at most PAGEWISE_MAX_PAGES pages, the home page first.
const PUBLIC_SCAN = process.env.PAGEWISE_PUBLIC === '1';
const MAX_PAGES = Number(process.env.PAGEWISE_MAX_PAGES || 0);
const here = (u) => { try { const x = new URL(u, origin); return REVIEW ? origin + x.pathname + x.search : x.href; } catch { return u; } };
fs.mkdirSync(path.join(outDir, 'thumbs'), { recursive: true });

let routes = readRoutes(repo);
let pub = routes.filter((r) => !r.isPrivate);

// Time spent in each phase of the scan, in ms (raw.json `phases`, then the report's stats.timing): where a slow scan goes.
const PHASES = {}; let phaseAt = Date.now();
const phase = (k) => { const n = Date.now(); PHASES[k] = (PHASES[k] || 0) + n - phaseAt; phaseAt = n; };
// 1. Sitemaps
async function sitemapUrls(u, seen = new Set()) {
  if (seen.has(u)) return [];
  seen.add(u);
  let xml = '';
  try { xml = await (await fetch(here(u), fetchOpts)).text(); } catch { return []; }
  const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].trim()); // CDATA: All in One SEO (WordPress)
  if (/<sitemapindex/.test(xml)) {
    const all = [];
    for (const l of locs) all.push(...(await sitemapUrls(l, seen)));
    return all;
  }
  return locs;
}
let robots = '';
try { const r = await fetch(origin + '/robots.txt', fetchOpts); robots = r.ok ? await r.text() : ''; } catch {}
const smList = [...robots.matchAll(/Sitemap:\s*(\S+)/gi)].map((m) => m[1]);
const sitemap = new Set();
const sitemapHosts = new Map(); // host -> count, to catch a sitemap listing another domain (www, a preview, staging)
for (const s of smList.length ? smList : [origin + '/sitemap.xml']) for (const u of await sitemapUrls(s)) {
  sitemap.add(u.replace(/\/$/, '') || u);
  try { const h = new URL(u).host; sitemapHosts.set(h, (sitemapHosts.get(h) || 0) + 1); } catch {}
}

const norm = (u) => { const x = new URL(u, origin); return (x.pathname.replace(/\/$/, '') || '/'); };

// No routes in the code (a framework Calque does not read, or a static site): the routes come from the site's own
// URLs, the sitemap first, else the links of the home page (one level).
const framework = routes.framework || null;
const appRoot = routes.root || '';
if (appRoot) console.log(`Site found in ${appRoot}/ (${framework}).`);
if (!routes.length) {
  let paths = [...sitemap].filter((u) => { try { return new URL(u).host === new URL(origin).host || REVIEW; } catch { return false; } }).map(norm);
  if (paths.length < 2) {
    try {
      const html = (await served('/')).html;
      for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#]+)["']/gi)) {
        try { const u = new URL(m[1], origin); if (u.host === new URL(origin).host && !/\.(pdf|png|jpe?g|webp|svg|zip|xml|txt)$/i.test(u.pathname)) paths.push(norm(u.href)); } catch {}
      }
    } catch {}
  }
  routes = inferRoutes([...new Set(paths)]);
  pub = routes.filter((r) => !r.isPrivate);
  console.log(`Routes inferred from the site's URLs (${routes.length}): no Next.js, Astro, SvelteKit or Nuxt pages found in the code.`);
}

// Safety net (30 Nov 2026: Calque's own home page, served by a route handler, was missing from its list): the code is
// read for routes, but the site has the last word. The home page, the sitemap's URLs and the home page's links that no
// route of the code matches are added as routes found on the site (`notInCode`), grouped like inferred ones, so a routing
// convention Calque does not read (route handlers, rewrites, middleware, a CMS) never hides a page.
let NOTINCODE = [];
const HOMELINKS = new Set();
if (routes.length) {
  const host = new URL(origin).host, cand = new Set(['/']);
  for (const u of sitemap) { try { if (new URL(u).host === host) cand.add(norm(u)); } catch {} }
  try {
    const html = (await served('/')).html || '';
    for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#?]+)["']/gi)) {
      try { const u = new URL(m[1], origin); if (u.host === host && !/\.(pdf|png|jpe?g|webp|gif|svg|zip|xml|txt|json|ico|css|js)$/i.test(u.pathname)) { cand.add(norm(u.href)); HOMELINKS.add(norm(u.href)); } } catch {}
    }
  } catch {}
  const missing = [...cand].filter((p) => !matchRoute(routes, p)).slice(0, 200);
  if (missing.length) {
    const found = inferRoutes(missing).map((r) => ({ ...r, notInCode: true }));
    routes.push(...found); pub = routes.filter((r) => !r.isPrivate);
    NOTINCODE = found.map((r) => r.route);
    console.log(`Pages found on the site but not in the code's routes (${found.length}): ${NOTINCODE.slice(0, 10).join(', ')}${found.length > 10 ? '…' : ''}`);
  }
}

// 2. Map sitemap URLs to routes
const byRoute = new Map(pub.map((r) => [r.route, { ...r, sitemapUrls: [] }]));
const unmatched = [];
for (const u of sitemap) {
  const r = matchRoute(pub, norm(u));
  if (r) byRoute.get(r.route).sitemapUrls.push(norm(u)); else unmatched.push(norm(u));
}

// 3. Pick pages to scan
const queue = []; queue.next = 0;
for (const r of byRoute.values()) {
  if (process.env.CALQUE_PRODUCT_ONLY) break; // Scan now: product pages only, found after the sign-in below
  if (ONLY && !ONLY.has(r.route)) continue;
  if (!r.dynamic) queue.push({ route: r.route, path: r.route, inSitemap: r.sitemapUrls.includes(r.route) });
  else if (r.sitemapUrls.length) r.sitemapUrls.slice(0, SAMPLES_PER_DYNAMIC).forEach((p, k) => queue.push({ route: r.route, path: p, inSitemap: true, sameTemplate: k > 0 }));
  // a dynamic route the sitemap gives no URL for (a sitemap pointing at another domain, or none): the home page's links
  // that match it (6 Dec 2026, persona test 2: the starter's blog never showed in Pages)
  else [...HOMELINKS].filter((p) => matchRoute([r], p)).slice(0, SAMPLES_PER_DYNAMIC).forEach((p, k) => queue.push({ route: r.route, path: p, inSitemap: false, sameTemplate: k > 0 }));
}
if (MAX_PAGES && queue.length > MAX_PAGES) { queue.sort((a, b) => (a.path === '/' ? -1 : b.path === '/' ? 1 : a.path.split('/').length - b.path.split('/').length)); queue.length = MAX_PAGES; }

phase('sitemap');
// 4. Scan
const browser = await puppeteer.launch({ executablePath: process.env.PAGEWISE_CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const results = [];
const sheetUrls = new Set();
// Each worker takes pages from a list; signed-in pages use their own browser context holding the test account session.
// Pages render side by side, so all but one tab would be hidden: Chrome then records no LCP, pauses animation frames
// and may delay lazy content. Focus emulation keeps every tab visible, as a visitor's would be.
async function openPage(ctx) {
  const page = await ctx.newPage();
  try { await (await page.createCDPSession()).send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
  if (shareCookies.length) { try { await page.setCookie(...shareCookies); } catch {} }
  if (OIDC_HOST) {
    await page.setRequestInterception(true);
    page.on('request', async (req) => {
      if (req.isInterceptResolutionHandled?.()) return;
      try { if (new URL(req.url()).host === OIDC_HOST) { const t = await oidcToken(); return req.continue(t ? { headers: { ...req.headers(), [OIDC_HEADER]: t } } : undefined); } } catch {}
      req.continue().catch(() => {});
    });
  }
  return page;
}
async function worker(list = queue, ctx = browser, cookies = null) {
  const page = await openPage(ctx);
  if (cookies) await page.setCookie(...cookies);
  await page.setUserAgent(UA);
  if (Object.keys(HEADERS).length) await page.setExtraHTTPHeaders(HEADERS);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  // Cookies: the scanner never answers a consent banner, so any cookie found here was set before consent.
  const cdp = await page.createCDPSession();
  const seenCookies = new Set();
  while (list.next < list.length) {
    const q = list[list.next++];
    const id = q.path === '/' ? 'home' : q.path.slice(1).replace(/[^a-z0-9]+/gi, '-');
    let fp = null, servedHtml = null;
    if (!cookies) { // signed-in pages are always rendered: a plain request only gets the sign-in page
      try { const sv = await served(q.path); fp = fingerprint(sv.status, sv.url, sv.html); servedHtml = sv.html; } catch {}
      const prev = PREV[q.path];
      if (REUSE && fp && prev?.fp === fp && prev.blocks && prev.at && Date.now() - Date.parse(prev.at) < REUSE_MAX_AGE) {
        const file = await fetch(prev.blocks, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        // a result saved before the mobile checks (or the forms list, 3 Dec 2026) existed is rendered again once, so
        // every page gets them
        if (file && !Array.isArray(file) && file.result && ('mobile' in file.result || file.result.sameTemplate) && 'forms' in file.result) {
          fs.mkdirSync(path.join(outDir, 'blocks'), { recursive: true }); fs.writeFileSync(path.join(outDir, 'blocks', id + '.json'), JSON.stringify(file));
          // a result saved before the language checks: its hreflang read from the HTML just fetched
          const extra = !('hreflang' in file.result) && servedHtml ? { hreflang: metaOf(servedHtml.split(/<\/head>/i)[0]).hreflang || [] } : {};
          results.push({ ...file.result, ...extra, ...q, id, fp, reused: prev, snapshot: false, image: false, rawHtml: servedHtml, editCheck: undefined });
          process.stdout.write('=');
          continue;
        }
      }
    }
    try {
      await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
      const t0 = Date.now(), t = {};
      // Wait for the page to load, then give the network a short, capped chance to settle: sites that keep
      // polling (analytics, chat widgets) would otherwise hold every page for the whole timeout.
      if (q.view) await page.goto('about:blank').catch(() => {}); // a # alone would not reload the page
      const resp = await page.goto(origin + q.path, { waitUntil: 'load', timeout: 30000 });
      await page.waitForNetworkIdle({ idleTime: 300, timeout: 1500 }).catch(() => {});
      // The host's traffic protection answered instead of the site (Vercel Security Checkpoint, Cloudflare challenge):
      // that page says nothing about the site, so it is reported as not scanned rather than audited.
      { const h = resp?.headers() || {}; const st = resp?.status() ?? 0;
        if (h['x-vercel-mitigated'] === 'challenge' || h['cf-mitigated'] === 'challenge' || ((st === 403 || st === 429 || st === 503) && /security checkpoint|just a moment|attention required/i.test(await page.title().catch(() => '')))) throw new Error(`challenged by the host's traffic protection (${st})`); }
      t.load = Date.now() - t0;
      const finalPath = norm(page.url());
      const data = await page.evaluate((orig) => {
        const meta = (sel) => document.querySelector(sel)?.getAttribute('content') || null;
        const links = [...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => h.startsWith(orig)).map((h) => { const u = new URL(h); return u.pathname.replace(/\/$/, '') || '/'; });
        const buttons = [...document.querySelectorAll('button, a[class*="btn"], a[class*="button"], [role="button"]')]
          .filter((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 40 && r.height > 24 && cs.visibility !== 'hidden' && cs.display !== 'none' && (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(cs.borderTopWidth) > 0); })
          .slice(0, 60)
          .map((el) => { const cs = getComputedStyle(el); return { sig: [cs.backgroundColor, cs.borderTopLeftRadius, cs.fontSize, cs.fontWeight, cs.height].join(' | '), bg: cs.backgroundColor, radius: cs.borderTopLeftRadius, size: cs.fontSize, weight: cs.fontWeight, height: cs.height, color: cs.color, border: parseFloat(cs.borderTopWidth) > 0 ? `${cs.borderTopWidth} ${cs.borderTopColor}` : '', text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40) }; });
        const fonts = {};
        document.querySelectorAll('h1,h2,h3,p,a,button,li,span').forEach((el) => { const f = getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '').trim(); fonts[f] = (fonts[f] || 0) + 1; });
        const header = document.querySelector('header');
        const navLinks = header ? [...header.querySelectorAll('a[href]')].map((a) => (a.innerText || '').trim()).filter(Boolean) : [];
        // for Opportunities: questions the page already answers (FAQ headings, details, dt) and the sites it links to
        const qs = [...document.querySelectorAll('h2,h3,h4,summary,dt,button[aria-expanded]')].map((e) => (e.innerText || '').trim().replace(/\s+/g, ' ')).filter((t) => t.endsWith('?') && t.length < 200);
        const self = new URL(orig).hostname.replace(/^www\./, '');
        const outHosts = [...new Set([...document.querySelectorAll('a[href^="http"]')].map((a) => { try { return new URL(a.href).hostname.replace(/^www\./, ''); } catch { return ''; } }).filter((h) => h && h !== self && !h.endsWith('.' + self)))].slice(0, 40);
        // Forms (3 Dec 2026): where each form sends, for Calque Forms. Sign-in and search forms are not site forms.
        // `to`: calque (posts to Calque Forms), service (another host: Formspree, the old builder…), site (one of the
        // site's own routes), script (no action, a handler the page attached), none (no action and, on a React page,
        // no handler: the visitor's message goes nowhere), unknown (no action, a framework we cannot read).
        const forms = [];
        for (const f of document.querySelectorAll('form')) {
          if (forms.length >= 8) break;
          if (f.querySelector('input[type=password]') || f.getAttribute('role') === 'search' || f.querySelector('input[type=search]')) continue;
          const named = [...f.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 4 && r.height > 4; });
          if (!named.length) continue;
          const fields = [...new Set(named.map((x) => x.name || x.id || x.type).filter(Boolean))].slice(0, 12);
          if (fields.length === 1 && /^(q|s|search|query)$/i.test(fields[0])) continue;
          const raw = (f.getAttribute('action') || '').trim();
          let to = 'unknown', host = null;
          if (raw && !/^(#|javascript:)/i.test(raw)) {
            try {
              const u = new URL(raw, location.href); host = u.hostname.replace(/^www\./, '');
              to = /(^|\.)getcalque\.com$/.test(u.hostname) && u.pathname.startsWith('/f/') ? 'calque' : u.origin === location.origin ? 'site' : 'service';
            } catch {}
          } else {
            const rk = Object.keys(f).find((k) => k.startsWith('__reactProps$'));
            const btn = f.querySelector('button:not([type=button]), input[type=submit]');
            const bk = btn && Object.keys(btn).find((k) => k.startsWith('__reactProps$'));
            if (f.onsubmit || (rk && f[rk]?.onSubmit) || (bk && btn[bk]?.onClick) || f.hasAttribute('x-on:submit') || f.hasAttribute('@submit') || f.hasAttribute('v-on:submit')) to = 'script';
            else if (rk) to = 'none';
          }
          const hidden = f.querySelector('input[type=hidden][name=_form]')?.value;
          let head = null;
          for (let el = f; el && !head && el !== document.body; el = el.parentElement) { const h = el.querySelector('h1,h2,h3,h4,legend'); if (h && !f.contains(h) || h?.tagName === 'LEGEND') head = (h.innerText || '').trim().replace(/\s+/g, ' '); }
          const name = (hidden || f.getAttribute('aria-label') || f.getAttribute('name') || head || f.id || '').slice(0, 60) || null;
          const r = f.getBoundingClientRect();
          forms.push({ name, to, host, fields, inFooter: !!f.closest('footer'), visible: r.width > 0 && r.height > 0 });
        }
        return {
          forms,
          qa: { questions: qs.length, details: document.querySelectorAll('details').length, sample: qs.slice(0, 30) },
          outHosts,
          title: document.title || null,
          description: meta('meta[name="description"]'),
          canonical: document.querySelector('link[rel="canonical"]')?.href || null,
          robots: meta('meta[name="robots"]'),
          ogTitle: meta('meta[property="og:title"]'),
          ogImage: meta('meta[property="og:image"]'),
          legal: [...document.querySelectorAll('a[href]')].filter((a) => /privacy|confidentialit|datenschutz|privacidad|cookie|mentions|legal|impressum|terms|cgu|cgv/i.test((a.innerText || '') + ' ' + a.getAttribute('href'))).slice(0, 12).map((a) => ({ text: (a.innerText || '').trim().slice(0, 40), href: a.href })),
          share: {
            ogTitle: meta('meta[property="og:title"]'), ogDescription: meta('meta[property="og:description"]'),
            ogImage: meta('meta[property="og:image"]'), ogImageRaw: document.querySelector('meta[property="og:image"]')?.getAttribute('content') || null,
            ogImageW: Number(meta('meta[property="og:image:width"]')) || null, ogImageH: Number(meta('meta[property="og:image:height"]')) || null,
            ogUrl: meta('meta[property="og:url"]'), ogSiteName: meta('meta[property="og:site_name"]'), ogType: meta('meta[property="og:type"]'),
            card: meta('meta[name="twitter:card"]'), twTitle: meta('meta[name="twitter:title"]'), twDescription: meta('meta[name="twitter:description"]'), twImage: meta('meta[name="twitter:image"]'),
            icon: document.querySelector('link[rel~="icon"]')?.href || null,
          },
          lang: document.documentElement.lang || null,
          hreflang: [...document.querySelectorAll('link[rel~="alternate"][hreflang]')].map((l) => [l.getAttribute('hreflang'), l.href]),
          h1: [...document.querySelectorAll('h1')].map((h) => h.innerText.trim().slice(0, 120)),
          imgNoAlt: [...document.querySelectorAll('img:not([alt])')].length,
          links: [...new Set(links)],
          buttons, fonts, navLinks,
          height: document.documentElement.scrollHeight,
          design: (() => {
            // What the page actually uses, counted on visible elements: the raw material for DESIGN.md.
            const text = {}, bg = {}, size = {}, radius = {}, inc = (m, k) => { if (k) m[k] = (m[k] || 0) + 1; };
            // Tailwind (30 Nov 2026): arbitrary values (p-[13px], text-[#8f8dff]) and two classes of one family on one
            // element (p-4 p-6), counted on every element; analyze reports them only on Tailwind sites.
            const twArb = {}, twConf = {}; let twN = 0, twAll = 0;
            const fam = (b) => { if (/^(inset-ring|inset-shadow|ring|outline|divide|space-y-reverse|space-x-reverse)/.test(b)) return null; const m = /^-?(p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|w|h|size|min-w|min-h|max-w|max-h|inset(?:-[xy])?|top|right|bottom|left|z|order|basis|grow|shrink|leading|tracking|opacity|rounded(?:-(?:tl|tr|br|bl|ss|se|es|ee|t|r|b|l|s|e))?|shadow|font|text|bg|border(?:-[xytrblse])?|grid-cols|grid-rows|col-span|row-span|items|justify|content|self|place-[a-z]+|object|aspect|duration|ease|delay)(?:-|$)/.exec(b); if (!m) return /^(block|inline|inline-block|flex|inline-flex|grid|inline-grid|hidden|contents)$/.test(b) ? 'display' : /^flex-(row|col)/.test(b) ? 'flex-dir' : null;
              let f = m[1]; const rest = b.slice(m[0].length);
              if (f === 'text') f = /^(xs|sm|base|lg|[0-9]?xl)(\/.+)?$|^\[\d/.test(rest) ? 'text-size' : /^(left|center|right|justify|start|end)$/.test(rest) ? 'text-align' : /^(ellipsis|clip|wrap|nowrap|balance|pretty)$/.test(rest) ? null : 'text-color';
              else if (f === 'font') f = /^(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$|^\[\d/.test(rest) ? 'font-weight' : 'font-family';
              else if (f === 'bg') f = /^(cover|contain|center|top|bottom|left|right|fixed|local|scroll|no-repeat|repeat|clip-|origin-|linear|radial|conic|gradient|none|blend|size-|position-|image-)|^\[(url|[a-z-]*gradient)/.test(rest) ? null : 'bg-color';
              else if (/^border/.test(f)) f = /^(solid|dashed|dotted|double|none|hidden|collapse|separate)$/.test(rest) ? 'border-style' : /^\d+$|^$|^\[\d/.test(rest) ? f + '-width' : f + '-color';
              else if (f === 'shadow') f = /^(2xs|xs|sm|md|lg|xl|2xl|none|inner)?$/.test(rest) ? 'shadow-size' : 'shadow-color';
              else if (f === 'object') f = /^(cover|contain|fill|none|scale-down)$/.test(rest) ? 'object-fit' : 'object-position';
              return f; };
            let n = 0;
            for (const el of document.body.querySelectorAll('*')) {
              if (++n > 4000) break;
              const cls = typeof el.className === 'string' ? el.className.trim() : '';
              if (cls && cls.length < 2000) {
                const seen = {};
                for (const t of cls.split(/\s+/)) {
                  twAll++;
                  let i = -1, d = 0; for (let j = 0; j < t.length; j++) { const ch = t[j]; if (ch === '[') d++; else if (ch === ']') d--; else if (ch === ':' && !d) i = j; }
                  const v = t.slice(0, i + 1), imp = /^!|!$/.test(t.slice(i + 1)), b = t.slice(i + 1).replace(/^!|!$/g, '');
                  const f = fam(b); if (!f) continue; twN++;
                  const av = /-\[([^\]]+)\]$/.exec(b); if (av && /^-?[\d.]+(px|rem|em)$|^#[0-9a-f]{3,8}$|^(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\(/i.test(av[1]) && Object.keys(twArb).length < 400) inc(twArb, b);
                  const k = v + f; if (imp) continue; if (seen[k] && seen[k] !== b && Object.keys(twConf).length < 40) inc(twConf, [seen[k], b].sort().join(' ') + '|' + el.tagName.toLowerCase()); seen[k] = b;
                }
              }
              const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
              const cs = getComputedStyle(el);
              const ownText = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
              if (ownText) { inc(text, cs.color); inc(size, cs.fontSize); }
              if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)') inc(bg, cs.backgroundColor);
              if (parseFloat(cs.borderTopLeftRadius) > 0 && r.width > 16) inc(radius, cs.borderTopLeftRadius);
            }
            // Text styles (the type scale): tag, size, weight, line height and family of elements holding text.
            const styles = {}, samples = {};
            for (const el of document.body.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, a, button, label, small, span, blockquote, figcaption, td, th')) {
              if (![...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim().length > 2)) continue;
              const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
              const cs = getComputedStyle(el);
              const role = /^H\d$/.test(el.tagName) ? el.tagName.toLowerCase() : ['BUTTON', 'A', 'LABEL', 'SMALL', 'TH', 'TD'].includes(el.tagName) ? el.tagName.toLowerCase() : 'text';
              const k = [role, cs.fontSize, cs.fontWeight, cs.lineHeight, cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), cs.letterSpacing].join('|');
              styles[k] = (styles[k] || 0) + 1;
              if (!samples[k]) samples[k] = (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 48);
            }
            // Inline links inside running text, and form fields: their variants are compared across pages.
            const links = {};
            for (const a of document.body.querySelectorAll('p a, li a, td a, blockquote a, figcaption a')) {
              const r = a.getBoundingClientRect(); if (!r.width || !(a.innerText || '').trim()) continue;
              const cs = getComputedStyle(a);
              if (cs.display !== 'inline' || cs.backgroundColor !== 'rgba(0, 0, 0, 0)') continue;
              const k = [cs.color, cs.textDecorationLine === 'none' ? 'none' : 'underline', cs.fontWeight].join('|'); links[k] = (links[k] || 0) + 1;
            }
            const fields = {};
            for (const f of document.body.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=range]):not([type=file]), textarea, select')) {
              const r = f.getBoundingClientRect(); if (r.width < 40 || r.height < 20) continue; // skip hidden helpers (honeypots, 1px inputs)
              const cs = getComputedStyle(f);
              const k = [f.tagName === 'TEXTAREA' ? 'auto' : cs.height, cs.borderTopLeftRadius, parseFloat(cs.borderTopWidth) > 0 ? cs.borderTopColor : 'none', cs.backgroundColor, cs.fontSize].join('|'); fields[k] = (fields[k] || 0) + 1;
            }
            return { text, bg, size, radius, styles, samples, links, fields, twArb, twConf, twN, twAll };
          })(),
        };
      }, origin);
      // Performance and agent-readiness, read from what this load already produced (no extra page load).
      const extra = await page.evaluate(async (orig) => {
        const sel = (el) => { if (!el || !el.tagName) return ''; const c = [...(el.classList || [])].slice(0, 2).join('.'); return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (c ? '.' + c : ''); };
        const buffered = (type, fn) => new Promise((res) => { try { const o = new PerformanceObserver((l) => fn(l.getEntries())); o.observe({ type, buffered: true }); setTimeout(() => { o.disconnect(); res(); }, 60); } catch { res(); } });
        let lcp = 0, lcpEl = '', cls = 0; const shifts = {};
        await buffered('largest-contentful-paint', (es) => { for (const e of es) { lcp = e.startTime; lcpEl = sel(e.element); } });
        await buffered('layout-shift', (es) => { for (const e of es) { if (e.hadRecentInput) continue; cls += e.value; for (const s of e.sources || []) { const k = sel(s.node); if (k) shifts[k] = (shifts[k] || 0) + e.value; } } });
        const nav = performance.getEntriesByType('navigation')[0] || {};
        const res = performance.getEntriesByType('resource');
        const size = (r) => r.transferSize || r.encodedBodySize || 0;
        const by = { script: 0, css: 0, img: 0, font: 0, other: 0 };
        for (const r of res) { const k = r.initiatorType === 'script' ? 'script' : r.initiatorType === 'img' || /\.(png|jpe?g|webp|avif|gif|svg)(\?|$)/i.test(r.name) ? 'img' : /\.css(\?|$)/.test(r.name) || r.initiatorType === 'link' && /css/.test(r.name) ? 'css' : /\.(woff2?|ttf|otf)(\?|$)/.test(r.name) ? 'font' : 'other'; by[k] += size(r); }
        const sizeOf = Object.fromEntries(res.map((r) => [r.name, size(r)]));
        const images = [...document.images].filter((i) => i.currentSrc && i.getBoundingClientRect().width > 0).map((i) => ({
          src: i.currentSrc, alt: i.getAttribute('alt'), attr: (i.getAttribute('src') || '').slice(0, 500), bytes: sizeOf[i.currentSrc] || 0, natural: i.naturalWidth, nh: i.naturalHeight, shown: Math.round(i.getBoundingClientRect().width),
          noDims: !(i.getAttribute('width') && i.getAttribute('height')) && getComputedStyle(i).aspectRatio === 'auto', lazy: i.loading === 'lazy', sel: sel(i), top: Math.round(i.getBoundingClientRect().top + scrollY), priority: (i.getAttribute('fetchpriority') || '').toLowerCase(),
        }));
        // Parser-inserted scripts only: scripts a framework adds later (Next.js prefetches) are async by nature, even
        // without the attribute, so the .async property is the test, not the attribute.
        const blocking = [...document.querySelectorAll('head script[src]')].filter((s) => !s.async && !s.defer && s.type !== 'module' && !s.noModule).map((s) => s.src);
        const insecure = location.protocol === 'https:' ? [...new Set([...res.map((r) => r.name), ...[...document.querySelectorAll('img[src],script[src],link[href],iframe[src],video[src],audio[src],source[src]')].map((e) => e.src || e.href)].filter((u) => /^http:\/\//.test(u || '')))].slice(0, 20) : [];
        const scripts = [...new Set(res.filter((r) => /\.m?js(\?|$)/.test(r.name) || r.initiatorType === 'script').map((r) => r.name).filter((u) => { try { return new URL(u).host === location.host; } catch { return false; } }))];
        const thirdParty = [...new Set(res.map((r) => { try { return new URL(r.name).host; } catch { return ''; } }).filter((h) => h && h !== location.host))];
        // Main-thread blocking during the load (Long Animation Frames, buffered): total blocking time past 50 ms per
        // frame, and the scripts that took the most of it.
        let tbt = 0; const loafBy = {};
        await buffered('long-animation-frame', (es) => { for (const e of es) { tbt += Math.max(0, (e.blockingDuration ?? e.duration - 50)); for (const sc of e.scripts || []) { const u = (sc.sourceURL || sc.invoker || '').split('?')[0]; if (u) loafBy[u] = (loafBy[u] || 0) + sc.duration; } } });
        const tbtScripts = Object.entries(loafBy).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([u, d]) => [u, Math.round(d)]);
        // The LCP element when it is an image: lazy loading or no priority delays the main content
        let lcpImg = null; await buffered('largest-contentful-paint', (es) => { const el = es[es.length - 1]?.element; if (el && el.tagName === 'IMG') lcpImg = { src: el.currentSrc || el.src, lazy: el.loading === 'lazy', priority: (el.getAttribute('fetchpriority') || '').toLowerCase(), sel: sel(el) }; });
        // Fonts: files loaded, and faces that leave text invisible while they load (font-display auto or block)
        const fontFiles = res.filter((r) => /\.(woff2?|ttf|otf)(\?|$)/.test(r.name)).map((r) => [r.name, size(r)]);
        const blockFonts = [...new Set([...document.fonts].filter((f) => f.status === 'loaded' && (f.display === 'auto' || f.display === 'block')).map((f) => f.family.replace(/["']/g, '')))].slice(0, 6);
        const domSize = document.getElementsByTagName('*').length;
        const cssFiles = [...document.querySelectorAll('link[rel=stylesheet][href]')].map((l) => l.href).filter((u) => { try { return new URL(u).host === location.host; } catch { return false; } }).slice(0, 5);
        const thirdScripts = [...new Set(res.filter((r) => r.initiatorType === 'script' || /\.m?js(\?|$)/.test(r.name)).map((r) => r.name).filter((u) => { try { return new URL(u).host !== location.host; } catch { return false; } }))].slice(0, 30);
        // Files from public CDNs (fixed versions) loaded without Subresource Integrity: a hacked CDN would run its code here.
        const CDN = /(^|\.)(cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|code\.jquery\.com|stackpath\.bootstrapcdn\.com|maxcdn\.bootstrapcdn\.com|ajax\.googleapis\.com|cdn\.skypack\.dev|esm\.sh)$/;
        const noSri = [...document.querySelectorAll('script[src], link[rel=stylesheet][href]')].filter((n) => { try { const u = new URL(n.src || n.href); return u.host !== location.host && CDN.test(u.hostname) && !n.integrity; } catch { return false; } }).map((n) => n.src || n.href).slice(0, 10);
        // Clickable things agents cannot recognise: pointer cursor on an element that is not a link, button or control.
        const fake = {};
        for (const el of document.querySelectorAll('div, span, li, td, img, svg, p')) {
          if (getComputedStyle(el).cursor !== 'pointer' || el.closest('a, button, [role=button], [role=link], [role=tab], [role=menuitem], label, summary, input, select, textarea')) continue;
          if (el.parentElement && getComputedStyle(el.parentElement).cursor === 'pointer') continue;
          if (el.getAttribute('role') || el.getAttribute('tabindex') !== null) continue;
          const k = sel(el); fake[k] = (fake[k] || 0) + 1;
        }
        const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => { try { const j = JSON.parse(s.textContent); const items = Array.isArray(j) ? j : j['@graph'] || [j]; return { ok: true, types: items.map((x) => x['@type']).flat().filter(Boolean) }; } catch { return { ok: false, types: [] }; } });
        // Facts a reader compares from page to page: plan prices (with the plan's name, read from the card around the
        // price) and free trial lengths. Only what is visible counts, so the hidden side of a monthly / yearly toggle
        // and struck-through old prices are left out.
        const facts = (() => {
          const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.opacity !== '0'; };
          const PRICE = /(?:([$€£])\s?(\d{1,5}(?:[.,]\d{1,2})?)|(\d{1,5}(?:[.,]\d{1,2})?)\s?(€|£|\$|EUR|USD|GBP)(?![A-Za-z]))/i;
          const prices = [];
          const els = [...document.body.querySelectorAll('*')].filter((el) => !['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'svg'].includes(el.tagName));
          const own = els.filter((el) => { const t = el.innerText || ''; return t.length <= 40 && PRICE.test(t); });
          const deepest = own.filter((el) => !own.some((o) => o !== el && el.contains(o)));
          for (const el of deepest.slice(0, 80)) {
            if (!visible(el) || el.closest('del, s, strike, [aria-hidden="true"], [hidden]')) continue;
            const m = (el.innerText || '').match(PRICE); if (!m) continue;
            const cur = { '$': 'USD', '€': 'EUR', '£': 'GBP' }[m[1] || m[4]] || (m[1] || m[4] || '').toUpperCase();
            const amount = Number((m[2] || m[3]).replace(',', '.'));
            // the card: the largest ancestor up to 6 levels that still reads like one offer (under 700 characters)
            let card = el, up = el.parentElement;
            for (let i = 0; i < 6 && up && up !== document.body && (up.innerText || '').length < 700; i++) { card = up; up = up.parentElement; }
            const ctx = (card.innerText || '').replace(/\s+/g, ' ');
            const firstLine = (t) => (t || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
            // in a comparison table the plan is the header cell holding the price, not the card around the table
            const cell = el.closest('th, td, [role="columnheader"], [role="cell"]');
            // the plan's name: the nearest heading-like text going up from the price, so a section title above
            // several cards ("Simple pricing") is never taken for a plan
            // a heading's own text, so a badge inside it ("Pro  Popular") is not part of the name
            const own = (h) => { const t = [...h.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(' ').replace(/\s+/g, ' ').trim(); return t || firstLine(h.innerText); };
            const nameIn = (box) => [...box.querySelectorAll('h1, h2, h3, h4, h5, [class*="title" i], [class*="name" i], strong, b')].map(own)
              .find((t) => t && t.length <= 30 && !/\d/.test(t) && !PRICE.test(t));
            let named = null;
            for (let box = el.parentElement, i = 0; box && box !== card.parentElement && i < 7 && !named; box = box.parentElement, i++) named = nameIn(box);
            const head = (cell && firstLine((cell.innerText || '').replace(PRICE, '')).replace(/\/\s*\w+|[\d$€£.,]/g, '').trim().slice(0, 30)) || named;
            const near = (el.parentElement?.innerText || '') + ' ' + (el.nextElementSibling?.innerText || '');
            const period = /\b(year|yr|annual|annually|an|année|annuel)\b/i.test(near) ? 'year' : /\b(month|mo|mois|mensuel)\b/i.test(near) ? 'month' : /billed (annually|yearly)|facturé annuellement/i.test(ctx) ? 'year' : '';
            prices.push({ plan: head || '', amount, cur, period, sel: sel(el) });
          }
          const text = document.body.innerText || '';
          const trials = [...text.matchAll(/(\d{1,3})[- ]day(?:s)?(?: free)? trial|essai(?: gratuit)? de (\d{1,3}) jours|(\d{1,3}) jours d['’]essai/gi)].map((m) => Number(m[1] || m[2] || m[3]));
          return { prices, trials: [...new Set(trials)] };
        })();
        // The texts a visitor reads on this page, normalised like the source index's keys (normText in
        // source-index.mjs: keep in step), so the index keeps what the site shows first when a repository has more
        // texts than its cap (Privacyboard: 35,000 strings in the code, 6,000 kept)
        const seen = (() => {
          const norm = (t) => String(t || '').replace(/\u00a0/g, ' ').replace(/\u2019/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120);
          const out = new Set(), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n && out.size < 1500; n = w.nextNode()) {
            const p = n.parentElement; if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(p.tagName)) continue;
            const t = norm(n.nodeValue); if (t.length < 3) continue;
            out.add(t); const all = norm(p.textContent); if (all.length >= 3) out.add(all);
          }
          return [...out];
        })();
        return {
          facts, seen,
          perf: { insecure, scripts, noSri, tbt: Math.round(tbt), tbtScripts, lcpImg, fontFiles, blockFonts, domSize, thirdScripts, cssFiles, ttfb: Math.round(nav.responseStart || 0), dcl: Math.round(nav.domContentLoadedEventEnd || 0), lcp: Math.round(lcp), lcpEl, cls: +cls.toFixed(3), shifts, requests: res.length + 1, bytes: { html: nav.transferSize || nav.encodedBodySize || 0, ...by }, images, blocking, thirdParty },
          agents: { fakeButtons: fake, jsonld: ld, renderedText: (document.body.innerText || '').replace(/\s+/g, ' ').trim().length },
        };
      }, origin);
      // Layout shift depends on load timing (fonts, images, a cold CDN right after a deploy): a page over the 0.1
      // threshold is loaded once more and keeps the lower value, so one unlucky load does not raise an alert.
      if (extra?.perf?.cls > 0.1) {
        try {
          await page.reload({ waitUntil: 'load', timeout: 30000 });
          await page.waitForNetworkIdle({ idleTime: 500, timeout: 5000 }).catch(() => {});
          const again = await page.evaluate(() => new Promise((res) => { let c = 0; try { const o = new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) c += e.value; }); o.observe({ type: 'layout-shift', buffered: true }); setTimeout(() => { o.disconnect(); res(c); }, 60); } catch { res(null); } }));
          if (typeof again === 'number') { extra.perf.clsFirst = extra.perf.cls; if (again < extra.perf.cls) extra.perf.cls = +again.toFixed(3); }
        } catch {}
      }
      // Content blocks with a hash each, so the next scan (or a preview) can tell which parts of the page changed.
      const blocks = await page.evaluate(() => {
        const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
        const path = (el) => { const parts = []; while (el && el !== document.body && parts.length < 14) { const p = el.parentElement; if (!p) break; const same = [...p.children].filter((c) => c.tagName === el.tagName); parts.unshift(el.tagName.toLowerCase() + (same.length > 1 ? `:nth-of-type(${same.indexOf(el) + 1})` : '')); el = p; } return 'body > ' + parts.join(' > '); };
        // Asset URLs without what changes on every deploy: Vercel's ?dpl= deployment id, and the resize parameters of
        // Next.js images (the image itself is the url parameter). Otherwise every image looks changed after each deploy.
        const stable = (u) => { if (!u) return ''; try { const x = new URL(u, location.href); if (x.pathname === '/_next/image') return x.searchParams.get('url') || u; x.searchParams.delete('dpl'); return x.pathname + x.search; } catch { return u; } };
        const out = []; let n = 0;
        for (const el of document.body.querySelectorAll('header, nav, footer, section, article, aside, main > div, h1, h2, h3, h4, p, li, a, button, img, picture, svg, form, table, figure, blockquote, label, input, select, textarea, [class*="card"]')) {
          if (++n > 1500 || out.length >= 450) break;
          if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
          const r = el.getBoundingClientRect(); if (r.width < 8 || r.height < 8) continue;
          const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
          const text = (el.innerText || el.getAttribute('alt') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 600);
          const look = [cs.color, cs.backgroundColor, cs.fontSize, cs.fontWeight, cs.fontFamily.split(',')[0], cs.borderRadius, cs.borderTopWidth, cs.borderTopColor, cs.paddingTop, cs.paddingLeft, cs.gap, cs.boxShadow, el.tagName === 'IMG' ? '' : Math.round(r.width / 12), el.tagName === 'IMG' ? '' : Math.round(r.height / 12), stable(el.getAttribute('src')), stable(el.getAttribute('href'))].join('|');
          // the text itself (clipped) too, for the viewer's word diff in Changes
          out.push([path(el), hash(el.tagName + '|' + text + '|' + look), hash(el.tagName + '|' + text), text.slice(0, 300)]);
        }
        return out;
      }).catch(() => []);
      t.read = Date.now() - t0 - t.load;
      // Visual edits on this page: measured now, at the width they were made at (1280 px), before anything else changes the page.
      let editCheck;
      const editsHere = EDITS.filter((e) => e.page === q.path);
      // Edits made for tablet (up to 991 px) or mobile (up to 767 px) are measured with the window at 768 or 375 px.
      if (editsHere.length) {
        const acc = new Map(editsHere.map((e) => [e.id, e.items.map(() => null)]));
        const widths = [...new Set(editsHere.flatMap((e) => e.items.map((i) => i.width || 1280)))].sort((a, b) => b - a);
        // Edits made with the site in its dark theme (Chrome extension, 1 Dec 2026) are measured in it: the system
        // setting emulated, plus the class or attribute most sites switch (`.dark`, data-theme / data-mode), put back after.
        const darkOn = async (on) => {
          await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: on ? 'dark' : 'light' }]).catch(() => {});
          await page.evaluate((on) => { const h = document.documentElement; if (on) { h.dataset.cqDark = h.className; h.classList.add('dark'); for (const a of ['data-theme', 'data-mode', 'data-color-mode']) if (h.hasAttribute(a)) { h.setAttribute('data-cq-' + a, h.getAttribute(a)); h.setAttribute(a, 'dark'); } } else if (h.dataset.cqDark != null) { h.className = h.dataset.cqDark; delete h.dataset.cqDark; for (const a of ['data-theme', 'data-mode', 'data-color-mode']) if (h.hasAttribute('data-cq-' + a)) { h.setAttribute(a, h.getAttribute('data-cq-' + a)); h.removeAttribute('data-cq-' + a); } } }, on).catch(() => {});
          await new Promise((r) => setTimeout(r, 250));
        };
        for (const w of widths) {
          if (w !== 1280) { await page.setViewport({ width: w, height: 800, deviceScaleFactor: 1 }); await new Promise((r) => setTimeout(r, 300)); }
          for (const dark of [false, true]) {
            let switched = false;
            for (const e of editsHere) {
              const at = e.items.map((it, k) => [it, k]).filter(([it]) => (it.width || 1280) === w && (it.theme === 'dark') === dark);
              if (!at.length) continue;
              if (dark && !switched) { await darkOn(true); switched = true; }
              const res = await page.evaluate(measureEdits, at.map(([it]) => it)).catch(() => null);
              if (res) at.forEach(([, k], j) => { acc.get(e.id)[k] = res[j]; });
            }
            if (switched) await darkOn(false);
          }
        }
        if (widths.some((w) => w !== 1280)) { await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 }); await new Promise((r) => setTimeout(r, 300)); }
        editCheck = editsHere.map((e) => ({ id: e.id, items: acc.get(e.id).map((x) => x || { found: 0, props: {} }) }));
        // "After" picture for the viewer's before / after: a small crop around the first element found (desktop edits
        // only), kept on that item's result as a JPEG data URL (about 60 KB at most).
        for (const c of editCheck) {
          const e = editsHere.find((x) => x.id === c.id), k = c.items.findIndex((r, j) => r.found && (e.items[j].width || 1280) === 1280 && e.items[j].selector);
          if (k < 0) continue;
          try {
            const h = await page.$(e.items[k].selector); const b = h && await h.boundingBox(); if (!b || b.width < 2 || b.height < 2) continue;
            const pad = 40, x = Math.max(0, b.x - pad), y = Math.max(0, b.y - pad), clip = { x, y, width: Math.min(1280 - x, b.width + pad * 2, 1000), height: Math.min(b.height + pad * 2, 600) };
            const shot = await page.screenshot({ clip, type: 'jpeg', quality: 60, encoding: 'base64', captureBeyondViewport: true });
            if (shot && shot.length < 90000) c.items[k].shot = 'data:image/jpeg;base64,' + shot;
          } catch {}
        }
      }
      // Pages from the same dynamic route share their template: the accessibility audit runs on the first one only.
      // Pages from the same dynamic route share their template: the costly colour-contrast rule runs on the first
      // one only; every other rule still runs on each page, since content (links, tables, code blocks) differs.
      await page.addScriptTag({ content: axeSource });
      const axe = await page.evaluate(async (same) => {
        // Settle finite animations first, so text is measured in its resting state, not halfway through a fade-in.
        try { for (const an of document.getAnimations()) { const t = an.effect?.getComputedTiming?.(); if (t && Number.isFinite(t.endTime)) an.finish(); } } catch {}
        const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }, rules: same ? { 'color-contrast': { enabled: false } } : {}, resultTypes: ['violations'] });
        // Text that is part of a picture is exempt from contrast (WCAG 1.4.3 "incidental"): inside aria-hidden or inert
        // content, or blurred on purpose (a CSS blur on it or an ancestor), as in illustrations behind an animation.
        const decorative = (el) => { for (let n = el; n && n.nodeType === 1; n = n.parentElement) { if (n.getAttribute('aria-hidden') === 'true' || n.hasAttribute('inert')) return true; const f = getComputedStyle(n).filter; if (f && /blur\(\s*[1-9]/.test(f)) return true; } return false; };
        for (const v of r.violations) if (v.id === 'color-contrast') v.nodes = v.nodes.filter((n) => { let el = null; try { el = document.querySelector(n.target.join(' ')); } catch {} return !el || !decorative(el); });
        r.violations = r.violations.filter((v) => v.nodes.length);
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, count: v.nodes.length, targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')), nodes: v.nodes.slice(0, 8).map((n) => ({ t: n.target.join(' '), s: (n.failureSummary || '').split('\n').slice(0, 2).join(' ') })), sample: v.nodes[0]?.failureSummary?.split('\n').slice(0, 2).join(' ') }));
      }, !!q.sameTemplate);
      t.axe = Date.now() - t0 - t.load - t.read;
      // Mobile: the same tab narrowed to 375 px, without reloading (media queries apply at once, and sites listening to
      // resize follow), so it costs a layout and a measure, not a second render. Pages of a dynamic route share their
      // template: only the first one is measured. The window goes back to 1280 px before the snapshot.
      let mobile = null;
      if (!q.sameTemplate) {
        try {
          await page.setViewport({ width: 375, height: 800, deviceScaleFactor: 1 });
          await new Promise((r) => setTimeout(r, 400));
          mobile = await page.evaluate(() => {
            const W = innerWidth;
            const part = (e) => e.tagName.toLowerCase() + (e.id && !/\d{3}|:/.test(e.id) ? '#' + CSS.escape(e.id) : [...e.classList].filter((c) => !/[:[\]/()!]/.test(c)).slice(0, 2).map((c) => '.' + CSS.escape(c)).join(''));
            const sel = (el) => (el.parentElement && el.parentElement !== document.body ? part(el.parentElement) + ' > ' : '') + part(el);
            const shown = (cs) => cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity !== 0;
            const txt = (el) => (el.innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
            // Horizontal scroll: the outermost elements that reach past the right edge, unless an ancestor clips them.
            const clipped = (el) => { for (let n = el.parentElement; n; n = n.parentElement) { const cs = getComputedStyle(n); if (/hidden|auto|scroll|clip/.test(cs.overflowX) && n.getBoundingClientRect().right <= W + 1) return true; if (/hidden|clip/.test(cs.overflowX) && (n === document.body || n === document.documentElement)) return true; } return false; };
            const overflow = [];
            const scrollW = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
            if (scrollW > W + 1) {
              let k = 0;
              for (const el of document.body.querySelectorAll('*')) {
                if (++k > 5000 || overflow.length >= 6) break;
                const r = el.getBoundingClientRect(); if (r.right <= W + 1 || !r.width || !r.height) continue;
                const cs = getComputedStyle(el); if (!shown(cs) || cs.position === 'fixed') continue;
                const pr = el.parentElement && el.parentElement !== document.body ? el.parentElement.getBoundingClientRect() : null;
                if (pr && pr.right > W + 1) continue; // its parent is the one reaching out
                if (clipped(el)) continue;
                overflow.push({ s: sel(el), right: Math.round(r.right), width: Math.round(r.width), text: txt(el) });
              }
            }
            // Tap targets under 24×24 px (WCAG 2.5.8) with another target within 12 px of their centre; links inside a
            // sentence are exempt (WCAG's inline exception).
            const targets = [];
            for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=tab]')) {
              if (targets.length > 600) break;
              const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
              const cs = getComputedStyle(el); if (!shown(cs) || el.closest('[aria-hidden="true"], [inert]')) continue;
              if (el.tagName === 'A' && cs.display === 'inline') { const par = (el.parentElement?.innerText || '').trim().length; if (par > (el.innerText || '').length + 20) continue; }
              targets.push({ el, r });
            }
            const small = [];
            for (const t of targets) {
              const { r } = t; if (r.width >= 24 && r.height >= 24) continue;
              const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
              // WCAG 2.5.8: a 24 px circle on its centre must not touch another target, nor the circle of another small one
              const near = targets.some((o) => { if (o === t || o.el.contains(t.el) || t.el.contains(o.el)) return false; if (o.r.width < 24 || o.r.height < 24) return Math.hypot(o.r.left + o.r.width / 2 - cx, o.r.top + o.r.height / 2 - cy) < 24; const dx = Math.max(o.r.left - cx, 0, cx - o.r.right), dy = Math.max(o.r.top - cy, 0, cy - o.r.bottom); return Math.hypot(dx, dy) < 12; });
              if (near) small.push({ s: sel(t.el), w: Math.round(r.width), h: Math.round(r.height), text: txt(t.el) });
            }
            // Legible text (Lighthouse's rule): at least 60% of the text in 12 px or more.
            let all = 0, tiny = 0; const tinyEls = new Map();
            const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let nd = walk.nextNode(), k = 0; nd && k < 20000; nd = walk.nextNode(), k++) {
              const t = nd.textContent.trim(); if (!t) continue;
              const el = nd.parentElement; if (!el || el.closest('script, style, noscript, svg, [aria-hidden="true"]')) continue;
              const cs = getComputedStyle(el); if (!shown(cs)) continue;
              const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
              all += t.length;
              const fs = parseFloat(cs.fontSize);
              if (fs < 12) { tiny += t.length; const key = sel(el); const e = tinyEls.get(key) || { s: key, size: cs.fontSize, chars: 0, text: t.slice(0, 40) }; e.chars += t.length; tinyEls.set(key, e); }
            }
            const vp = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || null;
            return { scrollW, overflow, small: small.slice(0, 12), smallCount: small.length, textChars: all, tinyChars: tiny, tiny: [...tinyEls.values()].sort((a, b) => b.chars - a.chars).slice(0, 6), viewport: vp };
          });
        } catch { mobile = null; }
        await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
        await new Promise((r) => setTimeout(r, 150));
      }
      t.mobile = Date.now() - t0 - t.load - t.read - t.axe;
      // Page snapshot: the DOM as the browser built it, without scripts, with its stylesheets kept aside (shared
      // across pages). The viewer renders it in a sandboxed iframe. Pages with canvas or video, which a snapshot
      // cannot show, also get an image capture.
      // No scrolling needed: lazy images keep their src in the snapshot and load when the viewer shows them.
      const snap = await page.evaluate((vh) => {
        // Scroll-driven sections pin a stage (sticky, or settled by script) inside a tall track (400vh and the like).
        // The snapshot is shown at full height without scrolling, so it would show the stage at the top of a mostly
        // empty track: shrink a track taller than two screens whose in-flow content fills under 40% of it.
        // Marked on the live page, applied to the copy below.
        for (const el of document.body.querySelectorAll('div, section, article, main')) {
          const h = el.getBoundingClientRect().height;
          if (h < innerHeight * 2) continue;
          const kids = [...el.children].filter((c) => !/absolute|fixed/.test(getComputedStyle(c).position));
          const filled = kids.reduce((t, c) => t + c.getBoundingClientRect().height, 0);
          if (filled > 0 && filled < h * 0.4) { el.setAttribute('data-pw-track', ''); kids.forEach((c) => { if (getComputedStyle(c).position === 'sticky') c.setAttribute('data-pw-stage', ''); }); }
        }
        // Elements a builder keeps hidden until a script reveals them on scroll (Framer and Webflow appear effects, AOS,
        // sal): the copy has no scripts, so they are given their final state here, as the visitor ends up seeing them.
        // Finite animations end first. Fixed and absolute layers (menus, dialogs) keep theirs.
        for (const a of document.getAnimations ? document.getAnimations() : []) { try { if (a.effect?.getTiming?.().iterations !== Infinity) a.finish(); } catch {} }
        for (const el of document.querySelectorAll('[data-framer-appear-id],[data-w-id],[data-aos],.aos-init,[data-sal],[data-appear]')) {
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || parseFloat(cs.opacity) >= 0.02 || cs.position === 'fixed') continue;
          el.setAttribute('data-pw-reveal', '');
        }
        const doc = document.documentElement.cloneNode(true);
        document.querySelectorAll('[data-pw-stage],[data-pw-track]').forEach((n) => { n.removeAttribute('data-pw-stage'); n.removeAttribute('data-pw-track'); });
        doc.querySelectorAll('[data-pw-track]').forEach((n) => { n.style.setProperty('height', 'auto', 'important'); n.style.setProperty('min-height', '0', 'important'); });
        doc.querySelectorAll('[data-pw-stage]').forEach((n) => n.style.setProperty('position', 'relative', 'important'));
        document.querySelectorAll('[data-pw-reveal]').forEach((n) => n.removeAttribute('data-pw-reveal'));
        doc.querySelectorAll('[data-pw-reveal]').forEach((n) => { n.removeAttribute('data-pw-reveal'); n.style.setProperty('opacity', '1'); n.style.setProperty('visibility', 'visible'); n.style.setProperty('transform', 'none'); n.style.setProperty('filter', 'none'); });
        // vh units would grow with the viewer's frame, which is as tall as the page: freeze them to the scan's viewport.
        // The scan runs with reduced motion (final states, no animations); the viewer's frame does not, so the
        // reduced-motion rules are made unconditional and the motion-only ones dropped.
        const fixVh = (t) => t.replace(/(-?\d*\.?\d+)(?:s|l|d)?vh\b/g, (m, n) => `${+(n * vh / 100).toFixed(2)}px`)
          .replace(/\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/gi, '(min-width:0.01px)').replace(/\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/gi, '(max-width:-1px)');
        doc.querySelectorAll('[style*="vh"]').forEach((n) => n.setAttribute('style', fixVh(n.getAttribute('style'))));
        doc.querySelectorAll('style').forEach((n) => { n.textContent = fixVh(n.textContent); });
        doc.querySelectorAll('script, noscript, iframe, link[rel=preload], link[rel=modulepreload], link[rel=prefetch]').forEach((n) => n.remove());
        // freeze lazy images and form state into attributes
        const live = [...document.images], copies = [...doc.querySelectorAll('img')];
        copies.forEach((img, i) => { const src = live[i]?.currentSrc; if (src) { img.setAttribute('src', src); img.removeAttribute('srcset'); img.removeAttribute('loading'); } });
        // a canvas copies as an empty box: freeze what it draws into an image (same box, same classes), when it can be read
        const liveC = [...document.querySelectorAll('canvas')], copyC = [...doc.querySelectorAll('canvas')];
        let frozen = 0;
        copyC.forEach((cv, i) => {
          const src = liveC[i]; if (!src || frozen >= 4) return;
          const r = src.getBoundingClientRect(); if (r.width < 40 || r.height < 40) return;
          let url = ''; try { url = src.toDataURL('image/webp', 0.8); } catch { return; }
          if (!url.startsWith('data:image/') || url.length > 600000) return;
          const img = document.createElement('img');
          for (const a of cv.attributes) if (a.name !== 'width' && a.name !== 'height') img.setAttribute(a.name, a.value);
          img.setAttribute('src', url); img.setAttribute('alt', '');
          img.style.width = r.width + 'px'; img.style.height = r.height + 'px'; img.style.display = getComputedStyle(src).display === 'inline' ? 'inline-block' : getComputedStyle(src).display;
          cv.replaceWith(img); frozen++;
        });
        const sheets = [...doc.querySelectorAll('link[rel=stylesheet]')].map((l) => { const href = new URL(l.getAttribute('href'), location.href).href; l.setAttribute('data-pw-css', href); return href; });
        const needsImage = !![...document.querySelectorAll('canvas, video')].find((el) => { const r = el.getBoundingClientRect(); return r.width > 120 && r.height > 80; });
        return { html: '<!DOCTYPE html>' + doc.outerHTML, sheets, needsImage, width: document.documentElement.scrollWidth };
      }, 800);
      const fullH = await page.evaluate(() => document.documentElement.scrollHeight);
      fs.mkdirSync(path.join(outDir, 'snapshots'), { recursive: true });
      fs.writeFileSync(path.join(outDir, 'snapshots', id + '.html'), snap.html);
      for (const href of snap.sheets) sheetUrls.add(href);
      if (snap.needsImage) {
        await page.evaluate(async (max) => { const h = Math.min(document.documentElement.scrollHeight, max); for (let y = 0; y < h; y += 1200) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } window.scrollTo(0, 0); }, MAX_CAPTURE_HEIGHT);
        await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 0.75 });
        const shot = { path: path.join(outDir, 'thumbs', id + '.jpg'), type: 'jpeg', quality: 70, captureBeyondViewport: true };
        if (fullH > MAX_CAPTURE_HEIGHT) shot.clip = { x: 0, y: 0, width: 1280, height: MAX_CAPTURE_HEIGHT }; else shot.fullPage = true;
        await page.screenshot(shot);
      }
      t.capture = Date.now() - t0 - t.load - t.read - t.axe - t.mobile; t.total = Date.now() - t0;
      const hdr = resp?.headers() || {};
      const cookies = [];
      try { for (const c of (await cdp.send('Network.getAllCookies')).cookies) { const k = c.name + '@' + c.domain; if (seenCookies.has(k)) continue; seenCookies.add(k); cookies.push({ name: c.name, domain: c.domain, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite || null, session: c.session, days: c.expires > 0 ? Math.round((c.expires * 1000 - Date.now()) / 864e5) : 0 }); } } catch {}
      const sec = Object.fromEntries(['strict-transport-security', 'content-security-policy', 'content-security-policy-report-only', 'x-frame-options', 'x-content-type-options', 'referrer-policy', 'permissions-policy', 'access-control-allow-origin', 'access-control-allow-credentials', 'server', 'x-powered-by'].map((h) => [h, hdr[h] || null]));
      const hops = resp ? resp.request().redirectChain().map((r) => r.url()) : [];
      const result = { ...q, id, fp, blocks: blocks.length, status: resp?.status() ?? 0, finalPath, redirected: finalPath !== q.path.split('#')[0], xRobots: hdr['x-robots-tag'] || null, hops, headers: sec, cookies, ...data, ...extra, axe, mobile, editCheck, timing: t, capturedHeight: Math.min(fullH, MAX_CAPTURE_HEIGHT), snapshot: true, image: snap.needsImage };
      // Block file: the hashes for change detection, plus this page's result so an unchanged page can reuse it.
      const { rawHtml: _omit, ...keep } = result;
      fs.mkdirSync(path.join(outDir, 'blocks'), { recursive: true });
      fs.writeFileSync(path.join(outDir, 'blocks', id + '.json'), JSON.stringify({ v: 'v2', blocks, fp, at: new Date().toISOString(), result: keep }));
      results.push(result);
      process.stdout.write('.');
    } catch (e) {
      results.push({ ...q, id, status: 0, error: String(e.message || e).slice(0, 200) });
      process.stdout.write('x');
    }
  }
  await page.close();
}
// Sitemap URLs do not depend on the rendered pages: they are checked while the browser renders (8 at a time beside the
// tabs), instead of after it. Same requests, same results; the link check below only waits for what is left.
const preProbe = new Map(); let preStop = false;
(async () => {
  if (ONLY) return;
  const rendered = new Set(queue.map((x) => x.path));
  const list = [...new Set([...unmatched, ...[...byRoute.values()].flatMap((r) => r.sitemapUrls)])].filter((p) => !rendered.has(p)).slice(0, PUBLIC_SCAN ? 300 : 6000);
  let k = 0;
  await Promise.all(Array.from({ length: sameHost ? 1 : 8 }, async () => { while (k < list.length && !preStop) { const p = list[k++]; const pr = probe(p, true).catch(() => ({ status: 0, chain: [] })); preProbe.set(p, pr); await pr.catch(() => {}); } }));
})().catch(() => {});
// Progress for the viewer ("12 of 40 pages" while Scan now or the first scan runs): pages rendered so far, every 5 s,
// straight to Calque's database (report_scan_progress, CI token, publishable key), so it works whatever the API host.
const progressOf = (() => {
  const tok = process.env.PAGEWISE_TOKEN, url = process.env.CALQUE_SUPABASE_URL || 'https://gnjcjqvqpzkczzkxllip.supabase.co', key = process.env.CALQUE_SUPABASE_KEY || 'sb_publishable_bhyKAqfPKU6_HPpPXFSF6Q_Ux6ryqGP';
  let last = -1;
  return (stage = 'render') => {
    if (!tok || process.env.PAGEWISE_API_URL === undefined) return;
    const done = results.length; if (done === last && stage === 'render') return; last = done;
    fetch(`${url}/rest/v1/rpc/report_scan_progress`, { method: 'POST', headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ p_token: tok, p_done: done, p_total: queue.length, p_stage: stage }), signal: AbortSignal.timeout(4000) }).catch(() => {});
  };
})();
progressOf();
const progressTimer = setInterval(() => progressOf(), 5000);
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
clearInterval(progressTimer); progressOf('checks');

phase('render');
// Signed-in pages (optional): with a test account the user gave, on a preview or staging only. Sign in once, follow the
// links between private routes to find real pages (one or two per route), then scan them like the others.
function hashNavFiles() {
  const root = path.join(repo, appRoot || ''), out = []; let n = 0;
  // a listener on hashchange is what switches screens; reading location.hash alone is often a scroll to an anchor
  const RX = /addEventListener\(\s*['"]hashchange|\bonhashchange\b|useLocation\(\)\.hash|createHashRouter|<HashRouter\b/;
  const walk = (d) => {
    if (out.length >= 5 || n > 5000) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || ['node_modules', 'public', 'dist', 'build', 'out', 'coverage', 'test', 'tests', '__tests__'].includes(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(tsx?|jsx?|vue|svelte)$/.test(e.name) && !/\.(test|spec)\./.test(e.name)) { n++; try { if (RX.test(fs.readFileSync(f, 'utf8'))) out.push(path.relative(repo, f)); } catch {} }
      if (out.length >= 5) return;
    }
  };
  walk(root);
  return out;
}
const LOGIN_URL = process.env.PAGEWISE_LOGIN_URL, EMAIL = process.env.PAGEWISE_TEST_EMAIL, PASSWORD = process.env.PAGEWISE_TEST_PASSWORD;
// Calque's sign-in inbox: an address Calque reads (signin-…@getcalque.com), for apps that email a magic link or a code.
const INBOX = !!EMAIL && /^signin-[a-z0-9]{8,}@getcalque\.com$/i.test(EMAIL);
const signedIn = { tried: false };
// An incremental scan signs in only when the commit touched product pages, and then scans only those.
const prodHost0 = (() => { try { return new URL(process.env.PAGEWISE_PRODUCTION_URL || '').host; } catch { return ''; } })();
const onProduction = !REVIEW || new URL(origin).host === prodHost0;
if (LOGIN_URL && EMAIL && (PASSWORD || INBOX) && onProduction) console.log('Calque: product pages are scanned on previews and staging only, never on production.');
if (LOGIN_URL && EMAIL && (PASSWORD || INBOX) && !onProduction && (!ONLY || process.env.CALQUE_SIGNIN_FIRST || routes.some((r) => r.isPrivate && ONLY.has(r.route)))) {
  signedIn.tried = true;
  // Screens switched by the address's # (no route of their own): the scanner sees them as one page. Files that read
  // location.hash to pick what to show are listed, so the viewer can ask the user's agent to name those screens.
  try { signedIn.hashNav = hashNavFiles(); } catch {}
  {
    const ctx = await browser.createBrowserContext();
    const page = await openPage(ctx);
    await page.setUserAgent(UA);
    if (Object.keys(HEADERS).length) await page.setExtraHTTPHeaders(HEADERS);
    try {
      const loginAt = new URL(LOGIN_URL, origin);
      await page.goto(origin + loginAt.pathname + loginAt.search, { waitUntil: 'networkidle2', timeout: 30000 });
      const visible = async (sel) => page.$$eval(sel, (els) => els.findIndex((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }));
      const EMAIL_SEL = 'input[type=email], input[name*=email i], input[autocomplete=username], input[name=username]', PASS_SEL = 'input[type=password]';
      if (INBOX) {
        // Magic link or emailed code: type Calque's address, send, then ask Calque for what arrived (90 s at most).
        if ((await visible(EMAIL_SEL)) < 0) { // email behind a choice ("Continue with email")
          await page.evaluate(() => { const b = [...document.querySelectorAll('button, a, [role=button]')].find((e) => /e-?mail/i.test(e.textContent || '') && e.getBoundingClientRect().width > 0); b?.click(); });
          await new Promise((r) => setTimeout(r, 600));
        }
        const ei0 = await visible(EMAIL_SEL);
        if (ei0 < 0) throw new Error('no email field on ' + loginAt.pathname);
        const since = Date.now();
        const field = (await page.$$(EMAIL_SEL))[ei0];
        await field.type(EMAIL, { delay: 10 });
        await field.press('Enter');
        const api = (process.env.PAGEWISE_API_URL || '').replace(/\/$/, '');
        let got = null;
        const wait = async (n, from) => { for (let k = 0; k < n && !got; k++) {
          await new Promise((r) => setTimeout(r, 3000));
          const r = await fetch(api + '/api/signin-mail', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.PAGEWISE_TOKEN, 'user-agent': 'CalqueAction/1.0' }, body: JSON.stringify({ since: from }) }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
          if (r && (r.link || r.code)) got = r;
        } };
        await wait(15, since);
        // No email: the address may have no account yet. Calque signs itself up on the app's sign-up page (previews
        // and staging only, its own address), then waits for the confirmation or sign-in email.
        if (!got) {
          const up = await page.evaluate(() => { const a = [...document.querySelectorAll('a[href], button')].find((e) => /sign ?up|register|create (an |your )?account|get started|start free/i.test(e.textContent || '') && e.getBoundingClientRect().width > 0); if (!a) return null; if (a.tagName === 'A') return a.href; a.click(); return 'clicked'; }).catch(() => null);
          if (up) {
            if (up !== 'clicked' && /^https?:/.test(up) && new URL(up).host === new URL(origin).host) await page.goto(up, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
            else await new Promise((r) => setTimeout(r, 1500));
            const ei2 = await visible(EMAIL_SEL);
            if (ei2 >= 0) {
              const since2 = Date.now();
              await page.evaluate(() => { for (const i of document.querySelectorAll('input[name*=name i]:not([type=email]):not([type=password]), input[autocomplete=name]')) { if (!i.value && i.getBoundingClientRect().width > 0) { i.value = 'Calque'; i.dispatchEvent(new Event('input', { bubbles: true })); } } });
              const pass2 = (await page.$$(PASS_SEL)).length ? (await page.$$(PASS_SEL)) : [];
              for (const pf of pass2) { try { await pf.type('Cq-' + Math.random().toString(36).slice(2, 12) + '!9', { delay: 5 }); } catch {} }
              const f2 = (await page.$$(EMAIL_SEL))[ei2];
              await f2.type(EMAIL, { delay: 10 }); await f2.press('Enter');
              console.log('Calque: no account yet for the sign-in address: signed up on ' + new URL(page.url()).pathname + ', waiting for the email.');
              await wait(20, since2);
            }
          }
        }
        if (!got) throw new Error('no sign-in email reached Calque within 2 minutes, even after signing up (does the app send one to ' + EMAIL + '?)');
        const before = page.url();
        if (got.link) await page.goto(got.link, { waitUntil: 'networkidle2', timeout: 30000 });
        else {
          const CODE_SEL = 'input[autocomplete=one-time-code], input[inputmode=numeric], input[name*=code i], input[name*=otp i], input[name*=token i]';
          const boxes = await page.$$(CODE_SEL);
          if (!boxes.length) throw new Error('a code arrived but no code field was found');
          if (boxes.length >= got.code.length) { for (let i = 0; i < got.code.length; i++) await boxes[i].type(got.code[i]); } else await boxes[0].type(got.code, { delay: 20 });
          await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {}), boxes[boxes.length >= got.code.length ? got.code.length - 1 : 0].press('Enter')]);
        }
        await new Promise((r) => setTimeout(r, 1500));
        if (new URL(page.url()).pathname === loginAt.pathname && page.url() === before) throw new Error('the link or code did not sign in');
      } else {
      if ((await visible(PASS_SEL)) < 0) { // password behind a toggle ("Use a password instead")
        const toggled = await page.evaluate(() => { const b = [...document.querySelectorAll('button, a, [role=button]')].find((e) => /password/i.test(e.textContent || '') && e.getBoundingClientRect().width > 0); if (b) { b.click(); return true; } return false; });
        if (toggled) await new Promise((r) => setTimeout(r, 600));
      }
      const ei = await visible(EMAIL_SEL), pi = await visible(PASS_SEL);
      if (ei < 0 || pi < 0) throw new Error('no email and password fields on ' + loginAt.pathname + ' (magic link or social sign-in only?)');
      await (await page.$$(EMAIL_SEL))[ei].type(EMAIL, { delay: 10 });
      const pass = (await page.$$(PASS_SEL))[pi];
      await pass.type(PASSWORD, { delay: 10 });
      const before = page.url();
      await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {}), pass.press('Enter')]);
      await new Promise((r) => setTimeout(r, 1500));
      if ((await visible(PASS_SEL)) >= 0 && page.url() === before) throw new Error('the sign-in did not go through (wrong password, a captcha, or a second factor?)');
      }
      // Find pages: breadth-first over links that stay on private routes, never following sign-out or destructive links.
      const privateRoutes = routes.filter((r) => r.isPrivate && !/^\/(login|signin|sign-in|signup|sign-up|register|auth|oauth)(\/|$)/.test(r.route) && (!ONLY || process.env.CALQUE_SIGNIN_FIRST || ONLY.has(r.route)));
      const perRoute = new Map(), found = [], seen = new Set();
      // A route outside the usual private prefixes (/projects, /p/[id]…) is private when, signed out, it sends to the
      // sign-in page: it joins the signed-in pages, and its links stop being reported as redirects to the sign-in.
      const LOGIN_RE = /^\/(login|signin|sign-in|auth)(\/|$)/;
      const anonChecked = new Map();
      const privateByRedirect = async (pp) => {
        const r = matchRoute(routes, pp); if (!r || r.isPrivate) return r?.isPrivate ? r : null;
        if (!anonChecked.has(r.route)) anonChecked.set(r.route, (async () => {
          try {
            const res = await fetch(origin + pp, { ...fetchOpts, redirect: 'manual', signal: AbortSignal.timeout(10000) });
            const loc = res.status >= 300 && res.status < 400 ? new URL(res.headers.get('location') || '/', origin) : null;
            return !!loc && loc.host === new URL(origin).host && (loc.pathname === loginAt.pathname || LOGIN_RE.test(loc.pathname));
          } catch { return false; }
        })());
        if (!(await anonChecked.get(r.route))) return null;
        if (!r.isPrivate) { r.isPrivate = true; r.privateBy = 'redirect'; privateRoutes.push(r); }
        return r;
      };
      const autoViews = [];
      // Names of # screens read from the code: files that listen to the # (public/*.html too), their '#name' strings and the
      // lists or comparisons of names near location.hash. Each one is visited before it counts, so a wrong guess costs a visit.
      const codeHashNames = (() => {
        const names = new Set(), root = path.join(repo, appRoot || '');
        const RX = /addEventListener\(\s*['"]hashchange|\bonhashchange\b|useLocation\(\)\.hash|location\.hash/;
        let n = 0, files = 0;
        const take = (src) => {
          for (const m of src.matchAll(/['"`]#([A-Za-z][\w-]{1,40})['"`]/g)) names.add(m[1]);
          for (const m of src.matchAll(/location\.hash|hashchange/g)) {
            const win = src.slice(Math.max(0, m.index - 1500), m.index + 1500);
            for (const arr of win.matchAll(/\[\s*((?:['"][a-z][\w-]{1,30}['"]\s*,\s*){2,}['"][a-z][\w-]{1,30}['"])\s*,?\s*\]/gi)) for (const x of arr[1].matchAll(/['"]([\w-]+)['"]/g)) names.add(x[1]);
            for (const x of win.matchAll(/(?:hash|view|tab|screen)\w*\s*={2,3}\s*['"]#?([a-z][\w-]{1,30})['"]|case\s+['"]#?([a-z][\w-]{1,30})['"]\s*:/gi)) names.add(x[1] || x[2]);
          }
        };
        const walk = (d) => {
          if (n > 6000 || files > 30) return;
          let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
          for (const e of es) {
            if (e.name.startsWith('.') || ['node_modules', 'dist', 'build', 'out', 'coverage', 'test', 'tests', '__tests__'].includes(e.name)) continue;
            const f = path.join(d, e.name);
            if (e.isDirectory()) walk(f);
            else if (/\.(tsx?|jsx?|vue|svelte|html)$/.test(e.name) && !/\.(test|spec)\./.test(e.name)) { n++; try { const t = fs.readFileSync(f, 'utf8'); if (t.length < 3e6 && RX.test(t)) { files++; take(t); } } catch {} }
          }
        };
        try { walk(root); } catch {}
        return [...names].filter((x) => !/^[0-9a-f]{3,8}$/i.test(x)).filter((x) => !/(sign-?out|log-?out|delete|remove|destroy|unsubscribe|cancel|billing|checkout)/i.test(x)).slice(0, 30).map((x) => '#' + x);
      })();
      async function hashScreens(pg, fromCode = false) {
        const BAD = /(sign-?out|log-?out|delete|remove|destroy|unsubscribe|cancel|billing|checkout)/i;
        const linked = await pg.evaluate((bad) => {
          const here = location.pathname, out = new Set();
          for (const a of document.querySelectorAll('a[href]')) {
            const h = a.getAttribute('href') || ''; let u; try { u = new URL(h, location.href); } catch { continue; }
            if (u.origin !== location.origin || u.pathname !== here || !/^#[A-Za-z][\w-]{0,40}$/.test(u.hash) || new RegExp(bad, 'i').test(u.hash)) continue;
            out.add(u.hash);
          }
          return [...out].slice(0, 15);
        }, BAD.source).catch(() => []);
        // Code names are tried only where the page already switches screens by the # (a link to one, or a # name of its own).
        const cands = [...new Set([...linked, ...(fromCode && linked.length ? codeHashNames : [])])]
          .filter((h) => h.length > 1).slice(0, 40);
        const anchors = await pg.evaluate((hs) => hs.filter((h) => { const id = decodeURIComponent(h.slice(1)); return !!(document.getElementById(id) || document.getElementsByName(id).length); }), cands).catch(() => []);
        const list = cands.filter((h) => !anchors.includes(h)); // an anchor to a section of the page
        if (!list.length) return [];
        // What the screen shows: its words, and its structure (headings, tables, forms, panels), so a nearly empty screen
        // with its own heading still differs from another one.
        const sig = () => pg.evaluate(() => {
          const t = (document.body.innerText || '').replace(/\s+/g, ' ').trim();
          const words = [...new Set(t.toLowerCase().split(' ').filter((x) => x.length > 3))].slice(0, 3000);
          const struct = [];
          for (const e of document.querySelectorAll('h1,h2,h3,h4,table,form,section,article,canvas,[role=tabpanel],[role=dialog]')) {
            const r = e.getBoundingClientRect(); if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') continue;
            struct.push(e.tagName + '.' + ((e.getAttribute('class') || '').split(/\s+/)[0] || '') + ':' + (/^H\d$/.test(e.tagName) ? (e.textContent || '').trim().slice(0, 40) : ''));
            if (struct.length > 400) break;
          }
          return { words, struct: [...new Set(struct)], hash: location.hash };
        }).catch(() => null);
        const diff = (a, b) => { const A = new Set(a), B = new Set(b); let d = 0; for (const x of A) if (!B.has(x)) d++; for (const x of B) if (!A.has(x)) d++; return { d, size: Math.max(A.size, B.size) }; };
        const same = (a, b) => {
          if (!a || !b) return false;
          const w = diff(a.words, b.words), st = diff(a.struct, b.struct);
          return w.d < Math.max(12, 0.04 * w.size) && st.d < Math.max(2, 0.15 * st.size);
        };
        // Screens often render after a fetch: wait for the network to go quiet, then for two readings that agree.
        const settled = async () => {
          await pg.waitForNetworkIdle({ idleTime: 400, timeout: 2500 }).catch(() => {});
          let a = await sig();
          for (let i = 0; i < 6; i++) { await new Promise((res) => setTimeout(res, 300)); const b = await sig(); if (b && a && !diff(a.words, b.words).d && !diff(a.struct, b.struct).d) return b; a = b; }
          return a;
        };
        const start = await settled(), kept = [];
        for (const h of list) {
          await pg.evaluate((x) => { location.hash = x; }, h).catch(() => {});
          const now = await settled();
          if (!now) continue;
          if (now.hash && now.hash !== h) continue; // the app put another # back: an alias of another screen
          if (!same(now, start) && !kept.some((k) => same(now, k.sig))) kept.push({ h, sig: now });
        }
        // Back to the default screen, read again once settled: a # that only shows the default (#home, #pages) is not a screen.
        await pg.evaluate(() => { location.hash = ''; }).catch(() => {});
        const end = await settled();
        await pg.evaluate(() => { history.replaceState(null, '', location.pathname + location.search); }).catch(() => {});
        return kept.filter((k) => !same(k.sig, end)).map((k) => k.h);
      }
      const frontier = [new URL(page.url()).pathname];
      while (frontier.length && found.length < 40 && seen.size < 120) {
        const p0 = frontier.shift(); if (seen.has(p0)) continue; seen.add(p0);
        const r = matchRoute(privateRoutes, p0) || ((!ONLY || process.env.CALQUE_SIGNIN_FIRST) ? await privateByRedirect(p0) : null);
        if (r && (perRoute.get(r.route) || 0) < 2) { perRoute.set(r.route, (perRoute.get(r.route) || 0) + 1); found.push({ route: r.route, path: p0, signedIn: true, inSitemap: false }); }
        try {
          if (new URL(page.url()).pathname !== p0) await page.goto(origin + p0, { waitUntil: 'networkidle2', timeout: 30000 });
          // Screens switched by the # (#settings, #vendors…), found without any setup: on the first page of each route,
          // follow its # links that are not anchors to a section, and keep those that change what the page shows.
          // only when the code switches screens with the # at all (codeHashNames finds the files that do): no cost otherwise
          if (r && perRoute.get(r.route) === 1 && autoViews.length < 40 && codeHashNames.length) {
            for (const h of await hashScreens(page, true)) if (!autoViews.some((v) => v.route === r.route && v.view === h)) autoViews.push({ route: r.route, path: p0, view: h });
          }
          const links = await page.$$eval('a[href]', (as) => as.map((a) => a.getAttribute('href')));
          for (const h of links) {
            if (!h || /^(mailto|tel|javascript):/i.test(h) || /(sign-?out|log-?out|delete|remove|destroy|unsubscribe|cancel|billing|checkout)/i.test(h)) continue;
            let u; try { u = new URL(h, origin); } catch { continue; }
            if (u.host !== new URL(origin).host) continue;
            const pp = u.pathname.replace(/\/$/, '') || '/';
            if (seen.has(pp) || frontier.includes(pp)) continue;
            if (matchRoute(privateRoutes, pp) || (!ONLY || process.env.CALQUE_SIGNIN_FIRST) && await privateByRedirect(pp)) frontier.push(pp);
          }
        } catch {}
      }
      // App screens that share one address (#vendors…), listed in Calque by the user's agent or in the viewer: each opens
      // on a real page of its route found above (the [id] filled in), so it gets its own capture and checks.
      const VIEWS = (process.env.CALQUE_APP_VIEWS || '').split(',').map((x) => x.trim()).filter((x) => /^\/\S*#\S+$/.test(x));
      let views = 0, viewsMissing = 0;
      for (const v of VIEWS) {
        const i = v.indexOf('#'), tpl = v.slice(0, i).replace(/\/$/, '') || '/', hash = v.slice(i);
        const base = found.find((f) => !f.view && (f.route === tpl || f.path === tpl));
        if (!base || found.length >= 80) { viewsMissing++; continue; }
        if (found.some((f) => f.path === base.path + hash)) continue;
        found.push({ route: base.route, view: hash, path: base.path + hash, signedIn: true, inSitemap: false }); views++;
      }
      if (VIEWS.length) { signedIn.views = views; signedIn.viewsMissing = viewsMissing; console.log(`Calque: ${views} app screen(s) to open${viewsMissing ? `, ${viewsMissing} whose route the test account did not reach` : ''}.`); }
      let autoN = 0;
      for (const v of autoViews) {
        if (found.length >= 80) break;
        if (found.some((f) => f.route === v.route && f.view === v.view)) continue;
        found.push({ route: v.route, view: v.view, path: v.path + v.view, signedIn: true, inSitemap: false, autoView: true }); autoN++;
      }
      if (autoN) { signedIn.autoViews = autoViews.filter((v) => found.some((f) => f.autoView && f.route === v.route && f.view === v.view)).map((v) => v.route + v.view); console.log(`Calque: ${autoN} screen(s) switched by the # found on their own: ${signedIn.autoViews.join(', ')}.`); }
      const cookies = await page.cookies();
      await page.close();
      const list = found; list.next = 0;
      signedIn.pages = found.length;
      console.log(`Calque: signed in as the test account, ${found.length} signed-in page(s) to scan across ${perRoute.size} route(s).`);
      await Promise.all(Array.from({ length: Math.min(process.env.CALQUE_PRODUCT_ONLY ? 6 : 3, CONCURRENCY) }, () => worker(list, ctx, cookies)));
    } catch (e) { signedIn.error = 'Could not sign in: ' + String(e.message || e).slice(0, 200); console.log('Calque: ' + signedIn.error); }
    await ctx.close().catch(() => {});
  }
}
await browser.close();

phase('signedIn');
// Agents that do not run JavaScript see the raw HTML: compare its text with what the browser rendered.
const textOf = (html) => (html.match(/<body[\s\S]*<\/body>/i)?.[0] || html).replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().length;
let ri = 0;
await Promise.all(Array.from({ length: 8 }, async () => { while (ri < results.length) { const r = results[ri++]; if (!r.agents || r.signedIn) continue; try { const raw = await (await fetch(origin + r.path, fetchOpts)).text(); r.agents.rawText = textOf(raw); r.agents.rawBytes = Buffer.byteLength(raw); r.rawHtml = raw.slice(0, 2e6); } catch {} } }));
const site = { robots, llmsTxt: false, aiBlocked: [] };
{ // Site settings (3 Dec 2026): favicon, default share image, tools in the head, not-found page, robots.txt, sitemap
  const settings = { robots: readRobots(robots), sitemap: { urls: sitemap.size, files: (smList.length ? smList : [origin + '/sitemap.xml']).slice(0, 10), declared: smList.length > 0 } };
  try { const h = await fetch(origin + '/', fetchOpts); if (h.ok) Object.assign(settings, readHead(await h.text(), origin)); } catch {}
  try { const n = await fetch(origin + '/calque-not-found-' + Math.random().toString(36).slice(2, 8), { ...fetchOpts, redirect: 'manual' }); settings.notFound = readNotFound(n.status, n.status >= 300 && n.status < 400 ? '' : (await n.text()).slice(0, 200000)); if (n.status >= 300 && n.status < 400) settings.notFound.redirect = n.headers.get('location'); } catch {}
  if (settings.favicon) { try { const f = await fetch(settings.favicon, { ...fetchOpts, method: 'HEAD' }); settings.faviconOk = f.ok; } catch { settings.faviconOk = false; } }
  else { try { const f = await fetch(origin + '/favicon.ico', { ...fetchOpts, method: 'HEAD' }); if (f.ok) { settings.favicon = origin + '/favicon.ico'; settings.faviconOk = true; } } catch {} }
  site.settings = settings;
}
// Agent readiness (8 Dec 2026, agent-ready.mjs): robots.txt read per AI crawler, Content Signals, the llms.txt and its
// links, the home page asked as an AI crawler (a firewall that refuses it), as Markdown, and its Link header.
let llmsBody = '';
try { const l = await fetch(origin + '/llms.txt', fetchOpts); llmsBody = l.ok ? await l.text() : ''; site.llmsTxt = l.ok && !/<html/i.test(llmsBody.slice(0, 200)); } catch {}
{
  const ai = robotsAi(robots);
  site.ai = { bots: ai.bots, starBlocksAll: ai.starBlocksAll, contentSignal: contentSignal(robots) };
  // kept for older readers: the bots blocked in their own group
  site.aiBlocked = ai.bots.filter((b) => b.status === 'blocked' && b.via === 'own').map((b) => b.key);
  if (site.llmsTxt) {
    const links = llmsLinks(llmsBody, origin), broken = [];
    await Promise.all(Array.from({ length: 6 }, async () => { while (links.length) { const pth = links.shift(); try { const r = await fetch(origin + pth, { ...fetchOpts, redirect: 'follow' }); r.body?.cancel().catch(() => {}); if (r.status >= 400) broken.push([pth, r.status]); } catch { broken.push([pth, 0]); } } }));
    site.ai.llmsBroken = broken;
  }
  try {
    const home = await fetch(origin + '/', fetchOpts), homeBody = await home.text();
    site.ai.linkHeader = home.headers.get('link') || null;
    site.ai.mdLink = /<link[^>]+type=["']text\/markdown["']/i.test(homeBody.split(/<\/head>/i)[0]);
    if (!REVIEW && !refused(home.status, home.headers, homeBody)) {
      const out = [];
      for (const [bot, ua] of Object.entries(BOT_UA)) {
        try { const r = await fetch(origin + '/', { ...fetchOpts, headers: { ...(fetchOpts.headers || {}), 'user-agent': ua } }); const b = await r.text(); if (refused(r.status, r.headers, b)) out.push([bot, r.status]); } catch { out.push([bot, 0]); }
      }
      site.ai.refused = out;
    }
    const md = await fetch(origin + '/', { ...fetchOpts, headers: { ...(fetchOpts.headers || {}), accept: 'text/markdown, text/plain;q=0.9, text/html;q=0.1' } });
    site.ai.mdNegotiation = markdownAnswer(md.headers.get('content-type'), (await md.text()).slice(0, 4000));
  } catch {}
}


phase('agents');
// Indexation: every URL the site points to (internal links of scanned pages, and on full scans the whole sitemap)
// gets a light request, redirects followed by hand, so 404s, redirect chains and noindex headers show up without
// loading those pages in the browser.
const scannedPaths = new Set(results.map((r) => r.path));
const toCheck = new Map(); // path -> { fromSitemap, from:Set }
const want = (p, o) => { if (scannedPaths.has(p)) return; if (!toCheck.has(p)) toCheck.set(p, { fromSitemap: false, from: new Set() }); const c = toCheck.get(p); if (o.sitemap) c.fromSitemap = true; if (o.read) c.read = true; if (o.route) c.route = o.route; if (o.from) c.from.add(o.from); };
for (const r of results) for (const l of r.links || []) if (!routes.some((x) => x.isPrivate && (l === x.route || l.startsWith(x.route + '/'))) && !matchRoute(routes, l)?.isPrivate) want(l, { from: r.path });
// hreflang alternates on this host (4 Dec 2026): status and head read, so i18n.mjs can tell a broken alternate
for (const r of results) for (const [, href] of r.hreflang || []) { try { const u = new URL(href, origin); if (u.origin === new URL(origin).origin) want(u.pathname.replace(/\/+$/, '') || '/', { read: true }); } catch {} }
// Sitemap: every URL, dynamic items included (a page per CMS item is where a stale data source shows up). Each one
// is read up to </head> only, so a few thousand URLs cost about half a minute and no browser.
if (!ONLY) {
  for (const u of unmatched) want(u, { sitemap: true });
  for (const r of byRoute.values()) for (const p of r.sitemapUrls) want(p, { sitemap: true, route: r.route });
}
// The head of an HTML page, read as a stream and cut at </head> (or 256 KB): enough for robots and canonical.
async function headOf(res) {
  if (!/html/i.test(res.headers.get('content-type') || '') || !res.body) { res.body?.cancel().catch(() => {}); return ''; }
  const rd = res.body.getReader(), dec = new TextDecoder(); let t = '';
  try { while (t.length < 262144) { const { done, value } = await rd.read(); if (done) break; t += dec.decode(value, { stream: true }); if (/<\/head>/i.test(t)) break; } } catch {}
  rd.cancel().catch(() => {});
  return t.split(/<\/head>/i)[0];
}
function metaOf(h) { // a declaration, so the sitemap pre-check can call probe() before this line runs
  const tags = h.match(/<(meta|link)\b[^>]*>/gi) || [];
  const attr = (t, a) => (t.match(new RegExp(`\\b${a}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || [])
    .slice(2).find((x) => x !== undefined);
  const robots = tags.filter((t) => /^<meta/i.test(t) && /^(robots|googlebot)$/i.test(attr(t, 'name') || '')).map((t) => attr(t, 'content') || '').join(', ');
  const canon = tags.find((t) => /^<link/i.test(t) && /(^|\s)canonical(\s|$)/i.test(attr(t, 'rel') || ''));
  // languages (4 Dec 2026): the page's hreflang alternates and <html lang>, for the multilingual checks (i18n.mjs)
  const hreflang = tags.filter((t) => /^<link/i.test(t) && /(^|\s)alternate(\s|$)/i.test(attr(t, 'rel') || '') && attr(t, 'hreflang')).map((t) => [attr(t, 'hreflang'), attr(t, 'href') || '']);
  const lang = (h.match(/<html\b[^>]*\blang\s*=\s*["']?([\w-]+)/i) || [])[1];
  return { robots: robots || undefined, canonical: canon ? attr(canon, 'href') : undefined, hreflang: hreflang.length ? hreflang : undefined, lang: lang || undefined };
}
async function probe(p, read) {
  const chain = []; let url = origin + p, res;
  for (let hop = 0; hop < 6; hop++) {
    const ctl = AbortSignal.timeout(10000);
    res = await fetch(url, { ...fetchOpts, method: read ? 'GET' : 'HEAD', redirect: 'manual', signal: ctl }).catch(() => null);
    // 405 (no HEAD) or a passing 5xx (a cold function, a host hiccup): ask again with a GET before judging the URL.
    if (res && (res.status === 405 || res.status >= 500)) { if (res.status >= 500) await new Promise((r) => setTimeout(r, 1500)); res = await fetch(url, { ...fetchOpts, redirect: 'manual', signal: AbortSignal.timeout(15000) }).catch(() => null); }
    if (!res) res = await fetch(url, { ...fetchOpts, redirect: 'manual', signal: AbortSignal.timeout(25000) }).catch(() => null); // slow first render: one patient retry
    if (!res) return { status: 0, chain };
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { res.body?.cancel().catch(() => {}); chain.push(url); url = new URL(res.headers.get('location'), url).href; continue; }
    break;
  }
  const out = { status: res.status, chain, final: url, xRobots: res.headers.get('x-robots-tag') };
  if (read && res.status === 200) Object.assign(out, metaOf(await headOf(res).catch(() => '')));
  else res.body?.cancel().catch(() => {});
  return out;
}
const checked = {};
const tProbe = Date.now();
preStop = true; // the rest is checked here, once
{ const list = [...toCheck.keys()].slice(0, PUBLIC_SCAN ? 300 : 6000); let k = 0;
  if (toCheck.size > list.length) console.log(`Indexing check: ${toCheck.size} URLs, the first ${list.length} were checked.`);
  await Promise.all(Array.from({ length: sameHost ? 2 : 16 }, async () => { while (k < list.length) { const p = list[k++]; const c = toCheck.get(p); checked[p] = { ...(await ((c.fromSitemap && preProbe.get(p)) || probe(p, c.fromSitemap || c.read))), fromSitemap: c.fromSitemap, ...(c.read ? { read: true } : {}), route: c.route, from: [...c.from].slice(0, 20) }; } })); }

phase('links');
// Share previews: each Open Graph / X image is fetched once, reading only its first bytes for the dimensions.
function imageSize(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), type: 'png' };
  if (b.slice(0, 3).toString() === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8), type: 'gif' };
  if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') {
    const f = b.slice(12, 16).toString();
    if (f === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff, type: 'webp' };
    if (f === 'VP8L') { const x = b.readUInt32LE(21); return { w: (x & 0x3fff) + 1, h: ((x >> 14) & 0x3fff) + 1, type: 'webp' }; }
    if (f === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3), type: 'webp' };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1], len = b.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5), type: 'jpeg' }; i += 2 + len; }
    return { type: 'jpeg' };
  }
  return { type: 'unknown' };
}
async function probeImage(u) {
  try {
    const res = await fetch(here(u), { ...fetchOpts, signal: AbortSignal.timeout(15000) });
    const type = res.headers.get('content-type') || '';
    const reader = res.body?.getReader(); const parts = []; let got = 0;
    while (reader && got < 65536) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; }
    reader?.cancel().catch(() => {});
    const { type: format, ...dims } = imageSize(Buffer.concat(parts.map((p) => Buffer.from(p))));
    return { status: res.status, type, format, bytes: Number(res.headers.get('content-length')) || null, ...dims };
  } catch (e) { return { status: 0, error: String(e.message || e).slice(0, 120) }; }
}
const shareImages = {};
{ const list = [...new Set(results.flatMap((r) => [r.share?.ogImage, r.share?.twImage]).filter((u) => u && /^https?:/.test(u)))]; let k = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (k < list.length) { const u = list[k++]; shareImages[u] = await probeImage(u); } })); }
console.log(`\nlink and sitemap checks: ${Object.keys(checked).length} URLs, share images: ${Object.keys(shareImages).length}, ${Math.round((Date.now() - tProbe) / 1000)}s`);

phase('share');
// Delivery: compression and caching of the HTML and the site's own scripts and stylesheets, and the weight of
// third-party scripts (their sizes are hidden from the page's timing API without Timing-Allow-Origin, so they are
// fetched once here). Read-only GET requests.
const delivery = { html: null, assets: [], third: [] };
if (!ONLY) {
  const enc = (r) => (r.headers.get('content-encoding') || '').toLowerCase();
  try { const r = await fetch(origin + '/', { ...fetchOpts, headers: { ...fetchOpts.headers, 'accept-encoding': 'br, gzip' }, signal: AbortSignal.timeout(15000) }); delivery.html = { encoding: enc(r), cache: r.headers.get('cache-control') || '' }; await r.body?.cancel(); } catch {}
  const own = [...new Set(results.flatMap((r) => r.perf?.scripts || []))];
  const css = [...new Set(results.flatMap((r) => (r.perf?.cssFiles || [])))];
  const sample = [...own.slice(0, 3), ...css.slice(0, 2)];
  for (const u of sample) { try { const r = await fetch(u, { ...fetchOpts, headers: { ...fetchOpts.headers, 'accept-encoding': 'br, gzip' }, signal: AbortSignal.timeout(15000) }); const b = await r.arrayBuffer(); delivery.assets.push({ url: u, encoding: enc(r), cache: r.headers.get('cache-control') || '', bytes: b.byteLength }); } catch {} }
  const third = new Map(); for (const r of results) for (const u of r.perf?.thirdScripts || []) { if (!third.has(u)) third.set(u, new Set()); third.get(u).add(r.path); }
  let k = 0; const list = [...third.keys()].slice(0, 40);
  await Promise.all(Array.from({ length: 6 }, async () => { while (k < list.length) { const u = list[k++]; try { const r = await fetch(u, { headers: { 'accept-encoding': 'br, gzip', 'user-agent': fetchOpts.headers?.['user-agent'] || 'CalqueBot' }, signal: AbortSignal.timeout(15000) }); if (!r.ok) continue; const b = await r.arrayBuffer(); delivery.third.push({ url: u, host: new URL(u).host, bytes: b.byteLength, pages: [...third.get(u)].slice(0, 20) }); } catch {} } }));
}
site.delivery = delivery;

phase('delivery');
// Security, from outside like any visitor: HTTPS redirect, files that should never be public, CORS, public source
// maps, and secrets shipped in the site's own JavaScript or HTML. Read-only requests; findings are masked.
const security = { httpRedirect: null, exposed: [], cors: null, sourceMaps: [], secrets: [], adminLogin: [], deps: null, openData: [], cert: null, email: null, securityTxt: null };
const backendTexts = [];
if (!REVIEW && !ONLY && !PUBLIC_SCAN) {
  try {
    const u = new URL(origin);
    if (u.protocol === 'https:') {
      const r = await fetch('http://' + u.host + '/', { ...fetchOpts, redirect: 'manual', signal: AbortSignal.timeout(10000) }).catch(() => null);
      security.httpRedirect = r ? { status: r.status, location: r.headers.get('location') } : { status: 0 };
    }
  } catch {}
  const FILES = [
    ['/.env', (t) => /^[A-Z][A-Z0-9_]{2,}=/m.test(t)], ['/.env.local', (t) => /^[A-Z][A-Z0-9_]{2,}=/m.test(t)], ['/.env.production', (t) => /^[A-Z][A-Z0-9_]{2,}=/m.test(t)],
    ['/.git/config', (t) => /\[core\]/.test(t)], ['/.git/HEAD', (t) => /^ref: refs\//.test(t)], ['/.DS_Store', (t, b) => b.slice(4, 8).toString() === 'Bud1'],
    ['/.vercel/project.json', (t) => /"projectId"/.test(t)], ['/.npmrc', (t) => /_authToken/.test(t)], ['/backup.sql', (t) => /CREATE TABLE|INSERT INTO/i.test(t)], ['/dump.sql', (t) => /CREATE TABLE|INSERT INTO/i.test(t)],
    ['/.env.development', (t) => /^[A-Z][A-Z0-9_]{2,}=/m.test(t)], ['/.aws/credentials', (t) => /aws_access_key_id/i.test(t)], ['/docker-compose.yml', (t) => /^services:/m.test(t)],
    ['/phpinfo.php', (t) => /phpinfo\(\)|PHP Version/i.test(t)], ['/wp-config.php.bak', (t) => /DB_PASSWORD/.test(t)], ['/config.php.bak', (t) => /password/i.test(t)], ['/id_rsa', (t) => /PRIVATE KEY-----/.test(t)],
  ];
  await Promise.all(FILES.map(async ([p, test]) => {
    try {
      const r = await fetch(origin + p, { ...fetchOpts, redirect: 'manual', signal: AbortSignal.timeout(10000) });
      if (r.status !== 200) return;
      const b = Buffer.from(await r.arrayBuffer()).subarray(0, 20000); const t = b.toString('utf8');
      if (!/<html|<!doctype/i.test(t.slice(0, 500)) && test(t, b)) security.exposed.push(p);
    } catch {}
  }));
  await Promise.all(['/admin', '/wp-admin/', '/wp-login.php', '/phpmyadmin/', '/administrator/'].map(async (p) => {
    try { const r = await fetch(origin + p, { ...fetchOpts, signal: AbortSignal.timeout(10000) }); if (r.status === 200 && /type=["']?password/i.test(await r.text())) security.adminLogin.push(p); } catch {}
  }));
  try {
    const r = await fetch(origin + '/', { ...fetchOpts, headers: { ...fetchOpts.headers, origin: 'https://calque-cors-check.example' }, signal: AbortSignal.timeout(10000) });
    security.cors = { allowOrigin: r.headers.get('access-control-allow-origin'), credentials: r.headers.get('access-control-allow-credentials') };
  } catch {}
  // The site's own scripts: public source maps, and secrets that should only live on the server.
  const scripts = [...new Set(results.flatMap((r) => r.perf?.scripts || []))].slice(0, 120);
  const PATTERNS = [
    ['Stripe secret key', /\b[rs]k_live_[0-9a-zA-Z]{20,}/g], ['Stripe test secret key', /\bsk_test_[0-9a-zA-Z]{20,}/g], ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/g],
    ['Private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g], ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})/g],
    ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g], ['OpenAI API key', /\bsk-(?:proj-[A-Za-z0-9_-]{40,}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})/g],
    ['Anthropic API key', /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{60,}/g], ['SendGrid API key', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g],
    ['Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{20,}/g], ['Google service account', /"private_key_id"\s*:\s*"[0-9a-f]{20,}"/g],
  ];
  const mask = (v) => v.slice(0, Math.min(8, Math.floor(v.length / 3))) + '…(' + v.length + ' chars)';
  const scanText = (text, where) => {
    for (const [type, re] of PATTERNS) for (const m of text.matchAll(re)) security.secrets.push({ type, value: mask(m[0]), where });
    for (const m of text.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g)) {
      try { const pl = JSON.parse(Buffer.from(m[1], 'base64url').toString()); if (pl.role === 'service_role') security.secrets.push({ type: 'Supabase service_role key', value: mask(m[0]), where }); } catch {}
    }
  };
  let si = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (si < scripts.length) { const u = scripts[si++]; try {
    const r = await fetch(u, { ...fetchOpts, signal: AbortSignal.timeout(15000) }); if (!r.ok) continue;
    const t = (await r.text()).slice(0, 4e6); scanText(t, u); if (/supabase\.co|firebaseio\.com|firebasedatabase\.app/.test(t)) backendTexts.push(t);
    if (security.sourceMaps.length < 3 && (/\/\/# sourceMappingURL=(?!data:)/.test(t.slice(-500)) || si <= 6)) {
      const mr = await fetch(u.split('?')[0] + '.map', { ...fetchOpts, signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (mr?.ok) { const head = (await mr.text()).slice(0, 2000); if (/"sources"\s*:/.test(head)) security.sourceMaps.push(u.split('?')[0] + '.map'); }
    }
  } catch {} } }));
  for (const r of results) if (r.rawHtml) scanText(r.rawHtml, origin + r.path);
  for (const r of results) if (r.rawHtml && /supabase\.co|firebaseio\.com|firebasedatabase\.app/.test(r.rawHtml)) backendTexts.push(r.rawHtml);
  // Data anyone can read with the public key the site ships (Supabase tables, Firebase Realtime Database): row counts and
  // top-level key names only, never a row.
  try {
    const { supabase, firebase, tables } = findBackends(backendTexts);
    let src = [];
    if (supabase.length) { try { src = [execFileSync('grep', ['-rhoE', '--include=*.ts', '--include=*.tsx', '--include=*.js', '--include=*.jsx', '--include=*.mjs', '--include=*.svelte', '--include=*.vue', '--include=*.astro', '--exclude-dir=node_modules', '--exclude-dir=.next', '--exclude-dir=dist', String.raw`\.from\(\s*["'\x60][a-z_][a-z0-9_]{1,62}["'\x60]\s*\)`, '.'], { cwd: repo, encoding: 'utf8', maxBuffer: 1e7 })]; } catch {} }
    const known = [...new Set([...tables, ...findBackends(src).tables])];
    for (const b of supabase.slice(0, 2)) security.openData.push({ kind: 'supabase', ...(await supabaseOpen(b, fetch, known)) });
    for (const u of firebase.slice(0, 2)) security.openData.push({ kind: 'firebase', ...(await firebaseOpen(u)) });
  } catch {}
  // Certificate expiry, email authentication of the domain, security.txt
  try { const u = new URL(origin); if (u.protocol === 'https:') security.cert = await certExpiry(u.hostname); } catch {}
  try { security.email = await emailAuth(new URL(origin).hostname); } catch {}
  try {
    const r = await fetch(origin + '/.well-known/security.txt', { ...fetchOpts, signal: AbortSignal.timeout(10000) });
    const t = r.ok ? (await r.text()).slice(0, 5000) : '';
    security.securityTxt = { found: r.ok && /^contact:/im.test(t) && !/<html/i.test(t.slice(0, 300)) };
  } catch {}
  // Dependencies with published vulnerabilities: the repository's lockfile against OSV.dev
  try {
    const lock = readLockfile(repo, appRoot);
    if (lock.deps.length) security.deps = { file: lock.file, count: lock.deps.length, vulnerable: (await osvCheck(lock.deps)).slice(0, 40) };
    else security.deps = { file: '', count: 0, vulnerable: [] };
  } catch (e) { security.deps = { error: String(e.message || e).slice(0, 120) }; }
  const seen = new Set(); security.secrets = security.secrets.filter((x) => { const k = x.type + x.value; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 30);
}
phase('security');
// the services the site loads (analytics, chat, consent, ads…), from its public pages as served (4 Dec 2026): Calque
// connects to the analytics the site already uses instead of asking which one
{ const by = new Map(); for (const r of results) if (r.rawHtml && !r.signedIn) for (const x of scriptsOf(r.rawHtml)) { const o = by.get(x.id) || { ...x, ids: [], pages: 0 }; o.ids = [...new Set([...o.ids, ...x.ids])].slice(0, 5); o.pages++; by.set(x.id, o); } site.services = [...by.values()]; }
for (const r of results) delete r.rawHtml;
site.security = security;
site.signedIn = signedIn;
site.robotsBlocksAll = /disallow:\s*\/\s*($|\n)/i.test(robots.split(/\n(?=user-agent)/i).find((g) => /user-agent:\s*\*/i.test(g)) || '');
site.sitemapHosts = Object.fromEntries(sitemapHosts);
site.sitemapFound = sitemap.size > 0;
site.checked = checked;
// redirects seen on the site (links and sitemap URLs that answered 3xx), for the Settings tab's Redirects
if (site.settings) site.settings.redirects = Object.entries(checked).filter(([, c]) => c.chain?.length && c.final).map(([p, c]) => { let to = c.final; try { const u = new URL(c.final); if (u.origin === origin) to = u.pathname + u.search; } catch {} return { from: p, to, hops: c.chain.length, status: c.status }; }).filter((r) => r.to !== r.from).slice(0, 300);
site.shareImages = shareImages;

// Stylesheets: fetched once, url() made absolute, stored by content hash and linked from every snapshot.
const { createHash } = await import('node:crypto');
fs.mkdirSync(path.join(outDir, 'css'), { recursive: true });
const cssMap = {};
const tokens = {};
for (const href of sheetUrls) {
  try {
    const res = await fetch(href, fetchOpts);
    if (!res.ok || /text\/html/i.test(res.headers.get('content-type') || '')) throw new Error('not a stylesheet: ' + res.status);
    const text = await res.text();
    const abs = text.replace(/url\((['"]?)(?!data:|https?:|#)([^'")]+)\1\)/g, (m, q, u) => `url(${q}${new URL(u, href).href}${q})`);
    // For snapshots only: vh frozen to the 800px scan viewport, since the viewer's frame is as tall as the page.
    // Reduced motion, as during the scan: those rules made unconditional, motion-only ones dropped.
    const forSnap = abs.replace(/(-?\d*\.?\d+)(?:s|l|d)?vh\b/g, (m, n) => `${+(n * 8).toFixed(2)}px`)
      .replace(/\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/gi, '(min-width:0.01px)').replace(/\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/gi, '(max-width:-1px)');
    const hash = createHash('sha1').update(forSnap).digest('hex').slice(0, 16);
    fs.writeFileSync(path.join(outDir, 'css', hash + '.css'), forSnap);
    cssMap[href] = hash;
    // Design tokens: custom properties, where they are declared and how often the CSS uses them.
    for (const m of abs.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const scope = m[1].trim().split(/\s*,\s*/).slice(0, 2).join(', ').slice(0, 60);
      for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) { const t = (tokens[d[1]] ||= { values: {}, uses: 0 }); t.values[scope] ||= d[2].trim().slice(0, 80); }
    }
    for (const u of abs.matchAll(/var\((--[\w-]+)/g)) (tokens[u[1]] ||= { values: {}, uses: 0 }).uses++;
  } catch { /* the snapshot keeps the original link */ }
}
for (const r of results) {
  if (!r.snapshot) continue;
  const f = path.join(outDir, 'snapshots', r.id + '.html');
  let html = fs.readFileSync(f, 'utf8');
  html = html.replace(/<link([^>]*?)data-pw-css="([^"]+)"([^>]*)>/g, (m, a, href, b) => cssMap[href] ? `<link rel="stylesheet" href="__PW_CSS__/${cssMap[href]}.css">` : m.replace(/href="[^"]*"/, `href="${href}"`));
  html = html.replace(/<head([^>]*)>/i, `<head$1><base href="${origin}${r.finalPath || r.path}">`);
  fs.writeFileSync(f, html);
  r.css = [...new Set([...html.matchAll(/__PW_CSS__\/([0-9a-f]+)\.css/g)].map((m) => m[1]))];
}

phase('css');
fs.writeFileSync(path.join(outDir, 'raw.json'), JSON.stringify({ origin, notInCode: NOTINCODE, phases: PHASES, review: REVIEW, framework, inferred: !framework, appRoot, tokens, site, partial: !!ONLY, scannedRoutes: ONLY ? [...ONLY] : null, scannedAt: new Date().toISOString(), routes: [...byRoute.values()], unmatched, sitemapCount: sitemap.size, privateRoutes: routes.filter((r) => r.isPrivate).map((r) => ({ route: r.route, file: r.file })), pages: results }, null, 1));
const timed = results.filter((r) => r.timing && !r.reused).sort((a, b) => b.timing.total - a.timing.total);
const sum = (k) => Math.round(timed.reduce((n, r) => n + (r.timing[k] || 0), 0) / 1000);
{ const ch = results.filter((r) => /challenged by the host/.test(r.error || '')).length;
  if (ch) console.log(`::warning::Calque: ${ch} of ${results.length} pages were answered by the host's traffic protection (a challenge page), not by the site, and were not audited. Allow CalqueBot in the host's firewall, or run the scan again later.`); }
console.log('\nscanned', results.length, 'pages (' + results.filter((r) => r.reused).length + ' unchanged, results reused); sitemap', sitemap.size, 'urls; unmatched', unmatched.length);
console.log(`browser time: load ${sum('load')}s · read ${sum('read')}s · axe ${sum('axe')}s · capture ${sum('capture')}s`);
console.log('phases: ' + Object.entries(PHASES).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}s`).join(' · '));
console.log('slowest:', timed.slice(0, 5).map((r) => `${r.path} ${(r.timing.total / 1000).toFixed(1)}s`).join(', '));
