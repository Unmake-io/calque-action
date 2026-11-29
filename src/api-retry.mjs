// Calls to the Calque API, made sturdier: they identify the Action, and a request turned away by the host's traffic
// protection (a 403 challenge page, 429, a 5xx, or a connection cut off) is retried three times, after 15, 45 and 120
// seconds. GitHub runners share datacenter addresses, which edge protections sometimes challenge for a few minutes.
const API = (process.env.PAGEWISE_API_URL || process.env.CALQUE_API_URL || '').replace(/\/$/, '');
const raw = globalThis.fetch;
// A scan of the API's own host (Calque scanning getcalque.com) has just sent that host every page from this runner, so
// its traffic protection can keep the runner out for longer than three minutes (29 Nov 2026: the upload was turned away
// after every production deploy). Two more waits then, about 15 minutes in all, before the Supabase fallback.
const own = (() => { try { return new URL(process.env.PAGEWISE_SITE_URL || '').host === new URL(API).host; } catch { return false; } })();
const WAITS = own ? [15000, 45000, 120000, 300000, 420000] : [15000, 45000, 120000];
if (API && !raw.__calque) {
  const patched = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    if (!url.startsWith(API)) return raw(input, init);
    const headers = { 'user-agent': 'CalqueAction/1.0 (+https://getcalque.com)', ...(init.headers || {}) };
    for (let i = 0; ; i++) {
      let res;
      try { res = await raw(input, { ...init, headers }); }
      catch (e) { // connection reset or refused while the host turns the runner away
        if (i >= WAITS.length) throw e;
        console.log(`Calque: ${new URL(url).pathname} failed (${e.cause?.code || e.message}), retrying in ${WAITS[i] / 1000}s.`);
        await new Promise((r) => setTimeout(r, WAITS[i])); continue;
      }
      const challenged = res.status === 429 || res.status >= 502 || (res.status === 403 && /html/i.test(res.headers.get('content-type') || ''));
      if (!challenged || i >= WAITS.length) return res;
      console.log(`Calque: ${new URL(url).pathname} answered ${res.status}, retrying in ${WAITS[i] / 1000}s.`);
      await res.body?.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, WAITS[i]));
    }
  };
  patched.__calque = true;
  globalThis.fetch = patched;
}
