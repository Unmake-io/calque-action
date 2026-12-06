import { scriptsOf } from './scripts.mjs';
import { readIx, webflowFx, animOf, codeOf, withCode, iconsOf } from './inventory.mjs';
// Rebuild kit (3 Dec 2026). Calque reads the old site (Webflow, Framer…) once, in Chrome, so the person's agent rebuilds
// it without reading it again: an agent that fetches a Webflow page reads 100,000 to 200,000 tokens of markup and guesses
// the design from screenshots. The kit holds:
//   tokens   colours, type scale, radii, shadows, container widths, breakpoints, the site's own CSS variables and its
//            fonts, measured on the rendered pages and read from its stylesheets, written as tokens.css and fonts.css;
//   pages    an outline of each page: its sections, each with its role, classes, layout, spacing, background,
//            headings (with their measured type), texts, buttons and images, in a few thousand tokens;
//   shared   blocks found on several pages (header, footer, CTA…), to build once as components;
//   crops    a picture of each section at 1280 and 375 px;
//   tasks    a plan of small tasks: the system, the shared blocks, the home page, one per collection template, the rest.
// Mode check compares one page of the new site with its outline, section by section, with measured differences and the
// two pictures of each section that differs.
// Runs on Calque's runner (.github/workflows/rebuild-kit.yml) with a one-run token; needs puppeteer-core, @vercel/blob
// and Chrome (GitHub's runner has it).

export const W = 1280, MW = 375, MAX_PAGES = 30, MAX_SECTIONS = 14, CROP_MAX = 1600;
export const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const UA = 'Mozilla/5.0 (compatible; CalqueBot/1.0; +https://getcalque.com)';
// blocked by host (Network.setBlockedURLs keeps the browser cache, unlike request interception)
export const TRACKER_HOSTS = ['googletagmanager.com', 'google-analytics.com', 'analytics.google.com', 'doubleclick.net', 'googleadservices.com', 'connect.facebook.net', 'hotjar.com', 'hotjar.io', 'clarity.ms', 'segment.com', 'segment.io', 'intercom.io', 'intercomcdn.com', 'js.hs-scripts.com', 'js.hs-analytics.net', 'js.hs-banner.com', 'js.hsadspixel.net', 'crisp.chat', 'embed.tawk.to', 'js.driftt.com', 'static.zdassets.com', 'fullstory.com', 'mixpanel.com', 'amplitude.com', 'posthog.com', 'plausible.io', 'usefathom.com', 'snap.licdn.com', 'px.ads.linkedin.com', 'static.ads-twitter.com', 'analytics.tiktok.com', 'redditstatic.com', 'bat.bing.com', 'clearbit.com', 'consent.cookiebot.com', 'cdn.cookielaw.org'];
const TRACKERS = TRACKER_HOSTS.map((h) => `*://*${h}/*`);
// videos keep the network busy for the whole load (4 Dec 2026, Guideflow: 66 MB of webm and mp4, a page took a minute
// to settle): blocked, so a video shows as its poster or an empty box in the pictures
const MEDIA = ['*.mp4', '*.mp4?*', '*.webm', '*.webm?*', '*.mov', '*.mov?*', '*.m3u8*'];

// In the page: finish what animates, give reveal-on-scroll elements their final state (as visual.mjs does).
export function settle() {
  for (const a of document.getAnimations ? document.getAnimations() : []) { try { if (a.effect?.getTiming?.().iterations !== Infinity) a.finish(); } catch {} }
  for (const el of document.querySelectorAll('[data-framer-appear-id],[data-w-id],[data-aos],.aos-init,[data-sal],[data-scroll]')) {
    const cs = getComputedStyle(el);
    if (parseFloat(cs.opacity) < 0.99) { el.style.setProperty('opacity', '1', 'important'); if (cs.transform !== 'none') el.style.setProperty('transform', 'none', 'important'); }
  }
}

