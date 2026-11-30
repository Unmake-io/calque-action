// Migration inventory (29 Nov 2026): every URL of a site read with plain HTTP, no browser, so a whole site costs
// seconds, not minutes. Used to compare a site being left (Webflow, Framer, WordPress…) with the coded site that
// replaces it: status and redirects, title, description, canonical, robots, H1, structured data, share image, words,
// images without alt text and forms, per URL.
//   source: finds the URLs (robots.txt and sitemaps, else links from the home page), then reads each one.
//   target: reads the source's paths on the new site, following redirects by hand to record them.
// Runs on Calque's runner (.github/workflows/migration.yml): MIG_API, MIG_RUNNER (a one-run token), MIG_WHICH, MIG_SITE,
// MIG_CAP. The functions are exported for tests.

const UA = 'Mozilla/5.0 (compatible; CalqueBot/1.0; +https://getcalque.com)';
const TIMEOUT = 15000;

const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
const clean = (s, n = 300) => decode(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, n);
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? decode(m[2] ?? m[3] ?? m[4] ?? '') : null; };
const metaTags = (html) => html.match(/<meta\b[^>]*>/gi) || [];
const meta = (html, key, val) => { for (const t of metaTags(html)) if ((attr(t, key) || '').toLowerCase() === val) return attr(t, 'content'); return null; };
// FNV-1a: a short fingerprint of the visible text, to tell "same words" from "changed words" without storing them.
const hash = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); };

export function normPath(u, base) {
  try { const x = new URL(u, base); x.hash = ''; x.search = ''; return x.pathname.replace(/\/{2,}/g, '/') || '/'; } catch { return null; }
}
const sameSite = (a, b) => { try { const h = (u) => new URL(u).hostname.replace(/^www\./, ''); return h(a) === h(b); } catch { return false; } };

