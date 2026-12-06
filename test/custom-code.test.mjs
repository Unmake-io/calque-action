import test from 'node:test';
import assert from 'node:assert/strict';
import { customOf, foundOnTarget } from '../src/custom-code.mjs';

const OLD = `<script src="https://cdn.jsdelivr.net/npm/hls.js@1.6.11"></script>
<script>!function(o,c){var n=c.documentElement,t=" w-mod-";n.className+=t+"js"}(window,document);</script>
<script>window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag('config', 'G-ABC123');</script>
<script>document.addEventListener('DOMContentLoaded', function() { document.querySelectorAll('video[src$=".m3u8"]').forEach(function(video) {
var src = video.getAttribute('src'); if (Hls.isSupported()) { var hls = new Hls(); hls.loadSource(src); hls.attachMedia(video);
hls.on(Hls.Events.MANIFEST_PARSED, function() { hls.currentLevel = hls.levels.length - 1; video.play(); }); } }); });</script>`;

test('customOf keeps the site\'s own scripts and CDN libraries, not platform or service snippets', () => {
  const c = customOf(OLD, 'https://www.acme.com/');
  assert.deepEqual(c.libs, ['hls.js@1.6.11']);
  assert.equal(c.code.length, 1);
  assert.ok(c.code[0].toks.includes('MANIFEST_PARSED') && c.code[0].toks.includes('loadSource'));
});

test('foundOnTarget finds a script bundled in the new site\'s JavaScript', async () => {
  const { code } = customOf(OLD, 'https://www.acme.com/');
  const pages = { 'https://new.test/': '<script src="/_next/static/chunks/a.js"></script>', 'https://new.test/_next/static/chunks/a.js': 'h.loadSource(s);h.attachMedia(v);h.on(Hls.Events.MANIFEST_PARSED,()=>{h.currentLevel=h.levels.length-1});isSupported();"video[src$=\\".m3u8\\"]"' };
  const get = async (u) => (pages[u] != null ? { status: 200, text: async () => pages[u] } : { status: 404, text: async () => '' });
  assert.deepEqual(await foundOnTarget('https://new.test', ['/'], code, get), [code[0].h]);
  assert.deepEqual(await foundOnTarget('https://new.test', ['/'], code, async (u) => (u.endsWith('/') ? { status: 200, text: async () => '<p>no script</p>' } : { status: 404, text: async () => '' })), []);
});

test('extract counts links without href, not Webflow tab links on a Webflow page', async () => {
  const { extract } = await import('../src/inventory.mjs');
  const tabs = '<a data-w-tab="A" class="w-tab-link">A</a><a data-w-tab="B" class="w-tab-link">B</a><a href="/x">x</a>';
  assert.equal(extract(`<html data-wf-page="1"><body>${tabs}</body></html>`).nohref, 0);
  assert.equal(extract(`<html><body>${tabs}<a href="javascript:void(0)">y</a></body></html>`).nohref, 3);
});