// In the page: the outline. Sections are the stacked full-width blocks: from body, go down while there is one
// significant child (Webflow's page-wrapper, main…), then take the children that are wide and tall enough; the header
// (nav) and footer are sections too. Each section is marked data-cqk so its crops can be taken at both widths.
export function outline(maxSections) {
  const n = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vw = innerWidth, px = (v) => Math.round(parseFloat(v) || 0);
  const vis = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
  const kids = (el) => [...el.children].filter((c) => !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|LINK|META)$/.test(c.tagName) && vis(c));
  let root = document.body;
  for (let d = 0; d < 6; d++) { const k = kids(root).filter((c) => c.getBoundingClientRect().height > 60); if (k.length === 1 && !/^(HEADER|FOOTER|NAV|SECTION)$/.test(k[0].tagName)) root = k[0]; else break; }
  let blocks = kids(root).filter((c) => { const r = c.getBoundingClientRect(); return r.width >= vw * 0.6 && r.height >= 40; });
  // a main among them is opened: its children are the page's sections
  blocks = blocks.flatMap((b) => (b.tagName === 'MAIN' || b.getAttribute('role') === 'main') && kids(b).length > 1 ? kids(b).filter((c) => c.getBoundingClientRect().height >= 40) : [b]);
  const fixed = [...document.querySelectorAll('body *')].find((el) => { const p = getComputedStyle(el).position; const r = el.getBoundingClientRect(); return (p === 'fixed' || p === 'sticky') && r.top <= 2 && r.width >= vw * 0.6 && r.height < 200 && el.querySelector('a'); });
  if (fixed && !blocks.some((b) => b === fixed || b.contains(fixed) || fixed.contains(b))) blocks.unshift(fixed);
  const rgb = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[,\s/]+/).filter(Boolean).map(Number); if (a < 0.05) return null; const h = '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join(''); return a < 0.99 ? `${h}${Math.round(a * 255).toString(16).padStart(2, '0')}` : h; };
  const bgOf = (el) => { for (let e = el; e && e !== document.documentElement; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c) return c; } return '#ffffff'; };
  const type = (el) => { const cs = getComputedStyle(el); return { size: px(cs.fontSize), weight: +cs.fontWeight || 400, lh: cs.lineHeight === 'normal' ? 'normal' : +(parseFloat(cs.lineHeight) / parseFloat(cs.fontSize)).toFixed(2), ls: cs.letterSpacing === 'normal' ? 0 : +(parseFloat(cs.letterSpacing) / parseFloat(cs.fontSize)).toFixed(3), font: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), color: rgb(cs.color), tt: cs.textTransform !== 'none' ? cs.textTransform : undefined }; };
  // the inner container: the first descendant narrower than the section, centred
  // widths from the layout (offsetWidth), not the screen: a block a scroll animation keeps scaled (Webflow's zoom on
  // scroll, Mailpool 4 Dec 2026) measured 0.8x its real width; the centring test still reads the screen boxes
  const lw = (x) => x.offsetWidth || x.getBoundingClientRect().width;
  const container = (el) => { const r = el.getBoundingClientRect(); let e = el; for (let d = 0; d < 5; d++) { const k = kids(e); if (!k.length) break; const c = k.reduce((a, b) => (lw(a) >= lw(b) ? a : b)); const cr = c.getBoundingClientRect(); if (lw(c) < lw(el) - 40 && Math.abs((cr.left - r.left) - (r.right - cr.right)) < 8) return Math.round(lw(c)); e = c; } return null; };
  // the main layout inside: the first flex or grid element with 2+ visible children side by side
  const layoutOf = (el) => {
    const q = [el];
    for (let i = 0; i < q.length && i < 120; i++) {
      const e = q[i], cs = getComputedStyle(e), k = kids(e);
      if (k.length >= 2 && (cs.display.includes('grid') || cs.display.includes('flex'))) {
        const tops = k.map((c) => Math.round(c.getBoundingClientRect().top)); const row = tops.filter((t) => Math.abs(t - tops[0]) < 6).length;
        if (row >= 2) return { kind: cs.display.includes('grid') ? 'grid' : 'flex', cols: row, items: k.length, gap: px(cs.columnGap) || px(cs.gap) || undefined, rowGap: px(cs.rowGap) || undefined, align: cs.alignItems !== 'normal' ? cs.alignItems : undefined };
      }
      q.push(...k);
    }
    return null;
  };
  // an element's HTML with only what describes it: tags, the first classes, links, alt texts and labels; no svg paths,
  // no scripts, no styles; whitespace collapsed; at most 9000 characters
  const slim = (root) => {
    const keep = ['href', 'alt', 'aria-label', 'role', 'target'];
    const walk = (e) => {
      if (e.nodeType === 3) return n(e.textContent) ? n(e.textContent) : '';
      if (e.nodeType !== 1) return '';
      const t = e.tagName.toLowerCase();
      if (t === 'script' || t === 'style' || t === 'noscript' || t === 'template') return '';
      const cls = [...e.classList].filter((c) => !/^w--|^w-node-/.test(c)).slice(0, 2).join(' ');
      const at = (cls ? ` class="${cls}"` : '') + keep.map((k) => e.getAttribute(k) ? ` ${k}="${e.getAttribute(k).slice(0, 120)}"` : '').join('');
      if (t === 'svg') return `<svg${at}/>`;
      if (t === 'img') return `<img${at} src="${(e.currentSrc || e.src || '').slice(0, 160)}"/>`;
      return `<${t}${at}>${[...e.childNodes].map(walk).join('')}</${t}>`;
    };
    return walk(root).slice(0, 9000);
  };
  const out = [];
  // a path from body that finds the same element at another width (the mobile crops), where the outline may differ
  const sel = (el) => { const parts = []; for (let e = el; e && e !== document.body; e = e.parentElement) { const p = e.parentElement; parts.unshift(`${e.tagName.toLowerCase()}:nth-child(${[...p.children].indexOf(e) + 1})`); } return 'body > ' + parts.join(' > '); };
  blocks.slice(0, maxSections).forEach((el, i) => {
    el.setAttribute('data-cqk', String(i));
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const role = el.tagName === 'HEADER' || el.tagName === 'NAV' || el.querySelector(':scope > nav, nav') && r.top + scrollY < 120 && r.height < 200 ? 'header' : el.tagName === 'FOOTER' || (i === blocks.length - 1 && el.querySelectorAll('a').length > 6) ? 'footer' : i <= 1 && r.top + scrollY < 200 + (out[0]?.role === 'header' ? out[0].h : 0) ? 'hero' : 'section';
    const heads = [...el.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(vis).slice(0, 6).map((h) => ({ lv: +h.tagName[1], text: n(h.textContent).slice(0, 160), ...type(h) }));
    const texts = [...el.querySelectorAll('p,li,blockquote')].filter((p) => vis(p) && n(p.textContent).length > 2 && !p.closest('nav')).slice(0, 8).map((p) => n(p.textContent).slice(0, 220));
    const firstP = el.querySelector('p'); const body = firstP && vis(firstP) ? type(firstP) : undefined;
    const buttons = [...el.querySelectorAll('a,button')].filter((b) => { if (!vis(b)) return false; const c = getComputedStyle(b); return rgb(c.backgroundColor) || parseFloat(c.borderTopWidth) > 0; }).filter((b) => n(b.textContent).length > 1 && n(b.textContent).length < 40).slice(0, 4).map((b) => { const c = getComputedStyle(b); return { text: n(b.textContent), href: b.getAttribute('href') || undefined, bg: rgb(c.backgroundColor) || undefined, color: rgb(c.color), radius: px(c.borderTopLeftRadius), border: parseFloat(c.borderTopWidth) > 0 ? `${px(c.borderTopWidth)}px ${rgb(c.borderTopColor)}` : undefined, pad: `${px(c.paddingTop)} ${px(c.paddingRight)}`, size: px(c.fontSize), weight: +c.fontWeight }; });
    const links = [...el.querySelectorAll('a')].filter(vis).filter((a) => !buttons.some((b) => b.text === n(a.textContent))).slice(0, 14).map((a) => n(a.textContent).slice(0, 40)).filter(Boolean);
    const images = [...el.querySelectorAll('img,svg,video')].filter(vis).filter((m) => m.getBoundingClientRect().width >= 24).slice(0, 8).map((m) => { const rr = m.getBoundingClientRect(); return m.tagName === 'IMG' ? { src: m.currentSrc || m.src, alt: m.alt || undefined, w: Math.round(rr.width), h: Math.round(rr.height) } : m.tagName === 'VIDEO' ? { kind: 'video', src: m.currentSrc || m.src || m.querySelector('source')?.src || undefined, poster: m.poster || undefined, w: Math.round(rr.width), h: Math.round(rr.height) } : { kind: m.tagName.toLowerCase(), w: Math.round(rr.width), h: Math.round(rr.height) }; });
    const bgImg = cs.backgroundImage && cs.backgroundImage !== 'none' ? (/url\(["']?([^"')]+)/.exec(cs.backgroundImage)?.[1] || (cs.backgroundImage.includes('gradient') ? cs.backgroundImage.slice(0, 160) : undefined)) : undefined;
    out.push({
      i, sel: sel(el), role, tag: el.tagName.toLowerCase(), cls: [...el.classList].slice(0, 4).join(' ') || undefined, id: el.id || undefined,
      y: Math.round(r.top + scrollY), h: Math.round(r.height), bg: bgOf(el), bgImg,
      pad: [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)], container: container(el) || undefined,
      layout: layoutOf(el) || undefined, heads, body, texts, buttons, links: links.length ? links : undefined, images,
      key: n(el.textContent).slice(0, 200) + '|' + [...el.classList].slice(0, 2).join('.'),
      // the header and footer as HTML, slimmed (4 Dec 2026): their menus' items, hidden until hovered or opened, are in no
      // picture; the agent reads them here instead of guessing (Mailpool's dropdowns)
      html: role === 'header' || role === 'footer' ? slim(el) : undefined,
    });
  });
  const title = document.title, desc = document.querySelector('meta[name="description"]')?.content || '';
  // its share preview (7 Dec 2026, Guideflow: the rebuild kept title and description only, so links pasted in Slack
  // showed no picture): the image as an absolute address, and the Twitter card
  const og = document.querySelector('meta[property="og:image"], meta[name="og:image"]')?.content || '';
  const card = document.querySelector('meta[name="twitter:card"], meta[property="twitter:card"]')?.content || '';
  return { title: n(title), desc: n(desc), og: og ? new URL(og, location.href).href : undefined, card: card || undefined, height: document.documentElement.scrollHeight, sections: out };
}

// In the page: what the site uses, measured: colours by how much surface or text they cover, type per tag, radii,
// shadows, container widths.
function measure() {
  const rgb = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[,\s/]+/).filter(Boolean).map(Number); if (a < 0.05) return null; return '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join(''); };
  const add = (m, k, w = 1) => { if (k) m[k] = (m[k] || 0) + w; };
  const text = {}, surface = {}, border = {}, radius = {}, shadow = {}, widths = {}, type = {};
  const els = [...document.querySelectorAll('body *')].slice(0, 6000);
  for (const el of els) {
    const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const own = [...el.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim());
    if (own) add(text, rgb(cs.color), Math.min(200, x0(el)));
    add(surface, rgb(cs.backgroundColor), Math.min(400000, r.width * r.height) / 1000);
    if (parseFloat(cs.borderTopWidth) > 0) add(border, rgb(cs.borderTopColor));
    if (parseFloat(cs.borderTopLeftRadius) > 0) add(radius, Math.round(parseFloat(cs.borderTopLeftRadius)) + 'px');
    if (cs.boxShadow !== 'none') add(shadow, cs.boxShadow);
    if (cs.maxWidth !== 'none' && cs.maxWidth.endsWith('px')) add(widths, cs.maxWidth);
    const tag = /^H[1-6]$/.test(el.tagName) ? el.tagName.toLowerCase() : el.tagName === 'P' ? 'p' : null;
    if (tag && own) { const k = `${tag}|${cs.fontFamily.split(',')[0].replace(/["']/g, '').trim()}|${Math.round(parseFloat(cs.fontSize))}|${cs.fontWeight}|${cs.lineHeight === 'normal' ? 'normal' : (parseFloat(cs.lineHeight) / parseFloat(cs.fontSize)).toFixed(2)}|${cs.letterSpacing === 'normal' ? 0 : (parseFloat(cs.letterSpacing) / parseFloat(cs.fontSize)).toFixed(3)}`; add(type, k); }
  }
  function x0(el) { return (el.textContent || '').trim().length; }
  const vars = {};
  for (const sh of document.styleSheets) { let rules; try { rules = sh.cssRules; } catch { continue; } for (const ru of rules) if (ru.selectorText === ':root' || ru.selectorText === 'html') for (const p of ru.style) if (p.startsWith('--')) vars[p] = ru.style.getPropertyValue(p).trim(); }
  const bodyCs = getComputedStyle(document.body);
  return { text, surface, border, radius, shadow, widths, type, vars, body: { font: bodyCs.fontFamily, size: bodyCs.fontSize, color: rgb(bodyCs.color), bg: rgb(bodyCs.backgroundColor) || '#ffffff' } };
}

// The stylesheets read in Node (Webflow serves them from its CDN, out of the page's reach): @font-face, :root
// variables, breakpoints.
export async function readCss(urls, base) {
  const faces = [], vars = {}, bps = {}, states = new Map(), trans = new Map(), kfs = new Set();
  for (const u of urls.slice(0, 8)) {
    let css = ''; try { const r = await fetch(u, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) }); if (r.ok) css = (await r.text()).slice(0, 3_000_000); } catch {}
    for (const m of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
      const b = m[1], fam = /font-family:\s*["']?([^;"']+)/.exec(b)?.[1]?.trim(), src = [...b.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)\s*(?:format\(["']?([\w-]+)["']?\))?/g)].map((x) => ({ url: new URL(x[1], u).href, format: x[2] }));
      if (fam && src.length) faces.push({ family: fam, weight: /font-weight:\s*([^;]+)/.exec(b)?.[1]?.trim() || '400', style: /font-style:\s*([^;]+)/.exec(b)?.[1]?.trim() || 'normal', display: /font-display:\s*([^;]+)/.exec(b)?.[1]?.trim(), src: (src.find((s) => /woff2/.test(s.format || s.url)) || src[0]) });
    }
    for (const m of css.matchAll(/(?:^|})\s*:root\s*{([^}]*)}/g)) for (const d of m[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) vars[d[1]] = d[2].trim();
    for (const m of css.matchAll(/@media[^{]*\(max-width:\s*(\d+)px\)/g)) bps[m[1]] = (bps[m[1]] || 0) + 1;
    for (const m of css.matchAll(/@media[^{]*\(min-width:\s*(\d+)px\)/g)) bps['min' + m[1]] = (bps['min' + m[1]] || 0) + 1;
    // hover and focus states, transitions and keyframe animations set in the Style panel (4 Dec 2026): the pictures show
    // none of them, so the design system task lists them (Webflow's own w- classes left out)
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
      const sel = m[1].trim().replace(/\s+/g, ' '), body = m[2].trim();
      if (/(^|[\s,])\.w-/.test(sel) || !/\.[A-Za-z_-]/.test(sel) || sel.length > 120) continue;
      if (/:(hover|focus|focus-visible|active)\b/.test(sel) && states.size < 60 && !states.has(sel)) states.set(sel, body.slice(0, 160));
      const tr = /(?:^|;)\s*transition\s*:\s*([^;]+)/.exec(body); if (tr && !/:(hover|focus|active)/.test(sel) && trans.size < 60 && !trans.has(sel)) trans.set(sel, tr[1].trim().slice(0, 100));
      const an = /(?:^|;)\s*animation(?:-name)?\s*:\s*([^;]+)/.exec(body); if (an && !/^(none|initial|inherit)$/.test(an[1].trim()) && kfs.size < 30) kfs.add(`${sel} { animation: ${an[1].trim().slice(0, 80)} }`);
    }
  }
  // Google Fonts and Typekit stay linked: they serve their own files
  return { faces: dedupe(faces, (f) => `${f.family}|${f.weight}|${f.style}`), vars, motion: { states: [...states].map(([s, b]) => ({ s, b })), transitions: [...trans].map(([s, t]) => ({ s, t })), animations: [...kfs] }, breakpoints: Object.entries(bps).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k).sort((a, b) => parseInt(b.replace('min', '')) - parseInt(a.replace('min', ''))) };
}
const dedupe = (a, key) => { const s = new Set(); return a.filter((x) => { const k = key(x); if (s.has(k)) return false; s.add(k); return true; }); };
const top = (m, n, min = 1) => Object.entries(m).filter(([, v]) => v >= min).sort((a, b) => b[1] - a[1]).slice(0, n);

