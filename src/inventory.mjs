import { scriptsOf } from './scripts.mjs';
import { customOf, foundOnTarget } from './custom-code.mjs';
import { gzipSync } from 'node:zlib';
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
export const withCode = (a, code) => (code ? { ...(a || { by: null, n: 0, fx: [] }), code } : a);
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
// Every IX2 trigger (Webflow's engine, 4 Dec 2026): component triggers (menus, dropdowns, tabs, sliders, cart) are
// kept, since their open and close animations are part of the look; only show-or-hide steps are dropped.
const WF_ON = { SCROLL_INTO_VIEW: 'scrolled into view', SCROLL_OUT_OF_VIEW: 'scrolled out of view', PAGE_START: 'page load', PAGE_FINISH: 'page loaded', MOUSE_OVER: 'hover', MOUSE_OUT: 'hover end', MOUSE_CLICK: 'click', MOUSE_SECOND_CLICK: 'second click', MOUSE_DOWN: 'mouse down', MOUSE_UP: 'mouse up', MOUSE_MOVE: 'mouse move over the element (tied to the cursor)', MOUSE_MOVE_IN_VIEWPORT: 'mouse move in the window (tied to the cursor)', SCROLLING_IN_VIEW: 'while scrolling in view (tied to scroll)', PAGE_SCROLL: 'page scroll (tied to scroll)', PAGE_SCROLL_DOWN: 'page scrolled down', PAGE_SCROLL_UP: 'page scrolled up', TAB_ACTIVE: 'tab becomes active', TAB_INACTIVE: 'tab becomes inactive', NAVBAR_OPEN: 'menu opens', NAVBAR_CLOSE: 'menu closes', DROPDOWN_OPEN: 'dropdown opens', DROPDOWN_CLOSE: 'dropdown closes', SLIDER_ACTIVE: 'slide becomes active', SLIDER_INACTIVE: 'slide becomes inactive', COMPONENT_ACTIVE: 'component becomes active', COMPONENT_INACTIVE: 'component becomes inactive', ECOMMERCE_CART_OPEN: 'cart opens', ECOMMERCE_CART_CLOSE: 'cart closes' };
const WF_BP = { main: 'desktop', medium: 'tablet', small: 'mobile landscape', tiny: 'mobile' };
const unitOf = (v, u) => (u && u !== 'px' && u !== 'deg' && u !== '' ? `${v}${u}` : v);
const rgbaOf = (c) => `rgba(${c.rValue},${c.gValue},${c.bValue},${c.aValue ?? 1})`;
export function wfProps(item) {
  const c = item.config || {}, o = {};
  switch (item.actionTypeId) {
    case 'STYLE_OPACITY': o.opacity = c.value; break;
    case 'TRANSFORM_MOVE': if (c.xValue != null) o.x = unitOf(c.xValue, c.xUnit); if (c.yValue != null) o.y = unitOf(c.yValue, c.yUnit); if (c.zValue) o.z = unitOf(c.zValue, c.zUnit); break;
    case 'TRANSFORM_SCALE': if (c.xValue === c.yValue) o.scale = c.xValue; else { if (c.xValue != null) o.scaleX = c.xValue; if (c.yValue != null) o.scaleY = c.yValue; } break;
    case 'TRANSFORM_ROTATE': if (c.zValue != null) o.rotate = c.zValue; if (c.xValue) o.rotateX = c.xValue; if (c.yValue) o.rotateY = c.yValue; break;
    case 'TRANSFORM_SKEW': if (c.xValue) o.skewX = c.xValue; if (c.yValue) o.skewY = c.yValue; break;
    case 'STYLE_FILTER': for (const f of c.filters || []) o[f.type] = `${f.value}${f.unit || (f.type === 'blur' ? 'px' : f.type === 'hue-rotate' ? 'deg' : '%')}`; break;
    case 'STYLE_FONT_VARIATION': for (const f of c.fontVariations || []) o[`font-variation ${f.type}`] = f.value; break;
    case 'STYLE_SIZE': if (c.widthValue != null || c.widthUnit === 'AUTO') o.width = c.widthUnit === 'AUTO' ? 'auto' : `${c.widthValue}${c.widthUnit || 'px'}`; if (c.heightValue != null || c.heightUnit === 'AUTO') o.height = c.heightUnit === 'AUTO' ? 'auto' : `${c.heightValue}${c.heightUnit || 'px'}`; break;
    case 'STYLE_BACKGROUND_COLOR': o.background = rgbaOf(c); break;
    case 'STYLE_TEXT_COLOR': o.color = rgbaOf(c); break;
    case 'STYLE_BORDER': o.borderColor = rgbaOf(c); break;
    case 'STYLE_BOX_SHADOW': o.boxShadow = `${c.inset ? 'inset ' : ''}${c.xValue ?? 0}px ${c.yValue ?? 0}px ${c.blurValue ?? 0}px ${c.spreadValue ?? 0}px ${rgbaOf(c)}`; break;
    case 'GENERAL_DISPLAY': o.display = c.value; break;
    case 'GENERAL_COMBO_CLASS': o[c.operation === 'removeClass' ? 'class removed' : 'class added'] = String(c.value || '').slice(0, 40); break;
    case 'PLUGIN_LOTTIE': o.lottie = `${c.value}%`; break;
    case 'PLUGIN_LOTTIE_EFFECT': o.lottie = c.value ?? 'played'; break;
    case 'PLUGIN_RIVE': o.rive = c.value ?? (c.stateMachineInputs ? 'state machine input' : 'played'); break;
    case 'PLUGIN_SPLINE': for (const k of ['positionX', 'positionY', 'positionZ', 'rotationX', 'rotationY', 'rotationZ', 'scaleX', 'scaleY', 'scaleZ']) if (c.value?.[k] != null) o[`spline ${k}`] = c.value[k]; if (!Object.keys(o).length) o.spline = 'scene changes'; break;
    case 'PLUGIN_VARIABLE': o[`variable ${c.value?.variable || c.variable || ''}`.trim()] = c.value?.value ?? c.value ?? ''; break;
    case 'OBJECT_VALUE': o.value = c.value; break;
    case 'GENERAL_LOOP': o.loop = 'repeats'; break;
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
// The page's interactions as effects: trigger, the element (its first class), start state, end state and timing; one
// effect per element an action list moves (a list often moves the trigger and, say, its siblings differently).
export function ixFor(ix, html) {
  if (!ix) return null;
  const pageId = attr((/<html\b[^>]*>/i.exec(html) || [''])[0], 'data-wf-page');
  const wids = new Map();
  for (const m of html.matchAll(/<[a-z][a-z0-9]*\b[^>]*\sdata-w-id\s*=\s*["']([^"']+)["'][^>]*>/gi)) if (!wids.has(m[1])) wids.set(m[1], ((attr(m[0], 'class') || '').trim().split(/\s+/)[0]) || m[0].slice(1, m[0].search(/[\s>]/)));
  const groups = new Map();
  // wids: the elements' data-w-id, so the kit finds the very element (its class can be on many) and its section
  const add = (g, wid) => { const key = JSON.stringify(g); const x = groups.get(key); if (x) { x.n++; if (wid && x.wids.length < 12 && !x.wids.includes(wid)) x.wids.push(wid); } else groups.set(key, { ...g, n: 1, wids: wid ? [wid] : [] }); };
  for (const e of Object.values(ix.events)) {
    const t = e.target || {}; let label = null, tw = null;
    if (t.appliesTo === 'ELEMENT' || t.appliesTo === 'TRIGGER_ELEMENT') { const [pg, el] = String(t.id || '').split('|'); if (el ? pg !== pageId || !wids.has(el) : !wids.has(pg)) continue; tw = el || pg; label = '.' + (wids.get(tw) || 'element'); }
    else if (t.appliesTo === 'PAGE') { if (t.id !== pageId) continue; label = 'the page'; }
    else if (t.appliesTo === 'CLASS' && t.selector) { const cls = t.selector.replace(/^\./, '').split(/[\s.:]/)[0]; if (!new RegExp(`class\\s*=\\s*["'][^"']*\\b${cls.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`).test(html)) continue; label = t.selector; }
    else continue;
    const list = ix.actionLists[e.action?.config?.actionListId]; if (!list) continue;
    const base = { on: WF_ON[e.eventTypeId] || e.eventTypeId.toLowerCase().replace(/_/g, ' ') };
    if (/^SCROLL_(INTO|OUT_OF)_VIEW$/.test(e.eventTypeId) && e.config?.scrollOffsetValue) base.offset = `${e.config.scrollOffsetValue}${e.config.scrollOffsetUnit || '%'}`;
    // an interaction set for some widths only (Webflow's breakpoints)
    const mq = (e.mediaQueries || []).filter((q) => WF_BP[q]);
    if (mq.length && mq.length < 4) base.only = mq.map((q) => WF_BP[q]).join(', ');
    if (e.action?.config?.playInReverse) base.reverse = true;
    // the element an action moves: the trigger, an element by its id, or a class around, inside or next to it
    const who = (tg) => { if (!tg || tg.useEventTarget === true) return label; if (tg.selector) return `${label} → ${wfTarget(tg)}`; if (tg.id) { const el = String(tg.id).split('|').pop(); return '.' + (wids.get(el) || 'element'); } return label; };
    // the element an effect is anchored to: the action's own element when it names one, else the trigger
    const widOf = (tg) => (tg && tg.id && tg.useEventTarget !== true && !tg.selector ? String(tg.id).split('|').pop() : tw);
    if (list.continuousParameterGroups?.length) {
      // Tied to scroll or the cursor: every keyframe when there are more than two, per element and per axis.
      for (const pgp of list.continuousParameterGroups) {
        const kf = pgp.continuousActionGroups || [];
        const targets = new Map();
        for (const grp of kf) for (const it of grp.actionItems || []) { const p = wfProps(it); if (!p) continue; const w = who(it.config?.target); if (!targets.has(w)) targets.set(w, []); targets.get(w).push({ at: grp.keyframe, p, e: it.config?.easing, wid: widOf(it.config?.target) }); }
        for (const [w, items] of targets) {
          const at = [...new Set(items.map((x) => x.at))].sort((a, b) => a - b), state = (k) => Object.assign({}, ...items.filter((x) => x.at === k).map((x) => x.p));
          const g = { ...base, sel: w, from: state(at[0]), to: state(at[at.length - 1]), range: `${at[0]}% → ${at[at.length - 1]}%` };
          if (list.continuousParameterGroups.length > 1 || /MOUSE_MOVE/.test(e.eventTypeId)) g.axis = pgp.type === 'MOUSE_X' ? 'horizontal' : pgp.type === 'MOUSE_Y' ? 'vertical' : pgp.type?.toLowerCase();
          if (at.length > 2) g.kf = at.map((k) => ({ at: k, ...state(k) }));
          const ease = items.find((x) => x.e)?.e; if (ease) g.e = WF_EASE[ease] || ease;
          add(g, items.find((x) => x.wid)?.wid);
        }
      }
      continue;
    }
    const groupsL = list.actionItemGroups || [], first = list.useFirstGroupAsInitialState ? groupsL[0] : null, steps = first ? groupsL.slice(1) : groupsL;
    // per element: its start state, its steps in order (with when each starts) and the timing of its first move
    const byEl = new Map();
    const el = (w, tg) => { if (!byEl.has(w)) byEl.set(w, { from: {}, seq: [], wid: widOf(tg) }); return byEl.get(w); };
    for (const it of first?.actionItems || []) { const p = wfProps(it); if (p) Object.assign(el(who(it.config?.target), it.config?.target).from, p); }
    let tAt = 0;
    for (const st of steps) {
      let longest = 0;
      for (const it of st.actionItems || []) {
        const p = wfProps(it); if (!p) continue; const c = it.config || {}, x = el(who(c.target), c.target);
        const st1 = { t: +((tAt + (c.delay || 0)) / 1000).toFixed(2), p, d: c.duration ? +(c.duration / 1000).toFixed(2) : 0, e: c.easing };
        // properties that move together (same start and length) are one step
        const same = x.seq.find((q) => q.t === st1.t && q.d === st1.d && q.e === st1.e); if (same) Object.assign(same.p, p); else x.seq.push(st1);
        longest = Math.max(longest, (c.delay || 0) + (c.duration || 0));
      }
      tAt += longest;
    }
    for (const [w, x] of byEl) {
      if (!x.seq.length && !Object.keys(x.from).length) continue;
      const g = { ...base, sel: w };
      if (Object.keys(x.from).length) g.from = x.from;
      g.to = Object.assign({}, ...x.seq.map((s) => s.p));
      const m = x.seq.find((s) => s.d); if (m) { g.d = m.d; if (m.t) g.dl = m.t; if (m.e) g.e = WF_EASE[m.e] || m.e; }
      if (x.seq.length > 1) { g.steps = x.seq.length; g.seq = x.seq.slice(0, 8).map((s) => ({ at: s.t, ...s.p, ...(s.d ? { d: s.d } : {}) })); }
      // a step that only shows or hides is not an animation
      if (![...Object.keys(g.to || {}), ...Object.keys(g.from || {})].some((k) => k !== 'display')) continue;
      add(g, x.wid);
    }
  }
  // Effects that play by themselves first (load, scroll), then the ones a visitor triggers, then components'.
  const rank = (g) => (/load|scroll/.test(g.on) ? 0 : /menu|dropdown|tab |slide|component|cart/.test(g.on) ? 2 : 1);
  const fx = [...groups.values()].map((g) => { if (!g.wids.length) delete g.wids; return g; }).sort((a, b) => rank(a) - rank(b) || b.n - a.n);
  const n = fx.reduce((k, g) => k + g.n, 0);
  return n ? { by: 'webflow', n, fx: fx.slice(0, 16) } : null;
}

// Interactions with GSAP (IX3, Webflow's newer engine, 4 Dec 2026): the published webflow*.js registers them with
// `.register([interactions], [timelines])`: triggers (wf:load, wf:scroll with a ScrollTrigger config, wf:hover,
// wf:click…) on a class, an element or the page, and timelines of actions (targets, timing with position, stagger and
// ease, properties as [from, to], SplitText). Read with the same literal reader.
const IX3_EASE = ['none', 'power1', 'power1.in', 'power1.out', 'power1.inOut', 'power2', 'power2.in', 'power2.out', 'power2.inOut', 'power3', 'power3.in', 'power3.out', 'power3.inOut', 'power4', 'power4.in', 'power4.out', 'power4.inOut', 'back', 'back.in', 'back.out', 'back.inOut', 'bounce', 'bounce.in', 'bounce.out', 'bounce.inOut', 'circ', 'circ.in', 'circ.out', 'circ.inOut', 'elastic', 'elastic.in', 'elastic.out', 'elastic.inOut', 'expo', 'expo.in', 'expo.out', 'expo.inOut', 'sine', 'sine.in', 'sine.out', 'sine.inOut'];
export function parseIx3(js) {
  // the call with the site's data (the runtime has other register calls with empty lists)
  const k = js.search(/\.register\(\[\s*\{\s*id\s*:/);
  if (k < 0 || !/ix3/.test(js)) return null;
  try {
    const a = readLiteral(js, k + 10); let i = a.end; while (/[\s,]/.test(js[i])) i++;
    const b = js[i] === '[' ? readLiteral(js, i).value : [];
    const ints = (a.value || []).filter((x) => x && x.triggers), tls = new Map((b || []).filter((x) => x && x.id).map((x) => [x.id, x]));
    return ints.length ? { interactions: ints, timelines: tls } : null;
  } catch { return null; }
}
// a target ["wf:class", "name"] / ["wf:class", ["name", ["descendants", ".x"]]] / ["wf:inst", [page, el]] / ["wf:body", ""] / ["wf:trigger-only", …]
function ix3Target(t) {
  if (!Array.isArray(t)) return '';
  const [kind, v, opt] = t;
  // relation to the trigger: [name, ["descendants", ".x"]] in the value, or {relationship: "within" | "next-to"} as a third item
  const rel = (x) => (Array.isArray(x) && Array.isArray(x[1]) ? ` → ${x[1][1] || '*'} ${x[1][0] === 'descendants' ? 'inside it' : x[1][0]}` : '');
  const how = opt?.relationship === 'within' ? ' inside the trigger' : opt?.relationship === 'next-to' ? ' next to the trigger' : opt?.relationship === 'parent' ? ' around the trigger' : '';
  if (kind === 'wf:class') return (Array.isArray(v) ? `.${v[0]}${rel(v)}` : `.${v}`) + how;
  if (kind === 'wf:attribute' || kind === 'wf:selector') return `${String(Array.isArray(v) ? v[0] : v).slice(0, 80)}${how}`;
  if (kind === 'wf:body') return 'the page';
  if (kind === 'wf:trigger-only') return Array.isArray(v) && typeof v[1] === 'string' ? `the trigger's ${v[1]}` : `the trigger${rel(v)}`;
  if (kind === 'wf:inst') return 'an element';
  return kind.replace(/^wf:/, '');
}
function ix3On(tr) {
  const [key, c = {}] = tr, k = String(key).replace(/^wf:/, '');
  if (k === 'scroll') { const s = c.scrollTriggerConfig || {}; return `scroll${s.scrub != null && s.scrub !== false ? ` (tied to scroll${typeof s.scrub === 'number' ? `, smoothing ${s.scrub}s` : ''})` : ''}${s.start ? ` from “${s.start}”` : ''}${s.end ? ` to “${s.end}”` : ''}${s.pin ? ', pinned' : ''}`; }
  if (k === 'hover') return c.pluginConfig?.type === 'mouseleave' ? `hover end${c.control === 'reverse' ? ' (plays back)' : ''}` : 'hover';
  if (k === 'load') return `page load${c.delay ? ` after ${c.delay} s` : ''}`;
  return k.replace(/([A-Z])/g, ' $1').toLowerCase();
}
export function ix3For(ix3, html) {
  if (!ix3) return null;
  const pageId = attr((/<html\b[^>]*>/i.exec(html) || [''])[0], 'data-wf-page');
  const has = (cls) => new RegExp(`class\\s*=\\s*["'][^"']*\\b${cls.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`).test(html);
  const onPage = (t) => {
    if (!Array.isArray(t)) return true; const [kind, v] = t;
    if (kind === 'wf:class') return has(String(Array.isArray(v) ? v[0] : v).split('.')[0]);
    if (kind === 'wf:inst') return !Array.isArray(v) || !v[0] || v[0] === pageId;
    // [data-x="y"] or .a.b: present in the page's markup
    if (kind === 'wf:attribute' || kind === 'wf:selector') { const q = String(Array.isArray(v) ? v[0] : v); const at = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(q); if (at) return new RegExp(`\\s${at[1]}${at[2] != null ? `\\s*=\\s*["']${at[2].replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}["']` : ''}`).test(html); const c = /^\.([\w-]+)/.exec(q); return c ? has(c[1]) : true; }
    return true;
  };
  const fx = [];
  for (const it of ix3.interactions) {
    const trs = (it.triggers || []).filter((tr) => onPage(tr[2])); if (!trs.length) continue;
    const acts = (it.timelineIds || []).flatMap((id) => ix3.timelines.get(id)?.actions || []).filter((a) => (a.targets || []).some(onPage) || (a.targets || []).some((t) => t[0] === 'wf:trigger-only'));
    if (!acts.length) continue;
    const on = trs.map(ix3On).join(' / '), trig = ix3Target(trs[0][2]);
    for (const a of acts.slice(0, 10)) {
      const props = Object.assign({}, ...Object.values(a.properties || {}).filter((x) => x && typeof x === 'object'));
      const from = {}, to = {};
      for (const [k, v] of Object.entries(props)) { if (Array.isArray(v)) { if (v[0] != null) from[k] = v[0]; if (v[1] != null) to[k] = v[1]; } else if (v != null) to[k] = v; }
      if (!Object.keys(from).length && !Object.keys(to).length) continue;
      const tm = a.timing || {}, g = { on, sel: (a.targets || []).map(ix3Target).filter(Boolean).map((x) => (trig && trig !== 'the page' ? x.replace(/^the trigger/, trig).replace(/ (inside|next to|around) the trigger$/, ` $1 ${trig}`) : x)).join(', ') || trig, n: 1 };
      if (trig && !g.sel.startsWith(trig)) g.trigger = trig;
      if (Object.keys(from).length) g.from = from; if (Object.keys(to).length) g.to = to;
      if (tm.duration != null) g.d = tm.duration; if (tm.position) g.dl = tm.position;
      if (tm.ease != null) g.e = typeof tm.ease === 'number' ? IX3_EASE[tm.ease] || tm.ease : tm.ease;
      if (tm.stagger) g.stagger = typeof tm.stagger === 'object' ? `${tm.stagger.each != null ? `${tm.stagger.each} s each` : `${tm.stagger.amount} s in all`}${tm.stagger.from ? ` from ${tm.stagger.from}` : ''}` : `${tm.stagger} s`;
      if (tm.repeat) g.repeat = tm.repeat === -1 ? 'forever' : tm.repeat; if (tm.yoyo) g.yoyo = true;
      if (a.splitText) g.split = a.splitText;
      if (a.name) g.name = String(a.name).slice(0, 40);
      fx.push(g);
    }
  }
  return fx.length ? { by: 'webflow-gsap', n: fx.length, fx: fx.slice(0, 16) } : null;
}
// Webflow components animate by themselves (4 Dec 2026): sliders, tabs, menus and dropdowns carry their transition in
// attributes, and Lottie, Rive and Spline elements play their own files.
export function wfComponentsFx(html) {
  const fx = [], seen = new Set();
  const push = (g) => { const k = JSON.stringify(g); if (!seen.has(k)) { seen.add(k); fx.push({ ...g, n: 1 }); } };
  for (const m of html.matchAll(/<div\b[^>]*class\s*=\s*["'][^"']*\bw-slider\b[^"']*["'][^>]*>/gi)) push({ on: 'slider', sel: '.w-slider', effect: `${attr(m[0], 'data-animation') || 'slide'} between slides`, d: (num(attr(m[0], 'data-duration')) ?? 500) / 1000, e: attr(m[0], 'data-easing') || 'ease', autoplay: attr(m[0], 'data-autoplay') === 'true' ? `every ${(+attr(m[0], 'data-delay') || 4000) / 1000} s` : undefined, infinite: attr(m[0], 'data-infinite') === 'true' || undefined });
  for (const m of html.matchAll(/<div\b[^>]*class\s*=\s*["'][^"']*\bw-tabs\b[^"']*["'][^>]*>/gi)) push({ on: 'tab change', sel: '.w-tabs', effect: 'fade between tabs', d: num(attr(m[0], 'data-duration-in')) != null ? +attr(m[0], 'data-duration-in') / 1000 : undefined, out: num(attr(m[0], 'data-duration-out')) != null ? +attr(m[0], 'data-duration-out') / 1000 : undefined, e: attr(m[0], 'data-easing') || undefined });
  for (const m of html.matchAll(/<div\b[^>]*class\s*=\s*["'][^"']*\bw-nav\b[^"']*["'][^>]*>/gi)) push({ on: 'mobile menu opens', sel: '.w-nav', effect: `${attr(m[0], 'data-animation') || 'default'} menu`, d: (num(attr(m[0], 'data-duration')) ?? 400) / 1000, e: attr(m[0], 'data-easing') || 'ease' });
  for (const m of html.matchAll(/<div\b[^>]*class\s*=\s*["'][^"']*\bw-dropdown\b[^"']*["'][^>]*>/gi)) push({ on: attr(m[0], 'data-hover') === 'true' ? 'dropdown on hover' : 'dropdown on click', sel: '.w-dropdown', effect: 'dropdown opens', dl: num(attr(m[0], 'data-delay')) ? +attr(m[0], 'data-delay') / 1000 : undefined });
  for (const m of html.matchAll(/<[a-z]+\b[^>]*\sdata-animation-type\s*=\s*["'](lottie|rive|spline)["'][^>]*>/gi)) push({ on: attr(m[0], 'data-autoplay') === '1' || attr(m[0], 'data-autoplay') === 'true' ? 'plays by itself' : 'played by an interaction', sel: `${m[1]} file`, effect: `${m[1]} ${(attr(m[0], 'data-src') || attr(m[0], 'data-rive-url') || attr(m[0], 'data-spline-url') || '').slice(0, 160)}`, loop: attr(m[0], 'data-loop') === '1' || undefined });
  for (const g of fx) for (const k of Object.keys(g)) if (g[k] === undefined) delete g[k];
  return fx.length ? fx : null;
}
// The page's Webflow animations, whatever the engine: Classic (IX2), with GSAP (IX3) and the components' own.
export function webflowFx(wf, html) {
  const a = wf?.ix2 ? ixFor(wf.ix2, html) : null, b = wf?.ix3 ? ix3For(wf.ix3, html) : null, c = wfComponentsFx(html);
  const fx = [...(a?.fx || []), ...(b?.fx || []), ...(c || [])];
  if (!fx.length) return null;
  return { by: b && !a ? 'webflow-gsap' : 'webflow', n: fx.reduce((k, g) => k + (g.n || 1), 0), fx: fx.slice(0, 24) };
}
// The site's interactions, from the webflow*.js files its home page loads: IX2's init and IX3's register calls (both
// can be on one site, in one file or two).
export async function readIx(site, html) {
  // the site's own scripts on Webflow's CDN: webflow.*.js, or named after the site (mural-co.schunk.*.js)
  const urls = [...new Set([...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*["']([^"']*(?:\/js\/webflow[^"']*|website-files\.com\/[0-9a-f]{24}\/js\/[^"']+)\.js)["']/gi)].map((m) => { try { return new URL(decode(m[1]), site).href; } catch { return null; } }).filter(Boolean))].slice(0, 6);
  let ix2 = null, ix3 = null;
  const read = (js) => { ix2 = ix2 || parseIx(js); ix3 = ix3 || parseIx3(js); };
  for (const u of urls.reverse()) {
    try {
      const r = await get(u, '*/*'); if (r.status !== 200) continue; const js = await r.text(); read(js);
      // newer sites load the data from chunks named in the runtime ("webflow.achunk."+({808:"5b86…"})[id]+".js",
      // webflow.com since 2026): fetched next to it, a few at a time
      const map = /"([\w-]+)\.([a-z]+chunk)\."\+\(\{([^}]*)\}\)/.exec(js);
      if (map && !(ix2 && ix3)) {
        const chunks = [...map[3].matchAll(/["']?\w+["']?\s*:\s*"([0-9a-f]{8,})"/g)].map((m) => new URL(`${map[1]}.${map[2]}.${m[1]}.js`, u).href).slice(0, 40);
        for (let i = 0; i < chunks.length && !(ix2 && ix3); i += 8) await Promise.all(chunks.slice(i, i + 8).map((c) => get(c, '*/*').then((x) => (x.status === 200 ? x.text() : '')).then((t) => { if (/ix2"\)\.init\(|\.register\(\[\s*\{\s*id/.test(t)) read(t); }).catch(() => {})));
      }
      if (ix2 && ix3) break;
    } catch {}
  }
  return ix2 || ix3 ? { ix2, ix3 } : null;
}

// The icons a page declares: favicon, Apple touch icon, Safari mask icon, the web app manifest and the theme colour.
export function iconsOf(head, url = 'https://x.invalid/') {
  const out = [];
  for (const t of head.match(/<link\b[^>]*>/gi) || []) {
    const rel = (attr(t, 'rel') || '').toLowerCase().trim(); if (!/(^|\s)(icon|apple-touch-icon(-precomposed)?|mask-icon|manifest)(\s|$)/.test(rel)) continue;
    let href = attr(t, 'href'); try { href = new URL(href, url).href; } catch { continue; }
    out.push({ rel, href: href.slice(0, 300), ...(attr(t, 'sizes') ? { sizes: attr(t, 'sizes') } : {}), ...(attr(t, 'type') ? { type: attr(t, 'type') } : {}) });
  }
  const tc = (head.match(/<meta\b[^>]*>/gi) || []).find((t) => (attr(t, 'name') || '').toLowerCase() === 'theme-color');
  if (tc && attr(tc, 'content')) out.push({ rel: 'theme-color', href: attr(tc, 'content') });
  return out.slice(0, 8);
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
    // the rest of the share preview (7 Dec 2026, Guideflow's rebuild dropped it all): compared by the migration check
    card: (meta(head, 'name', 'twitter:card') || meta(head, 'property', 'twitter:card') || '').slice(0, 40) || null,
    ogt: !!(meta(head, 'property', 'og:title') || meta(head, 'name', 'og:title')),
    // the site's icons (4 Dec 2026, Mailpool: the rebuilt site had no favicon and nothing said so)
    icons: iconsOf(head, url),
    lang: attr((/<html\b[^>]*>/i.exec(html) || [''])[0], 'lang'),
    // served by Webflow (5 Dec 2026, Guideflow: its blog and tutorials came from another engine on the same domain, so
    // the import never had them): Webflow marks every page it serves with data-wf-page
    wf: /\bdata-wf-page=/.test(html),
    ld: [...new Set(ld)].slice(0, 12),
    words: prose ? prose.split(' ').length : 0,
    text: hash(text.toLowerCase()),
    // the page's whole HTML: a visual capture kept from the last comparison is reused while it stays the same (4 Dec 2026),
    // only when every stylesheet's name changes with its content (Next, Astro, Vite builds); a plain styles.css can
    // change under the same HTML, so such pages are always captured again
    hh: (() => { const css = (html.match(/<link\b[^>]*>/gi) || []).filter((t) => /stylesheet/i.test(attr(t, 'rel') || '')).map((t) => attr(t, 'href') || ''); return css.every((h) => /\/_next\/static\/|\/_astro\/|\/assets\/[^/]*[.-][A-Za-z0-9_-]{8,}\.css|[.-][a-f0-9]{8,}\.css|\?v=|\?dpl=/.test(h)) ? hash(html) : undefined; })(),
    imgs: imgs.length,
    noalt: imgs.filter((t) => attr(t, 'alt') === null).length,
    // links search engines cannot follow (5 Dec 2026, Guideflow after its move: 70 tabs rebuilt as <a> without the href
    // Webflow gave them, Lighthouse SEO 92 → 85): an <a> with no href, or a javascript: one
    // (on a page Webflow serves, its tab links get their href from webflow.js once loaded: not counted there)
    nohref: (body.match(/<a\b[^>]*>/gi) || []).filter((t) => { const h = attr(t, 'href'); if (h !== null && !/^\s*javascript:/i.test(h)) return false; return !(/\bdata-wf-page=/.test(html) && /\bw-tab-link\b/.test(attr(t, 'class') || '')); }).length,
    forms: (body.match(/<form\b/gi) || []).length,
    fset, feeds, ahosts, asample,
    // the third-party services the page loads (analytics, chat, consent…), compared before the switch (scripts.mjs)
    svc: scriptsOf(html),
    // custom code written for the site, and CDN libraries (custom-code.mjs)
    custom: (() => { const c = customOf(html, url); return c.code.length || c.libs.length ? c : undefined; })(),
    anim: withCode(webflowFx(ix, html) || animOf(html), codeOf(html)),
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
    // Copied flat (5 Dec 2026): the strings extract() cuts from the page (title, links, effects…) are slices that keep
    // the whole HTML alive in V8; on www.guideflow.com (heavy Webflow pages) 3,400 pages filled a 4 GB heap and the run
    // died. A JSON round trip makes them strings of their own, and each page's HTML can go.
    if (r.status === 200 && /html/.test(type)) { const x = extract(await r.text(), cur, ix); out.page = x && JSON.parse(JSON.stringify(x)); }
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
  if (crawl) { try { let r = await get(base + '/'); if (r.status >= 300 && r.status < 400 && r.headers.get('location')) r = await get(new URL(r.headers.get('location'), base + '/').href); const h = r.status === 200 ? await r.text() : ''; if (/data-wf-page|website-files\.com|webflow/i.test(h)) ix = await readIx(base + '/', h); if (ix) log(`webflow interactions: ${ix.ix2 ? Object.keys(ix.ix2.events).length : 0} classic events, ${ix.ix3 ? ix.ix3.interactions.length : 0} with GSAP`); } catch {} }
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
        for (const k of ['fset', 'feeds', 'svc']) if (!r.page[k]?.length) delete r.page[k];
        if (!r.page.custom) delete r.page.custom;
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
    const j = await r.json(); paths = j.paths || ['/']; var lightPaths = j.light || [], lightKinds = j.kinds || {}; var visual = j.visual || null; var custom = j.custom || [];
  } else { const d = await discover(site, cap); paths = d.paths; fromSitemap = d.fromSitemap; crawl = true; }
  const inv = await inventory(site, paths, { lightPaths: typeof lightPaths === 'undefined' ? [] : lightPaths, lightKinds: typeof lightKinds === 'undefined' ? {} : lightKinds, checkImages: which === 'target', cap, crawl, perTemplate: which === 'source' ? Number(process.env.MIG_PER_TEMPLATE) || 300 : Infinity, budgetMs: (Number(process.env.MIG_BUDGET_MIN) || 13) * 60000, log: (m) => console.log(m) });
  inv.fromSitemap = fromSitemap;
  if (which === 'target') inv.suggest = await suggestFor(site, inv.entries);
  // the old site's custom code, looked for on the new one (custom-code.mjs): the hashes of the scripts found
  if (which === 'target' && typeof custom !== 'undefined' && custom.length) {
    try { inv.customFound = await foundOnTarget(site, inv.entries.filter((e) => e.status === 200).map((e) => e.path), custom, (u) => get(u, '*/*')); console.log(`custom code: ${inv.customFound.length} of ${custom.length} scripts found on the new site`); }
    catch (e) { console.log(`custom code: not checked (${e.message})`); }
  }
  // A few pages of both sites captured in Chrome and compared as pictures (visual.mjs); a failure there never loses
  // the inventory.
  if (which === 'target' && typeof visual !== 'undefined' && visual?.pages?.length) {
    try { const { visualCheck } = await import('./visual.mjs'); inv.visual = await visualCheck({ source: visual.source, target: site, pages: visual.pages, hashes: Object.fromEntries(inv.entries.filter((e) => e.page?.hh).map((e) => [e.path, e.page.hh])), log: (m) => console.log(m), budgetMs: Math.max(4 * 60000, (26 * 60 - process.uptime()) * 1000) }); }
    catch (e) { console.log(`visual check skipped: ${String(e.message || e).slice(0, 200)}`); }
  }
  console.log(`${which}: ${inv.count} URLs read on ${site}${inv.timedOut ? ` (time budget reached, ${inv.left} left)` : inv.truncated ? ` (cap ${cap} reached)` : ''}${Object.keys(inv.sampled).length ? `; sampled: ${Object.entries(inv.sampled).map(([t, n]) => `${t} ${n} more`).join(', ')}` : ''}`);
  // gzipped (5 Dec 2026): 10,000 pages of www.guideflow.com made a body over Vercel's 4.5 MB limit (413)
  let raw = JSON.stringify({ which, inventory: inv }), gz = gzipSync(raw);
  // still too big: what repeats from page to page (effects, services, icons, asset samples) is kept on the first pages
  // only, fewer each time, until it fits; the pages, their words, forms and statuses always stay
  // and under 9 MB of JSON: Calque saves it in one database statement, which has 3 seconds (Guideflow: 29.7 MB failed)
  for (let keep = 4000; (gz.length > 4.2e6 || raw.length > 9e6) && keep >= 250; keep = Math.floor(keep / 2)) {
    let cut = 0;
    for (const e of inv.entries.slice(keep)) if (e.page) for (const k of ['anim', 'svc', 'icons', 'asample', 'ahosts', 'hh', 'feeds', 'custom']) if (e.page[k]) { delete e.page[k]; cut++; }
    inv.trimmed = { keep, cut: (inv.trimmed?.cut || 0) + cut };
    raw = JSON.stringify({ which, inventory: inv }); gz = gzipSync(raw);
  }
  console.log(`upload: ${(raw.length / 1e6).toFixed(1)} MB, ${(gz.length / 1e6).toFixed(1)} MB gzipped${inv.trimmed ? `; details kept on the first ${inv.trimmed.keep} pages` : ''}`);
  const r = await api(`${apiBase}/api/migrations/inventory`, { method: 'POST', headers: { ...auth, 'content-type': 'application/gzip' }, body: gz });
  if (!r.ok) throw new Error(`upload: ${r.status} ${await r.text().catch(() => '')}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()) && process.env.MIG_RUNNER) main().catch((e) => { console.error(e.message); process.exit(1); });
