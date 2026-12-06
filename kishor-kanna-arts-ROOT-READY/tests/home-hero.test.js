// The home page banner (the "hero"): its words now come from Admin > Homepage Builder > Hero.
// Until something is saved there it shows exactly what it showed before, so opening the Builder and saving it without any
// edit cannot change the website. Also: the delivery wording on the home page says "worldwide", like the rest of the site.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const hc = require('../home-config');

// A tiny stand-in for EJS: <% code %>, <%= escaped %>, <%- raw %>.
function renderEjs(src, locals) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let code = 'let __o="";'; let last = 0; let m;
  const re = /<%([-=_#]?)([\s\S]*?)([-_]?)%>/g;
  while ((m = re.exec(src))) {
    code += '__o+=' + JSON.stringify(src.slice(last, m.index)) + ';';
    if (m[1] === '=') code += '__o+=__esc(' + m[2] + ');'; else if (m[1] === '-') code += '__o+=(' + m[2] + ');'; else if (m[1] !== '#') code += m[2] + '\n';
    last = re.lastIndex;
  }
  code += '__o+=' + JSON.stringify(src.slice(last)) + ';return __o;';
  return new Function('__esc', 'with(this){' + code + '}').call(locals, esc);
}
const HERO = read('views/partials/home/hero.ejs');
const FEATURED = [1, 2, 3].map((n) => ({ image: 'https://res.cloudinary.com/x/image/upload/p' + n + '.jpg' }));
function hero(settings, extra) {
  const s = Object.assign({ site_name: 'Kishor Kanna Arts', hero_image_url: 'https://res.cloudinary.com/x/image/upload/hero.jpg' }, settings || {});
  return renderEjs(HERO, Object.assign({ settings: s, featured: FEATURED, cld: (u) => u, homeConfig: hc }, extra || {}));
}
const flat = (h) => h.replace(/>\s+</g, '><').replace(/\s+/g, ' ');
const saved = (obj) => ({ [hc.HERO_KEY]: JSON.stringify(obj) });
const DEFAULT_FEATS = [['Premium', 'Handmade Art'], ['Preview & Approval', 'Before Payment'], ['Perfect for Gifting', '& Keepsakes'], ['Worldwide', 'Delivery']];

// ---------------------------------------------------------------- what the banner says today
test('the standard wording is what the website already shows', () => {
  const d = hc.defaultHero();
  assert.equal(d.title, 'Your Favourite Memories, Drawn by *Hand* and Made to Last.');
  assert.equal(d.subtitle, 'Your photographs, turned into handcrafted portraits made to be treasured.');
  assert.deepEqual([d.btn1Label, d.btn1Url, d.btn2Label, d.btn2Url], ['Create Your Portrait', '/order', 'Explore Our Artwork', '/our-portfolio']);
  assert.deepEqual(d.checks, ['Premium Handmade Art', 'Preview & Approval Before Payment', 'Perfect for Gifting & Keepsakes', 'Worldwide Delivery']);
});

test('nothing saved: the banner is drawn from the standard wording', () => {
  const html = flat(hero());
  assert.ok(html.includes('<h1>Your Favourite Memories, Drawn by <span class="kkh-script">Hand</span> and Made to Last.</h1>'));
  assert.ok(html.includes('<p class="kkh-lead">Your photographs, turned into handcrafted portraits made to be treasured.</p>'));
  assert.match(html, /<a class="kkh-btn kkh-btn-gold" href="\/order"><svg[^>]*>.*?<\/svg>Create Your Portrait <span aria-hidden="true">→<\/span><\/a>/);
  assert.match(html, /<a class="kkh-btn kkh-btn-line" href="\/our-portfolio"><svg[^>]*><path d="M7 5l12 7-12 7z"\/><\/svg>Explore Our Artwork<\/a>/);
  const items = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]);
  assert.equal(items.length, 4);
  DEFAULT_FEATS.forEach((lines, i) => assert.ok(items[i].endsWith('<span>' + lines.join('<br>').replace('&', '&amp;') + '</span>'), items[i]));
  assert.ok(html.includes('<span>Worldwide<br>Delivery</span>') && !/Delivery Across/i.test(html), 'the badge says worldwide, not India only');
});

