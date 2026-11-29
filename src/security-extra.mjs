// More security checks, deterministic and read-only like the rest:
// - dependencies with published vulnerabilities (the repository's lockfile against OSV.dev, a free public database)
// - data readable by anyone in Supabase or Firebase, with the public key the site already ships (row counts and key
//   names only: no row is ever read)
// - the TLS certificate's expiry, and the domain's email authentication (SPF, DMARC)
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import dns from 'node:dns/promises';

// ---------- lockfiles ----------
// [{ name, version, direct }] from package-lock.json (v2/v3), pnpm-lock.yaml, yarn.lock or bun.lock, in the site's
// folder first, then at the repository root (monorepos keep one lockfile at the root).
export function readLockfile(repo, appRoot = '') {
  const dirs = [...new Set([appRoot, ''])].map((d) => path.join(repo, d));
  for (const dir of dirs) {
    const pkg = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return null; } })();
    const directNames = new Set(Object.keys({ ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) }));
    const read = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
    let deps = null, file = '';
    const npm = read('package-lock.json');
    if (npm) { file = 'package-lock.json'; deps = parseNpm(npm); }
    const pnpm = !deps && read('pnpm-lock.yaml');
    if (pnpm) { file = 'pnpm-lock.yaml'; deps = parsePnpm(pnpm); }
    const yarn = !deps && read('yarn.lock');
    if (yarn) { file = 'yarn.lock'; deps = parseYarn(yarn); }
    const bun = !deps && read('bun.lock');
    if (bun) { file = 'bun.lock'; deps = parseBun(bun); }
    if (deps?.length) {
      const seen = new Set();
      const list = deps.filter((d) => d.name && /^\d/.test(d.version) && !seen.has(d.name + '@' + d.version) && seen.add(d.name + '@' + d.version))
        .map((d) => ({ ...d, direct: directNames.has(d.name) }));
      return { file: path.relative(repo, path.join(dir, file)), deps: list };
    }
  }
  return { file: '', deps: [] };
}
export function parseNpm(text) {
  try {
    const j = JSON.parse(text);
    if (j.packages) return Object.entries(j.packages).filter(([k]) => k.includes('node_modules/')).map(([k, v]) => ({ name: v.name || k.slice(k.lastIndexOf('node_modules/') + 13), version: v.version || '' }));
    const out = []; const walk = (o) => { for (const [name, v] of Object.entries(o || {})) { out.push({ name, version: v.version || '' }); walk(v.dependencies); } };
    walk(j.dependencies); return out;
  } catch { return []; }
}
export function parsePnpm(text) {
  // keys like "  /next@15.1.0:", "  next@15.1.0:", "  '@scope/x@1.2.3(react@19.0.0)':" under packages: or snapshots:
  const out = [];
  for (const m of text.matchAll(/^ {2}['"]?\/?((?:@[^/@\s'"]+\/)?[^@\s'"/]+)@(\d[^\s('":]*)/gm)) out.push({ name: m[1], version: m[2] });
  return out;
}
export function parseYarn(text) {
  const out = [];
  for (const block of text.split(/\n(?=\S)/)) {
    const head = block.split('\n')[0];
    const name = head.replace(/^"/, '').match(/^((?:@[^/@]+\/)?[^@,"]+)@/)?.[1];
    const version = block.match(/\n\s+version:? "?([^"\n]+)"?/)?.[1];
    if (name && version) out.push({ name, version });
  }
  return out;
}
export function parseBun(text) {
  try {
    const j = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'));
    return Object.values(j.packages || {}).map((v) => { const id = Array.isArray(v) ? v[0] : ''; const i = id.lastIndexOf('@'); return i > 0 ? { name: id.slice(0, i), version: id.slice(i + 1) } : null; }).filter(Boolean);
  } catch { return []; }
}

// ---------- OSV.dev ----------
const SEV = { CRITICAL: 'critical', HIGH: 'high', MODERATE: 'medium', MEDIUM: 'medium', LOW: 'low' };
export const sevRank = (s) => ({ critical: 4, high: 3, medium: 2, low: 1 })[s] || 0;
// The first fixed version above the installed one, per range (npm ecosystem).
export function fixedFor(vuln, name, version) {
  const cmp = (a, b) => { const x = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0), y = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
  const fixes = (vuln.affected || []).filter((a) => a.package?.name === name).flatMap((a) => (a.ranges || []).flatMap((r) => (r.events || []).map((e) => e.fixed).filter(Boolean)));
  return fixes.filter((f) => cmp(f, version) > 0).sort(cmp)[0] || '';
}
export async function osvCheck(deps, fetchImpl = fetch) {
  if (!deps.length) return [];
  const hits = [];
  for (let i = 0; i < deps.length; i += 900) {
    const chunk = deps.slice(i, i + 900);
    const r = await fetchImpl('https://api.osv.dev/v1/querybatch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries: chunk.map((d) => ({ package: { name: d.name, ecosystem: 'npm' }, version: d.version })) }), signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`OSV answered ${r.status}`);
    const j = await r.json();
    (j.results || []).forEach((res, k) => { for (const v of res.vulns || []) hits.push({ dep: chunk[k], id: v.id }); });
  }
  // details for each vulnerability (severity, summary, fixed version), 60 at most
  const ids = [...new Set(hits.map((h) => h.id))].slice(0, 60), details = new Map();
  let n = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (n < ids.length) { const id = ids[n++]; try { const r = await fetchImpl(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(15000) }); if (r.ok) details.set(id, await r.json()); } catch {} } }));
  const byPkg = new Map();
  for (const h of hits) {
    const v = details.get(h.id); if (!v || v.withdrawn) continue;
    const sev = SEV[String(v.database_specific?.severity || '').toUpperCase()] || 'medium';
    const key = h.dep.name + '@' + h.dep.version;
    const cur = byPkg.get(key) || { name: h.dep.name, version: h.dep.version, direct: h.dep.direct, severity: 'low', vulns: [], fixed: '' };
    const alias = (v.aliases || []).find((a) => a.startsWith('CVE-')) || v.id;
    if (!cur.vulns.some((x) => x.id === alias)) cur.vulns.push({ id: alias, summary: String(v.summary || '').slice(0, 160), severity: sev });
    if (sevRank(sev) > sevRank(cur.severity)) cur.severity = sev;
    const f = fixedFor(v, h.dep.name, h.dep.version);
    if (f && (!cur.fixed || f.localeCompare(cur.fixed, undefined, { numeric: true }) > 0)) cur.fixed = f;
    byPkg.set(key, cur);
  }
  return [...byPkg.values()].sort((a, b) => sevRank(b.severity) - sevRank(a.severity) || (b.direct - a.direct));
}

