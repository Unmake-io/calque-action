// Source index: where each visible text and each class list of the site lives in its code, read from the repository
// the scan runs on (no build plugin, any framework). The viewer looks an element up by its text, else its classes, so
// a visual edit tells the agent the file and the line: "app/page.tsx:42". Text that comes from data (a CMS, an API) is
// not in the code and has no entry; text kept in a data file (content.ts, a .md post) points there.
import fs from 'node:fs';
import path from 'node:path';

const EXT = /\.(tsx|jsx|ts|js|mjs|astro|svelte|vue|html|md|mdx)$/;
const SKIP_DIR = new Set(['node_modules', '.next', 'dist', 'build', 'out', '.svelte-kit', '.nuxt', '.output', '.astro', '.vercel', 'coverage', '.git', '.turbo', 'public', 'test', 'tests', '__tests__', 'e2e', 'scripts']);
const MAX_FILES = 4000, MAX_BYTES = 400_000, MAX_TEXTS = 6000, MAX_CLASSES = 3000;

// The same normalisation runs in the viewer (normText / normCls): keep them in step.
// folders of sketches that the site does not render: an id there would point at the wrong file
const SCRATCH = /(^|\/)(prototypes?|mockups?|examples?|sandbox|playground|sketches)\//i;
export const normText = (s) => String(s || '').replace(/&nbsp;| /g, ' ').replace(/&amp;/g, '&').replace(/&apos;|&#39;|’/g, "'").replace(/&quot;|[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120);
export const normCls = (s) => [...new Set(String(s || '').split(/\s+/).filter((c) => c && !/[${}]/.test(c)))].sort().join(' ').slice(0, 200);

function* files(dir, root, n = { c: 0 }) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of list) {
    if (n.c >= MAX_FILES) return;
    if (d.name.startsWith('.') && d.name !== '.') continue;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) { if (!SKIP_DIR.has(d.name)) yield* files(p, root, n); }
    else if (EXT.test(d.name) && !/\.(test|spec|d)\.[a-z]+$/.test(d.name)) { n.c++; yield path.relative(root, p); }
  }
}