test('opening the Builder and saving it without an edit does not change the banner', () => {
  const shownInBuilder = hc.getHero({});
  const afterSave = { [hc.HERO_KEY]: JSON.stringify(hc.sanitizeHero(JSON.parse(JSON.stringify(shownInBuilder)))) };
  assert.deepEqual(hc.getHero(afterSave), hc.getHero({}));
  assert.deepEqual(hc.getHeroView(afterSave), hc.getHeroView({}));
  assert.equal(flat(hero(afterSave)), flat(hero()));
});

test('what an older version of the Builder saved (under the old name) never reaches the banner', () => {
  const old = { home_hero_json: JSON.stringify({ title: 'Handcrafted Art That Tells Your Story', subtitle: 'Old words', btn1Label: 'Order Your Portrait', btn2Label: 'Explore Portfolio', btn2Url: '/portfolio', checks: ['100% hand-drawn, never printed'] }) };
  assert.deepEqual(hc.getHero(old), hc.getHero({}));
  assert.equal(flat(hero(old)), flat(hero()));
  assert.equal(hc.HERO_KEY, 'home_hero_v2_json');
});

test('a missing, empty, broken or wrongly shaped saved value falls back to the standard wording', () => {
  for (const v of [undefined, null, '', '   ', '{not json', '[]', '"text"', '12', 'null']) {
    assert.deepEqual(hc.getHero({ [hc.HERO_KEY]: v }), hc.defaultHero(), JSON.stringify(v));
  }
  assert.deepEqual(hc.getHero(), hc.defaultHero());
  assert.deepEqual(hc.getHero(null), hc.defaultHero());
});

// ---------------------------------------------------------------- what the admin can change
test('words saved in the Builder are what the banner shows', () => {
  const html = flat(hero(saved({ title: 'Art made with *love* for you', subtitle: 'Hand-drawn from your photo.', btn1Label: 'Order Now', btn1Url: '/order?x=1', btn2Label: 'See Shop', btn2Url: '/portfolio', checks: ['Free gift wrapping', 'Ships worldwide'] })));
  assert.ok(html.includes('<h1>Art made with <span class="kkh-script">love</span> for you</h1>'));
  assert.ok(html.includes('<p class="kkh-lead">Hand-drawn from your photo.</p>'));
  assert.match(html, /href="\/order\?x=1">.*?Order Now <span aria-hidden="true">/);
  assert.match(html, /href="\/portfolio">.*?See Shop<\/a>/);
  const items = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]);
  assert.equal(items.length, 2);
  assert.ok(items[0].endsWith('<span>Free gift<br>wrapping</span>') || items[0].endsWith('<span>Free<br>gift wrapping</span>'));
  assert.ok(items[1].endsWith('<span>Ships<br>worldwide</span>'));
  assert.ok(!html.includes('Your Favourite Memories') && !html.includes('Create Your Portrait') && !html.includes('Explore Our Artwork'));
});