// Animations of the old page (30 Nov 2026, Framer migration test: the rebuilt site had none of them). What the HTML
// says: Framer's appear effects (a JSON of start state and transition per appear id, on the elements that carry the
// id), Webflow's scroll interactions (the start state written inline on elements with data-w-id; their timing stays in
// the Designer), AOS and sal.js attributes. Grouped by identical values, with how many elements use each. Scroll,
// hover and ticker effects are only in the builders' scripts: the gaps say where to read them.
const num = (v) => (v == null || v === '' || isNaN(+v) ? null : +v);
function framerFrom(i = {}) {
  const f = {};
  if (i.opacity != null && i.opacity < 0.99) f.opacity = +(+i.opacity).toFixed(2) <= 0.01 ? 0 : +(+i.opacity).toFixed(2);
  for (const k of ['x', 'y', 'rotate', 'rotateX', 'rotateY', 'skewX', 'skewY']) if (num(i[k])) f[k] = +i[k];
  if (i.scale != null && Math.abs(i.scale - 1) > 0.001) f.scale = +i.scale;
  if (typeof i.filter === 'string' && i.filter !== 'none') f.filter = i.filter.slice(0, 40);
  return f;
}
function webflowFrom(style) {
  const f = {}, op = /(?:^|;)\s*opacity\s*:\s*([\d.]+)/i.exec(style);
  if (op && +op[1] < 0.99) f.opacity = +op[1];
  const t = /translate3d\(\s*([-\d.]+)(px|%|vw|vh|rem|em)?\s*,\s*([-\d.]+)(px|%|vw|vh|rem|em)?/i.exec(style);
  if (t) { if (+t[1]) f.x = t[2] && t[2] !== 'px' ? t[1] + t[2] : +t[1]; if (+t[3]) f.y = t[4] && t[4] !== 'px' ? t[3] + t[4] : +t[3]; }
  const sc = /scale3d\(\s*([\d.]+)/i.exec(style); if (sc && Math.abs(+sc[1] - 1) > 0.001) f.scale = +sc[1];
  const r = /rotateZ\(\s*([-\d.]+)deg/i.exec(style); if (r && +r[1]) f.rotate = +r[1];
  const bl = /filter\s*:\s*(blur\([^)]*\))/i.exec(style); if (bl) f.filter = bl[1];
  return Object.keys(f).length ? f : null;
}
export function animOf(html) {
  const groups = new Map(); let by = null;
  const add = (g) => { const k = JSON.stringify(g); const x = groups.get(k); if (x) x.n++; else groups.set(k, { ...g, n: 1 }); };
  const fj = /<script\b[^>]*id\s*=\s*["']__framer__appearAnimationsContent["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  let data = null; if (fj) { try { data = JSON.parse(fj[1]); } catch { data = null; } }
  if (data) {
    by = 'framer';
    for (const m of html.matchAll(/\sdata-framer-appear-id\s*=\s*["']([^"']+)["']/g)) {
      const d = data[m[1]], v = d && (d.default || Object.values(d)[0]);
      if (!v) continue;
      const t = v.animate?.transition || v.transition || {}, g = { from: framerFrom(v.initial) };
      if (t.type === 'spring') { g.t = 'spring'; for (const k of ['stiffness', 'damping', 'mass', 'bounce']) if (num(t[k]) != null) g[k] = +t[k]; if (num(t.duration) != null) g.d = +t.duration; }
      else { if (num(t.duration) != null) g.d = +t.duration; if (Array.isArray(t.ease)) g.e = t.ease.map(Number); else if (typeof t.ease === 'string') g.e = t.ease; }
      if (num(t.delay)) g.dl = +t.delay;
      add(g);
    }
  }
  if (!groups.size && /\sdata-w-id\s*=/.test(html)) {
    by = 'webflow';
    for (const m of html.matchAll(/<[a-z][a-z0-9]*\b[^>]*\sdata-w-id\s*=[^>]*>/gi)) { const f = webflowFrom(attr(m[0], 'style') || ''); if (f) add({ from: f }); }
  }
  if (!groups.size && /\sdata-(aos|sal)\s*=/.test(html)) {
    for (const m of html.matchAll(/<[a-z][a-z0-9]*\b[^>]*\sdata-(aos|sal)\s*=[^>]*>/gi)) {
      const lib = m[1]; by = lib === 'aos' ? 'aos' : 'sal';
      const g = { effect: (attr(m[0], `data-${lib}`) || '').slice(0, 30) };
      const d = num(attr(m[0], lib === 'aos' ? 'data-aos-duration' : 'data-sal-duration')), dl = num(attr(m[0], lib === 'aos' ? 'data-aos-delay' : 'data-sal-delay')), e = attr(m[0], lib === 'aos' ? 'data-aos-easing' : 'data-sal-easing');
      if (d != null) g.d = d / 1000; if (dl) g.dl = dl / 1000; if (e) g.e = e.slice(0, 30);
      add(g);
    }
  }
  const fx = [...groups.values()].sort((a, b) => b.n - a.n);
  const n = fx.reduce((k, g) => k + g.n, 0);
  return n ? { by, n, fx: fx.slice(0, 6) } : null;
}

// Animation code the old page carries itself (Webflow embeds, Framer custom code, WordPress themes): @keyframes and
// the rules that play them in its inline styles, animation libraries it loads, and inline scripts that drive motion
// (GSAP ScrollTrigger, IntersectionObserver, a class added on scroll). Exact, since it is the code: the agent ports it.
const LIBS = /\b(gsap|ScrollTrigger|SplitText|lottie|anime(?:\.min)?\.js|aos|sal(?:\.min)?\.js|locomotive-scroll|lenis|swiper|splitting|three(?:\.min)?\.js|barba|scrollreveal|rellax|typed)\b/i;
const withCode = (a, code) => (code ? { ...(a || { by: null, n: 0, fx: [] }), code } : a);
export function codeOf(html) {
  const css = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
  const kf = [...new Set([...css.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)/g)].map((m) => m[1]))];
  const rules = [];
  if (kf.length) for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const a = /(?:^|;)\s*animation\s*:\s*([^;]+)/i.exec(m[2]) || /(?:^|;)\s*animation-name\s*:\s*([^;]+)/i.exec(m[2]);
    if (!a || !kf.some((k) => a[1].includes(k))) continue;
    const dl = /(?:^|;)\s*animation-delay\s*:\s*([^;]+)/i.exec(m[2]);
    const r = { s: m[1].trim().replace(/\s+/g, ' ').slice(0, 80), a: a[1].trim().slice(0, 70) + (dl ? ` delay ${dl[1].trim()}` : '') };
    if (!rules.some((x) => x.s === r.s && x.a === r.a)) rules.push(r);
    if (rules.length >= 15) break;
  }
  const libs = [...new Set([...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*["']([^"']+)["']/gi)].map((m) => (LIBS.exec(m[1].split('/').pop() || '') || LIBS.exec(m[1]) || [])[1]).filter(Boolean).map((x) => x.replace(/(\.min)?\.js$/, '')))];
  const js = [...html.matchAll(/<script\b(?![^>]*\ssrc)(?![^>]*type\s*=\s*["']?(?:application\/(?:ld\+)?json|framer\/))[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).filter((t) => /gsap|ScrollTrigger|IntersectionObserver|\.animate\(|requestAnimationFrame|classList\.(add|toggle)\(\s*["'](visible|is-visible|active|in-view|show|animate)/.test(t));
  const triggers = [...new Set(js.flatMap((t) => [...t.matchAll(/trigger\s*:\s*["']([^"']+)["']/g)].map((m) => m[1])))].slice(0, 8);
  if (!kf.length && !libs.length && !js.length) return null;
  const o = {};
  if (kf.length) { o.keyframes = kf.slice(0, 20); if (rules.length) o.rules = rules; }
  if (libs.length) o.libs = libs;
  if (js.length) { o.scripts = js.length; o.chars = js.reduce((n, t) => n + t.length, 0); if (triggers.length) o.triggers = triggers; }
  return o;
}

// Webflow interactions (30 Nov 2026): the site's published interactions (IX2) are inlined in its webflow*.js as a JS
// object literal: events (trigger, target element "pageId|elementId" or class, offset) and action lists (an initial
// state, then steps with property, value, duration, delay, easing). Read once per site with a small literal reader (no
// eval), then matched to each page by its data-wf-page id and its elements' data-w-id.
// Safe reader for the JS object literal Webflow inlines (unquoted keys, !0/!1, hex numbers): no eval.
function readLiteral(src, i = 0) {
  const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
  const val = () => {
    ws(); const c = src[i];
    if (c === '{') { i++; const o = {}; ws(); if (src[i] === '}') { i++; return o; } for (;;) { ws(); let k; if (src[i] === '"' || src[i] === "'") k = str(); else { const m = /^[A-Za-z_$][\w$]*|^\d+/.exec(src.slice(i, i + 200)); if (!m) throw new Error('key at ' + i); k = m[0]; i += k.length; } ws(); if (src[i++] !== ':') throw new Error(': at ' + i); o[k] = val(); ws(); if (src[i] === ',') { i++; ws(); if (src[i] === '}') { i++; return o; } continue; } if (src[i] === '}') { i++; return o; } throw new Error('} at ' + i); } }
    if (c === '[') { i++; const a = []; ws(); if (src[i] === ']') { i++; return a; } for (;;) { a.push(val()); ws(); if (src[i] === ',') { i++; ws(); if (src[i] === ']') { i++; return a; } continue; } if (src[i] === ']') { i++; return a; } throw new Error('] at ' + i); } }
    if (c === '"' || c === "'") return str();
    if (src.startsWith('!0', i)) { i += 2; return true; } if (src.startsWith('!1', i)) { i += 2; return false; }
    if (src.startsWith('true', i)) { i += 4; return true; } if (src.startsWith('false', i)) { i += 5; return false; }
    if (src.startsWith('null', i)) { i += 4; return null; } if (src.startsWith('void 0', i)) { i += 6; return null; }
    const m = /^-?(0x[0-9a-f]+|\d*\.?\d+(e[-+]?\d+)?)/i.exec(src.slice(i, i + 40)); if (m) { i += m[0].length; return Number(m[0]); }
    throw new Error('value at ' + i + ': ' + src.slice(i, i + 20));
  };
  const str = () => { const q = src[i++]; let s = ''; while (i < src.length && src[i] !== q) { if (src[i] === '\\') { const n = src[i + 1]; if (n === 'u') { s += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16)); i += 6; continue; } s += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[n] ?? n; i += 2; continue; } s += src[i++]; } i++; return s; };
  const v = val(); return { value: v, end: i };
}

const WF_EASE = { ease: [0.25, 0.1, 0.25, 1], easeIn: [0.42, 0, 1, 1], easeOut: [0, 0, 0.58, 1], easeInOut: [0.42, 0, 0.58, 1], inQuad: [0.11, 0, 0.5, 0], outQuad: [0.5, 1, 0.89, 1], inOutQuad: [0.45, 0, 0.55, 1], inCubic: [0.32, 0, 0.67, 0], outCubic: [0.33, 1, 0.68, 1], inOutCubic: [0.65, 0, 0.35, 1], inQuart: [0.5, 0, 0.75, 0], outQuart: [0.25, 1, 0.5, 1], inOutQuart: [0.76, 0, 0.24, 1], inQuint: [0.64, 0, 0.78, 0], outQuint: [0.22, 1, 0.36, 1], inOutQuint: [0.83, 0, 0.17, 1], inSine: [0.12, 0, 0.39, 0], outSine: [0.61, 1, 0.88, 1], inOutSine: [0.37, 0, 0.63, 1], inExpo: [0.7, 0, 0.84, 0], outExpo: [0.16, 1, 0.3, 1], inOutExpo: [0.87, 0, 0.13, 1], inCirc: [0.55, 0, 1, 0.45], outCirc: [0, 0.55, 0.45, 1], inOutCirc: [0.85, 0, 0.15, 1], inBack: [0.36, 0, 0.66, -0.56], outBack: [0.34, 1.56, 0.64, 1], inOutBack: [0.68, -0.6, 0.32, 1.6] };
const WF_ON = { SCROLL_INTO_VIEW: 'scrolled into view', SCROLL_OUT_OF_VIEW: 'scrolled out of view', PAGE_START: 'page load', PAGE_FINISH: 'page loaded', MOUSE_OVER: 'hover', MOUSE_OUT: 'hover end', MOUSE_CLICK: 'click', MOUSE_SECOND_CLICK: 'second click', MOUSE_MOVE: 'mouse move (tied to the cursor)', SCROLLING_IN_VIEW: 'while scrolling in view (tied to scroll)', PAGE_SCROLL: 'page scroll (tied to scroll)', TAB_ACTIVE: 'tab active', NAVBAR_OPEN: 'menu open', NAVBAR_CLOSE: 'menu close', DROPDOWN_OPEN: 'dropdown open', DROPDOWN_CLOSE: 'dropdown close' };
const unitOf = (v, u) => (u && u !== 'px' && u !== 'deg' && u !== '' ? `${v}${u}` : v);
function wfProps(item) {
  const c = item.config || {}, o = {};
  switch (item.actionTypeId) {
    case 'STYLE_OPACITY': o.opacity = c.value; break;
    case 'TRANSFORM_MOVE': if (c.xValue != null) o.x = unitOf(c.xValue, c.xUnit); if (c.yValue != null) o.y = unitOf(c.yValue, c.yUnit); if (c.zValue) o.z = unitOf(c.zValue, c.zUnit); break;
    case 'TRANSFORM_SCALE': if (c.xValue === c.yValue) o.scale = c.xValue; else { if (c.xValue != null) o.scaleX = c.xValue; if (c.yValue != null) o.scaleY = c.yValue; } break;
    case 'TRANSFORM_ROTATE': if (c.zValue != null) o.rotate = c.zValue; if (c.xValue) o.rotateX = c.xValue; if (c.yValue) o.rotateY = c.yValue; break;
    case 'TRANSFORM_SKEW': if (c.xValue) o.skewX = c.xValue; if (c.yValue) o.skewY = c.yValue; break;
    case 'STYLE_FILTER': for (const f of c.filters || []) o[f.type] = `${f.value}${f.unit || (f.type === 'blur' ? 'px' : f.type === 'hue-rotate' ? 'deg' : '%')}`; break;
    case 'STYLE_SIZE': if (c.widthValue != null || c.widthUnit === 'AUTO') o.width = c.widthUnit === 'AUTO' ? 'auto' : `${c.widthValue}${c.widthUnit || 'px'}`; if (c.heightValue != null || c.heightUnit === 'AUTO') o.height = c.heightUnit === 'AUTO' ? 'auto' : `${c.heightValue}${c.heightUnit || 'px'}`; break;
    case 'STYLE_BACKGROUND_COLOR': case 'STYLE_TEXT_COLOR': case 'STYLE_BORDER': o[item.actionTypeId === 'STYLE_TEXT_COLOR' ? 'color' : item.actionTypeId === 'STYLE_BORDER' ? 'borderColor' : 'background'] = `rgba(${c.rValue},${c.gValue},${c.bValue},${c.aValue ?? 1})`; break;
    case 'GENERAL_DISPLAY': o.display = c.value; break;
    case 'PLUGIN_LOTTIE': o.lottie = c.value; break;
    default: return null;
  }
  return o;
}
const wfTarget = (t) => !t ? '' : t.selector ? `${t.selector}${t.useEventTarget === 'CHILDREN' ? ' inside it' : t.useEventTarget === 'SIBLINGS' ? ' next to it' : t.useEventTarget === 'PARENT' ? ' around it' : ''}` : '';
export function parseIx(js) {
  const k = js.indexOf('ix2").init(');
  if (k < 0) return null;
  try { const v = readLiteral(js, k + 11).value; return v && v.events ? { events: v.events, actionLists: v.actionLists || {} } : null; } catch { return null; }
}
// The page's interactions as effects: trigger, the element (its first class), start state, end state and timing.
export function ixFor(ix, html) {
  if (!ix) return null;
  const pageId = attr((/<html\b[^>]*>/i.exec(html) || [''])[0], 'data-wf-page');
  const wids = new Map();
  for (const m of html.matchAll(/<[a-z][a-z0-9]*\b[^>]*\sdata-w-id\s*=\s*["']([^"']+)["'][^>]*>/gi)) if (!wids.has(m[1])) wids.set(m[1], ((attr(m[0], 'class') || '').trim().split(/\s+/)[0]) || m[0].slice(1, m[0].search(/[\s>]/)));
  const groups = new Map();
  for (const e of Object.values(ix.events)) {
    const t = e.target || {}; let label = null;
    if (t.appliesTo === 'ELEMENT' || t.appliesTo === 'TRIGGER_ELEMENT') { const [pg, el] = String(t.id || '').split('|'); if (el ? pg !== pageId || !wids.has(el) : !wids.has(pg)) continue; label = '.' + (wids.get(el || pg) || 'element'); }
    else if (t.appliesTo === 'PAGE') { if (t.id !== pageId) continue; label = 'the page'; }
    else if (t.appliesTo === 'CLASS' && t.selector) { const cls = t.selector.replace(/^\./, '').split(/[\s.:]/)[0]; if (!new RegExp(`class\\s*=\\s*["'][^"']*\\b${cls.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`).test(html)) continue; label = t.selector; }
    else continue;
    const list = ix.actionLists[e.action?.config?.actionListId]; if (!list) continue;
    const g = { on: WF_ON[e.eventTypeId] || e.eventTypeId.toLowerCase(), sel: label };
    if (e.eventTypeId === 'SCROLL_INTO_VIEW' && e.config?.scrollOffsetValue) g.offset = `${e.config.scrollOffsetValue}${e.config.scrollOffsetUnit || '%'}`;
    if (list.continuousParameterGroups?.length) {
      // Tied to scroll or the cursor: the first and last keyframes.
      const kf = list.continuousParameterGroups[0].continuousActionGroups || [];
      const a = kf[0], b = kf[kf.length - 1], read = (grp) => Object.assign({}, ...(grp?.actionItems || []).map(wfProps).filter(Boolean));
      g.from = read(a); g.to = read(b); if (a && b) g.range = `${a.keyframe}% → ${b.keyframe}%`;
    } else {
      const groupsL = list.actionItemGroups || [], first = list.useFirstGroupAsInitialState ? groupsL[0] : null, steps = first ? groupsL.slice(1) : groupsL;
      if (first) g.from = Object.assign({}, ...(first.actionItems || []).map(wfProps).filter(Boolean));
      g.to = Object.assign({}, ...steps.flatMap((s) => s.actionItems || []).map(wfProps).filter(Boolean));
      const it = steps.flatMap((s) => s.actionItems || []).find((x) => wfProps(x) && x.config?.duration);
      if (it) { const c = it.config; g.d = +(c.duration / 1000).toFixed(2); if (c.delay) g.dl = +(c.delay / 1000).toFixed(2); if (c.easing) g.e = WF_EASE[c.easing] || c.easing; const ts = wfTarget(c.target); if (ts) g.sel += ` → ${ts}`; }
      if (steps.length > 1) g.steps = steps.length;
    }
    // Menus, dropdowns and tabs are behaviour the new site builds as components; a step that only shows or hides is not an animation.
    if (/^(NAVBAR|DROPDOWN|TAB)_/.test(e.eventTypeId)) continue;
    if (![...Object.keys(g.to || {}), ...Object.keys(g.from || {})].some((k) => k !== 'display')) continue;
    const key = JSON.stringify(g); const x = groups.get(key); if (x) x.n++; else groups.set(key, { ...g, n: 1 });
  }
  // Effects that play by themselves first (load, scroll), then the ones a visitor triggers.
  const rank = (g) => (/load|scroll/.test(g.on) ? 0 : 1);
  const fx = [...groups.values()].sort((a, b) => rank(a) - rank(b) || b.n - a.n);
  const n = fx.reduce((k, g) => k + g.n, 0);
  return n ? { by: 'webflow', n, fx: fx.slice(0, 12) } : null;
}
// The site's interactions, from the webflow*.js files its home page loads (the one holding ix2's init).
export async function readIx(site, html) {
  const urls = [...new Set([...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*["']([^"']*\/js\/webflow[^"']*\.js)["']/gi)].map((m) => { try { return new URL(decode(m[1]), site).href; } catch { return null; } }).filter(Boolean))].slice(0, 6);
  for (const u of urls.reverse()) { try { const r = await get(u, '*/*'); if (r.status !== 200) continue; const ix = parseIx(await r.text()); if (ix) return ix; } catch {} }
  return null;
}

// What a page says, from its HTML. Body text skips scripts, styles, nav and footer, so menus do not count as content.
export function extract(html, url = 'https://x.invalid/', ix = null) {
  const head = (/<head[\s\S]*?<\/head>/i.exec(html) || [html])[0];
  const body = (/<body[\s\S]*<\/body>/i.exec(html) || [html])[0];
  const canonicalTag = (head.match(/<link\b[^>]*>/gi) || []).find((t) => (attr(t, 'rel') || '').toLowerCase().split(/\s+/).includes('canonical'));
  const ld = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const walk = (x) => { if (Array.isArray(x)) return x.forEach(walk); if (x && typeof x === 'object') { if (x['@type']) [].concat(x['@type']).forEach((t) => ld.push(String(t))); if (x['@graph']) walk(x['@graph']); } }; walk(JSON.parse(m[1].trim())); } catch { /* broken JSON-LD counts as none */ }
  }
  const text = clean(body.replace(/<(script|style|noscript|svg|nav|footer|template)\b[\s\S]*?<\/\1>/gi, ' '), 200000);
  // Words of the content itself: text in headings, paragraphs, list items, quotes and cells, outside nav, header and
  // footer. Builders put menus and category lists in plain divs and links (Webflow's w-dyn lists), which would
  // otherwise count as content and make every page of the new site look shorter.
  const scope = ((/<main\b[\s\S]*<\/main>/i.exec(body) || [body])[0]).replace(/<(script|style|noscript|svg|nav|footer|header|template|form)\b[\s\S]*?<\/\1>/gi, ' ');
  const prose = [...scope.matchAll(/<(p|h[1-6]|li|blockquote|td|dd|figcaption)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => clean(m[2], 4000)).filter(Boolean).join(' ');
  const imgs = body.match(/<img\b[^>]*>/gi) || [];
  const abs = (u) => { try { return u && !/^(data|blob|javascript|mailto|tel):/i.test(u) ? new URL(u.trim(), url).href : null; } catch { return null; } };
  const own = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  // Assets loaded from other hosts (images, stylesheets, scripts, fonts, video): a site moved to code must not keep
  // loading them from the old builder's CDN, which goes away with the old plan. Counted per host, one sample each.
  const assetUrls = [];
  const firstOf = (srcset) => (srcset || '').split(',').map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
  for (const t of imgs) { assetUrls.push(attr(t, 'src'), attr(t, 'data-src'), ...firstOf(attr(t, 'srcset'))); }
  for (const t of body.match(/<(source|video|audio|iframe)\b[^>]*>/gi) || []) { if (/^<iframe/i.test(t)) continue; assetUrls.push(attr(t, 'src'), attr(t, 'poster'), ...firstOf(attr(t, 'srcset'))); }
  for (const t of html.match(/<link\b[^>]*>/gi) || []) if (/(^|\s)(stylesheet|icon|apple-touch-icon|preload|modulepreload|manifest)(\s|$)/i.test(attr(t, 'rel') || '')) assetUrls.push(attr(t, 'href'));
  for (const t of html.match(/<script\b[^>]*\ssrc\s*=[^>]*>/gi) || []) assetUrls.push(attr(t, 'src'));
  for (const m of body.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) assetUrls.push(decode(m[2]));
  const ahosts = {}, asample = {};
  for (const u of assetUrls.map(abs).filter(Boolean)) { const h = new URL(u).hostname; if (h === own) continue; ahosts[h] = (ahosts[h] || 0) + 1; if (!asample[h]) asample[h] = u.slice(0, 200); }
  // Forms: where each one sends (action), whether it relies on the old builder's handler, and its fields' names.
  const fset = [];
  for (const m of body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    if (fset.length >= 5) break;
    const tag = '<form' + m[1] + '>', inner = m[2], action = attr(tag, 'action'), cls = attr(tag, 'class') || '';
    const a = action && !/^(#|javascript:)/i.test(action.trim()) ? abs(action) : null;
    const dep = /\sdata-wf-(page|element)-id\s*=/i.test(tag) || /(^|\.)webflow\.(com|io)$/.test(a ? new URL(a).hostname : '') ? 'webflow'
      : /(^|\s)framer-/.test(cls) || /framer\.(com|app)/.test(a || '') ? 'framer'
      : /(^|\s)(wpcf7-form|wpforms-form|gform_wrapper|elementor-form|nf-form|frm-show-form)/.test(cls) || /\/(wp-admin\/admin-(ajax|post)\.php|wp-json\/|wp-comments-post\.php)/.test(a || '') ? 'wordpress' : null;
    const f = [...new Set([...inner.matchAll(/<(input|select|textarea)\b[^>]*>/gi)].filter((x) => !/type\s*=\s*["']?(hidden|submit|button|image|reset)/i.test(x[0])).map((x) => attr(x[0], 'name')).filter((n) => n && !/^(_|g-recaptcha|cf-turnstile|h-captcha)/i.test(n)))].slice(0, 20);
    fset.push({ a: a ? a.slice(0, 200) : '', m: (attr(tag, 'method') || 'get').toLowerCase(), dep, f });
  }
  const feeds = (head.match(/<link\b[^>]*>/gi) || []).filter((t) => /alternate/i.test(attr(t, 'rel') || '') && /(rss|atom)\+xml/i.test(attr(t, 'type') || '')).map((t) => abs(attr(t, 'href'))).filter(Boolean).slice(0, 10);
  const h1 = (/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(body) || [])[1];
  return {
    title: clean((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head) || [])[1], 200),
    desc: clean(meta(head, 'name', 'description'), 300),
    canonical: canonicalTag ? attr(canonicalTag, 'href') : null,
    robots: (meta(head, 'name', 'robots') || '').toLowerCase().slice(0, 80) || null,
    h1: h1 ? clean(h1, 200) : null,
    og: meta(head, 'property', 'og:image') || meta(head, 'name', 'og:image') || null,
    lang: attr((/<html\b[^>]*>/i.exec(html) || [''])[0], 'lang'),
    ld: [...new Set(ld)].slice(0, 12),
    words: prose ? prose.split(' ').length : 0,
    text: hash(text.toLowerCase()),
    imgs: imgs.length,
    noalt: imgs.filter((t) => attr(t, 'alt') === null).length,
    forms: (body.match(/<form\b/gi) || []).length,
    fset, feeds, ahosts, asample,
    anim: withCode(ixFor(ix, html) || animOf(html), codeOf(html)),
    imgsrc: [...new Set(imgs.map((t) => abs(attr(t, 'src'))).filter(Boolean))].slice(0, 30),
    links: [...body.matchAll(/<a\b[^>]*\shref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map((m) => decode(m[2] ?? m[3] ?? m[4] ?? '')),
  };
}

async function get(url, accept = 'text/html') {
  const c = new AbortController(), t = setTimeout(() => c.abort(), TIMEOUT);
  try { return await fetch(url, { redirect: 'manual', signal: c.signal, headers: { 'user-agent': UA, accept } }); } finally { clearTimeout(t); }
}

// One URL, its redirects followed by hand (5 at most) so the report can say 301 → /new-path.
export async function readUrl(url, ix = null) {
  const chain = []; let cur = url;
  for (let hop = 0; hop < 6; hop++) {
    let r; try { r = await get(cur); } catch (e) { return { status: 0, error: e.name === 'AbortError' ? 'timeout' : 'unreachable', chain }; }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      chain.push(r.status); cur = new URL(r.headers.get('location'), cur).href;
      if (hop === 5) return { status: r.status, error: 'too many redirects', chain, final: cur };
      continue;
    }
    const type = r.headers.get('content-type') || '';
    const out = { status: r.status, chain, final: cur !== url ? cur : undefined };
    if (r.status === 200 && /html/.test(type)) { const x = extract(await r.text(), cur, ix); out.page = x; }
    else { try { await r.body?.cancel(); } catch {} if (r.status === 200) out.type = type.split(';')[0]; }
    return out;
  }
}

// Status only (no page read), for URLs past a collection's sample: HEAD, or GET without reading the body when the
// host refuses HEAD. Redirects followed by hand as in readUrl.
export async function statusOf(url) {
  const chain = []; let cur = url;
  for (let hop = 0; hop < 6; hop++) {
    let r;
    try { const c = new AbortController(), t = setTimeout(() => c.abort(), TIMEOUT); try { r = await fetch(cur, { method: 'HEAD', redirect: 'manual', signal: c.signal, headers: { 'user-agent': UA } }); if (r.status === 405 || r.status === 501) { r = await fetch(cur, { redirect: 'manual', signal: c.signal, headers: { 'user-agent': UA } }); try { await r.body?.cancel(); } catch {} } } finally { clearTimeout(t); } }
    catch (e) { return { status: 0, error: e.name === 'AbortError' ? 'timeout' : 'unreachable', chain, light: true }; }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { chain.push(r.status); cur = new URL(r.headers.get('location'), cur).href; continue; }
    return { status: r.status, chain, final: cur !== url ? cur : undefined, light: true };
  }
  return { status: 310, error: 'too many redirects', chain, light: true };
}

async function sitemapUrls(site, cap) {
  const found = new Set(), seen = new Set(), queue = [];
  try { const r = await get(new URL('/robots.txt', site).href, 'text/plain'); if (r.ok) for (const m of (await r.text()).matchAll(/^\s*sitemap:\s*(\S+)/gim)) queue.push(m[1]); } catch {}
  queue.push(new URL('/sitemap.xml', site).href, new URL('/sitemap_index.xml', site).href, new URL('/wp-sitemap.xml', site).href);
  while (queue.length && seen.size < 60 && found.size < cap) {
    const u = queue.shift(); if (seen.has(u)) continue; seen.add(u);
    let xml = ''; try { const r = await get(u, 'application/xml,text/xml'); if (!r.ok) { try { await r.body?.cancel(); } catch {} continue; } xml = await r.text(); } catch { continue; }
    // Some plugins (All in One SEO on WordPress) wrap each address in CDATA.
    const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => decode(m[1]));
    if (/<sitemapindex\b/i.test(xml)) queue.push(...locs); else for (const l of locs) if (sameSite(l, site) && found.size < cap) found.add(l);
  }
  return [...found];
}

// The URLs of the site being left: its sitemaps, plus the pages linked from those (or, with no sitemap, a crawl from the
// home page, four levels deep), the home page always first. Pages listed nowhere and linked from nowhere stay unknown.
export async function discover(site, cap) {
  const urls = new Map(); const add = (u) => { const p = normPath(u, site); if (p && !urls.has(p) && urls.size < cap) urls.set(p, true); };
  add('/');
  const fromMaps = await sitemapUrls(site, cap);
  fromMaps.forEach(add);
  return { paths: [...urls.keys()], fromSitemap: fromMaps.length > 0 };
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// Reads every path; for the source, links found on the pages add new paths (up to the cap) until none is left.
// Big sites stay bounded: a time budget (what is read by then is saved, marked truncated), and on the old site at most
// `perTemplate` URLs per collection (/examples/*: the pages of one CMS template look alike), the others counted.
export const templateOf = (p) => { const seg = p.split('/').filter(Boolean); return seg.length >= 2 ? `/${seg.slice(0, -1).join('/')}/*` : null; };
const FILE = /\.(pdf|docx?|xlsx?|pptx?|odt|csv|zip|epub|mp3|mp4|mov|png|jpe?g|gif|webp|svg)$/i;
export async function inventory(site, paths, { cap, crawl, budgetMs = 13 * 60000, perTemplate = Infinity, concurrency = 12, log = () => {}, lightPaths = [], lightKinds = {}, checkImages = false }) {
  const base = site.replace(/\/$/, ''), done = new Map(), queue = [...paths], depth = new Map(paths.map((p) => [p, 0])), t0 = Date.now();
  const perT = new Map(), sampled = new Map(), skip = new Set();
  // Outside the pages: feeds (rel=alternate) and files the pages link to (PDFs, /wp-content/uploads/…), status only.
  const kinds = new Map(Object.entries(lightKinds)), imgPages = new Map();
  let timedOut = false;
  // A Webflow site's interactions, read once (source run only: the new site has its own code).
  let ix = null;
  if (crawl) { try { let r = await get(base + '/'); if (r.status >= 300 && r.status < 400 && r.headers.get('location')) r = await get(new URL(r.headers.get('location'), base + '/').href); const h = r.status === 200 ? await r.text() : ''; if (/data-wf-page|website-files\.com|webflow/i.test(h)) ix = await readIx(base + '/', h); if (ix) log(`webflow interactions: ${Object.keys(ix.events).length} events`); } catch {} }
  while (queue.length) {
    if (Date.now() - t0 > budgetMs) { timedOut = true; break; }
    const batch = queue.splice(0, 48);
    await pool(batch, concurrency, async (p) => {
      const r = await readUrl(base + p, ix);
      const links = r.page?.links || [];
      if (r.page) {
        delete r.page.links;
        if (checkImages) for (const u of r.page.imgsrc || []) if (!imgPages.has(u)) imgPages.set(u, p);
        delete r.page.imgsrc;
        for (const k of ['fset', 'feeds']) if (!r.page[k]?.length) delete r.page[k];
        if (!r.page.anim) delete r.page.anim;
        if (!Object.keys(r.page.ahosts || {}).length) { delete r.page.ahosts; delete r.page.asample; }
        // Site-wide feeds only (/feed/, /comments/feed/, a category's): WordPress also links a comments feed on every post.
        if (crawl) for (const f of r.page.feeds || []) { if (!sameSite(f, base)) continue; const q = normPath(f, base); const at = q && q.replace(/\/?(feed|rss|atom)(\.xml)?\/?$/i, '/'); if (q && !done.has(q) && !depth.has(q) && (at === '/' || /^\/(comments|blog|news)\/$|^\/(category|tag|author)\/[^/]+\/$/.test(at))) kinds.set(q, 'feed'); }
      }
      done.set(p, r);
      if (crawl && r.page && (depth.get(p) || 0) < 4) for (const l of links) {
        if (!/^(https?:|\/)/i.test(l) || !sameSite(new URL(l, base + p).href, base)) continue;
        const q = normPath(l, base + p); if (!q) continue;
        if (FILE.test(q) || /\/wp-content\/uploads\//.test(q)) { if (!kinds.has(q) && kinds.size < 500) kinds.set(q, 'file'); continue; }
        if (/\.(css|js|xml|ico|json|txt)$/i.test(q)) continue;
        if (done.has(q) || depth.has(q) || skip.has(q)) continue;
        const t = templateOf(q);
        if (t && (perT.get(t) || 0) >= perTemplate) { sampled.set(t, (sampled.get(t) || 0) + 1); skip.add(q); continue; }
        if (depth.size < cap) { if (t) perT.set(t, (perT.get(t) || 0) + 1); depth.set(q, (depth.get(p) || 0) + 1); queue.push(q); }
      }
    });
    if (done.size % 480 < 48) log(`${done.size} read, ${queue.length} waiting`);
  }
  // Every URL past a sample still gets its status checked (a page gone on the new site must never go unseen), and
  // on the new site the paths the old one only checked are checked the same way.
  // Feeds and linked files have their own allowance (500), outside the pages' cap.
  const lightPages = [...new Set([...skip, ...lightPaths])].filter((p) => !done.has(p) && !kinds.has(p)).slice(0, Math.max(0, cap - done.size));
  const light = [...lightPages, ...[...kinds.keys()].filter((p) => !done.has(p)).slice(0, 500)];
  let lightLeft = 0;
  for (let k = 0; k < light.length; k += 64) {
    if (Date.now() - t0 > budgetMs + 4 * 60000) { lightLeft = light.length - k; timedOut = true; break; }
    await pool(light.slice(k, k + 64), 16, async (p) => { const r = await statusOf(base + p); if (kinds.has(p)) r.kind = kinds.get(p); done.set(p, r); });
    if (k % 1024 === 0) log(`${k} of ${light.length} status checks`);
  }
  // On the new site, the images its pages show are checked once each (300 at most): a broken image is a gap a status
  // code does not show.
  if (checkImages && imgPages.size) {
    const bad = new Map(), list = [...imgPages.keys()].slice(0, 300);
    await pool(list, 16, async (u) => { const r = await statusOf(u); if (r.status !== 200) bad.set(u, r.status); });
    for (const [u, st] of bad) { const pg = done.get(imgPages.get(u))?.page; if (pg) (pg.badimg ||= []).length < 5 && pg.badimg.push({ u: u.slice(0, 200), s: st }); }
    log(`${list.length} images checked, ${bad.size} not loading`);
  }
  const entries = [...done.entries()].map(([path, r]) => ({ path, ...r }));
  return { at: new Date().toISOString(), site: base, count: entries.length, truncated: depth.size >= cap || timedOut, timedOut, left: queue.length + lightLeft, checked: light.length - lightLeft, sampled: Object.fromEntries(sampled), entries };
}

// Where a missing page went: the new site's sitemap gives its pages; for each page now missing, the closest paths by
// slug words (same folder first) are read for their title and H1, which the server compares with the old page's.
const words = (p) => new Set(p.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !/^\d+$/.test(w)));
export async function suggestFor(site, entries, max = 400) {
  const gone = entries.filter((e) => e.status === 404 || e.status === 410).map((e) => e.path).slice(0, max);
  if (!gone.length) return {};
  const live = (await discover(site, 20000)).paths;
  const liveSet = new Set(live), out = {}, toRead = new Set();
  for (const g of gone) {
    const gw = words(g), folder = g.split('/').slice(0, -1).join('/') || '/';
    const scored = live.map((p) => { const pw = words(p); let inter = 0; for (const w of gw) if (pw.has(w)) inter++; const j = inter / (gw.size + pw.size - inter || 1); return [p, j + (p.startsWith(folder + '/') ? 0.15 : 0)]; }).filter(([, sc]) => sc >= 0.35).sort((a, b) => b[1] - a[1]).slice(0, 2);
    const parent = liveSet.has(folder) ? folder : null;
    out[g] = { candidates: scored.map(([p, sc]) => ({ to: p, score: Math.round(sc * 100) / 100 })), parent };
    scored.forEach(([p]) => toRead.add(p));
  }
  const pages = new Map(); const list = [...toRead].slice(0, 600);
  await pool(list, 12, async (p) => { const r = await readUrl(site.replace(/\/$/, '') + p); if (r.page) pages.set(p, { title: r.page.title, h1: r.page.h1 }); });
  for (const g of Object.keys(out)) out[g].candidates = out[g].candidates.map((c) => ({ ...c, ...(pages.get(c.to) || {}) }));
  return out;
}

// Calls to Calque retry like the Action's (api-retry.mjs): Vercel may challenge a runner's first requests.
async function api(url, init = {}) {
  for (const wait of [0, 15000, 45000, 120000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try { const r = await fetch(url, { ...init, headers: { 'user-agent': 'CalqueAction', ...(init.headers || {}) } }); if (r.status === 403 || r.status === 429 || r.status >= 500) continue; return r; } catch {}
  }
  throw new Error(`Calque did not answer: ${url}`);
}
async function main() {
  const apiBase = process.env.MIG_API, runner = process.env.MIG_RUNNER, which = process.env.MIG_WHICH, site = process.env.MIG_SITE, cap = Math.max(1, Math.min(20000, Number(process.env.MIG_CAP) || 300));
  const auth = { authorization: `Bearer ${runner}` };
  let paths, crawl = false, fromSitemap = null;
  if (which === 'target') {
    const r = await api(`${apiBase}/api/migrations/inventory`, { headers: auth }); if (!r.ok) throw new Error(`paths: ${r.status}`);
    const j = await r.json(); paths = j.paths || ['/']; var lightPaths = j.light || [], lightKinds = j.kinds || {}; var visual = j.visual || null;
  } else { const d = await discover(site, cap); paths = d.paths; fromSitemap = d.fromSitemap; crawl = true; }
  const inv = await inventory(site, paths, { lightPaths: typeof lightPaths === 'undefined' ? [] : lightPaths, lightKinds: typeof lightKinds === 'undefined' ? {} : lightKinds, checkImages: which === 'target', cap, crawl, perTemplate: which === 'source' ? Number(process.env.MIG_PER_TEMPLATE) || 300 : Infinity, budgetMs: (Number(process.env.MIG_BUDGET_MIN) || 13) * 60000, log: (m) => console.log(m) });
  inv.fromSitemap = fromSitemap;
  if (which === 'target') inv.suggest = await suggestFor(site, inv.entries);
  // A few pages of both sites captured in Chrome and compared as pictures (visual.mjs); a failure there never loses
  // the inventory.
  if (which === 'target' && typeof visual !== 'undefined' && visual?.pages?.length) {
    try { const { visualCheck } = await import('./visual.mjs'); inv.visual = await visualCheck({ source: visual.source, target: site, pages: visual.pages, log: (m) => console.log(m), budgetMs: Math.max(4 * 60000, (26 * 60 - process.uptime()) * 1000) }); }
    catch (e) { console.log(`visual check skipped: ${String(e.message || e).slice(0, 200)}`); }
  }
  console.log(`${which}: ${inv.count} URLs read on ${site}${inv.timedOut ? ` (time budget reached, ${inv.left} left)` : inv.truncated ? ` (cap ${cap} reached)` : ''}${Object.keys(inv.sampled).length ? `; sampled: ${Object.entries(inv.sampled).map(([t, n]) => `${t} ${n} more`).join(', ')}` : ''}`);
  const r = await api(`${apiBase}/api/migrations/inventory`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ which, inventory: inv }) });
  if (!r.ok) throw new Error(`upload: ${r.status} ${await r.text().catch(() => '')}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()) && process.env.MIG_RUNNER) main().catch((e) => { console.error(e.message); process.exit(1); });