// Text a person would read: at least two words or 12 characters, not code, a path, a URL or a class list.
const looksLikeText = (t) => {
  if (t.length < 3 || t.length > 400) return false;
  if (/^(https?:|\/|\.\/|@|#[0-9a-f]{3,8}$)/i.test(t) || /[{};=<>]|=>|\(\)/.test(t)) return false;
  if (!/[a-zà-ÿ]/i.test(t)) return false;
  const words = t.split(' ');
  if (words.length < 2 && t.length < 12) return false;
  if (words.length > 1 && words.every((w) => /^[a-z0-9:_\-\[\]\/.%!]+$/.test(w) && /[-:]/.test(w))) return false; // a utility class list
  return true;
};

// `seen`: the texts the scanned pages show (scan.mjs). Every text is read first, then the ones the site shows are
// kept before the others, so the cap never drops a text a visitor sees for one that only lives in a data file.
export function buildSourceIndex(repo, root = '', seen = new Set()) {
  const base = path.join(repo, root || '.');
  const texts = new Map(), classes = new Map(), ids = new Map(), tr = new Map(), comps = {};
  // the same place read by two passes (a text alone on its line in a .astro file, 9 Dec 2026) counts once: it made a
  // single text look repeated, and Calque left its edit to the agent
  const add = (m, k, loc, cap) => { if (!k) return; const v = m.get(k); if (v) { if (v.includes(loc) || v.at?.(-1) === loc) return; if (v.length < 3) v.push(loc); v.n = (v.n || 1) + 1; } else if (m.size < (m === texts ? cap * 8 : cap)) m.set(k, [loc]); };
  // what a visitor reads first: pages, components and content, then the rest; API routes and the docs at the root
  // (README, CLAUDE.md…) are not shown on the site. On a big repository the caps used to fill up with whatever came
  // first (Privacyboard, 30 Nov 2026: 6,000 texts reached before its home page copy).
  const rank = (f) => /(^|\/)api\//.test(f) ? 9 : /(^|\/)(app|pages|src\/pages|src\/app|routes|src\/routes)\//.test(f) ? 0 : /(^|\/)(components?|sections?|ui|layouts?|content|data|posts|copy|i18n|locales?)\//.test(f) || /(copy|content|strings)\.[jt]sx?$/.test(f) ? 1 : 2;
  const list = [...files(base, repo)].filter((f) => !(/\.md$/i.test(f) && !f.includes('/')) && !/(^|\/)api\/.*\.(ts|js|mjs)$/.test(f)).sort((a, b) => rank(a) - rank(b));
  for (const rel of list) {
    let src = ''; try { const st = fs.statSync(path.join(repo, rel)); if (st.size > MAX_BYTES) continue; src = fs.readFileSync(path.join(repo, rel), 'utf8'); } catch { continue; }
    const lines = src.split('\n'); const md = /\.mdx?$/.test(rel);
    // text between two tags that a formatter wrapped over several lines (a long paragraph in JSX, Vue, Svelte, Astro or
    // HTML): the element's whole text is on no single line, so it is indexed as one, at the line where it starts
    // (30 Nov 2026: most long paragraphs had no line, so no simple edit could be made on them)
    if (!md) for (const m of src.matchAll(/>([^<>{}]{3,1200})</g)) {
      if (!m[1].includes('\n')) continue;
      const t = m[1].replace(/\s+/g, ' ').trim(); if (!looksLikeText(t)) continue;
      const at = m.index + 1 + m[1].search(/\S/);
      add(texts, normText(t), `${rel}:${src.slice(0, at).split('\n').length}`, MAX_TEXTS);
    }
    // where each component starts (export function Hero, const Card = (…) =>, Vue/Svelte/Astro: the file itself), so a
    // line can be named after the component that holds it
    if (/\.(tsx|jsx)$/.test(rel)) { const cs = []; lines.forEach((l, i) => { const m = l.match(/^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Z]\w*)|^\s*(?:export\s+)?const\s+([A-Z]\w*)\s*(?::[^=]+)?=\s*(?:\([^)]*\)|\w+)\s*=>/); if (m) cs.push([i + 1, m[1] || m[2]]); }); if (cs.length && Object.keys(comps).length < 1500) comps[rel] = cs.slice(0, 60); }
    lines.forEach((line, i) => {
      const loc = `${rel}:${i + 1}`;
      // class lists: class="…", className="…", class:list, cn("…"), clsx("…"), tw`…`
      for (const m of line.matchAll(/\b(?:class|className)\s*=\s*\{?\s*["'`]([^"'`]{2,300})["'`]/g)) add(classes, normCls(m[1]), loc, MAX_CLASSES);
      for (const m of line.matchAll(/\b(?:cn|clsx|classNames|cva|twMerge)\(\s*["'`]([^"'`]{2,300})["'`]/g)) add(classes, normCls(m[1]), loc, MAX_CLASSES);
      // translation pairs (2 Dec 2026): L('Start free', 'Commencer gratuitement'), t('…', '…'), { en: '…', fr: '…' } on one
      // line: each text points to the other, so the editor can offer the other language and Calque change both
      const pair = (a, b) => { const x = a.replace(/\\(.)/g, '$1').trim(), y = b.replace(/\\(.)/g, '$1').trim(); if (x !== y && looksLikeText(x) && looksLikeText(y) && tr.size < MAX_CLASSES) { if (!tr.has(normText(x))) tr.set(normText(x), y.slice(0, 400)); if (!tr.has(normText(y))) tr.set(normText(y), x.slice(0, 400)); } };
      for (const m of line.matchAll(/(?<![\w.$])(?:L|t|T|tr|_|__|translate|i18n|lang|loc|localize)\(\s*(["'`])((?:(?!\1)[^\\\n]|\\.){2,400})\1\s*,\s*(["'`])((?:(?!\3)[^\\\n]|\\.){2,400})\3\s*\)/g)) pair(m[2], m[4]);
      for (const m of line.matchAll(/\b[a-z]{2}\s*:\s*(["'`])((?:(?!\1)[^\\\n]|\\.){2,400})\1\s*,\s*[a-z]{2}\s*:\s*(["'`])((?:(?!\3)[^\\\n]|\\.){2,400})\3/g)) pair(m[2], m[4]);
      // ids (2 Dec 2026): a section or a panel with no text of its own is still found by its id, on it or around it
      if (!SCRATCH.test(rel)) for (const m of line.matchAll(/(?<![\w-])id\s*=\s*\{?\s*["']([A-Za-z][\w:.-]{1,80})["']/g)) add(ids, m[1], loc, MAX_CLASSES);
      if (md) { const t = line.replace(/^\s*(#{1,6}|[-*+]|\d+\.)\s+/, '').replace(/[*_`]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim(); if (looksLikeText(t)) add(texts, normText(t), loc, MAX_TEXTS); return; }
      // JSX / template text between tags, and lines of text inside an element
      for (const m of line.matchAll(/>([^<>{}]{3,400})</g)) { const t = m[1].trim(); if (looksLikeText(t)) add(texts, normText(t), loc, MAX_TEXTS); }
      const bare = line.trim();
      if (bare && !/[<>{}();=]/.test(bare) && !/^(import|export|const|let|var|return|\/\/|\*|\/\*)/.test(bare) && looksLikeText(bare)) add(texts, normText(bare), loc, MAX_TEXTS);
      // string literals (content arrays, props such as title="…", data files)
      for (const m of line.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.){3,400})\1/g)) {
        const before = line.slice(0, m.index);
        if (/\b(import|from|require)\s*\(?\s*$/.test(before) || /\b(class|className|href|src|id|key|type|rel|name|role|variant|size)\s*[=:]\s*\{?\s*$/.test(before)) continue;
        const t = m[2].replace(/\\(.)/g, '$1').trim(); if (looksLikeText(t)) add(texts, normText(t), loc, MAX_TEXTS);
      }
    });
  }
  const out = (m) => Object.fromEntries([...m].map(([k, v]) => [k, v.n > 1 ? [...v, v.n] : [...v]]));
  // the texts the site shows first, then the rest, up to the cap
  const keep = new Map([...texts].filter(([k]) => seen.has(k)).concat([...texts].filter(([k]) => !seen.has(k))).slice(0, MAX_TEXTS));
  return { v: 1, root: root || '', texts: out(keep), classes: out(classes), ids: out(ids), tr: Object.fromEntries(tr), comps };
}
