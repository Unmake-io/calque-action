// Migration visual check (29 Nov 2026): a few pages of the old site and of the new one, captured in Chrome at the same
// size, and how much of the picture differs. Text checks say a page has the same words; this says it still looks the
// same (a missing section, a broken layout, a lost hero). Capped per plan by the server (home, top-level pages, one page
// per collection), so a check costs about a minute. The old site's captures are kept from the first check (the old
// site may be switched off later); the new site's are taken on every check.
// Needs puppeteer-core and @vercel/blob (installed by .github/workflows/migration.yml) and Chrome (on GitHub's runner).

const WIDTH = 1280, VIEW_H = 800, MAX_H = 4800, SCALE = 0.5;

// Appear-on-scroll effects leave a capture half revealed (Framer migration test, 30 Nov 2026: 43 to 57% "different"
// on pages that matched). Before each screen: every finite animation (CSS and Web Animations, which Framer uses) is
// finished, then elements the builders keep hidden until they are scrolled to (Framer appear ids, Webflow
// interactions, AOS, sal.js) get their final state when they are still transparent.
function settle() {
  for (const a of document.getAnimations ? document.getAnimations() : []) { try { if (a.effect?.getTiming?.().iterations !== Infinity) a.finish(); } catch {} }
  for (const el of document.querySelectorAll('[data-framer-appear-id],[data-w-id],[data-aos],.aos-init,[data-sal],[data-scroll]')) {
    const cs = getComputedStyle(el);
    if (parseFloat(cs.opacity) < 0.99) { el.style.setProperty('opacity', '1', 'important'); if (cs.transform !== 'none') el.style.setProperty('transform', 'none', 'important'); if (cs.filter !== 'none') el.style.setProperty('filter', 'none', 'important'); }
  }
}

const KILL = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}';

// Migration animations (30 Nov 2026): elements that animate by themselves when their screen comes into view (appear
// and reveal effects of Framer, Webflow, AOS, or the new site's own code), watched frame by frame for 1.3 s. A
// candidate starts transparent, shifted or scaled; it counts when it ends visible and in place (a parallax layer ends
// shifted, a ticker never stops). Returns, per element, the start state and the measured duration and delay, rounded
// so identical effects group together. Measured the same way on both sites, so "7 on the old page, 0 on the new" holds
// whatever the builder or library.
async function watchReveals() {
  const vh = innerHeight, read = (el) => {
    const cs = getComputedStyle(el), m = cs.transform; let tx = 0, ty = 0, sc = 1;
    if (m && m !== 'none') { const v = m.slice(m.indexOf('(') + 1, -1).split(',').map(Number); if (v.length === 6) { tx = v[4]; ty = v[5]; } else { tx = v[12]; ty = v[13]; } sc = Math.hypot(v[0], v[1]); }
    return [+cs.opacity, tx, ty, sc];
  };
  const els = [], first = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.bottom < -100 || r.top > vh + 100) continue;
    const v = read(el); if (v[0] < 0.95 || Math.abs(v[1]) + Math.abs(v[2]) > 4 || Math.abs(v[3] - 1) > 0.03) { els.push(el); first.push(v); }
    if (els.length >= 400) break;
  }
  if (!els.length) return [];
  const last = first.map((x) => x.slice()), t0 = performance.now(), start = [], end = [];
  while (performance.now() - t0 < 1300) {
    await new Promise((r) => requestAnimationFrame(r));
    const now = performance.now() - t0;
    els.forEach((el, i) => { const v = read(el); if (v.some((x, k) => Math.abs(x - last[i][k]) > (k === 0 ? 0.01 : k === 3 ? 0.002 : 0.5))) { if (start[i] == null) start[i] = now; end[i] = now; last[i] = v; } });
  }
  const out = [], r1 = (x, s) => Math.round(x / s) * s;
  els.forEach((el, i) => {
    if (start[i] == null) return;
    const a = first[i], b = last[i];
    const shown = b[0] > 0.95 && a[0] < b[0] - 0.3, moved = Math.abs(b[1]) + Math.abs(b[2]) < 2 && Math.abs(a[1]) + Math.abs(a[2]) >= 8, grew = Math.abs(b[3] - 1) < 0.02 && Math.abs(a[3] - 1) >= 0.05;
    if (!shown && !moved && !grew) return;
    const from = {};
    if (a[0] < 0.95) from.opacity = +r1(a[0], 0.1).toFixed(1);
    if (Math.abs(a[1]) >= 8) from.x = r1(a[1], 5);
    if (Math.abs(a[2]) >= 8) from.y = r1(a[2], 5);
    if (Math.abs(a[3] - 1) >= 0.05) from.scale = +r1(a[3], 0.05).toFixed(2);
    out.push({ from, d: +r1((end[i] - start[i]) / 1000, 0.1).toFixed(1), dl: +r1(start[i] / 1000, 0.1).toFixed(1) });
  });
  return out;
}