test('empty text under the title and an empty second button are hidden; an empty gold button keeps its standard words', () => {
  const html = flat(hero(saved({ title: 'Only a title', subtitle: '', btn1Label: '', btn2Label: '' })));
  assert.ok(html.includes('<h1>Only a title</h1>'));
  assert.ok(!html.includes('<p class="kkh-lead">'), 'no empty paragraph');
  assert.ok(!html.includes('<a class="kkh-btn kkh-btn-line"'), 'second button hidden');
  assert.match(html, /kkh-btn-gold" href="\/order">.*?Create Your Portrait /);
});

test('no short points: the strip along the bottom is not drawn at all', () => {
  const html = flat(hero(saved({ title: 'T', checks: [] })));
  assert.ok(!html.includes('<div class="kkh-bar">'));
  assert.ok(!html.includes('<ul class="kkh-feats">'));
  assert.ok(html.includes('<h1>T</h1>'));
});

test('anything the admin types is printed as text and links are made safe', () => {
  const evil = '<img src=x onerror=alert(1)> & "quotes"';
  const html = hero(saved({ title: evil, subtitle: evil, btn1Label: evil, btn2Label: evil, btn1Url: 'javascript:alert(1)', btn2Url: '//evil.example.com', checks: [evil] }));
  assert.ok(!/<img src=x/i.test(html), 'no tag made out of typed text');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quotes&quot;'));
  assert.ok(!html.includes('javascript:alert') && !html.includes('//evil.example.com'));
  assert.match(html, /kkh-btn-gold" href="\/order"/);
  assert.match(html, /kkh-btn-line" href="\/our-portfolio"/);
});

test('sanitizeHero: limits, blanks and bad links', () => {
  const d = hc.defaultHero();
  assert.deepEqual(hc.sanitizeHero(undefined), d);
  assert.deepEqual(hc.sanitizeHero('text'), d);
  assert.deepEqual(hc.sanitizeHero([1, 2]), d);
  const s = hc.sanitizeHero({ title: '   ', eyebrow: 'x'.repeat(100), subtitle: 'y'.repeat(900), btn1Label: 'z'.repeat(90), btn1Url: 'ftp://x', btn2Url: 'https://example.com/a',
    checks: ['one', '', '   ', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'n'.repeat(300)] });
  assert.equal(s.title, d.title, 'a blank title keeps the standard one');
  assert.equal(s.eyebrow.length, 40); assert.equal(s.subtitle.length, 320); assert.equal(s.btn1Label.length, 30);
  assert.equal(s.btn1Url, '/order'); assert.equal(s.btn2Url, 'https://example.com/a');
  assert.equal(hc.HERO_MAX_CHECKS, 6);
  assert.deepEqual(s.checks, ['one', 'two', 'three', 'four', 'five', 'six'].slice(0, 6), 'blanks dropped, at most six points');
  assert.ok(hc.sanitizeHero({ checks: ['n'.repeat(300)] }).checks[0].length === 100);
});

// ---------------------------------------------------------------- the pieces of the view
test('title: the first *starred* word gets the handwriting style, nothing else', () => {
  const parts = (title) => hc.getHeroView(saved({ title })).title;
  assert.deepEqual(parts('Drawn by *Hand* today'), [{ text: 'Drawn by ', script: false }, { text: 'Hand', script: true }, { text: ' today', script: false }]);
  assert.deepEqual(parts('*Hand* made'), [{ text: 'Hand', script: true }, { text: ' made', script: false }]);
  assert.deepEqual(parts('Made by *Hand*'), [{ text: 'Made by ', script: false }, { text: 'Hand', script: true }]);
  assert.deepEqual(parts('No stars here'), [{ text: 'No stars here', script: false }]);
  assert.deepEqual(parts('A *b* and *c* too'), [{ text: 'A ', script: false }, { text: 'b', script: true }, { text: ' and c too', script: false }], 'only the first starred word; other stars are dropped');
  assert.deepEqual(parts('A lonely * star'), [{ text: 'A lonely  star', script: false }]);
  assert.deepEqual(parts('**'), hc.getHeroView({}).title, 'a title made only of stars falls back to the standard one');
  assert.deepEqual(parts('* *'), hc.getHeroView({}).title);
  assert.ok(parts('a * b').every((p) => !p.text.includes('*')));
});

test('strip along the bottom: two even lines, and a small picture chosen from the words', () => {
  const feats = hc.getHeroView({}).feats;
  assert.deepEqual(feats.map((f) => f.lines), DEFAULT_FEATS);
  assert.deepEqual(feats.map((f) => f.icon), ['gem', 'shield', 'gift', 'truck']);
  const icon = (t) => hc.getHeroView(saved({ checks: [t] })).feats[0].icon;
  assert.equal(icon('Free shipping'), 'truck');
  assert.equal(icon('Tracked delivery worldwide'), 'truck');
  assert.equal(icon('Gift wrapping'), 'gift');
  assert.equal(icon('Approve before you pay'), 'shield');
  assert.equal(icon('100% hand-drawn'), 'gem');
  assert.equal(icon('Master craftsmanship'), 'gem', '"craftsmanship" is not "ship"');
  assert.equal(icon('Fast replies'), 'check', 'no keyword: a plain tick');
  assert.deepEqual(hc.getHeroView(saved({ checks: ['Handmade'] })).feats[0].lines, ['Handmade'], 'one word stays on one line');
  assert.deepEqual(hc.getHeroView(saved({ checks: [] })).feats, []);
  assert.equal(hc.getHeroView(saved({ checks: Array.from({ length: 12 }, (_, i) => 'Point ' + i) })).feats.length, 6);
});

test('buttons: the gold one always exists, the second only when it has words', () => {
  const v = (o) => hc.getHeroView(saved(o));
  assert.deepEqual(v({ btn1Label: '', btn1Url: '' }).btn1, { label: 'Create Your Portrait', url: '/order' });
  assert.equal(v({ btn2Label: '' }).btn2, null);
  assert.deepEqual(v({ btn2Label: 'Shop', btn2Url: '' }).btn2, { label: 'Shop', url: '/our-portfolio' });
  assert.deepEqual(hc.getHeroView({}).btn2, { label: 'Explore Our Artwork', url: '/our-portfolio' });
});

// ---------------------------------------------------------------- a problem reading the words must never remove the banner
test('if the words cannot be read, the banner still appears with the standard wording', () => {
  let calls = 0; const logged = []; const orig = console.error; console.error = (...a) => logged.push(a.join(' '));
  try {
    const html = flat(hero(null, { homeConfig: { getHeroView(s) { calls++; if (calls === 1) throw new Error('boom'); return hc.getHeroView(s); } } }));
    assert.equal(calls, 2);
    assert.ok(html.includes('Your Favourite Memories') && html.includes('kkh-btn-gold'));
    assert.ok(logged.some((l) => /Hero text could not be read/.test(l) && /boom/.test(l)));
  } finally { console.error = orig; }
});

test('the banner keeps its pictures, arrows and dots', () => {
  const html = hero();
  assert.equal([...html.matchAll(/class="kkh-slide(?: on)?"/g)].length, 4);
  assert.ok(html.includes('id="kkhPrev"') && html.includes('id="kkhNext"'));
  assert.ok(/--kkh-bar', \(bar \? bar\.offsetHeight : 0\)/.test(html), 'no strip = no space kept for it');
});

// ---------------------------------------------------------------- the admin pages
test('Homepage Builder saves and resets the hero under the new name', () => {
  const src = read('routes/admin/content.js');
  assert.match(src, /db\.setSetting\(homeConfig\.HERO_KEY, JSON\.stringify\(homeConfig\.sanitizeHero\(parseJsonField\(b\.hero_json\)\)\)\)/);
  assert.match(src, /for \(const k of \['home_sections_json', homeConfig\.HERO_KEY, 'home_hero_json', 'why_items_json'\]\) await db\.setSetting\(k, ''\)/);
  assert.ok(!/setSetting\('home_hero_json', JSON/.test(src), 'nothing is written under the old, unused name any more');
  assert.match(src, /heroMax: homeConfig\.HERO_MAX_CHECKS/);
});

test('Homepage Builder hero editor only offers things that show on the banner', () => {
  const src = read('views/admin/homepage-builder.ejs');
  assert.ok(!/showProof|Small text above the title|rating · happy customers/.test(src), 'no controls for things the banner does not show');
  assert.match(src, /Drawn by \*Hand\* and Made to Last/);
  assert.match(src, /Short points along the bottom of the banner/);
  assert.match(src, /maxPoints = CFG\.heroMax \|\| 6/);
  assert.ok(src.includes("'Create Your Portrait'") && src.includes("'/our-portfolio'"), 'placeholders show the real wording');
});

test('Settings no longer has banner boxes that do nothing; it points to the Builder', () => {
  const src = read('views/admin/settings.ejs');
  assert.ok(!/name="hero_title"|name="hero_subtitle"|Art That Tells Your Story/.test(src));
  assert.match(src, /href="\/admin\/homepage-builder"/);
  assert.match(src, /Hero Background Image \(the first picture of the home banner\)/);
  assert.ok(read('routes/admin/core.js').includes("'/admin/homepage-builder'") || fs.existsSync(path.join(ROOT, 'views/admin/homepage-builder.ejs')));
});

// ---------------------------------------------------------------- wording
test('no public page says delivery is only inside India (the shop delivers worldwide)', () => {
  const walk = (dir, out = []) => { for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) { const rel = path.posix.join(dir, e.name); if (e.isDirectory()) { if (rel !== 'views/admin') walk(rel, out); } else if (e.name.endsWith('.ejs')) out.push(rel); } return out; };
  const files = walk('views');
  assert.ok(files.length > 50);
  const bad = files.filter((f) => /(delivery|deliver|shipping|ship)[^<>\n]{0,20}(across|within|only in|inside) india|india[- ]only|pan[- ]india/i.test(read(f).replace(/<!--[\s\S]*?-->/g, '')));
  assert.deepEqual(bad, []);
  assert.ok(read('views/partials/home/cta.ejs').includes('<li>Tracked delivery worldwide</li>'));
});
