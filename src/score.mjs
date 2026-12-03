// A copy of web/lib/score.ts for the pull request review (the public Action has no web/): keep both in step.
// Site score (3 Dec 2026): one number out of 100 for what the scans found, the same rule for every site, published in
// /docs/checks#score. Calque has no AI of its own: the score is arithmetic on open issues, nothing else.
// Each open issue (kept ones excluded, opportunities never counted) takes a share of its area's score: 7% when high,
// 2.2% medium, 0.6% low, half of that for an issue on one page and all of it when it reaches a fifth of the site (or
// 3 pages). Shares multiply, so an area never goes below zero and the first issues weigh most. The site's score is
// the areas weighted: search and AI 30%, accessibility and mobile 25%, speed 20%, security 15%, design 10%.


export const AREAS = [
  { k: 'search', label: 'Search and AI', weight: 0.3 },
  { k: 'access', label: 'Accessibility and mobile', weight: 0.25 },
  { k: 'speed', label: 'Speed', weight: 0.2 },
  { k: 'security', label: 'Security', weight: 0.15 },
  { k: 'design', label: 'Design', weight: 0.1 },
];
const AREA_OF = { Accessibility: 'access', Mobile: 'access', Performance: 'speed', Security: 'security', 'UI consistency': 'design' };
export const areaOf = (kind) => AREA_OF[kind] || 'search';
const BASE = { high: 0.07, medium: 0.022, low: 0.006 };

const share = (i, total) => {
  const n = Array.isArray(i.pages) ? i.pages.length : Number(i.pages) || 1;
  const reach = Math.min(1, Math.max(1, n) / Math.max(3, total * 0.2));
  return (BASE[i.severity] ?? BASE.low) * (0.5 + 0.5 * reach);
};

export function siteScore(issues, totalPages) {
  const left = { search: 1, access: 1, speed: 1, security: 1, design: 1 };
  for (const i of issues) left[areaOf(i.kind)] *= 1 - share(i, totalPages);
  const areas = AREAS.map((a) => ({ ...a, score: Math.round(left[a.k] * 100) }));
  const exact = AREAS.reduce((s, a) => s + left[a.k] * 100 * a.weight, 0);
  return { score: Math.round(exact), exact, areas };
}

// What fixing an issue (or a group) would add, in points of the site's score, rounded to one decimal place below 1.
export function gainOf(issues, fixed, totalPages) {
  const out = new Set(fixed);
  const g = siteScore(issues.filter((i) => !out.has(i)), totalPages).exact - siteScore(issues, totalPages).exact;
  return g >= 1 ? Math.round(g) : Math.round(g * 10) / 10;
}
