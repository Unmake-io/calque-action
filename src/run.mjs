// Calque Action entry point.
// Decides what to scan (everything, or only the routes a commit touched), runs the scanner and the analysis,
// then sends the report to Calque when an API is configured. Calque never changes the scanned repo.
//
// env (set by action.yml):
//   PAGEWISE_SITE_URL   deployed site to scan (required)
//   PAGEWISE_REPO_DIR   checkout of the repo (default: GITHUB_WORKSPACE)
//   PAGEWISE_OUT        report folder (default: ./calque-report)
//   PAGEWISE_MODE       "auto" (incremental when safe), "full" or "incremental"
//   PAGEWISE_BASE_SHA   commit to diff against (default: HEAD~1)
//   PAGEWISE_API_URL, PAGEWISE_TOKEN   optional upload target
//   PAGEWISE_KIND       "auto" (from the GitHub event), "production" or "review"
//   PAGEWISE_PREVIEW_URL  preview URL, or a template with {branch} (Vercel branch URL), for reviews
//   GITHUB_TOKEN        lets a review comment on the pull request (needs pull-requests: write)
import './api-retry.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { oidcToken, oidcAvailable, OIDC_HEADER } from './oidc.mjs';
import { execFileSync } from 'node:child_process';
const RUN_START = Date.now();
import { fileURLToPath } from 'node:url';
import { readRoutes } from './routes.mjs';

