import test from 'node:test';
import assert from 'node:assert';
import { sharedOf, tasksOf } from '../src/kit.mjs';

// Mailpool, 4 Dec 2026: two navbars in Webflow, one with "Resources"
test('two versions of a header are two blocks, each with its pages', () => {
  const h3 = { role: 'header', key: 'Product Solutions Company Book a Demo|navbar.w-nav', cls: 'navbar' };
  const h4 = { role: 'header', key: 'Product Solution Resources Company Book a Demo|navbar.w-nav', cls: 'navbar' };
  const ft = { role: 'footer', key: 'Product Solution Resources Company Follow Us|footer', cls: 'footer' };
  const et = { role: 'header', key: 'Toode Lahendused Ettevõte Broneeri demo|navbar.w-nav', cls: 'navbar' };
  const pg = (path, h) => ({ path, sections: [{ i: 0, ...h }, { i: 1, role: 'section', key: path + ' hero text here|hero' }, { i: 2, ...ft }] });
  const pages = [pg('/', h3), pg('/blog', h3), pg('/pricing', h4), pg('/blog/a-post', h4), pg('/et-ee', et)];
  const sh = sharedOf(pages, ['/et-ee']);
  assert.deepStrictEqual(sh.map((x) => [x.id, x.on]), [['header', ['/', '/blog']], ['footer', ['/', '/blog', '/pricing', '/blog/a-post']], ['header-2', ['/pricing', '/blog/a-post']]]);
  assert.strictEqual(pages[2].sections[0].shared, 'header-2');
  const t = tasksOf(pages, sh, []).map((x) => x.title);
  assert.ok(t.includes('Shared block: header and navigation, version 2 (on 2 pages)'), t.join(' | '));
});

test('one header everywhere stays one block', () => {
  const h = { role: 'header', key: 'Home About Pricing Contact|nav', cls: 'nav' };
  const pages = ['/', '/a', '/b'].map((path) => ({ path, sections: [{ i: 0, ...h }] }));
  assert.deepStrictEqual(sharedOf(pages).map((x) => x.id), ['header']);
});

test('a header that only differs by a number (a date in a bar) stays one block', () => {
  const pages = [['/', 'Launch week 12 Dec Home Pricing'], ['/a', 'Launch week 13 Dec Home Pricing'], ['/b', 'Launch week 14 Dec Home Pricing']].map(([path, t]) => ({ path, sections: [{ i: 0, role: 'header', key: `${t}|nav`, cls: 'nav' }] }));
  assert.deepStrictEqual(sharedOf(pages).map((x) => x.id), ['header']);
  assert.ok(pages.every((p) => p.sections[0].shared === 'header'));
});
