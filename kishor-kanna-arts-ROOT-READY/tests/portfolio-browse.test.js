// Portfolio upgrade: filter chips (art style, occasion), similar work, "Create Artwork Like This", links to gift/style pages, and the sitemap.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/public']);
const { mongo, call } = H;
const browse = require('../services/portfolio-browse');
const fakeDb = require('../db');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const OCC = [['Birthday', '🎂'], ['Anniversary', '💞'], ['Wedding', '💍'], ['Baby', '👶']].map(([name, emoji]) => ({ name, emoji }));
fakeDb.getOccasions = async () => OCC;
fakeDb.getArtTypes = async () => ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art'];
fakeDb.getSizes = async () => ['A4', 'A3'];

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

const id = (n) => 'eeeeeeeeeeeeeeeeeeeeee' + String(10 + n);
const row = (n, cat, tags, extra) => Object.assign({ _id: id(n), title: 'P' + n, category: cat, size: 'A4', image_url: 'https://img.example/p' + n + '.jpg', occasion_tags: tags, created_at: new Date(2026, 3, 1 + n) }, extra || {});
function seed(rows) {
  mongo.reset();
  mongo.seed('services', [{ _id: 's1', title: 'Charcoal Art', prices: { A4: 3000 }, created_at: new Date() }]);
  mongo.seed('portfolio_items', rows);
}

