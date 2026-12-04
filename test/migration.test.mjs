// Migration inventory and comparison (29 Nov 2026). Run: node --experimental-strip-types --test action/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract } from '../src/inventory.mjs';
import { compareInventories, gapsText, visualPages, builderOf } from '../../web/lib/migration.ts';

const page = (body, head = '') => `<!doctype html><html lang="en"><head><title>T</title>${head}</head><body>${body}</body></html>`;

test('forms: builder handlers, actions and field names', () => {
  const p = extract(page(`
    <form id="email-form" name="email-form" data-name="Email Form" method="get" data-wf-page-id="65a" data-wf-element-id="b1"><input name="Email" type="email"><input type="submit" value="Go"></form>
    <form class="wpcf7-form init" action="/contact/#wpcf7-f1" method="post"><input type="hidden" name="_wpcf7" value="1"><input name="your-name"><textarea name="your-message"></textarea></form>
    <form action="https://formspree.io/f/abc" method="post"><input name="email"><input name="g-recaptcha-response"></form>`), 'https://old.example.com/contact');
  assert.equal(p.forms, 3);
  assert.deepEqual(p.fset.map((f) => f.dep), ['webflow', 'wordpress', null]);
  assert.deepEqual(p.fset[0].f, ['Email']);
  assert.deepEqual(p.fset[1].f, ['your-name', 'your-message']);
  assert.deepEqual(p.fset[2].f, ['email']);
  assert.equal(p.fset[2].a, 'https://formspree.io/f/abc');
});

test('assets from other hosts, feeds and image addresses', () => {
  const p = extract(page(`<img src="https://cdn.prod.website-files.com/1/a.webp" alt=""><img srcset="https://framerusercontent.com/images/x.png 1x" alt=""><img src="/local.png" alt="">
    <div style="background-image:url('https://cdn.prod.website-files.com/1/bg.jpg')"></div>`,
    '<link rel="stylesheet" href="https://cdn.prod.website-files.com/1/css/site.css"><link rel="alternate" type="application/rss+xml" href="/feed/"><script src="https://d3e54v103j8qbb.cloudfront.net/js/jquery.js"></script>'), 'https://new.example.com/');
  assert.equal(p.ahosts['cdn.prod.website-files.com'], 3);
  assert.equal(p.ahosts['framerusercontent.com'], 1);
  assert.equal(p.ahosts['new.example.com'], undefined);
  assert.deepEqual(p.feeds, ['https://new.example.com/feed/']);
  assert.ok(p.imgsrc.includes('https://new.example.com/local.png'));
  assert.equal(builderOf('cdn.prod.website-files.com'), 'webflow');
  assert.equal(builderOf('d3e54v103j8qbb.cloudfront.net'), 'webflow');
  assert.equal(builderOf('framerusercontent.com'), 'framer');
  assert.equal(builderOf('i0.wp.com'), 'wordpress');
  assert.equal(builderOf('images.unsplash.com'), null);
});

const inv = (site, entries, extra = {}) => ({ at: '', site, count: entries.length, entries, ...extra });
const pg = (o = {}) => ({ title: 'Contact', h1: 'Contact', words: 100, ...o });