export async function capture(browser, url) {
  const page = await browser.newPage();
  try {
    await page.setUserAgent('Mozilla/5.0 (compatible; CalqueBot/1.0; +https://getcalque.com)');
    await page.setViewport({ width: WIDTH, height: VIEW_H, deviceScaleFactor: SCALE });
    const resp = await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
    if (!resp) return { error: 'did not load' };
    // One capture per screen while scrolling, as full-page capture tools do: whatever loads on scroll (lazy images,
    // background images, reveal effects) is there when its screen is taken. Fixed and sticky bars are hidden after the
    // first screen so they are not repeated down the page.
    const h = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), MAX_H);
    const shots = [], motion = { n: 0, fx: [] }, groups = new Map();
    for (let y = 0; y < h; y += VIEW_H) {
      await page.evaluate((yy) => window.scrollTo(0, yy), y);
      await new Promise((r) => setTimeout(r, 80));
      // What animates by itself as this screen comes into view, before anything is frozen for the picture.
      const m = await page.evaluate(watchReveals).catch(() => []);
      for (const r of m) { motion.n++; const k = JSON.stringify(r); groups.set(k, (groups.get(k) || 0) + 1); }
      await page.waitForNetworkIdle({ idleTime: 300, timeout: 800 }).catch(() => {});
      const kill = await page.addStyleTag({ content: KILL }).catch(() => null);
      await page.evaluate(settle).catch(() => {});
      await new Promise((r) => setTimeout(r, 120));
      const top = await page.evaluate(() => window.scrollY);
      shots.push({ y: top, buf: Buffer.from(await page.screenshot({ type: 'jpeg', quality: 80 })) });
      if (kill) await kill.evaluate((n) => n.remove()).catch(() => {});
      if (y === 0) await page.evaluate(() => { for (const el of document.querySelectorAll('body *')) { const p = getComputedStyle(el).position; if (p === 'fixed' || p === 'sticky') el.style.setProperty('visibility', 'hidden', 'important'); } });
    }
    motion.fx = [...groups].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => ({ ...JSON.parse(k), n }));
    return { buf: await stitch(browser, shots, h), h, status: resp.status(), motion };
  } catch (e) { return { error: String(e.message || e).slice(0, 120) }; }
  finally { await page.close().catch(() => {}); }
}

// The screens drawn at their scroll offset on one canvas, saved as one JPEG.
async function stitch(browser, shots, h) {
  const page = await browser.newPage();
  try {
    const b64 = await page.evaluate(async (list, W, H, S) => {
      const c = document.createElement('canvas'); c.width = W * S; c.height = H * S; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      for (const s of list) { const i = new Image(); await new Promise((r) => { i.onload = r; i.onerror = r; i.src = 'data:image/jpeg;base64,' + s.b; }); x.drawImage(i, 0, s.y * S); }
      return c.toDataURL('image/jpeg', 0.7).split(',')[1];
    }, shots.map((s) => ({ y: s.y, b: s.buf.toString('base64') })), WIDTH, h, SCALE);
    return Buffer.from(b64, 'base64');
  } finally { await page.close().catch(() => {}); }
}

// Share of the picture that differs. Both images are scaled to 160 px wide and cut into bands of 8 rows; each band of
// the old page is matched with the closest band of the new one within about 500 px of where the previous band matched,
// so a section a little taller or shorter shifts what follows without making it all "different" (Framer test,
// 30 Nov 2026: a 30 px shorter hero made every page 40 to 57% different). A band counts by the share of its pixels
// whose colour moved; bands with no match (a section missing or added) count in full, as does the extra height.
export async function difference(browser, a, b) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async (a64, b64) => {
      const load = (s) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'data:image/jpeg;base64,' + s; });
      const [ia, ib] = await Promise.all([load(a64), load(b64)]);
      const W = 160, ha = Math.round(ia.height * W / ia.width), hb = Math.round(ib.height * W / ib.width);
      const px = (img, hh) => { const c = document.createElement('canvas'); c.width = W; c.height = hh; const x = c.getContext('2d'); x.drawImage(img, 0, 0, W, hh); return x.getImageData(0, 0, W, hh).data; };
      const da = px(ia, ha), db = px(ib, hb), B = 8, R = 64;
      const bandDiff = (ya, yb) => { let d = 0; for (let y = 0; y < B; y++) { const ra = (ya + y) * W * 4, rb = (yb + y) * W * 4; for (let x = 0; x < W * 4; x += 4) if (Math.abs(da[ra + x] - db[rb + x]) + Math.abs(da[ra + x + 1] - db[rb + x + 1]) + Math.abs(da[ra + x + 2] - db[rb + x + 2]) > 60) d++; } return d / (B * W); };
      let off = 0, total = 0, n = 0;
      for (let ya = 0; ya + B <= ha; ya += B) {
        let best = 1, bestOff = off;
        // nearest offsets first, so plain bands (a black hero) keep the current alignment instead of drifting
        for (let k = 0; k <= R; k += 2) for (const o of k ? [off + k, off - k] : [off]) { const yb = ya + o; if (yb < 0 || yb + B > hb) continue; const d = bandDiff(ya, yb); if (d < best - 0.01) { best = d; bestOff = o; } if (best === 0) { k = R + 1; break; } }
        off = bestOff; total += best; n++;
      }
      const extra = Math.max(0, hb - ha) / B;
      return Math.round(((total + extra) / (n + extra || 1)) * 100);
    }, a.toString('base64'), b.toString('base64'));
  } finally { await page.close().catch(() => {}); }
}

