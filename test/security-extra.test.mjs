import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseNpm, parsePnpm, parseYarn, parseBun, readLockfile, fixedFor, osvCheck, findBackends, supabaseOpen, firebaseOpen, emailAuth } from '../src/security-extra.mjs';

test('lockfiles', () => {
  assert.deepEqual(parseNpm(JSON.stringify({ packages: { '': {}, 'node_modules/next': { version: '15.1.0' }, 'node_modules/a/node_modules/@x/y': { version: '1.0.0' } } })), [{ name: 'next', version: '15.1.0' }, { name: '@x/y', version: '1.0.0' }]);
  assert.deepEqual(parsePnpm("packages:\n\n  next@15.1.0:\n    resolution: {}\n  '@scope/x@1.2.3(react@19.0.0)':\n    x: 1\n  /old@2.0.0:\n"), [{ name: 'next', version: '15.1.0' }, { name: '@scope/x', version: '1.2.3' }, { name: 'old', version: '2.0.0' }]);
  assert.deepEqual(parseYarn('# yarn\n\n"@a/b@^1.0.0", "@a/b@^1.1.0":\n  version "1.2.0"\n\nleft-pad@^1:\n  version "1.3.0"\n'), [{ name: '@a/b', version: '1.2.0' }, { name: 'left-pad', version: '1.3.0' }]);
  assert.deepEqual(parseBun('{ "lockfileVersion": 1, "packages": { "next": ["next@15.1.0", "", {}], "@a/b": ["@a/b@2.0.0", "", {}], }, }'), [{ name: 'next', version: '15.1.0' }, { name: '@a/b', version: '2.0.0' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'));
  fs.mkdirSync(path.join(dir, 'web'));
  fs.writeFileSync(path.join(dir, 'web/package.json'), JSON.stringify({ dependencies: { next: '15' } }));
  fs.writeFileSync(path.join(dir, 'web/package-lock.json'), JSON.stringify({ packages: { 'node_modules/next': { version: '15.1.0' }, 'node_modules/ms': { version: '2.0.0' } } }));
  const r = readLockfile(dir, 'web');
  assert.equal(r.file, 'web/package-lock.json');
  assert.deepEqual(r.deps, [{ name: 'next', version: '15.1.0', direct: true }, { name: 'ms', version: '2.0.0', direct: false }]);
});

test('fixed version and OSV grouping', async () => {
  const v = { affected: [{ package: { name: 'next' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '14.2.25' }, { introduced: '15.0.0' }, { fixed: '15.2.3' }] }] }] };
  assert.equal(fixedFor(v, 'next', '15.1.0'), '14.2.25' > '15.1.0' ? '' : '15.2.3');
  const fake = async (url, init) => {
    if (url.endsWith('querybatch')) return { ok: true, json: async () => ({ results: [{ vulns: [{ id: 'GHSA-1' }] }, {}] }) };
    return { ok: true, json: async () => ({ id: 'GHSA-1', aliases: ['CVE-2025-29927'], summary: 'Middleware bypass', database_specific: { severity: 'CRITICAL' }, ...v }) };
  };
  const out = await osvCheck([{ name: 'next', version: '15.1.0', direct: true }, { name: 'ms', version: '2.1.3', direct: false }], fake);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, 'critical');
  assert.equal(out[0].fixed, '15.2.3');
  assert.equal(out[0].vulns[0].id, 'CVE-2025-29927');
});

test('backends and open data, counts only', async () => {
  const anon = 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify({ role: 'anon', ref: 'abcdefghijklmnopqrst' })).toString('base64url') + '.signaturesignature';
  const b = findBackends([`createClient("https://abcdefghijklmnopqrst.supabase.co","${anon}")`, 'databaseURL:"https://demo-default-rtdb.firebaseio.com"']);
  assert.deepEqual(b.supabase.map((x) => x.ref), ['abcdefghijklmnopqrst']);
  assert.deepEqual(b.firebase, ['https://demo-default-rtdb.firebaseio.com']);
  const calls = [];
  const fake = async (url, init = {}) => {
    calls.push([init.method || 'GET', url]);
    if (url.endsWith('/rest/v1/')) return { ok: true, json: async () => ({ paths: { '/': {}, '/profiles': {}, '/posts': {}, '/private_notes': {}, '/rpc/fn': {} } }) };
    const t = url.match(/v1\/(\w+)/)[1];
    return { ok: true, headers: { get: () => ({ profiles: '0-0/42', posts: '0-0/7', private_notes: '*/0' })[t] } };
  };
  const r = await supabaseOpen(b.supabase[0], fake);
  assert.deepEqual(r.open, [{ table: 'profiles', rows: 42, sensitive: true }, { table: 'posts', rows: 7, sensitive: false }]);
  assert.ok(calls.filter(([, u]) => !u.endsWith('/rest/v1/')).every(([m]) => m === 'HEAD'), 'tables are only asked for a count');
  const f = await firebaseOpen('https://demo-default-rtdb.firebaseio.com', async (u) => { assert.match(u, /shallow=true/); return { ok: true, json: async () => ({ users: true, orders: true }) }; });
  assert.deepEqual(f, { url: 'https://demo-default-rtdb.firebaseio.com', open: true, keys: ['users', 'orders'] });
});

test('email authentication', async () => {
  const resolver = { resolveMx: async (d) => (d === 'getcalque.com' ? [{ exchange: 'mx' }] : []), resolveTxt: async (d) => (d === 'getcalque.com' ? [['v=spf1 include:_spf.google.com ~all']] : d === '_dmarc.getcalque.com' ? [['v=DMARC1; p=none']] : []) };
  assert.deepEqual(await emailAuth('acme-demo.getcalque.com', resolver), { domain: 'getcalque.com', spf: 'v=spf1 include:_spf.google.com ~all', dmarc: 'v=DMARC1; p=none', dmarcPolicy: 'none' });
});
