// Multilingual checks (4 Dec 2026, kind Indexing). A site is multilingual when its pages declare hreflang alternates,
// or when a language folder (/fr/, /et-ee/) mirrors pages of the primary language. Fed by the rendered pages and by the
// heads of sitemap URLs read during the indexing check (probe), so a site of 500 translated pages is covered without
// rendering them. Each rule is one issue for the whole site, with the pages it found and where to fix it (the head
// component that prints the alternates, the sitemap). Tested in action/test/i18n.test.mjs.

const LANG = /^[a-z]{2}(-[a-z]{2,4})?$/i;
// a valid hreflang value: ISO 639-1 language, optional ISO 3166-1 region or script (en, en-GB, zh-Hant), or x-default
const VALID = /^(x-default|[a-z]{2,3}(-([a-z]{4}|[a-z]{2}|\d{3}))?(-([a-z]{2}|\d{3}))?)$/i;

const norm = (p) => (p.replace(/\/+$/, '') || '/');
const pathOf = (href, base) => { try { const u = new URL(href, base); return { host: u.host, path: norm(decodeURIComponent(u.pathname)) }; } catch { return null; } };

/** The language folders: a first segment shaped like a language code, on 2 pages at least, mirroring a primary page. */
export function langFolders(paths) {
  const set = new Set(paths.map(norm)), by = new Map();
  for (const p of set) {
    const seg = p.split('/')[1] || '';
    if (!LANG.test(seg)) continue;
    const rest = norm(p.slice(seg.length + 1) || '/');
    const e = by.get(seg) || { n: 0, mirrors: 0 }; e.n++; if (set.has(rest)) e.mirrors++; by.set(seg, e);
  }
  return [...by].filter(([, e]) => e.n >= 2 && e.mirrors >= 1).map(([seg]) => seg.toLowerCase());
}

/**
 * entries: [{ path, status, noindex, inSitemap, lang, hreflang }] where hreflang is an array of [code, href] when the
 * head was read (empty when it has none) and undefined when unknown. Returns issue objects (rule, severity, title,
 * detail, pages, expected) for analyze to add with its hints.
 */