// CALQUE_* settings are the documented names; the PAGEWISE_* ones used inside keep older workflows working.
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('CALQUE_') && !process.env['PAGEWISE_' + k.slice(7)]) process.env['PAGEWISE_' + k.slice(7)] = v;
const here = path.dirname(fileURLToPath(import.meta.url));
const prodSite = (process.env.PAGEWISE_SITE_URL || '').replace(/\/$/, '');
const event = (() => { try { return JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')); } catch { return {}; } })();
const evName = process.env.GITHUB_EVENT_NAME || '';
// Production or preview? Taken from the deployment event, so one workflow serves both.
function detectKind() {
  const k = process.env.PAGEWISE_KIND || 'auto';
  if (k !== 'auto') return k;
  // Vercel and Cloudflare say "Production", Netlify "Production: <site>"; previews are anything else.
  if (evName === 'deployment_status') return /^production\b/i.test(event.deployment?.environment || '') || event.deployment?.production_environment === true ? 'production' : 'review';
  if (evName === 'status') return (event.branches || []).some((b) => b.name === event.repository?.default_branch) ? 'production' : 'review';
  // Cloudflare Workers Builds (9 Dec 2026): a check run per build, on the branch that was built
  if (evName === 'check_run') return event.check_run?.check_suite?.head_branch === event.repository?.default_branch ? 'production' : 'review';
  if (evName === 'pull_request') return 'review';
  // Run by hand (or by "Scan now" in Calque) on another branch than the default one: a review of that branch's preview.
  if (evName === 'workflow_dispatch' && process.env.GITHUB_REF_NAME && event.repository?.default_branch && process.env.GITHUB_REF_NAME !== event.repository.default_branch) return 'review';
  return 'production';
}
const kind = detectKind();
// the commit that was deployed (for status and check_run events GITHUB_SHA is the default branch's last commit)
const SHA = event.deployment?.sha || event.check_run?.head_sha || event.sha || event.pull_request?.head?.sha || process.env.GITHUB_SHA;
let branch = event.branches?.[0]?.name || event.check_run?.check_suite?.head_branch || event.deployment?.ref || event.pull_request?.head?.ref || process.env.GITHUB_HEAD_REF || (evName === 'workflow_dispatch' ? process.env.GITHUB_REF_NAME || '' : '');
// Vercel (and other hosts) report deployments with the commit SHA as ref, not the branch: ask GitHub which branch has
// that commit at its head, so reviews, the Staging view and check_fix can find the branch by name.
if (/^[0-9a-f]{40}$/i.test(branch) && process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY) {
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/commits/${branch}/branches-where-head`, { headers: { authorization: 'Bearer ' + process.env.GITHUB_TOKEN, accept: 'application/vnd.github+json' } }).then((x) => (x.ok ? x.json() : [])).catch(() => []);
  const names = (r || []).map((b) => b.name).filter((n) => n !== event.repository?.default_branch);
  if (names.length) branch = names.includes('staging') ? 'staging' : names[0];
}
process.env.CALQUE_BRANCH = branch;
// Vercel's branch URL: <project>-git-<branch slug>-<team>.vercel.app (branch lowercased, other characters as dashes).
const slug = (b) => b.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function previewUrl() {
  const fromEvent = event.deployment_status?.environment_url || event.deployment_status?.target_url;
  if (evName === 'deployment_status' && fromEvent && !/vercel\.com\//.test(fromEvent)) return fromEvent;
  // a Workers Builds check run may name the preview in its summary: the branch's stable one first
  if (evName === 'check_run') {
    const found = String(event.check_run?.output?.summary || '') + ' ' + String(event.check_run?.output?.text || '');
    const urls = [...new Set(found.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/gi) || [])];
    const own = urls.find((u) => branch && u.includes(slug(branch) + '-'));
    if (own || urls[0]) return own || urls[0];
  }
  const t = process.env.PAGEWISE_PREVIEW_URL || '';
  // Cloudflare names the preview itself (a branch with a slash gets a suffix: calque/edits → calque-edits-haha), and the
  // check run's details link says which: …/previews/<name>/builds/…
  const named = evName === 'check_run' ? /\/previews\/([a-z0-9-]+)\/builds\//i.exec(String(event.check_run?.details_url || ''))?.[1]?.toLowerCase() : '';
  if (t) return t.includes('{branch}') ? (named || branch ? t.replace('{branch}', named || slug(branch)) : '') : t;
  // Cloudflare Workers on workers.dev (9 Dec 2026, tested): a branch's preview is <branch>-<worker>.<subdomain>.workers.dev
  const wd = /^https:\/\/([a-z0-9-]+\.[a-z0-9-]+\.workers\.dev)$/i.exec(prodSite);
  if (evName === 'check_run' && wd && (named || branch)) return `https://${named || slug(branch)}-${wd[1]}`;
  return '';
}
// With Vercel connected in Calque, the preview's URL and its protection bypass come from there: nothing to set up.
let ctx = null;
if (kind === 'review' && process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN) {
  try {
    const sha = SHA;
    const r = await fetch(process.env.PAGEWISE_API_URL.replace(/\/$/, '') + '/api/review-context?sha=' + encodeURIComponent(sha || ''), { headers: { authorization: 'Bearer ' + process.env.PAGEWISE_TOKEN } });
    if (r.ok) ctx = await r.json();
  } catch {}
  if (ctx?.bypass) { console.log('::add-mask::' + ctx.bypass); if (!process.env.VERCEL_BYPASS_SECRET) process.env.VERCEL_BYPASS_SECRET = ctx.bypass; }
  // Trusted Sources: Calque made Vercel trust this repository's GitHub Actions on Preview; the scan sends the job's OIDC token
  if (!process.env.VERCEL_BYPASS_SECRET && ctx?.oidc && oidcAvailable()) { process.env.VERCEL_OIDC_PREVIEW = '1'; console.log('Calque: opening previews with this job\'s GitHub OIDC token (Vercel Trusted Sources).'); }
  else if (!process.env.VERCEL_BYPASS_SECRET && ctx?.oidc) console.log('Calque: Vercel trusts this repository, but the workflow cannot issue an OIDC token: add `id-token: write` to its permissions.');
  // no bypass but a shareable link (Vercel lets integrations make those): open it once, keep the access cookie Vercel
  // sets for that preview, and send it with every request to the preview (browser and plain fetches)
  if (!process.env.VERCEL_BYPASS_SECRET && ctx?.share) {
    try {
      const r = await fetch(ctx.share, { redirect: 'manual', headers: { 'user-agent': 'CalqueBot/1.0 (+https://getcalque.com)' } });
      const jar = (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).filter((c) => /^_vercel_(jwt|share)/.test(c));
      if (jar.length) { const c = jar.join('; '); console.log('::add-mask::' + c); process.env.VERCEL_SHARE_COOKIE = c; process.env.VERCEL_SHARE_HOST = new URL(ctx.share).host; console.log('Calque: preview opened with a one-hour Vercel share link.'); }
    } catch {}
  }
}
// Domain change (30 Nov 2026): when the production address now sends visitors elsewhere for good (301 or 308, every
// hop, to another host that answers 200), the site moved. This scan reads the new address, so its pages and issues
// are the real ones, and the report says where the site went; Calque then offers to switch the project to it.
let moved = null;
if (kind === 'production' && prodSite) {
  try {
    let cur = prodSite + '/', r = null, hops = 0, perm = true;
    while (hops < 5) {
      r = await fetch(cur, { redirect: 'manual', headers: { 'user-agent': 'CalqueBot/1.0 (+https://getcalque.com)' }, signal: AbortSignal.timeout(20000) });
      const loc = r.headers.get('location');
      if (r.status >= 300 && r.status < 400 && loc) { if (r.status !== 301 && r.status !== 308) perm = false; cur = new URL(loc, cur).href; hops++; continue; }
      break;
    }
    const to = new URL(cur);
    if (hops && perm && r?.status === 200 && to.protocol === 'https:' && to.host !== new URL(prodSite).host && !/(^|\/)(log-?in|sign-?in|auth|sso|account)(\/|$)/i.test(to.pathname)) { moved = { from: prodSite, to: to.origin, hops }; console.log(`Calque: ${prodSite} now redirects permanently to ${to.origin}: scanning ${to.origin}. Switch the project to it in Calque (and the CALQUE_SITE_URL variable).`); }
  } catch {}
}
const site = (kind === 'review' ? ((evName === 'deployment_status' ? previewUrl() : '') || ctx?.previewUrl || previewUrl() || '') : moved ? moved.to : prodSite).replace(/\/$/, '');
// Previews need nothing to set up when the host sends its URL with the deployment and the preview is public. When one
// of the two fails, Calque is told why, and suggests connecting the host (Vercel) only then.
async function previewAccess(issue) {
  if (!process.env.PAGEWISE_API_URL || !process.env.PAGEWISE_TOKEN) return;
  await fetch(process.env.PAGEWISE_API_URL.replace(/\/$/, '') + '/api/preview-access', { method: 'POST', headers: { authorization: 'Bearer ' + process.env.PAGEWISE_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ issue }), signal: AbortSignal.timeout(10000) }).catch(() => {});
}
if (kind === 'review' && !site) {
  console.log('Calque: preview deployment, but no preview URL came with it. Connect Vercel in Calque, or set the preview-url input (for example https://myapp-git-{branch}-myteam.vercel.app). Skipping.');
  await previewAccess({ code: 'no-url', host: event.deployment_status?.creator?.login || '' }); process.exit(0);
}
if (kind === 'review') {
  const headers = { 'user-agent': 'CalqueBot/1.0 (+https://getcalque.com)', ...(process.env.VERCEL_BYPASS_SECRET ? { 'x-vercel-protection-bypass': process.env.VERCEL_BYPASS_SECRET } : {}), ...(process.env.VERCEL_SHARE_COOKIE ? { cookie: process.env.VERCEL_SHARE_COOKIE } : {}), ...(process.env.VERCEL_OIDC_PREVIEW ? { [OIDC_HEADER]: await oidcToken() || '' } : {}) };
  const r = await fetch(site + '/', { headers, redirect: 'manual', signal: AbortSignal.timeout(20000) }).catch(() => null);
  // Vercel sign-in answers 401, or redirects to vercel.com/sso; other hosts' password protection answers 401 or 403.
  const loc = r?.headers.get('location') || '';
  if (r && (r.status === 401 || r.status === 403 || /vercel\.com\/(sso|login)/.test(loc))) {
    const vercelHost = /\.vercel\.app$/.test(new URL(site).host) || /vercel/i.test(r.headers.get('server') || '') || /vercel\.com/.test(loc);
    console.log(`Calque: the preview ${site} needs a sign-in (${r.status}). ` + (vercelHost ? 'Connect Vercel in Calque, then add a Protection Bypass for Automation on the Vercel project (Settings › Deployment Protection): Calque reads it. ' : 'Make previews public, or give Calque a way in. ') + 'Skipping.');
    await previewAccess({ code: 'protected', host: vercelHost ? 'vercel' : new URL(site).host, url: site }); process.exit(0);
  }
  await previewAccess(null);
}
const repo = path.resolve(process.env.PAGEWISE_REPO_DIR || process.env.GITHUB_WORKSPACE || '.');
const out = path.resolve(process.env.PAGEWISE_OUT || 'calque-report');
const mode = process.env.PAGEWISE_MODE || 'auto';
if (!site) { console.error('Calque: no site URL to scan.'); process.exit(1); }

// Which routes did this commit touch? A page file only affects its own route; anything shared
// (components, styles, layouts, lib, config) can affect every page, so it means a full scan.
function changedRoutes() {
  let base = process.env.PAGEWISE_BASE_SHA || 'HEAD~1';
  if (kind === 'review' && !process.env.PAGEWISE_BASE_SHA) {
    // A preview is compared with production: what changed since the branch left the default branch.
    const def = event.repository?.default_branch || 'main';
    try {
      execFileSync('git', ['fetch', '--no-tags', '--filter=blob:none', '--quiet', 'origin', def], { cwd: repo, stdio: 'ignore' });
      base = execFileSync('git', ['merge-base', 'FETCH_HEAD', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    } catch { return null; }
  }
  let files;
  try { files = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(Boolean); }
  catch { return null; }
  if (!files.length) return new Set();
  const routes = readRoutes(repo);
  if (!routes.length) return null; // routes inferred from URLs: no file to match, scan everything
  const hit = new Set();
  for (const f of files) {
    if (/\.(md|test\.[jt]sx?)$/.test(f) || f.startsWith('.github/') || f.startsWith('supabase/')) continue;
    // A page's own file (or, in an App Router or SvelteKit folder, a page or CSS file beside it) only affects that route.
    // A stylesheet in the routes' root folder (app/globals.css) is shared by every page, so it is not one route's.
    const rootDirs = new Set(['app', 'src/app', 'src/routes', 'pages', 'src/pages'].map((d) => (routes.root ? routes.root + '/' : '') + d));
    const r = routes.find((x) => x.file === f) || (rootDirs.has(path.dirname(f)) && /\.css$/.test(f) ? null : routes.find((x) => /\/(page\.[^/]+|\+page[^/]*)$/.test('/' + x.file) && path.dirname(x.file) === path.dirname(f) && /\/(page|\+page)[^/]*$|\/[^/]+\.(css|module\.css)$/.test('/' + f)));
    if (!r) return null; // shared file: rescan everything
    hit.add(r.route);
  }
  return hit;
}

let only = null;
// The staging branch is a full environment in Calque: its own project, fed by each review of that branch with a token
// the parent's CI token gets from Calque. Its first review scans every page.
let stagingToken = null, stagingFirst = false;
if (kind === 'review' && process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN && branch) {
  const api = process.env.PAGEWISE_API_URL.replace(/\/$/, '');
  const r = await fetch(api + '/api/staging-token', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.PAGEWISE_TOKEN }, body: JSON.stringify({ branch, site }) }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (r?.token) {
    stagingToken = r.token; console.log('::add-mask::' + stagingToken);
    const st = await fetch(api + '/api/state', { headers: { authorization: 'Bearer ' + stagingToken } }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    stagingFirst = !!st && !st.scannedAt;
    console.log(`Calque: ${branch} is the staging environment${stagingFirst ? ', first scan: every page' : ''}.`);
  }
}
// No production scan yet (a new install): the first one is always full, whatever the commit touched.
let firstScan = false;
if (kind === 'production' && mode !== 'full' && process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN) {
  const st = await fetch(process.env.PAGEWISE_API_URL.replace(/\/$/, '') + '/api/state', { headers: { authorization: 'Bearer ' + process.env.PAGEWISE_TOKEN } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  firstScan = !!st && !st.scannedAt;
  if (firstScan) console.log('Calque: first scan of this project, scanning every page.');
}
// A test account saved in Calque and never tried yet: the next review signs in, whatever the commit changed.
let signinPending = false;
if (kind === 'review' && process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN) {
  const r = await fetch(process.env.PAGEWISE_API_URL.replace(/\/$/, '') + '/api/signin-status', { headers: { authorization: 'Bearer ' + process.env.PAGEWISE_TOKEN } }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  signinPending = !!r?.pending;
  // App screens that share one address (#vendors…), listed in Calque: the scanner opens each one signed in.
  if (Array.isArray(r?.appViews) && r.appViews.length) { process.env.CALQUE_APP_VIEWS = r.appViews.join(','); console.log(`Calque: ${r.appViews.length} app screen(s) listed in Calque.`); }
  if (signinPending) { process.env.CALQUE_SIGNIN_FIRST = '1'; console.log('Calque: test account not tried yet, signing in on this review.'); }
}
// mode "product" (Scan now in Calque, after saving a test account): only the pages behind the sign-in, on a preview.
if (mode === 'product') { process.env.CALQUE_PRODUCT_ONLY = '1'; process.env.CALQUE_SIGNIN_FIRST = '1'; only = new Set(); console.log('Calque: product pages only (signed in).'); }
if (mode !== 'full' && mode !== 'product' && !firstScan && !stagingFirst) {
  const c = changedRoutes();
  if (c && c.size === 0 && mode === 'auto' && !signinPending) { console.log(kind === 'review' ? 'Calque: this branch changes nothing on the site, skipping the review.' : 'Calque: nothing on the site changed in this commit, skipping.'); process.exit(0); }
  if (c && c.size) only = c;
}
console.log(kind === 'review' ? `Calque: review of ${site} against ${prodSite}` : `Calque: production scan of ${site}`);
console.log(only ? `Calque: incremental scan of ${only.size} route(s): ${[...only].join(', ')}` : 'Calque: full scan');

fs.mkdirSync(out, { recursive: true });
if (!process.env.PAGEWISE_ENVIRONMENT) process.env.PAGEWISE_ENVIRONMENT = kind === 'review' ? 'Preview' : 'Production';
// The previous production captures: pages whose HTML has not changed keep their results (see scan.mjs). A review
// compares its preview with production, so a preview page identical to production reuses production's result too.
const prevFile = path.join(out, 'prev-captures.json');
if (process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN && mode !== 'full') {
  const st = await fetch(process.env.PAGEWISE_API_URL.replace(/\/$/, '') + '/api/state', { headers: { authorization: 'Bearer ' + process.env.PAGEWISE_TOKEN } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const prev = {};
  for (const [p, d] of Object.entries(st?.pages || {})) { if (d.signedIn || !d.capture) continue; try { const c = JSON.parse(d.capture); if (c.fp && c.blocks) prev[p] = c; } catch {} }
  fs.writeFileSync(prevFile, JSON.stringify(prev));
}
// Visual edits the user sent from Calque and that are not done yet: the scan measures their elements (edit-check.mjs).
const editsFile = path.join(out, 'edits.json');
if (process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN) {
  const get = (tok, env) => fetch(process.env.PAGEWISE_API_URL.replace(/\/$/, '') + '/api/edits', { headers: { authorization: 'Bearer ' + tok } }).then((r) => (r.ok ? r.json() : null)).then((d) => (d?.edits || []).map((e) => ({ ...e, env }))).catch(() => []);
  // edits made on production's snapshots, and (on the staging branch) those made on staging's
  const all = [...await get(process.env.PAGEWISE_TOKEN, 'production'), ...(stagingToken ? await get(stagingToken, 'staging') : [])];
  if (all.length) { fs.writeFileSync(editsFile, JSON.stringify(all)); console.log(`Calque: checking ${all.length} set(s) of visual edits.`); }
}
const env = { ...process.env, PAGEWISE_EDITS: fs.existsSync(editsFile) ? editsFile : '', PAGEWISE_KIND: kind, PAGEWISE_PRODUCTION_URL: moved ? moved.to : prodSite, PAGEWISE_PREV: fs.existsSync(prevFile) ? prevFile : '', ...(only ? { PAGEWISE_ONLY: [...only].join(',') } : {}) };
// Where the run's time goes, in ms: before the scan (Calque API calls, git), the scanner's own phases, analysis, upload.
const runPhases = { prepare: Date.now() - RUN_START }; let runAt = Date.now();
execFileSync(process.execPath, [path.join(here, 'scan.mjs'), repo, site, out], { stdio: 'inherit', env });
runPhases.scan = Date.now() - runAt; runAt = Date.now();
execFileSync(process.execPath, [path.join(here, 'analyze.mjs'), repo, out], { stdio: 'inherit', env });
runPhases.analyze = Date.now() - runAt; runAt = Date.now();

const data = JSON.parse(fs.readFileSync(path.join(out, 'data.json'), 'utf8'));
try { const sp = JSON.parse(fs.readFileSync(path.join(out, 'raw.json'), 'utf8')).phases; data.stats.timing = { ...runPhases, ...(sp ? { phases: sp } : {}) }; } catch { data.stats.timing = { ...runPhases }; }
if (moved) data.moved = moved;
const meta = { repository: process.env.GITHUB_REPOSITORY, sha: SHA, environment: process.env.PAGEWISE_ENVIRONMENT || null, site, partial: !!only, routes: only ? [...only] : null };
fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify(meta, null, 1));
const summary = `### Calque\n\n${data.stats.scanned} pages scanned on ${site}${only ? ` (incremental: ${[...only].join(', ')})` : ''}\n\n${data.issues.length} issues: ${Object.entries(data.issues.reduce((m, i) => ((m[i.kind] = (m[i.kind] || 0) + 1), m), {})).map(([k, v]) => `${v} ${k}`).join(' · ')}\n`;
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
console.log(summary);

await reportEdits();
// What the scan measured for the visual edits: recorded in Calque (done, partly done, or not yet).
async function reportEdits() {
  if (!fs.existsSync(editsFile)) return;
  const { verdictOf } = await import('./edit-check.mjs');
  const pages = (() => { try { return JSON.parse(fs.readFileSync(path.join(out, 'raw.json'), 'utf8')).pages || []; } catch { return []; } })();
  const branch = process.env.CALQUE_BRANCH || process.env.GITHUB_HEAD_REF || null;
  const envOf = new Map((() => { try { return JSON.parse(fs.readFileSync(editsFile, 'utf8')); } catch { return []; } })().map((e) => [e.id, e.env]));
  // page addresses and redirects (3 Dec 2026): checked over HTTP, merged into the page's own check of the same request
  const { checkRedirects } = await import('./edit-check.mjs');
  const allEdits = (() => { try { return JSON.parse(fs.readFileSync(editsFile, 'utf8')); } catch { return []; } })();
  const http = await checkRedirects(site, allEdits.filter((e) => (e.items || []).some((i) => i.changes?.redirect || i.changes?.path || i.scope === 'site' || i.scope === 'newpage' || (i.scope === 'media' && i.changes?.src))), process.env.VERCEL_BYPASS_SECRET ? { 'x-vercel-protection-bypass': process.env.VERCEL_BYPASS_SECRET } : {}).catch(() => []);
  const byId = new Map(pages.flatMap((p) => p.editCheck || []).map((c) => [c.id, c]));
  for (const h of http) {
    const c = byId.get(h.id);
    if (!c) { byId.set(h.id, h); continue; }
    c.items = c.items.map((x, k) => ({ ...x, found: Math.max(x.found || 0, h.items[k]?.found || 0), props: { ...x.props, ...(h.items[k]?.props || {}) } }));
  }
  const checks = [...byId.values()].map((c) => ({ id: c.id, items: c.items, verdict: verdictOf(c.items), branch, sha: SHA || null, site, environment: process.env.PAGEWISE_ENVIRONMENT || null, env: envOf.get(c.id) })).filter((c) => c.verdict !== 'none');
  if (!checks.length) return;
  const line = checks.map((c) => `${c.verdict === 'done' ? 'done' : c.verdict === 'partial' ? 'partly done' : 'not done yet'}`).join(', ');
  console.log(`Calque: visual edits: ${line}`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\nVisual edits from Calque: ${line}\n`);
  // each check goes back with the token of the project the edit belongs to
  for (const [tok, list] of [[process.env.PAGEWISE_TOKEN, checks.filter((c) => c.env !== 'staging')], [stagingToken, checks.filter((c) => c.env === 'staging')]]) {
    if (tok && list.length) await fetch(process.env.PAGEWISE_API_URL.replace(/\/$/, '') + '/api/edits', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: JSON.stringify({ checks: list.map(({ env, ...c }) => c) }) }).catch(() => {});
  }
}

// A preview is never stored as the project's state: it is compared with production and reported on the pull request.
if (kind === 'review') {
  // How the test account went, for the viewer ("36 product pages scanned", or why not).
  try {
    const si = JSON.parse(fs.readFileSync(path.join(out, 'raw.json'), 'utf8')).site?.signedIn;
    if (si?.tried && process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN) await fetch(process.env.PAGEWISE_API_URL.replace(/\/$/, '') + '/api/signin-status', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.PAGEWISE_TOKEN }, body: JSON.stringify({ ok: !si.error, pages: si.pages || 0, error: si.error || null, branch: process.env.CALQUE_BRANCH || null, views: si.views || 0, viewsMissing: si.viewsMissing || 0, hashNav: si.hashNav || [] }) });
  } catch {}
  const { review } = await import('./review.mjs');
  const verdict = await review({ data, site, prodSite, only, repo, out, event });
  // The pull request gate fails the run only after everything is saved (staging, signed-in pages).
  const done = () => { if (verdict?.fail) { console.error(`Calque: check failed, the branch adds ${verdict.blocking.length} new ${verdict.gate === 'any' ? '' : 'high-severity '}issue(s). See the review on the pull request.`); process.exit(1); } process.exit(0); };
  // The staging branch: everything this review scanned is stored in the staging environment (its own project).
  if (stagingToken) {
    const ok = await upload(data, { ...meta, environment: 'Staging', partial: !!only, routes: only ? [...only] : null }, only, stagingToken);
    console.log(ok ? 'Calque: staging environment updated.' : 'Calque: could not update the staging environment.');
    done();
  }
  // Signed-in pages exist only on previews: they are kept in Calque as their own pages, apart from production's.
  const signed = Object.entries(data.pages).filter(([, p]) => p.signedIn);
  if (signed.length && process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN) {
    const paths = new Set(signed.map(([k]) => k));
    const sub = { ...data, pages: Object.fromEntries(signed), issues: data.issues.filter((i) => i.pages.some((p) => paths.has(p))).map((i) => ({ ...i, pages: i.pages.filter((p) => paths.has(p)) })) };
    await upload(sub, { ...meta, partial: true, routes: [...new Set(signed.map(([, p]) => p.route))], environment: 'Preview (signed in)' }, paths);
  }
  done();
}

const API_SET = process.env.PAGEWISE_API_URL && process.env.PAGEWISE_TOKEN;
if (API_SET && !(await upload(data, meta, only))) process.exit(1);

// Calque's database, reached directly when getcalque.com turns the runner away: public address and publishable key
// (the same the browser uses); every function called checks the project's CI token.
// (Read inside the function: upload() runs from top-level code above these lines, before a const here would exist.)
async function direct(fn, body) {
  const SUPABASE_URL = process.env.CALQUE_SUPABASE_URL || 'https://gnjcjqvqpzkczzkxllip.supabase.co';
  const SUPABASE_KEY = process.env.CALQUE_SUPABASE_KEY || 'sb_publishable_bhyKAqfPKU6_HPpPXFSF6Q_Ux6ryqGP';
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${SUPABASE_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
// The same report as /api/scans stores (web/app/api/scans/route.ts), issue fingerprints included (web/lib/fingerprint.ts).
function fingerprint(i) {
  const title = i.title.replace(/\d+(\.\d+)?/g, '#').replace(/# (\w+?)s\b/g, '# $1').replace(/\s*\(site \+ app\)/, '');
  const scope = i.color || i.selector || (i.pages.length === 1 ? i.pages[0] : '');
  return [i.kind, i.rule || '', scope, i.color ? '' : title].join('|');
}
async function saveDirect(data, meta, token) {
  try {
    const pages = Object.values(data.pages).map(({ issues, ...p }) => p);
    const issues = data.issues.map((i) => ({ ...i, fingerprint: fingerprint(i) }));
    const report = { site: data.site, repo: data.repo, scannedAt: data.scannedAt, stats: data.stats, tree: data.tree, languages: data.languages || [], privateRoutes: data.privateRoutes, designSystem: data.designSystem, designRules: data.designRules || null, agentReadiness: data.agentReadiness || null, fonts: data.fonts, navCount: data.navCount, moved: data.moved || null };
    await direct('ingest_scan', { p_token: token, p_meta: meta || {}, p_report: report, p_pages: pages, p_issues: issues, p_scanned: Object.keys(data.pages) });
    return true;
  } catch (e) { console.warn('Calque: direct save failed', String(e.message || e)); return false; }
}

// Sends a scan to Calque: report, snapshots, block hashes, and the pages that changed since the previous scan.
async function upload(data, meta, only, token = process.env.PAGEWISE_TOKEN) {
  const api = process.env.PAGEWISE_API_URL.replace(/\/$/, '');
  const auth = { authorization: 'Bearer ' + token };
  // What production looked like before this deployment: used to record which pages changed.
  const before = await fetch(api + '/api/state', { headers: auth }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  let res = null, why = '';
  try { res = await fetch(api + '/api/scans', { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify({ meta, data }) }); }
  catch (e) { why = e.cause?.code || e.message || 'connection failed'; }
  if (!res || !res.ok) {
    const html = res && /html/i.test(res.headers.get('content-type') || '');
    if (res && !html) { const t = await res.text(); console.error('Calque: upload failed with status', res.status, t); if (res.status === 401 || res.status === 400) return false; why = `status ${res.status}: ${t.slice(0, 200)}`; }
    else if (res) why = `status ${res.status} (challenge page)`;
    // getcalque.com turned the upload away (traffic protection on GitHub runners): save the report straight into the
    // database through Supabase, without page snapshots, and record the failure so the Calque team is told.
    const ok = await saveDirect(data, meta, token);
    await direct('report_upload_failure', { p_token: token, p_stage: 'scans', p_detail: why, p_fallback: ok }).catch(() => {});
    console.log(ok ? 'Calque: getcalque.com refused the upload; the report was saved directly (no page snapshots this time).' : 'Calque: the upload failed and the report could not be saved.');
    return ok;
  }
  const { scanId, uploads, css } = await res.json();
  const upAt = Date.now();
  console.log('Calque: report stored (scan ' + scanId + '). Uploading snapshots…');
  // Snapshots and stylesheets go straight to storage with one-time tokens; Calque only records where they landed.
  const { put } = await import('@vercel/blob');
  const pool = async (items, fn) => { let i = 0; await Promise.all(Array.from({ length: 16 }, async () => { while (i < items.length) await fn(items[i++]); })); };
  const cssUrl = {};
  await pool(Object.entries(css || {}), async ([hash, u]) => {
    try { cssUrl[hash] = (await put(u.pathname, fs.readFileSync(path.join(out, 'css', hash + '.css')), { access: 'public', token: u.clientToken, contentType: 'text/css', addRandomSuffix: false, allowOverwrite: true })).url; }
    catch (e) { console.warn('Calque: stylesheet upload failed', hash, String(e.message || e)); }
  });
  const captures = {};
  // Pages reused from the previous scan keep its capture as is; the others record their fingerprint and render time.
  const rawPages = (() => { try { return JSON.parse(fs.readFileSync(path.join(out, 'raw.json'), 'utf8')).pages || []; } catch { return []; } })();
  const scanInfo = new Map(rawPages.map((r) => [r.path, r]));
  const renderedAt = new Date().toISOString();
  let reusedCount = 0;
  for (const [pagePath, r] of scanInfo) if (r.reused && data.pages[pagePath]) { captures[pagePath] = r.reused; reusedCount++; }
  await pool(Object.entries(uploads || {}), async ([pagePath, u]) => {
    if (captures[pagePath]) return; // reused
    const id = data.pages[pagePath].id, c = {};
    const info = scanInfo.get(pagePath);
    if (info?.fp) { c.fp = info.fp; c.at = renderedAt; }
    try {
      if (u.html) {
        const f = path.join(out, 'snapshots', id + '.html');
        if (fs.existsSync(f)) {
          const html = fs.readFileSync(f, 'utf8').replace(/__PW_CSS__\/([0-9a-f]+)\.css/g, (m, h) => cssUrl[h] || m);
          c.html = (await put(u.html.pathname, html, { access: 'public', token: u.html.clientToken, contentType: 'text/html', addRandomSuffix: true })).url;
        }
      }
      const bf = path.join(out, 'blocks', id + '.json');
      if (u.blocks && fs.existsSync(bf)) c.blocks = (await put(u.blocks.pathname, fs.readFileSync(bf, 'utf8'), { access: 'public', token: u.blocks.clientToken, contentType: 'application/json', addRandomSuffix: true })).url;
      const img = path.join(out, 'thumbs', id + '.jpg');
      if (u.image && fs.existsSync(img)) c.image = (await put(u.image.pathname, fs.readFileSync(img), { access: 'public', token: u.image.clientToken, contentType: 'image/jpeg', addRandomSuffix: true })).url;
    } catch (e) { console.warn('Calque: upload failed for', pagePath, String(e.message || e)); }
    if (c.html || c.image) captures[pagePath] = c;
  });
  if (reusedCount) console.log(`Calque: ${reusedCount} unchanged page(s) kept their previous results.`);
  // Pages that changed since the previous scan, with the parts that changed (before and after snapshots).
  const { diffBlocks, blocksOf } = await import('./changes.mjs');
  const changes = [];
  if (before?.pages) {
    const pool = async (items, fn) => { let i = 0; await Promise.all(Array.from({ length: 16 }, async () => { while (i < items.length) await fn(items[i++]); })); };
    await pool(Object.keys(data.pages), async (pagePath) => {
      const prev = before.pages[pagePath], cur = captures[pagePath];
      if (!cur) return;
      if (!prev) { if (Object.keys(before.pages).length) changes.push({ path: pagePath, kind: 'added', before: null, after: JSON.stringify(cur) }); return; }
      const old = await blocksOf(prev.capture);
      const bf = path.join(out, 'blocks', data.pages[pagePath].id + '.json');
      const now = fs.existsSync(bf) ? JSON.parse(fs.readFileSync(bf, 'utf8')) : null;
      const d = diffBlocks(old, now);
      if (d) changes.push({ path: pagePath, kind: 'changed', changes: d, before: prev.capture, after: JSON.stringify(cur) });
    });
    if (!only) for (const [pagePath, prev] of Object.entries(before.pages)) if (!data.pages[pagePath] && prev.capture && !prev.signedIn) changes.push({ path: pagePath, kind: 'removed', before: prev.capture, after: null });
  }
  const c = await fetch(api + '/api/scans/' + scanId + '/captures', { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify({ captures, changes }) });
  if (changes.length) console.log(`Calque: ${changes.length} page(s) changed since the previous scan: ${changes.slice(0, 8).map((x) => x.path).join(', ')}${changes.length > 8 ? '…' : ''}`);
  console.log('Calque: ' + Object.keys(captures).length + ' page snapshots saved' + (c.ok ? '.' : ' (recording them failed: ' + c.status + ').'));
  console.log(`Calque: timing: prepare ${(data.stats.timing?.prepare / 1000 || 0).toFixed(1)}s · scan ${(data.stats.timing?.scan / 1000 || 0).toFixed(1)}s · analyze ${(data.stats.timing?.analyze / 1000 || 0).toFixed(1)}s · snapshots ${((Date.now() - upAt) / 1000).toFixed(1)}s · total ${((Date.now() - RUN_START) / 1000).toFixed(1)}s`);
  return true;
}
