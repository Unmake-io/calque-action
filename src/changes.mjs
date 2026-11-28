// Which parts of a page changed between two scans (or between production and a preview), from the content blocks the
// scanner hashes on each page. Deterministic: blocks are matched by hash first, so content moving down the page does
// not count as a change; what is left is new, removed or altered. Only the innermost changed blocks are kept.
const deepest = (list) => list.filter((a) => !list.some((b) => b !== a && b.startsWith(a + ' > ')));
function unmatched(a, b) { // items of a whose hash is not in b (as a multiset)
  const pool = new Map(); for (const x of b) pool.set(x[1], (pool.get(x[1]) || 0) + 1);
  const out = []; for (const x of a) { const c = pool.get(x[1]); if (c) pool.set(x[1], c - 1); else out.push(x); }
  return out;
}
const multiset = (arr) => arr.slice().sort().join('\n');

// Block files start with a version marker when the way blocks are hashed changes (v2: asset URLs without Vercel's
// deployment id). Blocks hashed differently cannot be compared: that scan becomes the new baseline, with no change.
export const BLOCKS_VERSION = 'v2';
// Files are either an array (v1, or ['v2', ...blocks]) or an object { v, blocks, fp, at, result }.
const asArray = (f) => (f && !Array.isArray(f) && Array.isArray(f.blocks) ? [f.v || 'v2', ...f.blocks] : f);
const versionOf = (arr) => (typeof arr[0] === 'string' ? arr[0] : 'v1');
const body = (arr) => (typeof arr[0] === 'string' ? arr.slice(1) : arr);

export function diffBlocks(prevFile, nextFile) {
  const prevAll = asArray(prevFile), nextAll = asArray(nextFile);
  if (!Array.isArray(prevAll) || !Array.isArray(nextAll)) return null;
  if (versionOf(prevAll) !== versionOf(nextAll)) return null;
  const prev = body(prevAll), next = body(nextAll);
  if (!prev.length || !next.length) return null;
  const fresh = unmatched(next, prev), gone = unmatched(prev, next);
  if (!fresh.length && !gone.length) return null;
  const prevK = new Map(prev.map((b) => [b[0], b])), nextK = new Map(next.map((b) => [b[0], b]));
  const changed = deepest(fresh.filter((b) => prevK.has(b[0])).map((b) => b[0]));
  const added = deepest(fresh.filter((b) => !prevK.has(b[0])).map((b) => b[0]));
  const changedBefore = deepest(gone.filter((b) => nextK.has(b[0])).map((b) => b[0]));
  const removed = deepest(gone.filter((b) => !nextK.has(b[0])).map((b) => b[0]));
  return {
    text: multiset(prev.map((b) => b[2])) !== multiset(next.map((b) => b[2])),
    structure: multiset([...prevK.keys()]) !== multiset([...nextK.keys()]),
    style: fresh.some((b) => prevK.has(b[0]) && prevK.get(b[0])[2] === b[2] && prevK.get(b[0])[1] !== b[1]),
    blocks: { changed: changed.slice(0, 40), added: added.slice(0, 40), changedBefore: changedBefore.slice(0, 40), removed: removed.slice(0, 40) },
  };
}

/** Fetches the blocks recorded for a page (a capture string holding { blocks: url }). */
export async function blocksOf(capture) {
  let url = null;
  try { url = capture && capture[0] === '{' ? JSON.parse(capture).blocks : null; } catch {}
  if (!url) return null;
  try { const r = await fetch(url, { signal: AbortSignal.timeout(15000) }); return r.ok ? await r.json() : null; } catch { return null; }
}
