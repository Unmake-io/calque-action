import { test } from 'node:test';
import assert from 'node:assert/strict';
import { langChecks, langFolders } from '../src/i18n.mjs';

const H = 'example.com', U = (p) => `https://${H}${p}`;
const page = (path, o = {}) => ({ path, status: 200, inSitemap: true, lang: path.startsWith('/fr') ? 'fr' : 'en', hreflang: [], ...o });
const alts = (en, fr) => [['en', U(en)], ['fr', U(fr)], ['x-default', U(en)]];
const rules = (r) => r.map((x) => x.rule).sort();

test('language folders need pages that mirror the primary ones', () => {
  assert.deepEqual(langFolders(['/', '/pricing', '/fr', '/fr/pricing']), ['fr']);
  assert.deepEqual(langFolders(['/', '/et-ee/a', '/et-ee/b']), [], 'no mirror');
  assert.deepEqual(langFolders(['/', '/blog', '/go/x', '/go/y']), [], 'not a language');
});

test('a single-language site gets nothing', () => {
  assert.deepEqual(langChecks([page('/'), page('/pricing')], { host: H }), []);
});

test('a correct multilingual site gets nothing', () => {
  const e = [page('/', { hreflang: alts('/', '/fr') }), page('/fr', { hreflang: alts('/', '/fr') }), page('/pricing', { hreflang: alts('/pricing', '/fr/pricing') }), page('/fr/pricing', { hreflang: alts('/pricing', '/fr/pricing') })];
  assert.deepEqual(langChecks(e, { host: H }), []);
});

test('translated pages without alternates, wrong lang, sitemap without the language', () => {
  const e = [page('/'), page('/pricing'), page('/fr', { inSitemap: false, lang: 'en' }), page('/fr/pricing', { inSitemap: false })];
  const r = langChecks(e, { host: H });
  assert.deepEqual(rules(r), ['hreflang-missing', 'lang-folder', 'sitemap-language']);
  assert.deepEqual(r.find((x) => x.rule === 'lang-folder').pages, ['/fr']);
  assert.equal(r.find((x) => x.rule === 'hreflang-missing').pages.length, 4);
});

test('unknown hreflang (head not read) is never reported as missing', () => {
  const e = [page('/', { hreflang: undefined }), page('/fr', { hreflang: undefined }), page('/fr/a', { hreflang: undefined }), page('/a', { hreflang: undefined })];
  assert.ok(!rules(langChecks(e, { host: H })).includes('hreflang-missing'));
});

test('no x-default, invalid code, no return link, broken target', () => {
  const e = [
    page('/', { hreflang: [['en', U('/')], ['fr', U('/fr')]] }),
    page('/fr', { hreflang: [['fr', U('/fr')]] }),
    page('/a', { hreflang: [['en', U('/a')], ['french', U('/fr/a')], ['fr', U('/fr/gone')], ['x-default', U('/a')]] }),
    page('/fr/a', { hreflang: alts('/a', '/fr/a') }),
    { path: '/fr/gone', status: 404 },
  ];
  const r = langChecks(e, { host: H });
  assert.deepEqual(rules(r), ['hreflang-code', 'hreflang-return', 'hreflang-target', 'hreflang-x-default']);
  assert.deepEqual(r.find((x) => x.rule === 'hreflang-return').pages, ['/']);
  assert.match(r.find((x) => x.rule === 'hreflang-target').detail, /answers 404/);
});