test('comparison: leftovers, forms, broken images, feeds and files', () => {
  const src = inv('https://old.example.com', [
    { path: '/', status: 200, page: pg({ forms: 1, fset: [{ a: '', m: 'get', dep: 'webflow', f: ['Email', 'Company'] }] }) },
    { path: '/feed/', status: 200, light: true, kind: 'feed' },
    { path: '/wp-content/uploads/guide.pdf', status: 200, light: true, kind: 'file' },
  ]);
  const tgt = inv('https://new.vercel.app', [
    { path: '/', status: 200, page: pg({ forms: 1, fset: [{ a: '', m: 'get', dep: 'webflow', f: ['Email'] }], ahosts: { 'cdn.prod.website-files.com': 4 }, asample: { 'cdn.prod.website-files.com': 'https://cdn.prod.website-files.com/1/a.webp' }, badimg: [{ u: 'https://new.vercel.app/img/hero.png', s: 404 }] }) },
    { path: '/feed/', status: 404, light: true },
    { path: '/wp-content/uploads/guide.pdf', status: 404, light: true },
  ], { visual: [{ path: '/', diff: 52, src: 'https://b/old.jpg', tgt: 'https://b/new.jpg' }] });
  const r = compareInventories(src, tgt);
  const home = r.rows.find((x) => x.path === '/');
  const f = home.diffs.map((d) => d.field + ':' + d.level);
  assert.ok(f.includes('form:high'), f.join());
  assert.ok(f.includes('form fields:medium'), f.join());
  assert.ok(f.includes('images:high'), f.join());
  assert.equal(r.leftovers.length, 1);
  assert.equal(r.leftovers[0].builder, 'Webflow');
  assert.equal(r.forms, 1);
  const feed = r.rows.find((x) => x.path === '/feed/'), file = r.rows.find((x) => x.path === '/wp-content/uploads/guide.pdf');
  assert.equal(feed.state, 'missing'); assert.equal(feed.kind, 'feed'); assert.match(feed.diffs[0].fix, /same address/);
  assert.equal(file.kind, 'file'); assert.match(file.diffs[0].fix, /public\/wp-content\/uploads\/guide\.pdf/);
  assert.equal(r.redirects.length, 0);
  const g = gapsText(r);
  assert.match(g, /Assets still loaded from the old builder/);
  assert.match(g, /Submit one test entry/);
  assert.match(g, /Pages that look different \(1\)/);
});

test('a form posting to the old domain is flagged when the new site lives elsewhere', () => {
  const src = inv('https://old.example.com', [{ path: '/', status: 200, page: pg({ forms: 1, fset: [{ a: '', m: 'post', dep: null, f: ['email'] }] }) }]);
  const tgt = inv('https://new.vercel.app', [{ path: '/', status: 200, page: pg({ forms: 1, fset: [{ a: 'https://old.example.com/wp-admin/admin-post.php', m: 'post', dep: null, f: ['email'] }] }) }]);
  const d = compareInventories(src, tgt).rows[0].diffs;
  assert.ok(d.some((x) => x.field === 'form' && x.level === 'high' && /old site/.test(x.fix)));
});

test('visual pages: home, top level, one per collection, plan cap, old captures reused', () => {
  const e = ['/', '/pricing', '/about', '/blog/a', '/blog/b', '/docs/x/y', '/docs/x/z'].map((path) => ({ path, status: 200, page: pg() }));
  e.push({ path: '/feed/', status: 200, light: true, kind: 'feed' });
  const v = visualPages(inv('https://old.example.com', e), 300, [{ path: '/pricing', src: 'https://b/p.jpg', hs: 2000 }]);
  assert.deepEqual(v.map((x) => x.path), ['/', '/pricing', '/about', '/blog/a', '/docs/x/y']);
  assert.equal(v[1].src, 'https://b/p.jpg');
  const many = Array.from({ length: 50 }, (_, i) => ({ path: `/p${i}`, status: 200, page: pg() }));
  assert.equal(visualPages(inv('https://o.com', many), 300).length, 6);
  assert.equal(visualPages(inv('https://o.com', many), 3000).length, 15);
  assert.equal(visualPages(inv('https://o.com', many), 10000).length, 30);
});