// ---------------------------------------------------------------- the helpers
test('chips: styles in the shop order then others; only occasions that have a ticked photo; a choice must be plain text and on the list', () => {
  const items = [{ category: 'Watercolour Art' }, { category: 'charcoal art' }, { category: 'Pen Art' }, { category: '' }, { category: 'Watercolour Art', occasion_tags: ['Wedding'] }];
  assert.deepEqual(browse.styleChips(items, ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art']), ['Charcoal Art', 'Watercolour Art', 'Pen Art']);
  assert.deepEqual(browse.styleChips([], ['A']), []);
  assert.deepEqual(browse.occasionChips(items, OCC), [{ name: 'Wedding', emoji: '💍' }]);
  assert.deepEqual(browse.occasionChips([{}], OCC), []);
  assert.equal(browse.cleanChoice('WEDDING', OCC), 'Wedding');
  assert.equal(browse.cleanChoice(' Charcoal Art ', ['Charcoal Art']), 'Charcoal Art');
  assert.equal(browse.cleanChoice('Nope', OCC), '');
  assert.equal(browse.cleanChoice('', OCC), '');
  assert.equal(browse.cleanChoice(['Wedding'], OCC), '', 'a list is not accepted');
  assert.equal(browse.cleanChoice({ $ne: 'x' }, OCC), '', 'an object (?style[$ne]=x) is not accepted');
  assert.equal(browse.cleanChoice(undefined, OCC), '');
});

test('filter and addresses: both filters narrow together; addresses are encoded', () => {
  const items = [{ id: 1, category: 'Charcoal Art', occasion_tags: ['Wedding'] }, { id: 2, category: 'Charcoal Art' }, { id: 3, category: 'Graphite Pencil Art', occasion_tags: ['Wedding'] }];
  assert.deepEqual(browse.filterItems(items, {}).map(i => i.id), [1, 2, 3]);
  assert.deepEqual(browse.filterItems(items, { style: 'charcoal art' }).map(i => i.id), [1, 2]);
  assert.deepEqual(browse.filterItems(items, { occasion: 'Wedding' }).map(i => i.id), [1, 3]);
  assert.deepEqual(browse.filterItems(items, { style: 'Charcoal Art', occasion: 'Wedding' }).map(i => i.id), [1]);
  assert.equal(browse.hrefFor('', ''), '/our-portfolio');
  assert.equal(browse.hrefFor('Charcoal Art', ''), '/our-portfolio?style=Charcoal%20Art');
  assert.equal(browse.hrefFor('Charcoal Art', 'Corporate Gifts'), '/our-portfolio?style=Charcoal%20Art&occasion=Corporate%20Gifts');
});

test('similar work: shared occasions first, then the same art style, then newest; never itself; related is false when nothing is alike', () => {
  const item = { id: 'me', category: 'Charcoal Art', occasion_tags: ['Wedding', 'Anniversary'] };
  const pool = [
    { id: 'new-plain', category: 'Watercolour Art' },
    { id: 'same-style', category: 'Charcoal Art' },
    { id: 'me', category: 'Charcoal Art', occasion_tags: ['Wedding'] },
    { id: 'one-tag', category: 'Watercolour Art', occasion_tags: ['Wedding'] },
    { id: 'two-tags', category: 'Watercolour Art', occasion_tags: ['Wedding', 'Anniversary'] },
    { id: 'tag-and-style', category: 'Charcoal Art', occasion_tags: ['Wedding'] }
  ];
  const r = browse.similar(item, pool, 4);
  // scores: two shared occasions = 4, one shared occasion + same style = 3, one shared occasion = 2, same style only = 1
  assert.deepEqual(r.items.map(i => i.id), ['two-tags', 'tag-and-style', 'one-tag', 'same-style']);
  assert.equal(r.related, true);
  const none = browse.similar({ id: 'x', category: 'Blood Art' }, [{ id: 'a', category: 'Charcoal Art' }, { id: 'b', category: 'Charcoal Art' }], 4);
  assert.deepEqual(none.items.map(i => i.id), ['a', 'b'], 'newest first when nothing is alike');
  assert.equal(none.related, false);
  assert.deepEqual(browse.similar(item, [], 4).items, []);
});

// ---------------------------------------------------------------- the Portfolio page
test('the Portfolio page: all photos by default; a style, an occasion or both narrow it; the chips know which is on', async () => {
  seed([row(1, 'Charcoal Art', ['Wedding']), row(2, 'Charcoal Art', []), row(3, 'Graphite Pencil Art', ['Wedding', 'Baby']), row(4, 'Watercolour Art', undefined)]);
  let d = (await call('GET /our-portfolio', { query: {} })).rendered.data;
  assert.equal(d.items.length, 4);
  assert.equal(d.totalAll, 4);
  assert.deepEqual(d.filters.styles.map(c => c.name), ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art']);
  assert.deepEqual(d.filters.occasions.map(c => c.name), ['Wedding', 'Baby'], 'only occasions that have a ticked photo');
  assert.ok(d.filters.styles.every(c => !c.on));
  d = (await call('GET /our-portfolio', { query: { style: 'charcoal art' } })).rendered.data;
  assert.deepEqual(d.items.map(i => i.title).sort(), ['P1', 'P2']);
  assert.equal(d.totalAll, 4);
  assert.equal(d.filters.style, 'Charcoal Art');
  const on = d.filters.styles.find(c => c.on);
  assert.equal(on.name, 'Charcoal Art');
  assert.equal(on.href, '/our-portfolio', 'tapping the chosen chip again clears it');
  assert.equal(d.filters.occasions.find(c => c.name === 'Wedding').href, '/our-portfolio?style=Charcoal%20Art&occasion=Wedding', 'the other filter keeps the choice');
  d = (await call('GET /our-portfolio', { query: { occasion: 'wedding' } })).rendered.data;
  assert.deepEqual(d.items.map(i => i.title).sort(), ['P1', 'P3']);
  d = (await call('GET /our-portfolio', { query: { style: 'Charcoal Art', occasion: 'Wedding' } })).rendered.data;
  assert.deepEqual(d.items.map(i => i.title), ['P1']);
  d = (await call('GET /our-portfolio', { query: { style: 'Watercolour Art', occasion: 'Baby' } })).rendered.data;
  assert.deepEqual(d.items, [], 'no match is an empty list, and the page then offers "show all"');
  assert.equal(d.totalAll, 4);
  assert.equal(d.filters.allHref, '/our-portfolio');
});

test('a made-up or tricky filter in the address is ignored and shows the whole portfolio', async () => {
  seed([row(1, 'Charcoal Art', ['Wedding']), row(2, 'Graphite Pencil Art', [])]);
  for (const q of [{ style: 'Nonsense' }, { occasion: 'Free iPhone' }, { style: { $ne: 'x' } }, { occasion: ['Wedding', 'Baby'] }, { style: '<script>alert(1)</script>' }]) {
    const d = (await call('GET /our-portfolio', { query: q })).rendered.data;
    assert.equal(d.items.length, 2, JSON.stringify(q));
    assert.equal(d.filters.style, '');
    assert.equal(d.filters.occasion, '');
  }
});

test('the Portfolio page still opens when the filter lists cannot be read; with no photos ticked there are no occasion chips', async () => {
  seed([row(1, 'Charcoal Art', undefined), row(2, 'Graphite Pencil Art', undefined)]);
  const d0 = (await call('GET /our-portfolio', { query: {} })).rendered.data;
  assert.deepEqual(d0.filters.occasions, []);
  const a = fakeDb.getOccasions, b = fakeDb.getArtTypes;
  fakeDb.getOccasions = async () => { throw new Error('hiccup'); };
  fakeDb.getArtTypes = async () => { throw new Error('hiccup'); };
  try {
    const d = (await call('GET /our-portfolio', { query: {} })).rendered.data;
    assert.equal(d.items.length, 2);
    assert.deepEqual(d.filters.styles.map(c => c.name).sort(), ['Charcoal Art', 'Graphite Pencil Art']);
  } finally { fakeDb.getOccasions = a; fakeDb.getArtTypes = b; }
});

// ---------------------------------------------------------------- a photo's own page
test('a photo page: similar work first (shared occasions, same style), links to its gift pages and style page, and "Create Artwork Like This" selects the style and size', async () => {
  seed([
    row(1, 'Charcoal Art', ['Wedding', 'Anniversary']),
    row(2, 'Watercolour Art', []),
    row(3, 'Watercolour Art', ['Wedding', 'Anniversary']),
    row(4, 'Charcoal Art', []),
    row(5, 'Watercolour Art', ['Baby']),
    row(6, 'Watercolour Art', [])
  ]);
  const r = await call('GET /our-portfolio/:id', { params: { id: id(1) } });
  assert.equal(r.rendered.view, 'our-portfolio-item');
  const d = r.rendered.data;
  assert.equal(d.more.length, 4);
  assert.deepEqual(d.more.slice(0, 2).map(p => p.title), ['P3', 'P4'], 'two shared occasions first, then the same art style');
  assert.ok(!d.more.some(p => p.title === 'P1'), 'never itself');
  assert.equal(d.similarFound, true);
  assert.ok(d.more.every(p => p.href === '/our-portfolio/' + p.id));
  assert.deepEqual(d.occasionLinks.map(o => [o.name, o.href]), [['Anniversary', '/gifts/anniversary'], ['Wedding', '/gifts/wedding']]);
  assert.equal(d.styleHref, '/art/charcoal-art');
  assert.equal(d.orderHref, '/order?art_type=Charcoal%20Art&size=A4');
  assert.doesNotMatch(d.orderHref, /occasion/, 'looking at a photo is not saying the order is a gift');
});

test('a photo with nothing in common shows plain "more from our portfolio"; an art style with no page gets no link; a removed occasion gets no link', async () => {
  seed([row(1, 'Pen Art', ['Old Occasion']), row(2, 'Watercolour Art', [])]);
  const d = (await call('GET /our-portfolio/:id', { params: { id: id(1) } })).rendered.data;
  assert.equal(d.similarFound, false);
  assert.equal(d.more.length, 1);
  assert.equal(d.styleHref, '', 'Pen Art is not one of the shop art styles, so no /art page to link to');
  assert.deepEqual(d.occasionLinks, []);
  assert.equal((await call('GET /our-portfolio/:id', { params: { id: 'nope' } })).status, 404);
});

// ---------------------------------------------------------------- the sitemap
test('the sitemap lists every portfolio photo page that has a picture', async () => {
  seed([row(1, 'Charcoal Art', []), row(2, 'Charcoal Art', [], { image_url: '' }), row(3, 'Charcoal Art', [])]);
  const xml = String((await call('GET /sitemap.xml', {})).sent || '');
  assert.match(xml, new RegExp('/our-portfolio/' + id(1) + '</loc>'));
  assert.match(xml, new RegExp('/our-portfolio/' + id(3) + '</loc>'));
  assert.doesNotMatch(xml, new RegExp('/our-portfolio/' + id(2) + '</loc>'), 'no picture, no page');
  assert.match(xml, /<loc>https:\/\/shop\.test\/our-portfolio<\/loc>/);
});

// ---------------------------------------------------------------- the pages themselves
test('the views: well-formed, the button says Create Artwork Like This, chips are links with aria-current, only site theme colours', () => {
  const item = read('views/our-portfolio-item.ejs'), list = read('views/our-portfolio.ejs');
  assert.deepEqual(ejsProblems(item), []);
  assert.deepEqual(ejsProblems(list), []);
  assert.match(item, /class="btn btn-gold pfi-order" href="<%= orderHref %>">Create Artwork Like This</);
  assert.doesNotMatch(item, />Order Now</);
  assert.match(item, /similarFound \? 'Similar work' : 'More from our portfolio'/);
  assert.match(list, /aria-label="Filter the portfolio"/);
  assert.match(list, /aria-current="true"/);
  assert.match(list, /Show all <%= _total %> photos/);
  assert.equal((list.match(/<h1\b/g) || []).length, 1);
  assert.equal((item.match(/<h1\b/g) || []).length, 1);
  for (const v of [item, list]) assert.doesNotMatch(v.replace(/var\([^)]*\)/g, '').replace(/rgba\(0, 0, 0, \.\d+\)/g, ''), /#[0-9a-fA-F]{3,8}\b/, 'colours come from the site theme');
});