// pages: [{ path, src: Upload | url (kept from an earlier check), tgt: Upload }]; returns [{ path, diff, src, tgt, hs, ht, error? }].
// hashes: the target pages' HTML as just read (path → hash). A page whose HTML and old-site picture are those of the
// last comparison keeps that comparison's result: same HTML, same assets, same picture (4 Dec 2026).
export async function visualCheck({ source, target, pages, hashes = {}, log = () => {}, budgetMs = 6 * 60000 }) {
  if (!pages?.length) return [];
  const { default: puppeteer } = await import('puppeteer-core');
  const { put } = await import('@vercel/blob');
  // tabs never throttled in the background: several pages are captured at once (4 Dec 2026)
  const browser = await puppeteer.launch({ executablePath: process.env.CALQUE_CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const t0 = Date.now(), out = [];
  const up = async (u, buf) => (await put(u.pathname, buf, { access: 'public', token: u.clientToken, contentType: 'image/jpeg', addRandomSuffix: true })).url;
  try {
    // Pages three at a time, and the old and new site of a page at the same time (4 Dec 2026, Mailpool: 18 pages one
    // after the other took 6 min 48 of a 7 min 20 comparison). Each page has its own tab, so captures never share a
    // scroll position or a style; the results keep the pages' order.
    let kept = 0;
    const one = async (p) => {
      const th = hashes[p.path], was = p.prev;
      // and never older than a day, whatever the HTML says
      if (th && was?.th === th && was.tgt && typeof p.src === 'string' && typeof was.diff === 'number' && was.at && Date.now() - Date.parse(was.at) < 864e5) {
        kept++;
        return { path: p.path, src: p.src, hs: p.hs, ms: p.ms, tgt: was.tgt, ht: was.ht, mt: was.mt, diff: was.diff, th, at: was.at };
      }
      const r = { path: p.path, th, at: new Date().toISOString() };
      const tP = capture(browser, target.replace(/\/$/, '') + p.path);
      const sP = typeof p.src === 'string' ? null : capture(browser, source.replace(/\/$/, '') + p.path);
      const t = await tP;
      let s;
      if (typeof p.src === 'string') { // kept from an earlier check
        try { const res = await fetch(p.src); s = res.ok ? { buf: Buffer.from(await res.arrayBuffer()), h: p.hs } : null; } catch { s = null; }
        r.src = p.src; r.hs = p.hs; if (p.ms) r.ms = p.ms;
      }
      if (!s) { s = await (sP || capture(browser, source.replace(/\/$/, '') + p.path)); if (s.buf && p.srcUp) { r.src = await up(p.srcUp, s.buf).catch(() => undefined); r.hs = s.h; } if (s.motion) r.ms = s.motion; }
      // An old capture kept from before animations were measured: measure them once now (the picture stays as kept).
      if (s && !r.ms) { const m = await capture(browser, source.replace(/\/$/, '') + p.path); if (m.motion) r.ms = m.motion; }
      if (t.motion) r.mt = t.motion;
      if (t.buf && p.tgt) { r.tgt = await up(p.tgt, t.buf).catch(() => undefined); r.ht = t.h; }
      if (s?.buf && t.buf) r.diff = await difference(browser, s.buf, t.buf); else r.error = t.error || s?.error || 'not captured';
      return r;
    };
    let next = 0, left = 0;
    const slots = Array(pages.length);
    await Promise.all(Array.from({ length: Math.min(3, pages.length) }, async () => {
      while (next < pages.length) {
        if (Date.now() - t0 > budgetMs) { left = pages.length - next; next = pages.length; break; }
        const k = next++; slots[k] = await one(pages[k]);
      }
    }));
    if (left) log(`visual: time budget reached, ${left} pages left`);
    out.push(...slots.filter(Boolean));
    if (kept) log(`visual: ${kept} unchanged pages kept from the last comparison`);
  } finally { await browser.close().catch(() => {}); }
  log(`visual: ${out.length} pages compared`);
  return out;
}