test('animations: Framer appear JSON and Webflow start states read from the HTML', () => {
  const fr = extract(page(`<script type="framer/appear" id="__framer__appearAnimationsContent">{"a1":{"default":{"initial":{"opacity":0.001,"y":40,"scale":1},"animate":{"opacity":1,"y":0,"transition":{"delay":0.2,"duration":1,"ease":[0.12,0.23,0.17,0.99],"type":"tween"}}}}}</script>
    <h1 data-framer-appear-id="a1">A</h1><p data-framer-appear-id="a1">B</p><p data-framer-appear-id="zz">C</p>`));
  assert.deepEqual(fr.anim, { by: 'framer', n: 2, fx: [{ from: { opacity: 0, y: 40 }, d: 1, e: [0.12, 0.23, 0.17, 0.99], dl: 0.2, n: 2 }] });
  const wf = extract(page(`<div data-w-id="x1" style="opacity:0;-webkit-transform:translate3d(0, 40px, 0) scale3d(0.9, 0.9, 1);transform:translate3d(0, 40px, 0) scale3d(0.9, 0.9, 1)">A</div><a data-w-id="x2" href="#">no start state</a>`));
  assert.deepEqual(wf.anim, { by: 'webflow', n: 1, fx: [{ from: { opacity: 0, y: 40, scale: 0.9 }, n: 1 }] });
  assert.equal(extract(page('<p>static</p>')).anim, null);
});