// What the measures of every page add up to, and the CSS files the agent starts from.
export function tokensOf(measures, css) {
  const sum = (k) => { const m = {}; for (const x of measures) for (const [a, b] of Object.entries(x[k] || {})) m[a] = (m[a] || 0) + b; return m; };
  const text = top(sum('text'), 6), surface = top(sum('surface'), 8), border = top(sum('border'), 3), radius = top(sum('radius'), 5, 2), shadow = top(sum('shadow'), 3, 2), widths = top(Object.fromEntries(Object.entries(sum('widths')).filter(([w]) => parseFloat(w) >= 320)), 4, 2);
  const typeM = sum('type'), type = {};
  for (const [k, v] of Object.entries(typeM).sort((a, b) => b[1] - a[1])) { const [tag, font, size, weight, lh, ls] = k.split('|'); if (!type[tag]) type[tag] = { font, size: +size, weight: +weight, lh: lh === 'normal' ? 'normal' : +lh, ls: +ls, n: v }; }
  const vars = { ...Object.assign({}, ...measures.map((m) => m.vars || {})), ...css.vars };
  const colors = [];
  const name = (hex, i, kind) => ({ hex, name: `${kind}-${i + 1}` });
  surface.forEach(([h], i) => colors.push({ ...name(h, i, 'surface'), use: 'background' }));
  text.forEach(([h], i) => { if (!colors.some((c) => c.hex === h)) colors.push({ ...name(h, i, 'text'), use: 'text' }); });
  border.forEach(([h], i) => { if (!colors.some((c) => c.hex === h)) colors.push({ ...name(h, i, 'line'), use: 'border' }); });
  const fonts = [...new Set(Object.values(type).map((t) => t.font))];
  const lines = [':root {', '  /* colours, by how much of the site uses them */', ...colors.map((c) => `  --${c.name}: ${c.hex}; /* ${c.use} */`),
    '  /* fonts */', ...fonts.map((f, i) => `  --font-${i ? 'display-' + i : 'body'}: "${f}", system-ui, sans-serif;`),
    '  /* type, measured per tag */', ...Object.entries(type).sort().flatMap(([t, v]) => [`  --${t}-size: ${(v.size / 16).toFixed(3).replace(/\.?0+$/, '')}rem; /* ${v.size}px */`, `  --${t}-weight: ${v.weight};`, `  --${t}-leading: ${v.lh};`, ...(v.ls ? [`  --${t}-tracking: ${v.ls}em;`] : [])]),
    '  /* radii, shadows, containers */', ...radius.map(([r], i) => `  --radius-${i + 1}: ${r};`), ...shadow.map(([s], i) => `  --shadow-${i + 1}: ${s};`), ...widths.map(([w], i) => `  --container-${i + 1}: ${w};`),
    ...(Object.keys(vars).length ? ['  /* the site’s own variables (Webflow Variables), as it declares them */', ...Object.entries(vars).slice(0, 120).map(([k, v]) => `  ${k}: ${v};`)] : []),
    '}', ...(css.breakpoints.length ? [`/* breakpoints the site uses: ${css.breakpoints.map((b) => b.startsWith('min') ? `min-width ${b.slice(3)}px` : `max-width ${b}px`).join(', ')} */`] : [])];
  const fontFile = (f) => `/fonts/${f.family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${String(f.weight).replace(/\s+/g, '-')}${f.style === 'italic' ? '-italic' : ''}.${(f.src.format || f.src.url.split('?')[0].split('.').pop() || 'woff2').replace('truetype', 'ttf').replace('opentype', 'otf')}`;
  const faces = css.faces.filter((f) => !/icons?$|webflow-icons/i.test(f.family)).filter((f) => fonts.some((x) => x.toLowerCase() === f.family.toLowerCase()) || css.faces.length <= 12).map((f) => ({ ...f, file: fontFile(f) }));
  const fontsCss = faces.map((f) => `@font-face {\n  font-family: "${f.family}";\n  src: url("${f.file}");\n  font-weight: ${f.weight};\n  font-style: ${f.style};\n  font-display: swap;\n}`).join('\n\n');
  return { colors, type, radius: radius.map(([r]) => r), shadow: shadow.map(([s]) => s), containers: widths.map(([w]) => w), fonts, faces, vars, breakpoints: css.breakpoints, tokensCss: lines.join('\n'), fontsCss };
}

