import test from 'node:test';
import assert from 'node:assert';
import { scriptsOf, missingScripts } from '../src/scripts.mjs';

test('Mailpool: Google Tag Manager and Intercom, with their ids', () => {
  const html = `<script>(function(w,d,s,l,i){j.src='https://www.googletagmanager.com/gtm.js?id='+i})(window,document,'script','dataLayer','GTM-ABC1234');</script>
  <script>window.intercomSettings = { api_base: "https://api-iam.intercom.io", app_id: "q1w2e3r4" };</script><script src="https://widget.intercom.io/widget/q1w2e3r4"></script>`;
  assert.deepStrictEqual(scriptsOf(html).map((s) => [s.id, s.ids]), [['gtm', ['GTM-ABC1234']], ['intercom', ['q1w2e3r4']]]);
});

test('missing on the new site, counted by pages', () => {
  const old = [{ svc: [{ id: 'gtm', name: 'Google Tag Manager', kind: 'analytics', ids: ['GTM-ABC1234'] }, { id: 'intercom', name: 'Intercom', kind: 'chat', ids: ['q1w2e3r4'] }] }, { svc: [{ id: 'intercom', name: 'Intercom', kind: 'chat', ids: ['q1w2e3r4'] }] }];
  const now = [{ svc: [{ id: 'gtm', name: 'Google Tag Manager', kind: 'analytics', ids: ['GTM-ABC1234'] }] }, {}];
  assert.deepStrictEqual(missingScripts(old, now).map((s) => [s.id, s.pages]), [['intercom', 2]]);
});

test('a plain page loads nothing', () => assert.deepStrictEqual(scriptsOf('<html><body><script src="/app.js"></script></body></html>'), []));
