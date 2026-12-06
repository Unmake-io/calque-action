// The custom code an old site runs (5 Dec 2026, Guideflow: its Webflow pages played their Bunny videos with hls.js at the
// highest quality through a script in the page's custom code; the rebuilt site did not, and every video looked blurry).
// Services from the catalog (scripts.mjs) are compared apart; this is the rest: inline scripts written for the site,
// and the libraries it loads from a CDN. Each script is kept as a short excerpt and a few tokens that survive a bundler
// (property names, string literals), looked for in the new site's HTML and JavaScript.
import { scriptsOf } from './scripts.mjs';

const hash = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); };
const COMMON = new Set(('function document window return querySelector querySelectorAll addEventListener removeEventListener forEach length ' +
  'getAttribute setAttribute removeAttribute classList style event target value push call apply bind then catch prototype ' +
  'createElement appendChild insertBefore parentNode innerHTML textContent innerText dataset src href type load ready click ' +
  'DOMContentLoaded console log error warn setTimeout setInterval clearTimeout Math floor random round JSON parse stringify ' +
  'toString indexOf includes split join slice replace match test keys values entries filter map reduce some every add remove ' +
  'toggle contains getElementById getElementsByClassName body head location pathname search hash split trim toLowerCase ' +
  'width height offsetWidth offsetHeight scrollY innerWidth current preventDefault stopPropagation async defer play pause').split(' '));
// the platform's own snippets: Webflow's runtime and touch detection, Weglot, Finsweet's attribute settings
const PLATFORM = /Webflow\.(push|require)|w-mod-|wf-loading|Weglot\.initialize|window\.fsAttributes\s*=|_wf_refresh/;
// the setup snippets of services (compared apart by scripts.mjs, whose catalog reads their script tags)
const SERVICE = /dataLayer|\bgtag\(|plausible|_linkedin_|lintrk|\bfbq\(|\btwq\(|\brdt\(|_hsq|\bhj\(|clarity|posthog|intercom|Intercom|\bCal\(|cal\.com|calendly|\bw\.gr\b|_paq|mixpanel|analytics\.load|crisp|tawk|zE\(|Cookiebot|axeptio|OneTrust|didomi|leadsy|vtag/;

export function customOf(html, site) {
  const out = [], libs = new Set();
  if (!html) return { code: out, libs: [] };
  const own = (() => { try { return new URL(site).host.replace(/^www\./, ''); } catch { return ''; } })();
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1], body = m[2].trim();
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (src) {
      // a library from a public CDN, not a known service: its package and version
      const lib = /(?:cdn\.jsdelivr\.net\/npm|unpkg\.com|cdnjs\.cloudflare\.com\/ajax\/libs)\/((?:@[\w.-]+\/)?[\w.-]+)(?:@([\w.-]+))?/i.exec(src);
      if (lib && !scriptsOf(`<script src="${src}"></script>`).length) libs.add(lib[2] ? `${lib[1]}@${lib[2]}` : lib[1]);
      continue;
    }
    if (/type\s*=\s*["']?(application\/(ld\+)?json|text\/template|text\/x-template|importmap)/i.test(attrs)) continue;
    if (body.length < 80 || PLATFORM.test(body) || SERVICE.test(body) || scriptsOf(`<script>${body}</script>`).length) continue;
    const norm = body.replace(/\s+/g, ' ');
    const toks = new Map();
    for (const t of norm.matchAll(/\.([A-Za-z_$][\w$]{3,})|["']([^"'\s]{4,40})["']/g)) {
      const v = t[1] || t[2];
      if (!v || COMMON.has(v) || /^(https?:|\/\/)/.test(v) || (own && v.includes(own))) continue;
      toks.set(v, (toks.get(v) || 0) + 1);
    }
    const list = [...toks.keys()].sort((a, b) => b.length - a.length).slice(0, 10);
    if (list.length < 2) continue;
    out.push({ h: hash(norm), toks: list, ex: norm.slice(0, 400) });
    if (out.length >= 25) break;
  }
  return { code: out, libs: [...libs].slice(0, 10) };
}

// Which of the old site's scripts the new one still runs: each one's tokens looked for in the new site's HTML and
// the JavaScript it loads (most of them, at least two), over a few of its pages.
export async function foundOnTarget(site, paths, wanted, get) {
  if (!wanted.length) return [];
  const base = site.replace(/\/$/, ''), seen = new Set();
  let hay = '';
  for (const p of paths.slice(0, 12)) {
    const r = await get(base + p).catch(() => null); if (!r || r.status !== 200) continue;
    const html = await r.text().catch(() => ''); hay += html;
    for (const m of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
      let u; try { u = new URL(m[1], base + p); } catch { continue; }
      if (u.host !== new URL(base).host || seen.has(u.pathname) || seen.size >= 80) continue;
      seen.add(u.pathname);
      const js = await get(u.href).catch(() => null);
      if (js?.status === 200) hay += await js.text().catch(() => '');
    }
  }
  return wanted.filter((w) => { const hit = w.toks.filter((t) => hay.includes(t)).length; return hit >= Math.max(2, Math.ceil(w.toks.length * 0.6)); }).map((w) => w.h);
}
