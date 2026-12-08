import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { robotsAi, botAccess, robotsGroups, contentSignal, llmsLinks, refused, aiDirectives, markdownAnswer } from '../src/agent-ready.mjs';

// in the private repository only (the public action has no web/ folder)
test('the bot list is the web one', { skip: !fs.existsSync(new URL('../../web/lib/ai-bots.json', import.meta.url)) }, () => {
  assert.equal(fs.readFileSync(new URL('../src/ai-bots.json', import.meta.url), 'utf8'), fs.readFileSync(new URL('../../web/lib/ai-bots.json', import.meta.url), 'utf8'));
});

test('a bot blocked in its own group, others allowed', () => {
  const r = robotsAi('User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /\n');
  assert.equal(r.bots.find((b) => b.key === 'GPTBot').status, 'blocked');
  assert.equal(r.bots.find((b) => b.key === 'ClaudeBot').status, 'allowed');
  assert.equal(r.starBlocksAll, false);
});

test('several user-agents share one group', () => {
  const g = robotsGroups('User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n');
  assert.equal(botAccess(g, 'ClaudeBot').status, 'blocked');
  assert.equal(botAccess(g, 'PerplexityBot').status, 'allowed');
});

test('the * group applies to bots without their own', () => {
  const r = robotsAi('User-agent: *\nDisallow: /\n');
  assert.equal(r.starBlocksAll, true);
  assert.equal(r.bots.find((b) => b.key === 'GPTBot').via, 'star');
});

test('partial blocks list page folders, not technical ones', () => {
  const g = robotsGroups('User-agent: GPTBot\nDisallow: /blog/\nDisallow: /api/\nDisallow: /*.json$\n');
  assert.deepEqual(botAccess(g, 'GPTBot'), { status: 'partial', via: 'own', paths: ['/blog/'] });
});

test('Allow: / wins over Disallow: /', () => {
  assert.equal(botAccess(robotsGroups('User-agent: GPTBot\nDisallow: /\nAllow: /\n'), 'GPTBot').status, 'allowed');
});

test('content signals', () => {
  assert.deepEqual(contentSignal('User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nAllow: /'), { search: true, 'ai-input': true, 'ai-train': false });
  assert.equal(contentSignal('User-agent: *'), null);
});

test('llms.txt links on the same host', () => {
  assert.deepEqual(llmsLinks('# Acme\n- [Pricing](https://acme.com/pricing): plans\n- [Docs](/docs)\n- [X](https://x.com/acme)', 'https://acme.com'), ['/pricing', '/docs']);
});

test('refused answers', () => {
  assert.equal(refused(403, {}, ''), true);
  assert.equal(refused(200, { 'cf-mitigated': 'challenge' }, ''), true);
  assert.equal(refused(200, {}, '<html><title>Just a moment...</title>'), true);
  assert.equal(refused(200, {}, '<html><title>Acme</title>'), false);
});

test('AI directives', () => {
  assert.deepEqual(aiDirectives('index, nosnippet', 'noai'), ['nosnippet', 'noai']);
  assert.deepEqual(aiDirectives('max-snippet:0', ''), ['max-snippet:0']);
  assert.deepEqual(aiDirectives('max-snippet:-1', ''), []);
});

test('markdown answers', () => {
  assert.equal(markdownAnswer('text/markdown; charset=utf-8', '# Acme'), true);
  assert.equal(markdownAnswer('text/plain', '# Acme\n\nText'), true);
  assert.equal(markdownAnswer('text/html', '<html>'), false);
});
