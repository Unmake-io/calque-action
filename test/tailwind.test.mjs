// Tailwind-aware edits (30 Nov 2026): web/public/tw-hint.js, shared by the viewer and lib/edits.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { twHint, classFor } = createRequire(import.meta.url)('../../web/public/tw-hint.js');

test('desktop edits replace the class of the same family, at the breakpoint that sets it', () => {
  assert.equal(twHint('font-size', { to: '60px' }, 'text-5xl font-semibold text-white', 1280, 4), 'Tailwind: replace `text-5xl` with `text-6xl`.');
  assert.equal(twHint('font-size', { to: '72px' }, 'text-5xl md:text-6xl', 1280, 4), 'Tailwind: replace `md:text-6xl` with `md:text-7xl`.');
  assert.equal(twHint('padding-top', { to: '24px' }, 'pt-4 px-6', 1280, 4), 'Tailwind: replace `pt-4` with `pt-6`.');
  assert.equal(twHint('color', { to: '#8f8dff', token: '--color-violet-400' }, 'text-white text-lg', 1280, 4), 'Tailwind: replace `text-white` with `text-violet-400`.');
  assert.equal(twHint('border-radius', { to: '12px' }, 'rounded-lg p-4', 1280, 4), 'Tailwind: replace `rounded-lg` with `rounded-xl`.');
  assert.equal(twHint('font-weight', { to: '700' }, 'hover:font-black font-medium', 1280, 4), 'Tailwind: replace `font-medium` with `font-bold`.');
});

test('mobile and tablet edits keep today’s value on wider screens', () => {
  assert.equal(twHint('text-align', { to: 'center' }, 'text-left', 375, 4), 'Tailwind: replace `text-left` with `text-center` and add `md:text-left` so wider screens keep today\'s value.');
  assert.equal(twHint('display', { to: 'none' }, 'flex items-center', 375, 4), 'Tailwind: replace `flex` with `hidden` and add `md:flex` so wider screens keep today\'s value.');
  assert.match(twHint('gap', { to: '16px' }, 'gap-8', 768, 4), /^Tailwind: add `md:gap-4` and add `lg:gap-8`/);
});

test('values off the scale say so, v3 keeps its fixed spacing steps', () => {
  assert.match(twHint('padding-top', { to: '13px' }, 'pt-4', 1280, 4), /`pt-\[13px\]`.*prefer pt-3 \(12px\)/);
  assert.equal(classFor('padding-top', { to: '52px' }, 4).cls, 'pt-13');
  assert.equal(classFor('padding-top', { to: '52px' }, 3).cls, 'pt-13'.replace('13', '[52px]'));
  assert.equal(classFor('border-radius', { to: '4px' }, 3).cls, 'rounded');
  assert.equal(classFor('border-radius', { to: '4px' }, 4).cls, 'rounded-sm');
  assert.equal(twHint('text', { from: 'a', to: 'b' }, 'text-lg', 1280, 4), '');
  assert.equal(twHint('font-size', { to: '60px' }, 'text-5xl', 1280, null), '');
});

test('editor steps walk the theme scale', () => {
  const { twStep, twClass, twScale } = createRequire(import.meta.url)('../../web/public/tw-hint.js');
  assert.equal(twStep('padding-top', 16, 1, 4, false), 20);
  assert.equal(twStep('padding-top', 13, 1, 4, false), 14);
  assert.equal(twStep('padding-top', 13, -1, 4, false), 12);
  assert.equal(twStep('font-size', 36, 1, 4), 48);
  assert.equal(twStep('border-radius', 8, 1, 4), 12);
  assert.equal(twScale('width', 4), null);
  assert.deepEqual(twClass('font-size', '40px', 4), { cls: 'text-[40px]', off: true });
  assert.deepEqual(twClass('padding-top', '24px', 4), { cls: 'pt-6', off: false });
});
