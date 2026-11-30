#!/usr/bin/env node
'use strict';
// The installable app (1.6.0, 2026-11-30). Offline; `npm test` runs it.
//
// What it proves:
//   - manifest.webmanifest names the app, opens it in its own window, and every icon it
//     lists is a real PNG of exactly the size it claims (a wrong size is a blurry icon);
//   - the offline copy (sw.js) is this version, and keeps exactly the files the page asks
//     for: index.html, the stylesheet and the scripts, the fonts, every logo and icon. A
//     file left off the list is missing when the app opens with no internet; a file on the
//     list that does not exist stops the copy being made at all;
//   - the page's security policy allows its own manifest and worker and still refuses
//     every connection;
//   - negative controls show each check can fail.
// test/page.test.js proves the same app in Chromium: installable, offline, no student file
// in the copy.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let failed = 0;
function ok(name, fn) {
  try { fn(); console.log(`  PASS  ${name}`); }
  catch (e) { failed += 1; console.log(`  FAIL  ${name}\n        ${e.message}`); }
}

// A PNG's width and height sit at bytes 16 to 23, after its signature and IHDR header.
function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  return buf.readUInt32BE(16) + 'x' + buf.readUInt32BE(20);
}

function manifestProblems(m, exists) {
  const p = [];
  if (!m.name || !m.short_name) p.push('no name');
  if (m.display !== 'standalone') p.push('display is not standalone');
  if (!m.start_url) p.push('no start_url');
  const icons = m.icons || [];
  if (!icons.some(i => i.sizes === '192x192')) p.push('no 192x192 icon');
  if (!icons.some(i => i.sizes === '512x512' && (i.purpose || 'any').includes('any'))) p.push('no 512x512 icon');
  if (!icons.some(i => (i.purpose || '').includes('maskable'))) p.push('no maskable icon');
  icons.forEach(i => {
    const buf = exists(i.src);
    if (!buf) { p.push(i.src + ' is missing'); return; }
    const size = pngSize(buf);
    if (size !== i.sizes) p.push(i.src + ' is ' + size + ', the manifest says ' + i.sizes);
  });
  return p;
}
const onDisk = f => { const full = path.join(ROOT, f); return fs.existsSync(full) ? fs.readFileSync(full) : null; };

// Every site file the page asks for, read from its own sources.
function pageFiles(html, css, app, manifest) {
  const files = new Set(['./', 'index.html']);
  const local = u => !/^(https?:|data:|blob:|#|mailto:)/.test(u);
  for (const m of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) if (local(m[1])) files.add(m[1]);
  for (const m of css.matchAll(/url\("?([^")]+)"?\)/g)) if (local(m[1])) files.add(m[1]);
  for (const m of app.matchAll(/['"](assets\/[^'"]+)['"]/g)) files.add(m[1]);
  (manifest.icons || []).forEach(i => files.add(i.src));
  return files;
}
function swFiles(sw) {
  const version = (sw.match(/const VERSION = '([^']+)'/) || [])[1];
  const list = (sw.match(/const FILES = \[([\s\S]*?)\];/) || [])[1] || '';
  const files = [...list.matchAll(/'([^']+)'(?: \+ VERSION)?/g)].map(m => m[0].endsWith('VERSION') ? m[1] + version : m[1]);
  return { version, files: new Set(files) };
}
function listProblems(want, have, exists) {
  const p = [];
  want.forEach(f => { if (!have.has(f)) p.push('the offline copy leaves out ' + f); });
  have.forEach(f => { if (!want.has(f)) p.push('the offline copy lists ' + f + ', which the page never asks for'); });
  have.forEach(f => { if (f !== './' && !exists(f.split('?')[0])) p.push(f + ' does not exist'); });
  return p;
}

const html = read('index.html');
const css = read('retake-planner.css');
const app = read('retake-planner-app.js');
const sw = read('sw.js');
const manifest = JSON.parse(read('manifest.webmanifest'));
const version = require(path.join(ROOT, 'package.json')).version;

ok('negative control: a bad manifest, a wrong icon size and a short offline list are caught', () => {
  const icon192 = onDisk('assets/images/app/retake-planner-192.png');
  assert.ok(manifestProblems({ name: 'x', short_name: 'x', start_url: './', display: 'browser', icons: [] }, onDisk).length >= 3);
  const lying = { ...manifest, icons: manifest.icons.map(i => ({ ...i, sizes: i.sizes === '192x192' ? '192x192' : '256x256' })) };
  assert.ok(manifestProblems(lying, onDisk).some(p => /says 256x256/.test(p)), 'an icon of the wrong size must be caught');
  assert.strictEqual(pngSize(Buffer.from('not a png, just text')), null);
  assert.strictEqual(pngSize(icon192), '192x192');
  const want = new Set(['./', 'index.html', 'a.css']);
  assert.ok(listProblems(want, new Set(['./', 'index.html']), () => true).some(p => /leaves out a\.css/.test(p)));
  assert.ok(listProblems(want, new Set(['./', 'index.html', 'a.css', 'b.js']), () => true).some(p => /never asks for/.test(p)));
  assert.ok(listProblems(want, want, f => f !== 'a.css').some(p => /a\.css does not exist/.test(p)));
  assert.strictEqual(swFiles("const VERSION = '9.9.9';\nconst FILES = [\n  'x.js?v=' + VERSION\n];").files.has('x.js?v=9.9.9'), true);
});

ok('the manifest opens the app in its own window, and every icon is a real PNG of the size it claims', () => {
  const p = manifestProblems(manifest, onDisk);
  assert.strictEqual(p.length, 0, p.join('; '));
  assert.ok(/<link rel="manifest" href="manifest\.webmanifest">/.test(html), 'index.html does not link the manifest');
});

ok('the offline copy is this version and keeps exactly the files the page asks for', () => {
  const s = swFiles(sw);
  assert.strictEqual(s.version, version, 'sw.js is version ' + s.version + ', package.json ' + version);
  const p = listProblems(pageFiles(html, css, app, manifest), s.files, f => fs.existsSync(path.join(ROOT, f)));
  assert.strictEqual(p.length, 0, p.join('\n        '));
});

ok('the security policy allows its own manifest and worker, and still refuses every connection', () => {
  const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  const d = Object.fromEntries(csp.split(';').map(s => s.trim().split(/\s+/)).filter(a => a[0]).map(a => [a[0], a.slice(1).join(' ')]));
  assert.strictEqual(d['default-src'], "'none'");
  assert.strictEqual(d['connect-src'], "'none'", 'the page must still connect to nothing');
  assert.strictEqual(d['manifest-src'], "'self'");
  assert.strictEqual(d['worker-src'], "'self'");
  assert.strictEqual(d['script-src'], "'self'");
});

console.log(failed ? `\n${failed} failed` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