// Which pages: the home page, top-level pages, and one page per folder of 3+ (a collection template). A folder named
// like a language (/fr, /et-ee) that mirrors the site's own pages is a translation, not a collection (4 Dec 2026,
// Mailpool: /et-ee and its 528 pages had become a page and a template); legal and other text pages share one layout.
const TEXT_PAGE = /^\/[a-z0-9-]*(terms|privacy|polic(y|ies)|cookies?|legal|imprint|impressum|mentions-legales|cgu|cgv|dpa|gdpr|disclaimer|acceptable-use|anti-spam)[a-z0-9-]*$/i;
export function pickPages(paths, max = MAX_PAGES) {
  const clean = [...new Set(paths.map((p) => (p || '/').split(/[?#]/)[0].replace(/\/+$/, '') || '/'))].filter((p) => !/\.(xml|txt|pdf|json|rss)$/i.test(p));
  const folders = {};
  for (const p of clean) { const seg = p.split('/').filter(Boolean); if (seg.length >= 2) (folders['/' + seg[0]] ||= []).push(p); }
  const tops = new Set(clean.filter((p) => p.split('/').filter(Boolean).length === 1));
  const locales = [];
  for (const [f, list] of Object.entries(folders)) {
    if (!/^\/[a-z]{2}(-[a-z]{2,4})?$/i.test(f)) continue;
    const mirrors = list.filter((p) => tops.has(p.slice(f.length)) || clean.includes(p.slice(f.length))).length;
    if (mirrors >= 2 || mirrors >= list.length / 3) locales.push({ folder: f, count: list.length + (tops.has(f) ? 1 : 0) });
  }
  const isLocale = (p) => locales.some((l) => p === l.folder || p.startsWith(l.folder + '/'));
  const out = ['/'], text = [];
  for (const p of clean) { const seg = p.split('/').filter(Boolean); if (seg.length === 1 && !out.includes(p) && !isLocale(p)) (TEXT_PAGE.test(p) ? text : out).push(p); }
  const templates = [];
  for (const [f, list] of Object.entries(folders)) { if (isLocale(f)) continue; if (list.length >= 3) { templates.push({ folder: f, sample: list.sort()[0], count: list.length }); } else for (const p of list) if (!out.includes(p)) out.push(p); }
  // the text pages: the first one is read (their shared layout), the others are listed
  if (text.length) out.push(text[0]);
  const pages = [...out.slice(0, max - Math.min(templates.length, 12)), ...templates.slice(0, 12).map((t) => t.sample)];
  return { pages: pages.slice(0, max), templates: templates.slice(0, 12), locales, text };
}

// Blocks found on several pages, by their text and first classes: built once.
// A header or footer with two versions (4 Dec 2026, Mailpool: 3 menus on the home page and the blog, 4 with "Resources"
// on pricing and the articles: two navbars in Webflow) is two blocks, "header" and "header-2", each with its pages,
// so the agent builds both where they are instead of one for every page. Pages of another language (locale folders)
// are not versions: their texts are translations.
export function sharedOf(pages, localeFolders = []) {
  const seen = new Map();
  const isLoc = (p) => localeFolders.some((f) => p === f || p.startsWith(f + '/'));
  // numbers (a date, a counter, a price in an announcement bar) do not make another version
  const kk = (x) => x.key && (x.role === 'header' || x.role === 'footer') ? x.key.replace(/\d+/g, '#') : x.key;
  for (const p of pages) for (const s of p.sections || []) {
    if (isLoc(p.path)) continue; if (!s.key || s.key.length < 8) continue; const k = kk(s); if (!seen.has(k)) seen.set(k, { pages: [], role: s.role, cls: s.cls, html: s.html, first: { page: p.path, i: s.i } }); const e = seen.get(k); if (!e.pages.includes(p.path)) e.pages.push(p.path); }
  const out = []; let n = 0;
  for (const [k, e] of seen) {
    const edge = e.role === 'header' || e.role === 'footer';
    const more = edge && out.some((x) => x.role === e.role);
    if (more ? e.pages.length < 1 || !out.find((x) => x.role === e.role && x.on.length >= 2) : e.pages.length < 2 || (e.pages.length < 3 && !edge && pages.length > 3)) continue;
    const id = edge ? (more ? `${e.role}-${out.filter((x) => x.role === e.role).length + 1}` : e.role) : `block-${++n}`;
    out.push({ id, role: e.role, cls: e.cls, pages: e.pages.length, on: e.pages, first: e.first, key: k, html: e.html });
  }
  for (const p of pages) for (const s of p.sections || []) { const sh = out.find((x) => x.key === kk(s)); if (sh) s.shared = sh.id; }
  // the language pages use the version their header has in the main language: the one on the most pages
  return out.map(({ key, ...x }) => x);
}

export function tasksOf(pages, shared, templates, locales = [], text = [], scripts = []) {
  const t = [{ id: 'system', title: 'Design system: tokens.css, fonts.css, base type, buttons, container', pages: [] }];
  for (const s of shared) t.push({ id: `shared:${s.id}`, title: `Shared block: ${/^header/.test(s.id) ? 'header and navigation' : /^footer/.test(s.id) ? 'footer' : (s.cls || s.id)}${/-\d+$/.test(s.id) ? `, version ${s.id.split('-').pop()}` : ''} (on ${s.pages} page${s.pages === 1 ? '' : 's'})`, pages: [s.first.page], section: s.first.i });
  const tpl = new Map(templates.map((x) => [x.sample, x]));
  for (const p of pages) {
    const x = tpl.get(p.path);
    if (text.length > 1 && p.path === text[0]) { t.push({ id: 'group:text', title: `Text pages, one layout: ${text.join(', ')}`, pages: text }); continue; }
    t.push({ id: `${x ? 'template' : 'page'}:${p.path}`, title: x ? `Template for ${x.folder}/* (${x.count} pages), from ${p.path}` : p.path === '/' ? 'Home page' : p.path === '/404' ? 'Page not found (404)' : `Page ${p.path}`, pages: [p.path] });
  }
  // the old site's services (4 Dec 2026): analytics, chat, consent, ads, carried over before the switch
  if (scripts.length) t.push({ id: 'scripts', title: `Services to carry over: ${scripts.map((x) => x.name).join(', ')}`, pages: [], scripts });
  if (locales.length) t.push({ id: 'locales', title: `Languages: ${locales.map((l) => `${l.folder} (${l.count} pages)`).join(', ')} translate the site`, pages: [], locales });
  return t;
}

// One page of the new site against its outline: sections matched by their headings, else by order; measured
// differences on what the outline recorded.
export function compareOutline(old, now) {
  const key = (s) => norm(s.heads?.[0]?.text || '').toLowerCase();
  const used = new Set(), rows = [];
  for (const o of old.sections) {
    let m = now.sections.find((x) => !used.has(x.i) && key(o) && key(x) === key(o));
    if (!m) m = now.sections.find((x) => !used.has(x.i) && x.role === o.role && (o.role === 'header' || o.role === 'footer'));
    if (!m && !key(o)) m = now.sections.find((x) => !used.has(x.i) && Math.abs(x.i - o.i) <= 1 && !key(x));
    if (!m) { rows.push({ i: o.i, name: label(o), status: 'missing' }); continue; }
    used.add(m.i);
    const d = [];
    const near = (a, b, tol) => Math.abs((a || 0) - (b || 0)) <= tol;
    if (o.bg !== m.bg) d.push(['background', o.bg, m.bg]);
    ['top', 'bottom'].forEach((side, k) => { const a = o.pad[k === 0 ? 0 : 2], b = m.pad[k === 0 ? 0 : 2]; if (!near(a, b, Math.max(4, a * 0.1))) d.push([`padding-${side}`, `${a}px`, `${b}px`]); });
    if (o.container && m.container && !near(o.container, m.container, 16)) d.push(['container width', `${o.container}px`, `${m.container}px`]);
    if (o.layout?.cols && o.layout.cols !== m.layout?.cols) d.push(['columns', o.layout.cols, m.layout?.cols || 1]);
    if (o.layout?.gap && m.layout?.gap && !near(o.layout.gap, m.layout.gap, 4)) d.push(['gap', `${o.layout.gap}px`, `${m.layout.gap}px`]);
    const oh = o.heads?.[0], mh = m.heads?.find((h) => norm(h.text).toLowerCase() === norm(oh?.text).toLowerCase()) || m.heads?.[0];
    if (oh && mh) {
      if (!near(oh.size, mh.size, 1)) d.push(['heading size', `${oh.size}px`, `${mh.size}px`]);
      if (oh.weight !== mh.weight) d.push(['heading weight', oh.weight, mh.weight]);
      if (oh.font.toLowerCase() !== mh.font.toLowerCase()) d.push(['heading font', oh.font, mh.font]);
      if (oh.lh !== 'normal' && mh.lh !== 'normal' && !near(oh.lh, mh.lh, 0.06)) d.push(['heading line height', oh.lh, mh.lh]);
      if (oh.color !== mh.color) d.push(['heading colour', oh.color, mh.color]);
    } else if (oh && !mh) d.push(['heading', oh.text, '(none)']);
    if (o.body && m.body && !near(o.body.size, m.body.size, 0.5)) d.push(['text size', `${o.body.size}px`, `${m.body.size}px`]);
    const ob = o.buttons?.[0], mb = m.buttons?.find((b) => norm(b.text).toLowerCase() === norm(ob?.text).toLowerCase()) || m.buttons?.[0];
    if (ob && mb) { if (ob.bg !== mb.bg) d.push(['button background', ob.bg, mb.bg]); if (!near(ob.radius, mb.radius, 1)) d.push(['button radius', `${ob.radius}px`, `${mb.radius}px`]); }
    else if (ob) d.push(['button', ob.text, '(none)']);
    if ((o.images?.length || 0) > (m.images?.length || 0)) d.push(['images', o.images.length, m.images?.length || 0]);
    rows.push({ i: o.i, j: m.i, name: label(o), status: d.length ? 'differs' : 'ok', diffs: d.slice(0, 8) });
  }
  const extra = now.sections.filter((x) => !used.has(x.i)).map((x) => ({ j: x.i, name: label(x) }));
  const ok = rows.filter((r) => r.status === 'ok').length;
  return { score: Math.round((ok / Math.max(1, rows.length)) * 100), rows, extra };
}
export const label = (s) => `${s.role}${s.heads?.[0]?.text ? ` “${s.heads[0].text.slice(0, 60)}”` : s.cls ? ` .${s.cls.split(' ')[0]}` : ''}`;

// Load a page ready to read: no consent banner clicked, every animation finished, lazy images loaded by a scroll.
async function open(browser, url, width) {
  const page = await browser.newPage();
  await page.setUserAgent(UA);
  await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
  // analytics, tag managers, chat and session-replay scripts change nothing in the design and keep the network busy
  await page.createCDPSession().then((c) => c.send('Network.setBlockedURLs', { urls: [...TRACKERS, ...MEDIA] })).catch(() => {});
  const resp = await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
  if (!resp) { await page.close().catch(() => {}); return null; }
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < Math.min(h, 12000); y += 700) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await new Promise((r) => setTimeout(r, 60)); }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForNetworkIdle({ idleTime: 400, timeout: 4000 }).catch(() => {});
  await page.addStyleTag({ content: '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important}' }).catch(() => {});
  await page.evaluate(settle).catch(() => {});
  return { page, status: resp.status() };
}

// Pictures of marked sections; fixed bars are let go after the header's own picture.
async function crops(page, sections, up, tag, pending) {
  const out = {}, mine = [];
  for (const s of sections) {
    if (!up.left()) break;
    const box = await page.evaluate((i, sl) => { const el = document.querySelector(`[data-cqk="${i}"]`) || (sl && document.querySelector(sl)); if (!el) return null; el.scrollIntoView({ block: 'start' }); const r = el.getBoundingClientRect(); return { x: 0, y: r.top + scrollY, w: innerWidth, h: r.height }; }, s.i, s.sel).catch(() => null);
    if (!box || box.h < 10) continue;
    await new Promise((r) => setTimeout(r, 120));
    try {
      const buf = Buffer.from(await page.screenshot({ type: 'jpeg', quality: 62, clip: { x: 0, y: box.y, width: box.w, height: Math.min(box.h, CROP_MAX), scale: box.w >= 1000 ? 0.75 : 1 }, captureBeyondViewport: true }));
      // desktop pictures at 960 px wide (4 Dec 2026): texts and layout stay legible (compared on Mailpool's sections) and
      // each costs the agent about 45% fewer image tokens; the exact values are in the outline anyway
      // the upload runs while the next section is pictured; the caller awaits them all before saving the kit
      const job = up.put(buf, `${tag}-${s.i}`).then((url) => { if (url) out[s.i] = url; }).catch(() => {});
      mine.push(job); if (pending) pending.push(job);
    } catch {}
    if (s.role === 'header') await page.evaluate(() => { for (const el of document.querySelectorAll('body *')) { const p = getComputedStyle(el).position; if (p === 'fixed' || p === 'sticky') el.style.setProperty('position', 'relative', 'important'); } }).catch(() => {});
  }
  await Promise.all(mine);
  return out;
}

// run jobs n at a time
async function pool(jobs, n) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => { while (i < jobs.length) { const j = jobs[i++]; await j().catch((e) => console.log(String(e?.message || e))); } }));
}