// ---------- open data (Supabase, Firebase) ----------
// The project URL and the public key, from the site's own scripts. Only publishable / anon keys: a secret key in the
// bundle is already its own finding.
export function findBackends(texts) {
  const sb = new Map(), fb = new Set();
  for (const t of texts) {
    const urls = [...t.matchAll(/https:\/\/([a-z0-9]{20})\.supabase\.co/g)].map((m) => m[1]);
    const keys = [...t.matchAll(/\bsb_publishable_[A-Za-z0-9_-]{20,}/g)].map((m) => m[0]);
    for (const m of t.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g)) {
      try { const pl = JSON.parse(Buffer.from(m[1], 'base64url').toString()); if (pl.role === 'anon' && pl.ref) { keys.push(m[0]); urls.push(pl.ref); } } catch {}
    }
    for (const u of urls) if (keys.length && !sb.has(u)) sb.set(u, keys[0]);
    for (const m of t.matchAll(/databaseURL["']?\s*:\s*["'](https:\/\/[a-z0-9-]+(?:-default-rtdb)?\.(?:firebaseio\.com|[a-z0-9-]+\.firebasedatabase\.app))["']/g)) fb.add(m[1]);
  }
  return { supabase: [...sb].map(([ref, key]) => ({ ref, key })), firebase: [...fb], tables: tableNames(texts) };
}
// Table names the code itself queries (supabase-js .from('x')): newer Supabase projects hide the table list from the
// public key, so the names come from the site's bundles and source, never from guessing.
export function tableNames(texts) {
  const out = new Set();
  for (const t of texts) for (const m of t.matchAll(/\.from\(\s*["'`]([a-z_][a-z0-9_]{1,62})["'`]\s*\)/g)) out.add(m[1]);
  return [...out].slice(0, 60);
}
// Tables a visitor can read with the public key: the API's own table list, then a HEAD request per table asking only
// for the row count (Content-Range), so no row ever leaves the database.
const SENSITIVE = /user|profile|account|customer|client|member|order|payment|invoice|subscription|message|email|contact|lead|address|phone|token|session|secret|key|auth|admin|billing|transaction/i;
export async function supabaseOpen({ ref, key }, fetchImpl = fetch, known = []) {
  const base = `https://${ref}.supabase.co/rest/v1/`;
  const headers = { apikey: key, ...(key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {}) };
  let spec;
  try { const r = await fetchImpl(base, { headers: { ...headers, accept: 'application/openapi+json' }, signal: AbortSignal.timeout(15000) }); if (r.ok) spec = await r.json(); } catch {}
  const listed = Object.keys(spec?.paths || {}).map((p) => p.replace(/^\//, '')).filter((p) => p && !p.startsWith('rpc/'));
  const tables = [...new Set([...listed, ...known])].slice(0, 60);
  if (!tables.length) return { ref, listed: !!spec, open: [] };
  const open = [];
  let n = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (n < tables.length) { const t = tables[n++]; try {
    const r = await fetchImpl(`${base}${encodeURIComponent(t)}?select=*&limit=1`, { method: 'HEAD', headers: { ...headers, prefer: 'count=exact' }, signal: AbortSignal.timeout(10000) });
    const count = Number((r.headers.get('content-range') || '').split('/')[1]);
    if (r.ok && count > 0) open.push({ table: t, rows: count, sensitive: SENSITIVE.test(t) });
  } catch {} } }));
  return { ref, listed: !!spec, tables: tables.length, open: open.sort((a, b) => b.sensitive - a.sensitive || b.rows - a.rows) };
}
// Firebase Realtime Database: shallow=true returns only the top-level key names, never their values.
export async function firebaseOpen(url, fetchImpl = fetch) {
  try {
    const r = await fetchImpl(url.replace(/\/$/, '') + '/.json?shallow=true', { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return { url, open: false };
    const j = await r.json();
    return { url, open: j !== null && typeof j === 'object', keys: j && typeof j === 'object' ? Object.keys(j).slice(0, 8) : [] };
  } catch { return { url, open: false }; }
}

// ---------- TLS and email ----------
export function certExpiry(host) {
  return new Promise((resolve) => {
    const s = tls.connect({ host, port: 443, servername: host, timeout: 10000 }, () => {
      const c = s.getPeerCertificate(); s.end();
      resolve(c?.valid_to ? { validTo: new Date(c.valid_to).toISOString(), issuer: c.issuer?.O || c.issuer?.CN || '' } : null);
    });
    s.on('error', () => resolve(null)); s.on('timeout', () => { s.destroy(); resolve(null); });
  });
}
// The domain that receives mail: the host without www, else its parent (acme-demo.getcalque.com → getcalque.com).
export async function emailAuth(host, resolver = dns) {
  const bare = host.replace(/^www\./, '');
  const labels = bare.split('.');
  const candidates = [bare]; if (labels.length > 2) candidates.push(labels.slice(-2).join('.'));
  for (const d of candidates) {
    const mx = await resolver.resolveMx(d).catch(() => []);
    if (!mx.length) continue;
    const txt = (await resolver.resolveTxt(d).catch(() => [])).map((r) => r.join(''));
    const dmarcTxt = (await resolver.resolveTxt('_dmarc.' + d).catch(() => [])).map((r) => r.join(''));
    const spf = txt.find((t) => /^v=spf1\b/i.test(t)) || '';
    const dmarc = dmarcTxt.find((t) => /^v=DMARC1\b/i.test(t)) || '';
    return { domain: d, spf, dmarc, dmarcPolicy: (dmarc.match(/\bp=(\w+)/i)?.[1] || '').toLowerCase() };
  }
  return null;
}
