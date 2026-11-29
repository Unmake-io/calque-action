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
  const out = items.map((it) => {
    let els = q(it.scope === 'all' && it.group ? it.group : it.selector);
    // The agent's change may move the element (a wrapper added, siblings reordered): find it again by tag and text.
    if (!els.length && it.text) {
      const want = [norm(it.changes.text?.to), norm(it.text)].filter(Boolean).map((t) => t.slice(0, 40));
      els = q(it.tag).filter((e) => want.some((t) => norm(e.textContent).includes(t))).slice(0, it.scope === 'all' ? 999 : 1);
    }
    const props = {};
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
      if (!els.length) { props[p] = 'not'; continue; }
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
    return { found: els.length, props };
  });
  probe.remove();
  return out;
}

// One verdict for a request: done when every property of every element is done, partial when some are.
export function verdictOf(items) {
  const all = items.flatMap((i) => Object.values(i.props));
  if (!all.length) return 'none'; // only comments: nothing to measure
  const done = all.filter((v) => v === 'done').length;
  return done === all.length ? 'done' : done || all.includes('partial') ? 'partial' : 'not';
}
