// Agent readiness (8 Dec 2026): can AI crawlers and agents reach, find and read the site? Pure functions here, tested
// in action/test/agent-ready.test.mjs; scan.mjs makes the requests, analyze.mjs turns the results into issues.
// The bots come from ai-bots.json, a copy of web/lib/ai-bots.json (node scripts/sync-ai-bots.mjs).
import fs from 'node:fs';

export const AI = JSON.parse(fs.readFileSync(new URL('./ai-bots.json', import.meta.url), 'utf8'));

// robots.txt in groups, as crawlers read it: one or more User-agent lines, then their rules
export function robotsGroups(text) {
  const groups = []; let cur = null, inAgents = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i); if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') { if (!cur || !inAgents) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(val.toLowerCase()); inAgents = true; }
    else if (key === 'allow' || key === 'disallow') { if (cur) cur.rules.push({ allow: key === 'allow', path: val }); inAgents = false; }
    else inAgents = false;
  }
  return groups;
}

// What one bot may read: its own group (token match, case-insensitive), else the * group. "blocked": the home page is
// disallowed and nothing allows it back; "partial": some paths are disallowed (the pages under them are not read).
export function botAccess(groups, key) {
  const k = key.toLowerCase();
  const own = groups.filter((g) => g.agents.includes(k)), star = groups.filter((g) => g.agents.includes('*'));
  const use = own.length ? own : star; const via = own.length ? 'own' : star.length ? 'star' : 'none';
  const rules = use.flatMap((g) => g.rules);
  const dis = rules.filter((r) => !r.allow && r.path), allowRoot = rules.some((r) => r.allow && (r.path === '/' || r.path === '/$'));
  if (dis.some((r) => r.path === '/' || r.path === '/*') && !allowRoot) return { status: 'blocked', via };
  // folders that are never pages people should find (API, admin, build files) do not make a partial block
  const paths = dis.map((r) => r.path).filter((p) => p !== '/' && p !== '/*').filter((p) => !/^\/(api|_next|admin|wp-admin|cgi-bin|private|tmp|static|assets|cdn-cgi|auth|login|account|cart|checkout|search)\b/i.test(p) && !/[?*]|\.(json|xml|js|css)$/i.test(p));
  return paths.length ? { status: 'partial', via, paths: [...new Set(paths)].slice(0, 8) } : { status: 'allowed', via };
}

export function robotsAi(text) {
  const groups = robotsGroups(text);
  const bots = AI.bots.map((b) => ({ key: b.key, operator: b.operator, type: b.type, ...botAccess(groups, b.key) }));
  return { bots, starBlocksAll: botAccess(groups, 'calque-no-such-bot').status === 'blocked' };
}

// Content Signals (contentsignals.org, Cloudflare): what the site lets AI do with its pages, in robots.txt
export function contentSignal(text) {
  const m = String(text || '').match(/^\s*content-signal\s*:\s*(.+)$/im); if (!m) return null;
  const out = {};
  for (const part of m[1].split(',')) { const [k, v] = part.split('=').map((x) => x?.trim().toLowerCase()); if (k && v) out[k] = v === 'yes'; }
  return out;
}

// The links an llms.txt gives, on the site's own host (30 at most)
export function llmsLinks(text, origin) {
  const host = new URL(origin).host, out = new Set();
  for (const m of String(text || '').matchAll(/\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\)|(?:^|\s)(https?:\/\/\S+)/g)) {
    try { const u = new URL((m[1] || m[2]).replace(/[.,;]+$/, ''), origin); if (u.host === host) out.add(u.pathname + u.search); } catch {}
    if (out.size >= 30) break;
  }
  return [...out];
}

// A crawler's own user agent, as it sends it, for the firewall check
export const BOT_UA = {
  GPTBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  ClaudeBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  PerplexityBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
};
// An answer that refuses the visitor: an error status, or a challenge page from the host or the firewall
export function refused(status, headers, body) {
  if ([401, 403, 429, 503].includes(status)) return true;
  const h = (n) => (headers?.get ? headers.get(n) : headers?.[n]) || '';
  if (/challenge/i.test(h('cf-mitigated')) || /challenge|deny/i.test(h('x-vercel-mitigated'))) return true;
  return status === 200 && body.length < 30000 && /<title>\s*(just a moment|attention required|access denied|vercel security checkpoint)/i.test(body);
}

// Robots meta or X-Robots-Tag directives that keep a page out of AI answers
export function aiDirectives(meta, header) {
  const all = `${meta || ''}, ${header || ''}`.toLowerCase();
  const out = [];
  if (/\bnosnippet\b/.test(all)) out.push('nosnippet');
  if (/max-snippet\s*:\s*0\b/.test(all)) out.push('max-snippet:0');
  if (/\bnoai\b/.test(all)) out.push('noai');
  return out;
}

export const markdownAnswer = (contentType, body) => /markdown/i.test(contentType || '') || (/text\/plain/i.test(contentType || '') && !/<html|<body/i.test(String(body).slice(0, 2000)) && /^#|\n#/.test(String(body).slice(0, 4000)));