async function api(url, init = {}) {
  for (const wait of [0, 15000, 45000, 120000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try { const r = await fetch(url, { ...init, headers: { 'user-agent': 'CalqueAction', ...(init.headers || {}) } }); if (r.status === 403 || r.status === 429 || r.status >= 500) continue; return r; } catch {}
  }
  throw new Error(`Calque did not answer: ${url}`);
}

async function discover(site) {
  const out = new Set(['/']);
  try { const r = await fetch(site + '/sitemap.xml', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) }); if (r.ok) for (const m of (await r.text()).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) { try { const u = new URL(m[1]); if (u.host.replace(/^www\./, '') === new URL(site).host.replace(/^www\./, '')) out.add(u.pathname); } catch {} } } catch {}
  // 4 Dec 2026: the sitemap is not the whole site (Mailpool's legal pages were left out of it, so the agent never got a
  // task for them): the home page's own links are added (header, footer), and the 404 page when the site has one of its own
  const host = new URL(site).host.replace(/^www\./, '');
  try {
    const r = await fetch(site + '/', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) });
    if (r.ok) for (const m of (await r.text()).matchAll(/<a\b[^>]*\bhref=["']([^"'#]+)["']/gi)) { try { const u = new URL(m[1], site + '/'); if (u.host.replace(/^www\./, '') === host && /^https?:$/.test(u.protocol) && u.pathname.split('/').filter(Boolean).length <= 2) out.add(decodeURIComponent(u.pathname)); } catch {} }
  } catch {}
  try {
    const r = await fetch(`${site}/calque-missing-${Date.now().toString(36)}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) });
    const t = r.status === 404 && /html/i.test(r.headers.get('content-type') || '') ? await r.text() : '';
    if (t.length > 2000 && /<(h1|h2|p)\b/i.test(t)) out.add('/404');
  } catch {}
  return [...out];
}

async function main() {
  const apiBase = process.env.KIT_API, runner = process.env.KIT_RUNNER, auth = { authorization: `Bearer ${runner}` };
  // KIT_LOCAL=<folder>: a trial run without Calque (info from KIT_SOURCE, KIT_MODE, KIT_PAGE, KIT_TARGET; files written there)
  const local = process.env.KIT_LOCAL;
  const fs = local ? await import('node:fs') : null;
  let info;
  if (local) info = { mode: process.env.KIT_MODE || 'kit', source: process.env.KIT_SOURCE, page: process.env.KIT_PAGE, target: process.env.KIT_TARGET, paths: (process.env.KIT_PATHS || '').split(',').filter(Boolean), outline: process.env.KIT_MODE === 'check' ? JSON.parse(fs.readFileSync(`${local}/kit.json`, 'utf8')).kit.pages.find((p) => p.path === process.env.KIT_PAGE) : null, uploads: Array.from({ length: 400 }, (_, i) => ({ pathname: `${i}.jpg` })) };
  else { const r0 = await api(`${apiBase}/api/rebuild/kit`, { headers: auth }); if (!r0.ok) throw new Error(`info: ${r0.status}`); info = await r0.json(); }
  const { default: puppeteer } = await import('puppeteer-core');
  const put = local ? null : (await import('@vercel/blob')).put;
  const slots = [...(info.uploads || [])];
  const up = { left: () => slots.length, put: async (buf, name) => { const s = slots.shift(); if (!s) return null; if (local) { fs.writeFileSync(`${local}/${name}.jpg`, buf); return `${name}.jpg`; } return (await put(s.pathname, buf, { access: 'public', token: s.clientToken, contentType: 'image/jpeg', addRandomSuffix: true })).url; } };
  const browser = await puppeteer.launch({ executablePath: process.env.CALQUE_CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const t0 = Date.now(), budget = 22 * 60000;
  try {
    if (info.mode === 'check') {
      const old = info.outline; if (!old) throw new Error('no outline for this page');
      const url = info.target.replace(/\/$/, '') + info.page;
      const o = await open(browser, url, W); if (!o) { await post({ check: { error: `${url} did not load` } }); return; }
      const now = { path: info.page, ...(await o.page.evaluate(outline, MAX_SECTIONS + 4)) };
      const res = compareOutline(old, now);
      // pictures of the new site's sections that differ, next to the old ones
      const bad = res.rows.filter((x) => x.status === 'differs').slice(0, 8);
      const shots = await crops(o.page, bad.map((x) => ({ i: x.j, sel: now.sections.find((s) => s.i === x.j)?.sel, role: '' })), up, 'new');
      for (const x of bad) { x.new = shots[x.j]; x.old = old.sections.find((s) => s.i === x.i)?.crop; }
      for (const x of res.rows.filter((r) => r.status === 'missing')) x.old = old.sections.find((s) => s.i === x.i)?.crop;
      await post({ check: { status: o.status, ...res } });
      console.log(`check ${info.page}: ${res.score}% of sections match`);
      return;
    }
    // kit
    const site = info.source.replace(/\/$/, '');
    const paths = info.paths?.length ? info.paths : await discover(site);
    const { pages: list, templates, locales, text } = pickPages(paths);
    // 4 Dec 2026, faster: 4 pages at a time; the 1280 pictures taken on the first load (no second load); a block
    // repeated across pages (same key) pictured once and its pictures copied to its twins; uploads in parallel.
    const byIndex = new Array(list.length), measures = [], cssUrls = new Set(), claimed = new Map(), uploads = [];
    const claim = (s, k) => { if (!s.key || s.key.length < 8) return true; const id = `${k}:${s.key}`; if (claimed.has(id)) return false; claimed.set(id, s); return true; };
    let read = 0;
    // the old site's interactions, read once from the home page's scripts (4 Dec 2026), so each page's effects can be
    // placed in their section while the page is open (a shared block's task then carries its own effects)
    const homeHtml = await fetch(site + '/', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) }).then((r) => (r.ok ? r.text() : '')).catch(() => '');
    const ix = /data-wf-page|website-files\.com|webflow/i.test(homeHtml) ? await readIx(site + '/', homeHtml).catch(() => null) : null;
    const animOfPage = new Map();
    await tell('pages', 0, list.length);
    await pool(list.map((path, idx) => async () => {
      if (Date.now() - t0 > budget) return;
      const o = await open(browser, site + path, W); if (!o) { console.log(`${path}: did not load`); read++; return; }
      try {
        const ol = await o.page.evaluate(outline, MAX_SECTIONS);
        measures.push(await o.page.evaluate(measure).catch(() => ({})));
        for (const h of await o.page.evaluate(() => [...document.querySelectorAll('link[rel~="stylesheet"]')].map((l) => l.href)).catch(() => [])) cssUrls.add(h);
        const p = { path, status: o.status, ...ol };
        // its animations, each with the sections that hold the element it starts from (data-cqk set by outline)
        const html = await fetch(site + path, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) }).then((r) => (r.ok ? r.text() : '')).catch(() => '');
        const a = html ? withCode(webflowFx(ix, html) || animOf(html), codeOf(html)) : null;
        if (a?.fx?.length) {
          // the element itself when the interaction names it (data-w-id), else its class
          const sels = a.fx.map((g) => (g.wids?.length ? g.wids.map((w) => `[data-w-id="${w}"]`).join(',') : String(g.sel || '').split(' → ')[0].split(',')[0].trim()));
          const secs = await o.page.evaluate((list) => list.map((q) => { if (!/^[.#\w[]/.test(q)) return []; let els = []; try { els = [...document.querySelectorAll(q)]; } catch { return []; } return [...new Set(els.map((e) => e.closest('[data-cqk]')?.getAttribute('data-cqk')).filter((x) => x != null).map(Number))].slice(0, 6); }), sels).catch(() => []);
          a.fx.forEach((g, k) => { if (secs[k]?.length) g.sec = secs[k]; delete g.wids; });
        }
        if (a && (a.fx?.length || a.code)) animOfPage.set(path, { html: !!html, a });
        const want = p.sections.filter((x) => claim(x, 'crop'));
        if (want.length && up.left()) { const got = await crops(o.page, want, up, `crop-${path.replace(/\W+/g, '-')}`, uploads); for (const x of want) if (got[x.i]) x.crop = got[x.i]; }
        byIndex[idx] = p;
        console.log(`${path}: ${ol.sections.length} sections`);
      } finally { await o.page.close().catch(() => {}); read++; await tell('pages', read, list.length); }
    }), 4);
    // a page that answers an error is not part of the site to rebuild (Mailpool: /security and others behind a password,
    // 401), except the 404 page, which is read on purpose
    const pages = byIndex.filter(Boolean).filter((p) => !(p.status >= 400) || p.path === '/404');
    const skipped = byIndex.filter(Boolean).filter((p) => p.status >= 400 && p.path !== '/404').map((p) => ({ path: p.path, status: p.status }));
    const shared = sharedOf(pages, locales.map((l) => l.folder));
    // mobile pictures (375 px), same rule: each repeated block once
    let pictured = 0;
    await tell('pictures', 0, pages.length);
    await pool(pages.map((p) => async () => {
      try {
        if (Date.now() - t0 > budget || !up.left()) return;
        const want = p.sections.filter((x) => claim(x, 'mobile'));
        if (!want.length) return;
        const o = await open(browser, site + p.path, MW); if (!o) return;
        try { const got = await crops(o.page, want.map((x) => ({ ...x, i: -1 - x.i })), up, `mobile-${p.path.replace(/\W+/g, '-')}`, uploads); for (const x of want) { const g = got[-1 - x.i]; if (g) x.mobile = g; } }
        finally { await o.page.close().catch(() => {}); }
      } finally { pictured++; await tell('pictures', pictured, pages.length); }
    }), 4);
    await Promise.all(uploads);
    // twins of a repeated block get its pictures
    for (const p of pages) for (const x of p.sections) for (const k of ['crop', 'mobile']) { if (x[k] || !x.key || x.key.length < 8) continue; const src = claimed.get(`${k}:${x.key}`); if (src?.[k]) x[k] = src[k]; }
    await tell('plan', 0, 0);
    const css = await readCss([...cssUrls], site);
    const tokens = tokensOf(measures, css);
    for (const p of pages) for (const s of p.sections) { delete s.key; delete s.html; }
    // the services the old site loads, read from its pages as served (the browser blocked them for the pictures)
    // and their animations (4 Dec 2026, Mailpool: the home page's dashboard grows from 80% as it scrolls in, a Webflow
    // interaction the kit never mentioned since the pictures freeze every animation, so the rebuilt site had none):
    // Webflow's published interactions read once (readIx) and matched per page (ixFor), else what the HTML says
    // (animOf: Framer appear effects, AOS, own @keyframes). Same shape as the migration's report.anim.
    const scripts = [], anim = [];
    const htmls = await Promise.all(pages.slice(0, 6).map((p) => fetch(new URL(p.path, site), { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) }).then((r) => r.ok ? r.text() : '').catch(() => '')));
    for (const html of htmls) for (const x of scriptsOf(html)) { const y = scripts.find((z) => z.id === x.id); if (!y) scripts.push(x); else for (const i of x.ids) if (!y.ids.includes(i)) y.ids.push(i); }
    // pages with the same effects in the same sections are one group (same shape as the migration's report.anim)
    for (const p of pages) {
      const a = animOfPage.get(p.path)?.a; if (!a) continue;
      const key = JSON.stringify({ fx: a.fx, code: a.code }), same = anim.find((x) => x.key === key);
      if (same) same.paths.push(p.path); else anim.push({ key, by: a.by, fx: a.fx || [], code: a.code, paths: [p.path] });
    }
    for (const x of anim) delete x.key;
    // the site's icons, from the home page's head (4 Dec 2026, Mailpool's rebuilt site had none)
    const icons = iconsOf((/<head[\s\S]*?<\/head>/i.exec(homeHtml) || [homeHtml])[0], site + '/');
    const kit = { at: new Date().toISOString(), source: site, pages, shared, templates, tokens, locales, text, skipped, scripts, anim, cssMotion: css.motion, icons };
    const tasks = tasksOf(pages, shared, templates, locales, text, scripts);
    await post({ kit, tasks });
    console.log(`kit: ${pages.length} pages, ${shared.length} shared blocks, ${pages.reduce((n, p) => n + p.sections.filter((s) => s.crop).length, 0)} crops, ${tasks.length} tasks`);
  } catch (e) {
    await post(info.mode === 'check' ? { check: { error: String(e.message || e).slice(0, 200) } } : { kit: { error: String(e.message || e).slice(0, 200) }, tasks: [] }).catch(() => {});
    throw e;
  } finally { await browser.close().catch(() => {}); }

  // where the run is, for the wizard's bar (never fails the run)
  async function tell(phase, done, total) {
    if (local) return;
    // one try, 5 s at most: api() retries for minutes, which would stall the reading for a progress note
    await fetch(`${apiBase}/api/rebuild/kit`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json', 'user-agent': 'CalqueAction' }, body: JSON.stringify({ progress: { phase, done, total } }), signal: AbortSignal.timeout(5000) }).catch(() => null);
  }
  async function post(body) {
    if (local) { fs.writeFileSync(`${local}/${body.check ? 'check' : 'kit'}.json`, JSON.stringify(body, null, 1)); return; }
    const r = await api(`${apiBase}/api/rebuild/kit`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`upload: ${r.status} ${await r.text().catch(() => '')}`);
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()) && (process.env.KIT_RUNNER || process.env.KIT_LOCAL)) main().catch((e) => { console.error(e.message); process.exit(1); });
