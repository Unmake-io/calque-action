// Vercel Trusted Sources (30 Nov 2026): when Calque added a rule trusting this repository's GitHub Actions on Preview,
// the scan opens protected previews with the job's own OIDC token (header x-vercel-trusted-oidc-idp-token), so the user
// adds no bypass and no secret exists. The workflow needs `permissions: id-token: write`. Tokens last minutes, so one
// is fetched again after 4 minutes. Sent only to the preview's host, never to third parties.
const HEADER = 'x-vercel-trusted-oidc-idp-token';
let cur = null, at = 0;
export const oidcAvailable = () => !!(process.env.ACTIONS_ID_TOKEN_REQUEST_URL && process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
export async function oidcToken() {
  if (!oidcAvailable()) return null;
  if (cur && Date.now() - at < 4 * 60e3) return cur;
  try {
    const r = await fetch(process.env.ACTIONS_ID_TOKEN_REQUEST_URL, { headers: { authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN } });
    const j = r.ok ? await r.json() : null;
    if (j?.value) { cur = j.value; at = Date.now(); console.log('::add-mask::' + cur); }
  } catch {}
  return cur;
}
export { HEADER as OIDC_HEADER };
