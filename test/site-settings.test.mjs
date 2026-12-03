import test from 'node:test';
import assert from 'node:assert/strict';
import { readHead, readNotFound, readRobots } from '../src/site-settings.mjs';

test('reads the head of a Next.js home page', () => {
  const h = readHead(`<html lang="fr"><head><link rel="shortcut icon" href="/favicon.ico"/><link rel="apple-touch-icon" href="/apple.png"><meta property="og:image" content="https://cdn.x.com/og.png"/><meta property="og:site_name" content="Acme"><script>gtag('config','G-AB12')</script><script src="https://plausible.io/js/script.js" data-domain="a.com"></script></head><body></body></html>`, 'https://a.com');
  assert.equal(h.favicon, 'https://a.com/favicon.ico');
  assert.equal(h.appleIcon, 'https://a.com/apple.png');
  assert.equal(h.image, 'https://cdn.x.com/og.png');
  assert.equal(h.siteName, 'Acme');
  assert.equal(h.lang, 'fr');
  assert.deepEqual(h.tools, ['Google Analytics', 'Plausible']);
});

test('tells a framework not-found page from the site\'s own', () => {
  assert.equal(readNotFound(404, '<title>404: This page could not be found.</title><h1>404</h1><h2>This page could not be found.</h2>').custom, false);
  assert.equal(readNotFound(404, '<title>Lost · Acme</title><h1>This page is gone</h1><a href="/">Back home</a>').custom, true);
  assert.equal(readNotFound(200, '<h1>Home</h1>').custom, false);
});

test('reads robots.txt, ignoring an HTML answer', () => {
  const r = readRobots('User-agent: *\nDisallow: /admin\nSitemap: https://a.com/sitemap.xml');
  assert.equal(r.found, true); assert.equal(r.blocksAll, false); assert.deepEqual(r.sitemaps, ['https://a.com/sitemap.xml']);
  assert.equal(readRobots('User-agent: *\nDisallow: /').blocksAll, true);
  assert.equal(readRobots('<!doctype html><html>').found, false);
});
