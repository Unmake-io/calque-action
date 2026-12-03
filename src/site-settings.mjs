// Site settings (3 Dec 2026): what the site's Settings tab in Calque shows, read from what a visitor gets: the home
// page's head (favicon, default share image, tools loaded in the head), the not-found page, robots.txt and the
// sitemap. Pure functions on HTML, so they are tested without a browser (test/site-settings.test.mjs).

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(2).find((x) => x != null) ?? null;
const abs = (u, origin) => { try { return u ? new URL(u.replace(/&amp;/g, '&'), origin).href : null; } catch { return null; } };

// Tools a site adds in its head, by the address of their script or a call in an inline one. Names only: Calque shows
// what is there, the agent changes it.
const TOOLS = [
  ['Google Analytics', /googletagmanager\.com\/gtag\/js|google-analytics\.com\/(analytics|ga)\.js|\bgtag\(\s*['"]config['"]\s*,\s*['"]G-/],
  ['Google Tag Manager', /googletagmanager\.com\/gtm\.js|GTM-[A-Z0-9]{4,}/],
  ['Plausible', /plausible\.io\/js/],
  ['Fathom', /cdn\.usefathom\.com/],
  ['Umami', /umami(\.is)?[\w./-]*script\.js|data-website-id/],
  ['PostHog', /posthog(-js)?|\.posthog\.com/i],
  ['Vercel Analytics', /\/_vercel\/insights\/script\.js|va\.vercel-scripts\.com/],
  ['Vercel Speed Insights', /\/_vercel\/speed-insights\/script\.js/],
  ['Segment', /cdn\.segment\.com\/analytics\.js/],
  ['Mixpanel', /cdn\.mxpnl\.com|mixpanel\.init/],
  ['Amplitude', /cdn\.amplitude\.com|amplitude\.getInstance|amplitude\.init/],
  ['Hotjar', /static\.hotjar\.com|hotjar\.com\/c\/hotjar/],
  ['Microsoft Clarity', /clarity\.ms\/tag/],
  ['Meta Pixel', /connect\.facebook\.net\/[\w_]+\/fbevents\.js|fbq\(\s*['"]init/],
  ['LinkedIn Insight', /snap\.licdn\.com\/li\.lms-analytics/],
  ['X Pixel', /static\.ads-twitter\.com\/uwt\.js|twq\(/],
  ['TikTok Pixel', /analytics\.tiktok\.com/],
  ['Intercom', /widget\.intercom\.io|Intercom\(/],
  ['Crisp', /client\.crisp\.chat/],
  ['HubSpot', /js\.hs-scripts\.com|js\.hsforms\.net/],
];

export function headOf(html) {
  return (html.match(/<head[\s\S]*?<\/head>/i)?.[0] || html.slice(0, 60000));
}

export function readHead(html, origin) {
  const head = headOf(html);
  const links = [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  const rel = (t) => (attr(t, 'rel') || '').toLowerCase().split(/\s+/);
  const icon = links.find((t) => rel(t).includes('icon') && !rel(t).includes('mask-icon')) || null;
  const apple = links.find((t) => rel(t).includes('apple-touch-icon')) || null;
  const metas = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  const meta = (k) => { const t = metas.find((x) => (attr(x, 'property') || attr(x, 'name') || '').toLowerCase() === k); return t ? attr(t, 'content') : null; };
  const scripts = [...head.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const tools = [];
  for (const [name, re] of TOOLS) if (scripts.some(([, a, body]) => re.test(attr(`<x ${a}>`, 'src') || '') || (body.length < 20000 && re.test(body)))) tools.push(name);
  // whole-page scripts too: many sites load analytics at the end of the body (Next's <Script> / @vercel/analytics)
  for (const [name, re] of TOOLS) if (!tools.includes(name) && [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)/gi)].some((m) => re.test(m[1]))) tools.push(name);
  const hosts = [...new Set(scripts.map(([, a]) => abs(attr(`<x ${a}>`, 'src'), origin)).filter(Boolean).map((u) => new URL(u)).filter((u) => u.origin !== new URL(origin).origin).map((u) => u.host))].slice(0, 20);
  return {
    favicon: abs(icon && attr(icon, 'href'), origin) || null,
    appleIcon: abs(apple && attr(apple, 'href'), origin) || null,
    image: abs(meta('og:image'), origin),
    siteName: meta('og:site_name'),
    twitter: meta('twitter:site'),
    themeColor: meta('theme-color'),
    lang: (html.match(/<html\b[^>]*\blang\s*=\s*["']?([\w-]+)/i) || [])[1] || null,
    tools, hosts,
  };
}

// A not-found page: the status the site answers for an address that cannot exist, and whether the page is the site's
// own (a heading or a link home) or a framework's default one.
const DEFAULTS = [/This page could not be found/i, /404: NOT_FOUND/, /The page you are looking for doesn't exist/i, /Cannot GET \//, /<center>nginx<\/center>/i];
export function readNotFound(status, html) {
  const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1]?.trim() || null;
  const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const builtIn = DEFAULTS.some((re) => re.test(html)) && text.length < 400;
  return { status, title, custom: status === 404 && !builtIn && text.length > 0, builtIn };
}

export function readRobots(text) {
  if (!text || /<html/i.test(text.slice(0, 300))) return { found: false, text: '', blocksAll: false, sitemaps: [] };
  const star = text.split(/\n(?=user-agent)/i).find((g) => /user-agent:\s*\*/i.test(g)) || '';
  return { found: true, text: text.slice(0, 4000), blocksAll: /disallow:\s*\/\s*($|\n)/i.test(star), sitemaps: [...text.matchAll(/Sitemap:\s*(\S+)/gi)].map((m) => m[1]).slice(0, 10) };
}

// Redirects written in the code: next.config's redirects() entries and vercel.json's "redirects", one level deep.
// Only plain string sources and destinations; anything computed is left to the agent.
export function codeRedirects(files) {
  const out = [];
  for (const { file, text } of files) {
    if (/vercel\.json$/.test(file)) {
      try { for (const r of JSON.parse(text).redirects || []) if (typeof r.source === 'string' && typeof r.destination === 'string') out.push({ from: r.source, to: r.destination, permanent: r.permanent !== false && r.statusCode !== 302 && r.statusCode !== 307, file }); } catch {}
      continue;
    }
    for (const m of text.matchAll(/\{[^{}]*?\bsource\s*:\s*(['"`])([^'"`]+)\1[^{}]*?\}/g)) {
      const dest = m[0].match(/\bdestination\s*:\s*(['"`])([^'"`]+)\1/);
      if (!dest || /\$\{/.test(m[0])) continue;
      out.push({ from: m[2], to: dest[2], permanent: !/\bpermanent\s*:\s*false/.test(m[0]), file });
    }
  }
  return out.slice(0, 300);
}
