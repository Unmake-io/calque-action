// The third-party services a page loads (4 Dec 2026, Mailpool: Google Tag Manager and Intercom on the old site, none on
// the rebuilt one; nothing said so). Read from the HTML as served: script sources, inline snippets and their ids. The
// kit turns them into a task (carry them over, on the final domain only), the comparison into a gap before the switch.

// [id, name, kind, test on the HTML, ids found]
const CATALOG = [
  ['gtm', 'Google Tag Manager', 'analytics', /googletagmanager\.com\/(gtm\.js|ns\.html)/i, /\bGTM-[A-Z0-9]{4,10}\b/g],
  ['ga4', 'Google Analytics', 'analytics', /googletagmanager\.com\/gtag\/js|google-analytics\.com\/(analytics|ga)\.js/i, /\b(G-[A-Z0-9]{6,12}|UA-\d{4,10}-\d{1,3})\b/g],
  ['gads', 'Google Ads', 'ads', /googleadservices\.com|gtag\/js\?id=AW-/i, /\bAW-\d{6,12}\b/g],
  ['meta', 'Meta pixel', 'ads', /connect\.facebook\.net\/[^"']*fbevents\.js/i, /fbq\(\s*['"]init['"]\s*,\s*['"](\d{8,20})['"]/g],
  ['linkedin', 'LinkedIn Insight', 'ads', /snap\.licdn\.com\/li\.lms-analytics/i, /_linkedin_partner_id\s*=\s*["']?(\d{4,12})/g],
  ['x', 'X (Twitter) pixel', 'ads', /static\.ads-twitter\.com\/uwt\.js/i, /twq\(\s*['"]config['"]\s*,\s*['"]([a-z0-9]{4,10})['"]/g],
  ['reddit', 'Reddit pixel', 'ads', /redditstatic\.com\/ads\/pixel\.js/i, /rdt\(\s*['"]init['"]\s*,\s*['"]([a-z0-9_-]{6,40})['"]/gi],
  ['hotjar', 'Hotjar', 'analytics', /static\.hotjar\.com|hotjar\.com\/c\/hotjar/i, /hjid\s*:\s*(\d{4,10})/g],
  ['clarity', 'Microsoft Clarity', 'analytics', /clarity\.ms\/tag/i, /clarity\.ms\/tag\/([a-z0-9]{6,14})|\(window,\s*document,\s*["']clarity["'],\s*["']script["'],\s*["']([a-z0-9]{6,14})["']/gi],
  ['plausible', 'Plausible', 'analytics', /plausible\.io\/js/i, null],
  ['vercel', 'Vercel Web Analytics', 'analytics', /\/_vercel\/insights\/script\.js|va\.vercel-scripts\.com|@vercel\/analytics/i, null],
  ['matomo', 'Matomo', 'analytics', /matomo\.(js|php)|piwik\.(js|php)|cdn\.matomo\.cloud/i, /setSiteId['"]?\s*,\s*['"]?(\d{1,6})/g],
  ['umami', 'Umami', 'analytics', /umami\.is\/script\.js|data-website-id=["'][a-f0-9-]{36}["'][^>]*umami|umami[^"']*\/script\.js/i, /data-website-id\s*=\s*["']([a-f0-9-]{36})["']/g],
  ['simpleanalytics', 'Simple Analytics', 'analytics', /scripts\.simpleanalyticscdn\.com/i, null],
  ['pirsch', 'Pirsch', 'analytics', /api\.pirsch\.io\/pa\.js|pirsch\.io\/pirsch/i, null],
  ['fathom', 'Fathom', 'analytics', /cdn\.usefathom\.com/i, /data-site\s*=\s*["']([A-Z0-9]{4,12})["']/g],
  ['posthog', 'PostHog', 'analytics', /posthog\.com|posthog\.init/i, /posthog\.init\(\s*['"](phc_[A-Za-z0-9]{10,60})['"]/g],
  ['segment', 'Segment', 'analytics', /cdn\.segment\.com\/analytics\.js/i, /analytics\.load\(\s*["']([A-Za-z0-9]{10,40})["']/g],
  ['mixpanel', 'Mixpanel', 'analytics', /mixpanel\.com\/libs|mixpanel\.init/i, /mixpanel\.init\(\s*["']([a-f0-9]{20,40})["']/g],
  ['amplitude', 'Amplitude', 'analytics', /amplitude\.com\/libs|amplitude\.getInstance\(\)\.init|cdn\.amplitude\.com/i, null],
  ['hubspot', 'HubSpot', 'marketing', /js\.hs-scripts\.com|js\.hs-analytics\.net/i, /js\.hs-scripts\.com\/(\d{4,12})\.js/g],
  ['intercom', 'Intercom', 'chat', /widget\.intercom\.io|intercomSettings|js\.intercomcdn\.com/i, /app_id\s*:\s*["']([a-z0-9]{6,12})["']|widget\.intercom\.io\/widget\/([a-z0-9]{6,12})/g],
  ['crisp', 'Crisp', 'chat', /client\.crisp\.chat/i, /CRISP_WEBSITE_ID\s*=\s*["']([a-f0-9-]{20,40})["']/g],
  ['tawk', 'Tawk.to', 'chat', /embed\.tawk\.to/i, /embed\.tawk\.to\/([a-f0-9]{16,30}\/[a-z0-9]{6,20})/gi],
  ['drift', 'Drift', 'chat', /js\.driftt\.com/i, /drift\.load\(\s*['"]([a-z0-9]{8,16})['"]/g],
  ['zendesk', 'Zendesk', 'chat', /static\.zdassets\.com\/ekr\/snippet\.js/i, /snippet\.js\?key=([a-f0-9-]{20,40})/g],
  ['chatwoot', 'Chatwoot', 'chat', /chatwootSDK\.run/i, null],
  ['cookiebot', 'Cookiebot', 'consent', /consent\.cookiebot\.com/i, /data-cbid\s*=\s*["']([a-f0-9-]{30,40})["']/g],
  ['axeptio', 'Axeptio', 'consent', /static\.axept\.io/i, /clientId\s*:\s*["']([a-f0-9]{20,30})["']/g],
  ['onetrust', 'OneTrust', 'consent', /cdn\.cookielaw\.org|optanon/i, /data-domain-script\s*=\s*["']([a-f0-9-]{30,40})["']/g],
  ['didomi', 'Didomi', 'consent', /sdk\.privacy-center\.org/i, null],
  ['privacyboard', 'Privacyboard', 'consent', /privacyboard\.io\/(cmp|banner)/i, null],
  ['termly', 'Termly', 'consent', /app\.termly\.io/i, null],
  ['calendly', 'Calendly', 'embed', /assets\.calendly\.com\/assets\/external\/widget\.js/i, null],
  ['stripe', 'Stripe.js', 'payments', /js\.stripe\.com\/v3/i, null],
  ['recaptcha', 'reCAPTCHA', 'forms', /google\.com\/recaptcha\/(api|enterprise)\.js/i, null],
  ['turnstile', 'Cloudflare Turnstile', 'forms', /challenges\.cloudflare\.com\/turnstile/i, null],
  ['vwo', 'VWO', 'testing', /dev\.visualwebsiteoptimizer\.com/i, null],
  ['optimizely', 'Optimizely', 'testing', /cdn\.optimizely\.com\/js/i, /cdn\.optimizely\.com\/js\/(\d{6,14})\.js/g],
  ['rewardful', 'Rewardful', 'marketing', /r\.wdfl\.co\/rw\.js/i, /data-rewardful\s*=\s*["']([a-z0-9]{4,12})["']/g],
  ['firstpromoter', 'FirstPromoter', 'marketing', /cdn\.firstpromoter\.com/i, null],
  ['apollo', 'Apollo', 'marketing', /assets\.apollo\.io\/micro\/website-tracker/i, /appId\s*:\s*["']([a-f0-9]{20,30})["']/g],
  ['rb2b', 'RB2B', 'marketing', /amazonaws\.com\/b2bjsstore\/|ddwl4m2hdecbv\.cloudfront\.net/i, null],
  ['vector', 'Vector', 'marketing', /cdn\.vector\.co\/pixel\.js/i, /vector\.load\(\s*['"]([a-f0-9-]{20,40})['"]/g],
];

/** The services a page loads: [{ id, name, kind, ids }], in catalogue order. */
export function scriptsOf(html) {
  const out = [];
  if (!html) return out;
  for (const [id, name, kind, test, idRe] of CATALOG) {
    if (!test.test(html)) continue;
    const ids = new Set();
    if (idRe) for (const m of html.matchAll(idRe)) { const v = m.slice(1).find(Boolean) || m[0]; if (v) ids.add(v); if (ids.size >= 4) break; }
    out.push({ id, name, kind, ids: [...ids] });
  }
  return out;
}

/** What the old site loads and the new one does not, over every page read: [{ id, name, kind, ids, pages }]. */
export function missingScripts(oldPages, newPages) {
  const had = new Map(), has = new Set();
  for (const p of newPages) for (const s of p.svc || []) has.add(s.id);
  for (const p of oldPages) for (const s of p.svc || []) {
    if (has.has(s.id)) continue;
    const e = had.get(s.id) || { ...s, ids: [...s.ids], pages: 0 };
    for (const i of s.ids) if (!e.ids.includes(i)) e.ids.push(i);
    e.pages++; had.set(s.id, e);
  }
  return [...had.values()];
}
