// Brand colours: Black & Gold. Old default colours saved in the settings must not hide the new ones,
// a colour the owner really chose must stay, and the public pages must not hard-code the old warm browns.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const lc = require('../layout-config');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('a site that saved the old default colours shows the new brand colours', () => {
  const s = lc.applyTheme({ theme_accent: '#b5451b', theme_accent_dark: '#8C3413', theme_gold: '#c99a3a', theme_paper: '#faf6f0', theme_ink: '#221a16' });
  assert.deepEqual([s.theme_accent, s.theme_accent_dark, s.theme_gold, s.theme_paper, s.theme_ink], ['#8F6A14', '#6E500E', '#C99A3A', '#F8F7F4', '#0B0B0B']);
});

test('a site that never saved colours gets the brand colours', () => {
  const s = lc.applyTheme({});
  assert.deepEqual(Object.keys(lc.THEME_DEFAULTS).map((k) => s[k]), Object.keys(lc.THEME_DEFAULTS).map((k) => lc.THEME_DEFAULTS[k]));
  assert.equal(lc.applyTheme(null), null);
});

test('a colour the owner really chose is kept, each colour on its own', () => {
  const s = lc.applyTheme({ theme_accent: '#123456', theme_paper: '#faf6f0' });
  assert.equal(s.theme_accent, '#123456');
  assert.equal(s.theme_paper, '#F8F7F4');
});

test('running it twice changes nothing more', () => {
  const once = lc.applyTheme({ theme_accent: '#b5451b' });
  assert.deepEqual(lc.applyTheme(Object.assign({}, once)), once);
});

test('server.js applies it to the settings of every page', () => {
  assert.ok(read('server.js').includes('siteLayout.applyTheme(await db.getAllSettings())'));
});

test('the public stylesheets and pages no longer hard-code the old terracotta and warm browns', () => {
  const files = ['public/css/style.css', 'public/css/reference-layout.css', 'public/css/upgrade.css', 'views/partials/header.ejs', 'views/account/invoice.ejs', 'views/order.ejs', 'views/courses.ejs', 'views/course-detail.ejs', 'views/learn.ejs'];
  for (const f of files) {
    const s = read(f).toLowerCase();
    for (const old of ['#b5451b', '#8c3413', '#faf6f0', '#221a16', '#17120e', 'rgba(181,69,27', '#2a1d14', '#4a2a18']) assert.ok(!s.includes(old), f + ' still has ' + old);
  }
});

test('the logo is shown whole in the header, and the footer shows it in white on black', () => {
  const css = read('public/css/style.css');
  assert.match(css, /\.logo img \{[^}]*object-fit: contain[^}]*border-radius: 0/);
  assert.match(read('public/css/reference-layout.css'), /\.kk-f-brand img\{[^}]*invert\(1\)/);
});

test('dark mode has a lighter bronze for links and prices', () => {
  assert.match(read('public/css/reference-layout.css'), /:root\[data-theme="dark"\] \{\s*--accent: #A87A1F/);
});

test('the course pages follow dark mode: cards use the page colours, not fixed white', () => {
  for (const f of ['views/courses.ejs', 'views/course-detail.ejs', 'views/learn.ejs', 'views/account/my-courses.ejs']) {
    const s = read(f);
    assert.ok(!/background:\s*#fff(?![0-9a-fA-F])/.test(s), f + ' has a fixed white card');
    assert.ok(!/color:\s*var\(--ink\)/.test(s), f + ' has fixed dark text');
  }
});

test('the stylesheet version numbers were raised so phones load the new colours', () => {
  const h = read('views/partials/header.ejs');
  assert.match(h, /style\.css\?v=30/); assert.match(h, /reference-layout\.css\?v=9/);
});

test('the header fits on laptop screens: roomy spacing on wide screens, tighter between 1241 and 1500 px, phone menu below 1241 px', () => {
  const style = read('public/css/style.css'), ref = read('public/css/reference-layout.css');
  assert.ok(!style.includes('max-width: 1180px'), 'every menu breakpoint moved together');
  assert.equal((style.match(/@media \(max-width: 1240px\)/g) || []).length, 5);
  assert.match(ref, /@media \(min-width: 1241px\) and \(max-width: 1500px\) \{[\s\S]*?\.nav \{ gap: 16px; \}/);
});

test('dark mode: the plain black button turns light, and soft panels turn dark', () => {
  assert.match(read('public/css/style.css'), /\.btn \{\s*background: var\(--btn-bg, var\(--color-charcoal\)\)/);
  const ref = read('public/css/reference-layout.css');
  assert.match(ref, /--paper: #171717/); assert.match(ref, /--btn-bg: #F3F1EC/);
});
