// "How big is each size?": real sizes drawn to scale above a sofa (style pages and the order form).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sc = require('../services/size-scene');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function ejsProblems(src) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => src.slice(0, i).split('\n').length;
  while ((m = re.exec(src))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.011, (msg || '') + ' ' + a + ' vs ' + b);

// ---------------------------------------------------------------- measurements
test('the paper sizes A0 to A6 have their real measurements, always upright', () => {
  const want = { A0: [84.1, 118.9], A1: [59.4, 84.1], A2: [42, 59.4], A3: [29.7, 42], A4: [21, 29.7], A5: [14.8, 21], A6: [10.5, 14.8] };
  Object.keys(want).forEach((k) => { const d = sc.parseSize(k); near(d.w, want[k][0], k + ' w'); near(d.h, want[k][1], k + ' h'); });
  near(sc.parseSize(' a4 ').w, 21);
  assert.equal(sc.parseSize('A7'), null);
  assert.equal(sc.parseSize('A'), null);
  assert.equal(sc.parseSize('A4x'), null);
});

test('a size the owner wrote WITH a unit is understood (cm, mm, inches); with no unit, or mixed units, it is not guessed', () => {
  const cm = (v, w, h) => { near(v.w, w); near(v.h, h); };
  cm(sc.parseSize('30 x 40 cm'), 30, 40);
  cm(sc.parseSize('30x40cm'), 30, 40);
  cm(sc.parseSize('300 × 400 mm'), 30, 40);
  cm(sc.parseSize('12 x 16 in'), 30.48, 40.64);
  cm(sc.parseSize('12x16 inches'), 30.48, 40.64);
  cm(sc.parseSize('12in x 16in'), 30.48, 40.64);
  cm(sc.parseSize('16" x 20"'), 40.64, 50.8);
  cm(sc.parseSize('8,5 x 11 in'), 21.59, 27.94);
  cm(sc.parseSize('16 x 12 in'), 30.48, 40.64);
  assert.equal(sc.parseSize('12x16'), null, 'no unit: could be inches or cm');
  assert.equal(sc.parseSize('12 cm x 16 in'), null, 'mixed units');
  assert.equal(sc.parseSize('Custom'), null);
  assert.equal(sc.parseSize('Large'), null);
  assert.equal(sc.parseSize(''), null);
  assert.equal(sc.parseSize(null), null);
  assert.equal(sc.parseSize(undefined), null);
  assert.equal(sc.parseSize('2 x 3 in'), null, 'too small to be an artwork');
  assert.equal(sc.parseSize('1000 x 1000 cm'), null, 'too big to be an artwork');
  assert.equal(sc.parseSize('x'.repeat(200)), null);
});

test('the text for a size: centimetres and inches, one decimal at most', () => {
  assert.equal(sc.cmText({ w: 21, h: 29.7 }), '21 × 29.7 cm');
  assert.equal(sc.inText({ w: 21, h: 29.7 }), '8.3 × 11.7 in');
  assert.equal(sc.cmText({ w: 30.48, h: 40.64 }), '30.5 × 40.6 cm');
  assert.equal(sc.inText({ w: 30.48, h: 40.64 }), '12 × 16 in');
});

// ---------------------------------------------------------------- the picture
test('the scene: sizes that cannot be measured are left out (and named), the rest are drawn smallest to largest, once each', () => {
  const s = sc.scene(['A2', 'A5', 'Custom', 'A4', 'a4', 'A3', '12x16', '']);
  assert.deepEqual(s.items.map(i => i.label), ['A5', 'A4', 'A3', 'A2']);
  assert.deepEqual(s.skipped, ['Custom', '12x16']);
  assert.equal(sc.scene(['Custom', 'Large']), null);
  assert.equal(sc.scene([]), null);
  assert.equal(sc.scene(null), null);
  assert.equal(sc.scene(undefined), null);
  assert.equal(sc.scene('A4'), null, 'not a list');
});

