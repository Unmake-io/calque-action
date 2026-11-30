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