export function langChecks(entries, { host, sitemapRead = true } = {}) {
  const out = [];
  const live = entries.filter((e) => e.status === 200 && !e.noindex);
  const byPath = new Map(entries.map((e) => [norm(e.path), e]));
  const folders = langFolders(live.map((e) => e.path));
  const declared = live.some((e) => e.hreflang?.length);
  if (!folders.length && !declared) return out;
  const folderOf = (p) => { const seg = (p.split('/')[1] || '').toLowerCase(); return folders.includes(seg) ? seg : null; };
  const baseOf = (p) => { const f = folderOf(p); return f ? norm(p.slice(f.length + 1) || '/') : p; };
  const versions = new Map();
  for (const e of live) { const b = baseOf(norm(e.path)); versions.set(b, [...(versions.get(b) || []), norm(e.path)]); }
  const ex = (ps) => ps.slice(0, 5).join(' · ') + (ps.length > 5 ? ` and ${ps.length - 5} more` : '');
  const lns = (e) => (e.hreflang || []).map(([c, h]) => [String(c || '').trim(), pathOf(h, `https://${host}`)]);

  // 1. Translated pages that do not point to their other versions
  const missing = live.filter((e) => Array.isArray(e.hreflang) && !e.hreflang.length && (versions.get(baseOf(norm(e.path))) || []).length > 1).map((e) => norm(e.path));
  if (missing.length) out.push({ rule: 'hreflang-missing', severity: 'medium', title: `Translated pages without hreflang (${missing.length})`, detail: `${ex(missing)}. These pages exist in several languages but do not list their other versions, so search engines may show the wrong language or treat the versions as duplicates.`, pages: missing, expected: 'In the head of every version: <link rel="alternate" hreflang="<language>" href="<full URL>"> for each language, itself included, plus hreflang="x-default" for the primary one' });

  // 2. Invalid codes
  const bad = new Map();
  for (const e of live) for (const [c] of lns(e)) if (c && !VALID.test(c)) bad.set(c, [...(bad.get(c) || []), norm(e.path)]);
  if (bad.size) { const ps = [...new Set([...bad.values()].flat())]; out.push({ rule: 'hreflang-code', severity: 'medium', title: `Invalid hreflang value: ${[...bad.keys()].slice(0, 4).join(', ')}`, detail: `On ${ex(ps)}. Search engines ignore an alternate whose language code they cannot read.`, pages: ps, expected: 'A language code (fr), optionally with a region (fr-CA, en-GB), or x-default' }); }

  // 3. No x-default
  const withAlt = live.filter((e) => lns(e).length);
  const noDefault = withAlt.filter((e) => !lns(e).some(([c]) => c.toLowerCase() === 'x-default')).map((e) => norm(e.path));
  if (noDefault.length) out.push({ rule: 'hreflang-x-default', severity: 'low', title: `hreflang without x-default (${noDefault.length})`, detail: `${ex(noDefault)}. x-default names the version for visitors whose language has none.`, pages: noDefault, expected: '<link rel="alternate" hreflang="x-default" href="<the primary language URL>"> next to the other alternates' });

  // 4. Alternates pointing to pages that are not served (404, redirect, noindex), or 5. not pointing back
  const broken = [], noReturn = [];
  for (const e of withAlt) {
    const me = norm(e.path);
    for (const [c, t] of lns(e)) {
      if (!t || t.host !== host || t.path === me || c.toLowerCase() === 'x-default') continue;
      const o = byPath.get(t.path);
      if (!o) continue; // not read by this scan: nothing to say
      if (o.status !== 200 || o.noindex) { broken.push([me, t.path, o.status !== 200 ? (o.status ? `answers ${o.status}` : 'does not answer') : 'is noindex']); continue; }
      if (Array.isArray(o.hreflang) && !lns(o).some(([, b]) => b && b.host === host && b.path === me)) noReturn.push([me, t.path]);
    }
  }
  if (broken.length) out.push({ rule: 'hreflang-target', severity: 'high', title: `hreflang points to pages that are not served (${broken.length})`, detail: broken.slice(0, 5).map(([a, b, w]) => `${a} → ${b} ${w}`).join(' · ') + '. Search engines drop the whole set of alternates when one of them is broken.', pages: [...new Set(broken.map(([a]) => a))], expected: 'Every alternate is the final URL of a page that answers 200 and is indexable' });
  if (noReturn.length) out.push({ rule: 'hreflang-return', severity: 'medium', title: `hreflang not returned (${noReturn.length})`, detail: noReturn.slice(0, 5).map(([a, b]) => `${a} lists ${b}, which does not list it back`).join(' · ') + '. Search engines only trust alternates that point to each other.', pages: [...new Set(noReturn.map(([a]) => a))], expected: 'Each version lists every other version, and they list it back (the same set of links on every version)' });

  // 6. <html lang> that does not match the language folder
  const wrong = [];
  for (const e of live) {
    const f = folderOf(norm(e.path)); if (!f || e.lang === undefined) continue;
    const l = String(e.lang || '').toLowerCase();
    if (!l || l.split('-')[0] !== f.split('-')[0]) wrong.push([norm(e.path), l || 'none', f]);
  }
  if (wrong.length) out.push({ rule: 'lang-folder', severity: 'medium', title: `Translated pages declare the wrong language (${wrong.length})`, detail: wrong.slice(0, 5).map(([p, l, f]) => `${p}: lang="${l}" under /${f}/`).join(' · ') + '. Screen readers and search engines read the page in the language <html lang> declares.', pages: wrong.map(([p]) => p), expected: `<html lang> set per language (lang="${wrong[0][2]}" under /${wrong[0][2]}/)` });

  // 7. A language left out of the sitemap
  if (sitemapRead) for (const f of folders) {
    const mine = live.filter((e) => folderOf(norm(e.path)) === f);
    if (mine.length >= 2 && !mine.some((e) => e.inSitemap) && live.some((e) => !folderOf(norm(e.path)) && e.inSitemap)) out.push({ rule: 'sitemap-language', severity: 'medium', title: `The sitemap lists no /${f}/ pages`, detail: `${mine.length} pages under /${f}/ answer 200 but the sitemap only lists the primary language, so search engines find the translations late, if at all.`, pages: mine.map((e) => norm(e.path)).slice(0, 50), expected: `Every language's pages in the sitemap (or a sitemap per language listed in an index)` });
  }
  return out;
}