test('animations: lost on the new page, with the values to rebuild them', () => {
  const fx = [{ from: { opacity: 0, y: 40 }, d: 1, e: [0.12, 0.23, 0.17, 0.99], n: 5 }];
  const src = inv('https://old.framer.app', [{ path: '/', status: 200, page: pg({ anim: { by: 'framer', n: 5, fx } }) }, { path: '/about', status: 200, page: pg({}) }]);
  const ms = { n: 7, fx: [{ from: { opacity: 0, y: 40 }, d: 0.9, dl: 0.2, n: 7 }] };
  const tgt = inv('https://new.vercel.app', [{ path: '/', status: 200, page: pg({}) }, { path: '/about', status: 200, page: pg({}) }], {
    visual: [{ path: '/', diff: 10, ms, mt: { n: 0, fx: [] } }, { path: '/about', diff: 5, ms, mt: { n: 6, fx: [] } }],
  });
  const r = compareInventories(src, tgt);
  const home = r.rows.find((x) => x.path === '/'), about = r.rows.find((x) => x.path === '/about');
  const d = home.diffs.find((x) => x.field === 'animations');
  assert.ok(d && d.level === 'medium', JSON.stringify(home.diffs));
  assert.match(d.fix, /from opacity 0, y 40px to its place, 1 s, ease cubic-bezier\(0\.12, 0\.23, 0\.17, 0\.99\) \(5 elements\)/);
  assert.equal(home.state, 'changed');
  assert.ok(!about.diffs.some((x) => x.field === 'animations'), 'the new about page animates as much');
  assert.equal(r.score, 100, 'animations do not lower parity');
  assert.deepEqual(r.anim.map((a) => [a.by, a.paths.join()]), [['framer', '/'], ['runtime', '/']], 'from the HTML and as measured; /about is done');
  assert.match(gapsText(r), /## Animations on the old site \(1 page\)\n[\s\S]*Framer MCP[\s\S]*Measured in Chrome/);
});

test('animations: Webflow interactions read from the published webflow.js', async () => {
  const { parseIx, ixFor } = await import('../src/inventory.mjs');
  const js = `!function(){Webflow.require("ix2").init({events:{"e-1":{id:"e-1",eventTypeId:"SCROLL_INTO_VIEW",action:{actionTypeId:"GENERAL_START_ACTION",config:{actionListId:"a-1",delay:0}},target:{id:"pg1|el1",appliesTo:"ELEMENT",styleBlockIds:[]},config:{loop:!1,scrollOffsetValue:10,scrollOffsetUnit:"%"},createdOn:0x17c68200e2d},"e-2":{id:"e-2",eventTypeId:"NAVBAR_OPEN",action:{config:{actionListId:"a-1"}},target:{id:"pg1|el1",appliesTo:"ELEMENT"}},"e-3":{id:"e-3",eventTypeId:"MOUSE_OVER",action:{config:{actionListId:"a-2"}},target:{selector:".card",appliesTo:"CLASS"}},"e-4":{id:"e-4",eventTypeId:"SCROLL_INTO_VIEW",action:{config:{actionListId:"a-1"}},target:{id:"other|el9",appliesTo:"ELEMENT"}}},actionLists:{"a-1":{id:"a-1",actionItemGroups:[{actionItems:[{actionTypeId:"STYLE_OPACITY",config:{delay:0,duration:0,value:0,unit:""}},{actionTypeId:"TRANSFORM_MOVE",config:{delay:0,duration:0,yValue:40,xUnit:"PX",yUnit:"px"}}]},{actionItems:[{actionTypeId:"STYLE_OPACITY",config:{delay:200,easing:"outQuart",duration:600,value:1,unit:""}},{actionTypeId:"TRANSFORM_MOVE",config:{delay:200,easing:"outQuart",duration:600,yValue:0,yUnit:"px"}}]}],useFirstGroupAsInitialState:!0},"a-2":{id:"a-2",actionItemGroups:[{actionItems:[{actionTypeId:"TRANSFORM_SCALE",config:{delay:0,easing:"ease",duration:300,target:{useEventTarget:"CHILDREN",selector:".card-img"},xValue:1.05,yValue:1.05}}]}]}},site:{}})}();`;
  const ix = parseIx(js);
  assert.equal(Object.keys(ix.events).length, 4);
  const html = '<html data-wf-page="pg1"><body><h2 data-w-id="el1" class="heading big">Hi</h2><div class="card">c</div></body></html>';
  const a = ixFor(ix, html);
  assert.equal(a.by, 'webflow');
  assert.deepEqual(a.fx[0], { on: 'scrolled into view', sel: '.heading', offset: '10%', from: { opacity: 0, y: 40 }, to: { opacity: 1, y: 0 }, d: 0.6, dl: 0.2, e: [0.25, 1, 0.5, 1], n: 1, wids: ['el1'] });
  assert.deepEqual(a.fx[1], { on: 'hover', sel: '.card → .card-img inside it', to: { scale: 1.05 }, d: 0.3, e: [0.25, 0.1, 0.25, 1], n: 1 });
  assert.equal(a.n, 3, 'the other page is left out; the menu animation counts (4 Dec 2026)');
  assert.deepEqual(a.fx[2], { on: 'menu opens', sel: '.heading', from: { opacity: 0, y: 40 }, to: { opacity: 1, y: 0 }, d: 0.6, dl: 0.2, e: [0.25, 1, 0.5, 1], n: 1, wids: ['el1'] });
  const { fxText } = await import('../../web/lib/migration.ts');
  assert.equal(fxText([a.fx[0]]), 'scrolled into view (.heading) at 10% offset: from opacity 0, y 40px to opacity 1, y 0px, 0.6 s, delay 0.2 s, ease cubic-bezier(0.25, 1, 0.5, 1) (1 element)');
});

test('animations: the page\'s own animation code (embeds with @keyframes, GSAP scripts)', async () => {
  const p = extract(page(`<style>.hero .title{animation:fadeIn 1000ms backwards;animation-delay:400ms}@keyframes fadeIn{from{opacity:0}to{opacity:1}}.x{color:red}</style>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.11.3/gsap.min.js"></script><script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.11.3/ScrollTrigger.min.js"></script>
    <script>gsap.registerPlugin(ScrollTrigger);ScrollTrigger.create({trigger:".hero-img-wrap",onEnter:()=>document.querySelector(".t").classList.add("visible")});</script><script type="application/ld+json">{"@type":"Thing"}</script>`));
  assert.deepEqual(p.anim.code, { keyframes: ['fadeIn'], rules: [{ s: '.hero .title', a: 'fadeIn 1000ms backwards delay 400ms' }], libs: ['gsap', 'ScrollTrigger'], scripts: 1, chars: p.anim.code.chars, triggers: ['.hero-img-wrap'] });
  const src = inv('https://old.webflow.io', [{ path: '/', status: 200, page: pg({ anim: p.anim }) }]);
  const r = compareInventories(src, inv('https://new.app', [{ path: '/', status: 200, page: pg({}) }]));
  assert.match(gapsText(r), /port as it is[\s\S]*CSS @keyframes fadeIn, played by \.hero \.title \{ animation: fadeIn 1000ms backwards delay 400ms \}; libraries gsap, ScrollTrigger; 1 inline script driving motion/);
});
