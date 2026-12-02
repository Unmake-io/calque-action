import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { buildSourceIndex, normText } from '../src/source-index.mjs';

test('a paragraph a formatter wrapped over several lines is indexed as one text, at its first line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'si-')); fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), `export default function Page() {\n  return (\n    <section>\n      <p className="lead">\n        Access requests come with their deadline. An incident shows its 72\n        hours and what to notify.\n      </p>\n      <Card title="Invoices that get paid" />\n    </section>\n  );\n}\n`);
  const ix = buildSourceIndex(dir);
  assert.deepEqual(ix.texts[normText('Access requests come with their deadline. An incident shows its 72 hours and what to notify.')], ['app/page.tsx:5']);
  assert.deepEqual(ix.texts['invoices that get paid'], ['app/page.tsx:8']);
});

test('texts the site shows are kept before the others when the repository has more than the cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'si-')); fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib/data.ts'), Array.from({ length: 7000 }, (_, i) => `  'Catalog entry number ${i} with words',`).join('\n') + `\n  'Shown on the home page at last',\n`);
  const shown = 'shown on the home page at last';
  assert.equal(buildSourceIndex(dir).texts[shown], undefined);
  assert.deepEqual(buildSourceIndex(dir, '', new Set([shown])).texts[shown], ['lib/data.ts:7001']);
});

test('ids are indexed, never from a folder of sketches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'si-')); fs.mkdirSync(path.join(dir, 'app')); fs.mkdirSync(path.join(dir, 'prototype'));
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), `export default function Page() {\n  return (\n    <section id="pricing" className="pad">\n      <h2 id={'plans-h'}>Plans</h2>\n    </section>\n  );\n}\n`);
  fs.writeFileSync(path.join(dir, 'prototype/index.html'), `<span id="scanned">Scanned</span>\n`);
  const ix = buildSourceIndex(dir);
  assert.deepEqual(ix.ids.pricing, ['app/page.tsx:3']);
  assert.deepEqual(ix.ids['plans-h'], ['app/page.tsx:4']);
  assert.equal(ix.ids.scanned, undefined);
});

test('translation pairs point to each other, method calls do not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'si-')); fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), `export default function Page() {\n  const s = name.replace('Send now please', 'Sent just now');\n  return <p>{L('Start for free today', 'Commencer gratuitement')}</p>;\n}\nconst lead = { en: 'Privacy on autopilot', fr: 'La conformité en pilote automatique' };\n`);
  const ix = buildSourceIndex(dir);
  assert.equal(ix.tr[normText('Start for free today')], 'Commencer gratuitement');
  assert.equal(ix.tr[normText('Commencer gratuitement')], 'Start for free today');
  assert.equal(ix.tr[normText('Privacy on autopilot')], 'La conformité en pilote automatique');
  assert.equal(ix.tr[normText('Send now please')], undefined);
});