test('the scene is to scale: every position is a share of a 2.6 m wall, the sofa is 1.9 m, and artwork hangs centred with its middle 145 cm up', () => {
  const s = sc.scene(['A4', 'A2']);
  assert.equal(s.wall.w, 260);
  assert.equal(s.wall.h, 200);
  assert.equal(s.wall.ratio, '260 / 200');
  assert.equal(s.sofa.w, 190);
  near(s.sofa.widthPct, 73.08); near(s.sofa.leftPct, 13.46); near(s.sofa.heightPct, 42.5);
  const a4 = s.items.find(i => i.label === 'A4');
  near(a4.widthPct, 21 / 260 * 100);
  near(a4.heightPct, 29.7 / 200 * 100);
  near(a4.leftPct, (260 - 21) / 2 / 260 * 100);
  near(a4.bottomPct, (145 - 29.7 / 2) / 200 * 100);
  assert.equal(a4.cm, '21 × 29.7 cm');
  assert.equal(a4.inch, '8.3 × 11.7 in');
  const a2 = s.items.find(i => i.label === 'A2');
  assert.ok(a2.widthPct > a4.widthPct && a2.heightPct > a4.heightPct, 'bigger sizes are drawn bigger');
  // all of them share one centre
  near(a4.leftPct + a4.widthPct / 2, 50); near(a2.leftPct + a2.widthPct / 2, 50);
  near(a4.bottomPct + a4.heightPct / 2, 145 / 200 * 100); near(a2.bottomPct + a2.heightPct / 2, 145 / 200 * 100);
});

test('a very tall size makes the wall taller so it always fits (never drawn off the top)', () => {
  const s = sc.scene(['A4', 'A0']);
  assert.ok(s.wall.h > 200);
  s.items.forEach((i) => assert.ok(i.bottomPct >= 0 && i.bottomPct + i.heightPct <= 100, i.label + ' fits on the wall'));
  const small = sc.scene(['A5']);
  assert.equal(small.wall.h, 200, 'a small size does not stretch the wall');
});

// ---------------------------------------------------------------- the pages
test('the picture is shared by two pages: the style page (visible, with an Order link) and the order form (a closed "See how big each size is", following the size box)', () => {
  const st = read('views/art-style.ejs');
  assert.match(st, /How big is each size\?/);
  assert.match(st, /include\('partials\/size-visual', \{[^}]*svSizes: _svList[^}]*svOrderBase: orderHref/);
  assert.match(st, /_svList = priced\.map\(function \(p\) \{ return p\.size; \}\)/);
  assert.match(st, /\/custom-artwork\?art_type=/);
  assert.deepEqual(ejsProblems(st), []);
  const od = read('views/order.ejs');
  assert.match(od, /<details class="size-more">\s*<summary>See how big each size is<\/summary>/);
  assert.match(od, /include\('partials\/size-visual', \{[^}]*svSizes: sizeOptions[^}]*svSync: '#sizeSelect'/);
  assert.match(od, /<% if \(!_orig\) \{ %>\s*<details class="size-more">/, 'not for one-of-a-kind originals, whose size is fixed');
  assert.match(read('server.js'), /app\.locals\.sizeScene = require\('\.\/services\/size-scene'\)\.scene/);
});

test('the picture partial: well-formed, draws nothing when no size can be drawn, never breaks a page, theme colours only', () => {
  const v = read('views/partials/size-visual.ejs');
  assert.deepEqual(ejsProblems(v), []);
  assert.match(v, /typeof sizeScene === 'function' && typeof svSizes !== 'undefined'/, 'safe where the helper is missing');
  assert.match(v, /<% if \(_sv\) \{ %>[\s\S]*<% \} %>\s*$/, 'everything is inside the "if there is a picture" check');
  assert.match(v, /replace\(\/\[\^A-Za-z0-9_-\]\/g, ''\)/, 'the id is cleaned');
  assert.match(v, /role="img" aria-label="/);
  assert.match(v, /type="button" class="sv-chip"/);
  assert.match(v, /aria-pressed=/);
  assert.match(v, /!o\.disabled/, 'a chip never picks a size the form has switched off');
  assert.match(v, /dispatchEvent\(new Event\('change'/, 'the form recalculates its price when a chip is tapped');
  assert.doesNotMatch(v.replace(/var\([^)]*\)/g, ''), /#[0-9a-fA-F]{3,8}\b/, 'colours come from the site theme');
  assert.doesNotMatch(v, /<%-\s*(it|_sv|svSizes|svImage)/, 'nothing is printed unescaped');
});
