// Visual edits check: runs in the rendered page (page.evaluate) at the scan width (1280 px, the width edits are made
// at) and says, for each edited element and property, whether the page now shows the requested value. Deterministic:
// computed styles and text, compared after the browser normalises both values the same way.
// items: [{ selector, group, scope, tag, text, changes: { prop: { from, to, token } } }]
// returns: [{ found, props: { prop: 'done' | 'partial' | 'not' } }]
export function measureEdits(items) {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;left:-9999px;top:0';
  document.body.append(probe);
  // The computed form of a value, for a property (colours become rgb(), lengths px, weights numbers).
  const computed = (prop, v) => { probe.removeAttribute('style'); probe.style.cssText = 'position:absolute;visibility:hidden;left:-9999px;top:0'; probe.style.setProperty(prop, v); return getComputedStyle(probe).getPropertyValue(prop); };
  const four = (a, b) => ['top', 'right', 'bottom', 'left'].map((x) => `${a}-${x}-${b}`);
  const sides = { 'padding-block': ['padding-top', 'padding-bottom'], 'padding-inline': ['padding-left', 'padding-right'], 'border-width': four('border', 'width'), 'border-style': four('border', 'style'), 'border-color': four('border', 'color') };
  // Sizes in % or other relative units resolve against the element's parent: measured with a probe placed beside it.
  const computedIn = (el, prop, v) => { const par = el.parentElement || document.body, t = document.createElement('div'); t.style.cssText = 'position:static;visibility:hidden;pointer-events:none;height:0;overflow:hidden'; t.style.setProperty(prop, v); par.append(t); const r = getComputedStyle(t).getPropertyValue(prop); t.remove(); return r; };
  const tracks = (t) => (t && t !== 'none' ? t.trim().split(/\s+(?![^(]*\))/).length : 0);
  const q = (s) => { try { return [...document.querySelectorAll(s)]; } catch { return []; } };
  // Text compared without spaces (textContent glues <b>9 days</b><span>sooner</span>), and a search that looks next to
  // a place first (same parent, then up to three levels), so a "Start free" in the hero is not taken for the header's.
  const sq = (s) => norm(s).replace(/\s+/g, '').toLowerCase();
  const near = (place, tag, ok) => { for (let a = place, k = 0; a && k < 4; a = a.parentElement, k++) { const hit = [...a.querySelectorAll(tag || '*')].find(ok); if (hit) return hit; } return q(tag || '*').find(ok) || null; };
  let stateCss = null;
  const forceState = (els, state) => {
    if (!stateCss) {
      const out = [], RX = /:(hover|focus-visible|focus-within|focus)\b/;
      const re = (sel) => sel.replace(/:hover\b/g, '.cq-hover').replace(/:focus-within\b/g, '.cq-focus-within').replace(/:focus-visible\b/g, '.cq-focus').replace(/:focus\b/g, '.cq-focus');
      const walk = (rules, wrap) => { for (const r of rules) {
        if (r.cssRules && r.media) { walk(r.cssRules, (x) => wrap(`@media ${r.media.mediaText}{${x}}`)); continue; }
        if (r.selectorText && RX.test(r.selectorText)) { const s2 = r.selectorText.split(',').filter((x) => RX.test(x)).map(re).join(','); if (s2) out.push(wrap(`${s2}{${r.style.cssText}}`)); }
      } };
      for (const sh of document.styleSheets) { try { walk(sh.cssRules, (x) => x); } catch {} }
      stateCss = document.createElement('style'); stateCss.textContent = out.join('\n'); document.head.append(stateCss);
    }
    const marked = [];
    for (const el of els) {
      if (state === 'hover') for (let e = el; e && e !== document.documentElement; e = e.parentElement) { e.classList.add('cq-hover'); marked.push([e, 'cq-hover']); }
      else { el.classList.add('cq-focus'); marked.push([el, 'cq-focus']); for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) { e.classList.add('cq-focus-within'); marked.push([e, 'cq-focus-within']); } }
    }
    return () => { for (const [e, c] of marked) e.classList.remove(c); };
  };
  // Page settings (3 Dec 2026, `scope: 'meta'`): what the page's head says, not an element. The address (`path`) and
  // redirects are checked over HTTP after the scan (`checkRedirects`), not here.
  const metaOf = (sel) => document.querySelector(sel)?.getAttribute('content') || '';
  const out = items.map((it) => {
    if (it.scope === 'fields') return { found: 0, props: {} }; // a CMS structure change: closed by the agent (done_edits) or when the CMS sees the field
    if (it.scope === 'site' || it.scope === 'newpage') return { found: 0, props: {} }; // checked over HTTP after the scan (siteProps)
    if (it.scope === 'collection') {
      // a template's fixed parts must show, in order, around whatever the item's fields put there
      const fits = (val, tpl) => { const parts = String(tpl || '').split(/\{[\w.-]+\}/).map((x) => norm(x)).filter(Boolean); let at = 0; const v = norm(val); for (const x of parts) { const i = v.indexOf(x, at); if (i < 0) return false; at = i + x.length; } return !!v; };
      const props = {};
      for (const [p, c] of Object.entries(it.changes || {})) {
        if (p === 'title') props[p] = fits(document.title, c.to) ? 'done' : 'not';
        else if (p === 'description') props[p] = fits(metaOf('meta[name="description"]'), c.to.replace(/\{[\w.-]+\}$/, '')) ? 'done' : 'not';
        else if (p === 'image') { const now = metaOf('meta[property="og:image"]'); const file = (u) => String(u || '').split('?')[0].split('/').pop(); props[p] = now && (/^[{/]/.test(c.to) ? !c.from || file(now) !== file(c.from) : file(now) === file(c.to) || (c.from && file(now) !== file(c.from))) ? 'done' : 'not'; }
      }
      return { found: 1, props };
    }
    if (it.scope === 'media') {
      // the picture by its address (Next's image optimizer carries the original in ?url=), on this page
      const key = (u) => { try { const x = new URL(u, location.href); const inner = x.pathname.startsWith('/_next/image') ? x.searchParams.get('url') : null; const y = inner ? new URL(inner, location.href) : x; return y.origin === location.origin ? y.pathname : y.origin + y.pathname; } catch { return ''; } };
      const imgs = [...document.images];
      const props = {};
      if (it.changes?.altAll) {
        const mine = imgs.filter((i) => (it.assets || []).some((a) => key(a.src) === key(i.currentSrc || i.src)));
        if (!mine.length) return { found: 0, props };
        const ok = mine.filter((i) => i.hasAttribute('alt')).length;
        props.altAll = ok === mine.length ? 'done' : ok ? 'partial' : 'not';
        return { found: mine.length, props };
      }
      const mine = imgs.filter((i) => key(i.currentSrc || i.src) === key(it.asset));
      if (it.changes?.alt) { if (!mine.length) return { found: 0, props }; const ok = mine.filter((i) => norm(i.getAttribute('alt')) === norm(it.changes.alt.to)).length; props.alt = ok === mine.length ? 'done' : ok ? 'partial' : 'not'; }
      return { found: mine.length ? mine.length : 0, props };
    }
    // an issue fixed by Calque (4 Dec 2026): the next production scan says whether it is gone, nothing to measure here
    if (it.scope === 'fix') return { found: 1, props: {} };
    if (it.scope === 'meta' || it.scope === 'redirect') {
      const props = {};
      for (const [p, c] of Object.entries(it.changes || {})) {
        if (p === 'title') props[p] = norm(document.title) === norm(c.to) ? 'done' : 'not';
        else if (p === 'description') props[p] = norm(metaOf('meta[name="description"]')) === norm(c.to) ? 'done' : 'not';
        else if (p === 'image') { const now = metaOf('meta[property="og:image"]'); const file = (u) => String(u || '').split('?')[0].split('/').pop(); props[p] = now && (now === c.to || file(now) === file(c.to) || (c.from && file(now) !== file(c.from))) ? 'done' : 'not'; }
        else if (p === 'noindex') props[p] = /noindex/i.test(metaOf('meta[name="robots"]') + ' ' + metaOf('meta[name="googlebot"]')) === !!c.to ? 'done' : 'not';
      }
      return { found: 1, props };
    }
    const many = (it.scope === 'all' || it.scope === 'page') && it.group;
    let els = q(many ? it.group : it.selector);
    // The agent's change may move the element (a wrapper added, siblings reordered): find it again by tag and text.
    // A selector with :nth-child can point at a sibling once the order changed: in that case too, trust the text.
    const want = [norm(it.changes?.text?.to), norm(it.changes?.text?.from), norm(it.text)].filter(Boolean).map((t) => t.slice(0, 40));
    if (els.length && !many && want.length && !String(it.selector || '').startsWith('(new') && !want.some((t) => sq(els[0].textContent).includes(sq(t)))) {
      const hit = near(els[0].parentElement, it.tag, (e) => want.some((t) => sq(e.textContent).includes(sq(t))));
      els = hit ? [hit] : [];
    }
    if (!els.length && it.text) {
      els = q(it.tag).filter((e) => want.some((t) => norm(e.textContent).includes(t))).slice(0, many ? 999 : 1);
    }
    const props = {};
    // An edit made on a state (hover, focus): the page's own state rules switched on as classes while it is measured.
    const forced = it.state ? forceState(els, it.state) : null;
    for (const [p, c] of Object.entries(it.changes || {})) {
      if (p === 'note') continue; // a comment cannot be measured
      // Deleted: no longer in the page. A match whose text differs is a sibling that moved into its place, not the
      // element itself. Still there but hidden is only half of it (hidden is not deleted).
      if (p === 'remove') {
        const flat = (x) => String(x || '').replace(/\s+/g, '');
        const same = it.text ? els.filter((e) => flat(e.textContent).slice(0, 40) === flat(it.text).slice(0, 40)) : els;
        props[p] = !same.length ? 'done' : same.every((e) => !e.getClientRects().length || getComputedStyle(e).display === 'none') ? 'partial' : 'not';
        continue;
      }
      if (p === 'display') { props[p] = !els.length || els.every((e) => !e.getClientRects().length || getComputedStyle(e).display === 'none' || getComputedStyle(e).visibility === 'hidden') ? 'done' : 'not'; continue; }
      // An element the edit adds: found by its tag and text, after the element it follows.
      if (p === 'insert' && c.to?.kind === 'described') continue; // described in words: nothing to measure
      // Layout blocks: measured by their structure, since the agent writes the real content (titles, items) itself.
      if (p === 'insert' && /^(grid|columns|list)$/.test(c.to?.kind || '')) {
        const t = c.to || {}, anchor = q(t.afterSelector)[0] || (t.afterText ? q(t.afterTag || '*').find((e) => norm(e.textContent).includes(norm(t.afterText).slice(0, 40))) : null);
        if (!anchor) { props[p] = 'not'; continue; }
        const scope = t.where === 'inside' ? anchor : (anchor.closest('section, article, main') || anchor.parentElement?.parentElement || document.body);
        const placed = (e) => t.where === 'inside' ? anchor.contains(e) && e !== anchor : t.where === 'before' ? !!(e.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) : !!(anchor.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) && !anchor.contains(e);
        const vis = (e) => e.getClientRects().length > 0;
        const all = [...(scope.parentElement || scope).querySelectorAll('*')].slice(0, 3000).filter((e) => vis(e) && placed(e));
        const kids = (e) => [...e.children].filter(vis);
        let best = 0; // 0 nothing, 1 partly, 2 done
        for (const e of all) {
          const k = kids(e);
          if (t.kind === 'list') { if (/^(UL|OL)$/.test(e.tagName)) best = Math.max(best, k.length >= (t.count || 3) ? 2 : 1); continue; }
          if (k.length < 2) continue;
          const tops = k.map((x) => Math.round(x.getBoundingClientRect().top)), sameRow = tops.filter((v) => Math.abs(v - tops[0]) < 4).length;
          if (t.kind === 'columns') { if (k.length === 2 && sameRow === 2 && k.some((x) => x.querySelector('img, picture, svg, video') || /^(IMG|PICTURE|SVG|VIDEO)$/.test(x.tagName)) && k.some((x) => x.querySelector('h1, h2, h3, h4'))) best = 2; else if (k.length === 2 && sameRow === 2) best = Math.max(best, 1); continue; }
          const cards = k.filter((x) => x.querySelector('h2, h3, h4, h5, strong'));
          if (cards.length >= (t.count || 3) && sameRow >= Math.min(t.cols || 3, cards.length)) best = 2; else if (cards.length >= 2 && sameRow >= 2) best = Math.max(best, 1);
        }
        props[p] = best === 2 ? 'done' : best ? 'partial' : 'not';
        continue;
      }
      if (p === 'insert') {
        const t = c.to || {}, anchor = q(t.afterSelector)[0] || (t.afterText ? q(t.afterTag || '*').find((e) => norm(e.textContent).includes(norm(t.afterText).slice(0, 40))) : null);
        const want = t.kind === 'image' ? [...document.images] : q(it.tag).filter((e) => norm(e.textContent).includes(norm(t.text).slice(0, 40)));
        const at = (e) => t.where === 'inside' ? anchor.contains(e) : t.where === 'before' ? !!(e.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) : !!(anchor.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
        props[p] = !want.length ? 'not' : anchor && want.some((e) => at(e) && (t.kind !== 'image' || (t.where === 'inside' ? anchor : anchor.parentElement)?.contains(e))) ? 'done' : t.kind === 'image' ? 'not' : 'partial';
        continue;
      }
      if (!els.length) { props[p] = 'not'; continue; }
      const el0 = els[0], base = (u) => String(u || '').split('?')[0].split('/').pop();
      if (p === 'move') {
        const t = c.to || {}, byText = () => (t.text ? near(el0.parentElement, t.tag, (e) => e !== el0 && !e.contains(el0) && sq(e.textContent).startsWith(sq(t.text).slice(0, 30))) : null), sel0 = q(t.selector)[0], tgt = sel0 && sel0 !== el0 && (!t.text || sq(sel0.textContent).startsWith(sq(t.text).slice(0, 30))) ? sel0 : byText();
        props[p] = !tgt ? 'not' : t.where === 'inside' ? (tgt.contains(el0) ? 'done' : 'not') : t.where === 'before' ? (el0.compareDocumentPosition(tgt) & Node.DOCUMENT_POSITION_FOLLOWING ? 'done' : 'not') : (tgt.compareDocumentPosition(el0) & Node.DOCUMENT_POSITION_FOLLOWING ? 'done' : 'not');
        continue;
      }
      if (p === 'duplicate') {
        const n = Number(c.to) || 1, same = (e) => e && e.tagName === el0.tagName && norm(e.textContent).slice(0, 40) === norm(el0.textContent).slice(0, 40);
        let k = 0; for (let e = el0.nextElementSibling; same(e) && k < n; e = e.nextElementSibling) k++;
        props[p] = k >= n ? 'done' : k ? 'partial' : 'not'; continue;
      }
      if (p === 'src') { props[p] = base(el0.currentSrc || el0.getAttribute('src')) !== base(c.from) ? 'done' : 'not'; continue; }
      if (p === 'alt') { props[p] = norm(el0.getAttribute('alt')) === norm(c.to) ? 'done' : 'not'; continue; }
      if (p === 'href') { const h = (v) => { try { const u = new URL(String(v || ''), location.href); return (u.origin === location.origin ? '' : u.origin) + u.pathname.replace(/\/$/, '') + u.search + u.hash; } catch { return String(v || ''); } }; props[p] = h(el0.getAttribute('href')) === h(c.to) ? 'done' : 'not'; continue; }
      if (p === 'html') {
        const box = document.createElement('div'); box.innerHTML = c.to;
        const marks = [...box.querySelectorAll('strong, em, a')].map((m) => [m.tagName, norm(m.textContent)]);
        const got = marks.filter(([tag, txt]) => [...el0.querySelectorAll(tag === 'STRONG' ? 'strong, b' : tag === 'EM' ? 'em, i' : 'a')].some((m) => norm(m.textContent) === txt));
        const textOk = norm(el0.textContent) === norm(box.textContent);
        props[p] = textOk && got.length === marks.length ? 'done' : got.length || textOk ? 'partial' : 'not'; continue;
      }
      if (p.startsWith('recolor:')) {
        const from = computed('color', c.from), to = computed('color', c.to), keys = ['color', 'background-color', 'border-top-color'];
        const all = [el0, ...el0.querySelectorAll('*')].slice(0, 2000).filter((e) => e.getClientRects().length).map((e) => getComputedStyle(e));
        const left = all.some((cs) => keys.some((k) => cs.getPropertyValue(k) === from)), now = all.some((cs) => keys.some((k) => cs.getPropertyValue(k) === to));
        props[p] = !left && now ? 'done' : now ? 'partial' : 'not'; continue;
      }
      let ok;
      // a theme token, measured on :root: the same text, or the same colour or length once the browser reads both
      if (p.startsWith('--')) {
        const got = getComputedStyle(document.documentElement).getPropertyValue(p).trim(), want = String(c.to).trim();
        const same = (prop) => CSS.supports(prop, got) && CSS.supports(prop, want) && computed(prop, got) === computed(prop, want);
        props[p] = norm(got).toLowerCase() === norm(want).toLowerCase() || same('color') || same('width') || same('box-shadow') ? 'done' : 'not';
        continue;
      }
      // an element holding only text, or its one run of text beside an icon or a nested element
      if (p === 'text') ok = els.map((e) => norm(e.textContent) === norm(c.to) || norm([...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(' ')) === norm(c.to));
      else {
        const keys = sides[p] || [p];
        ok = els.map((e) => {
          const cs = getComputedStyle(e);
          if (p === 'grid-template-columns') return tracks(cs.gridTemplateColumns) === Number(c.to.match(/repeat\((\d+)/)?.[1] || 0);
          if (p === 'font-family') return cs.fontFamily.split(',')[0].replace(/["']/g, '').trim().toLowerCase() === String(c.to).split(',')[0].replace(/["']/g, '').trim().toLowerCase();
          if (/^(width|max-width|height|min-height)$/.test(p) && !/^\d+(\.\d+)?px$/.test(c.to)) { const want = computedIn(e, p, c.to); return Math.abs(parseFloat(cs.getPropertyValue(p)) - parseFloat(want)) < 1 || cs.getPropertyValue(p) === want; }
          return keys.every((k) => { const want = computed(k, c.to); return want && cs.getPropertyValue(k) === want; });
        });
      }
      const n = ok.filter(Boolean).length;
      props[p] = n === ok.length ? 'done' : n ? 'partial' : 'not';
    }
    forced?.();
    return { found: els.length, props };
  });
  probe.remove(); stateCss?.remove();
  return out;
}

// One verdict for a request: done when every property of every element is done, partial when some are.
export function verdictOf(items) {
  const all = items.flatMap((i) => Object.values(i.props));
  if (!all.length) return 'none'; // only comments: nothing to measure
  const done = all.filter((v) => v === 'done').length;
  return done === all.length ? 'done' : done || all.includes('partial') ? 'partial' : 'not';
}

// Page addresses and redirects (3 Dec 2026), checked over HTTP from the runner after the scan: a redirect is done when
// its old address answers 301 or 308 straight to the new one; a page's new address when the old one redirects there
// and the new one answers 200. Runs in Node, not in the page.
// edits: [{ id, items }]; returns [{ id, items: [{ found, props }] }] for the edits that have any of them.
export async function checkRedirects(site, edits, headers = {}) {
  const base = String(site || '').replace(/\/$/, '');
  const go = async (path) => { try { return await fetch(base + path, { redirect: 'manual', headers: { 'user-agent': 'CalqueBot', ...headers } }); } catch { return null; } };
  const lands = (r, to) => { if (!r || ![301, 308].includes(r.status)) return false; try { return new URL(r.headers.get('location') || '', base + '/').pathname.replace(/\/$/, '') === String(to).replace(/\/$/, ''); } catch { return false; } };
  const out = [];
  for (const e of edits) {
    let any = false;
    const items = [];
    for (const it of e.items || []) {
      const props = {};
      const r = it.changes?.redirect, p = it.changes?.path;
      if (r?.from && r?.to) { any = true; props.redirect = r.remove ? ((await go(r.from))?.status === 404 || !lands(await go(r.from), r.to) ? 'done' : 'not') : lands(await go(r.from), r.to) ? 'done' : 'not'; }
      if (p?.from && p?.to) { any = true; const old = await go(p.from), now = await go(p.to); props.path = lands(old, p.to) && now?.status === 200 ? 'done' : now?.status === 200 ? 'partial' : 'not'; }
      if (it.scope === 'site') { any = true; Object.assign(props, await siteProps(it.changes || {}, go)); }
      if (it.scope === 'newpage' && it.changes?.page?.to) { any = true; const r = await go(it.changes.page.to); const html = r && r.status === 200 ? await r.text() : ''; const title = (html.match(/<title[^>]*>([^<]*)/i) || [])[1] || ''; props.page = r?.status === 200 ? (!it.changes.title?.to || title.toLowerCase().includes(String(it.changes.title.to).toLowerCase().slice(0, 40)) ? 'done' : 'partial') : 'not'; }
      if (it.scope === 'media' && it.changes?.src?.to && it.asset) { any = true; props.src = await sameFile(base, it.asset, it.changes.src.to, headers); }
      items.push({ found: Object.keys(props).length ? 1 : 0, props });
    }
    if (any) out.push({ id: e.id, items });
  }
  return out;
}

// Site settings (3 Dec 2026, `scope: 'site'`): read from what a visitor gets, like the scan's Settings data.
const fileOf = (u) => String(u || '').split('?')[0].split('/').pop();
const nrm = (t) => String(t || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
export async function siteProps(c, go) {
  const { readHead, readNotFound, readRobots } = await import('./site-settings.mjs');
  const props = {};
  let head = null;
  const home = async () => { if (!head) { const r = await go('/'); head = r && r.status === 200 ? readHead(await r.text(), new URL(r.url || 'https://x/').origin) : {}; } return head; };
  const swapped = (now, ch) => !!now && (now === ch.to || fileOf(now) === fileOf(ch.to) || (ch.from ? fileOf(now) !== fileOf(ch.from) : true));
  if (c.favicon) props.favicon = swapped((await home()).favicon, c.favicon) ? 'done' : 'not';
  if (c.image) props.image = swapped((await home()).image, c.image) ? 'done' : 'not';
  if (c.headCode?.to) {
    const src = c.headCode.to.match(/src\s*=\s*["']([^"']+)/i)?.[1], id = c.headCode.to.match(/\b(G-[A-Z0-9]{6,}|GTM-[A-Z0-9]{4,}|UA-\d+-\d+)\b/)?.[1];
    const r = await go('/'); const html = r && r.status === 200 ? await r.text() : '';
    if (src) { let host = ''; try { host = new URL(src, 'https://x/').host; } catch {} props.headCode = host && html.includes(host === 'x' ? src : host) ? 'done' : 'not'; }
    else if (id) props.headCode = html.includes(id) ? 'done' : 'not';
  }
  if (c.removeTool?.to) props.removeTool = ((await home()).tools || []).includes(c.removeTool.to) ? 'not' : 'done';
  if (c.notFound) {
    const r = await go('/calque-not-found-' + Math.random().toString(36).slice(2, 8));
    const html = r && r.status < 300 ? await r.text() : '';
    const nf = readNotFound(r?.status || 0, html);
    const said = [c.notFound.to?.title].filter(Boolean).every((t) => html.toLowerCase().includes(String(t).toLowerCase().slice(0, 60)));
    props.notFound = nf.status === 404 && nf.custom && said ? 'done' : nf.status === 404 && nf.custom ? 'partial' : 'not';
  }
  if (c.robots?.to != null) { const r = await go('/robots.txt'); const rb = readRobots(r && r.status === 200 ? await r.text() : ''); props.robots = rb.found && nrm(rb.text) === nrm(c.robots.to) ? 'done' : 'not'; }
  if (c.sitemap) { const r = await go('/sitemap.xml'); const t = r && r.status === 200 ? (await r.text()).slice(0, 4000) : ''; props.sitemap = /<(urlset|sitemapindex)\b/.test(t) ? 'done' : 'not'; }
  return props;
}

// a picture replaced in place keeps its address: done when the site serves the uploaded file's bytes there, or when the
// page no longer uses the old address at all (the agent gave the new file another name)
async function sameFile(base, asset, blob, headers) {
  const { createHash } = await import('node:crypto');
  const hash = async (u, h = {}) => { try { const r = await fetch(u, { headers: { 'user-agent': 'CalqueBot', ...h } }); return r.ok ? createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex') : null; } catch { return null; } };
  const url = /^https?:/.test(asset) ? asset : base + asset;
  const [a, b] = await Promise.all([hash(url, /^https?:/.test(asset) ? {} : headers), hash(blob)]);
  if (a && b && a === b) return 'done';
  return a ? 'not' : 'partial';
}
