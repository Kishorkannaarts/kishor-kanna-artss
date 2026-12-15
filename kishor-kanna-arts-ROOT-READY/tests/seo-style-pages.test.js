// Search-engine data and style pages:
//  1. Google gets the real delivery charge per country and the "made to order, no returns" rule next to each artwork's price.
//  2. Every art style (Graphite, Charcoal, ...) has its own page /art/<name> with its own title, photos, sizes, prices and Order button.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/public']);
const { mongo, call } = H;
const seo = require('../services/seo-data');
const pricing = require('../services/pricing');
const { COUNTRIES } = require('../services/countries');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// EJS silently drops a stray "%>" in plain text, so tags must strictly alternate.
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

// ---------------------------------------------------------------- country codes
test('every country the order form accepts has a real two-letter code (only Kosovo has none), and no code is used twice', () => {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const missing = COUNTRIES.filter((c) => !seo.ISO[c]);
  assert.deepEqual(missing, ['Kosovo']);
  const codes = Object.values(seo.ISO);
  assert.equal(new Set(codes).size, codes.length, 'a code is used twice');
  codes.forEach((c) => {
    assert.match(c, /^[A-Z]{2}$/);
    assert.notEqual(names.of(c), c, c + ' is not a real country code');
  });
  Object.keys(seo.ISO).forEach((n) => assert.ok(COUNTRIES.includes(n), n + ' is not a country on the order form'));
});

test('the codes that are easy to get wrong are right', () => {
  const want = { 'United Kingdom': 'GB', 'Russia': 'RU', 'Congo (DR)': 'CD', 'Congo (Republic)': 'CG', 'Timor-Leste': 'TL', 'Myanmar': 'MM', 'Ivory Coast': 'CI',
    'Czech Republic': 'CZ', 'Turkey': 'TR', 'Hong Kong': 'HK', 'India': 'IN', 'United States': 'US', 'United Arab Emirates': 'AE', 'South Korea': 'KR', 'Eswatini': 'SZ' };
  Object.keys(want).forEach((n) => assert.equal(seo.ISO[n], want[n], n));
});

// ---------------------------------------------------------------- shipping and returns data
test('shipping data: each delivery zone has its own charge in rupees, and a country in no zone gets the "rest of the world" charge', () => {
  const cfg = pricing.normalizeConfig(null);
  const out = seo.shippingDetails(cfg);
  const rateOf = (iso) => { const e = out.find((d) => d.shippingDestination.some((r) => r.addressCountry === iso)); return e && e.shippingRate.value; };
  assert.equal(rateOf('IN'), 150);
  cfg.zones.forEach((z) => z.countries.forEach((c) => assert.equal(rateOf(seo.ISO[c]), z.charge, c)));
  const inAZone = new Set(cfg.zones.reduce((a, z) => a.concat(z.countries), []));
  const outside = COUNTRIES.find((c) => !inAZone.has(c) && seo.ISO[c]);
  assert.equal(rateOf(seo.ISO[outside]), cfg.rest.charge, outside + ' should get the rest-of-the-world charge');
  out.forEach((d) => {
    assert.equal(d['@type'], 'OfferShippingDetails');
    assert.equal(d.shippingRate['@type'], 'MonetaryAmount');
    assert.equal(d.shippingRate.currency, 'INR');
    assert.ok(d.shippingDestination.every((r) => r['@type'] === 'DefinedRegion' && /^[A-Z]{2}$/.test(r.addressCountry)));
  });
  const all = out.reduce((a, d) => a.concat(d.shippingDestination.map((r) => r.addressCountry)), []);
  assert.equal(new Set(all).size, all.length, 'a country is listed twice');
  assert.equal(all.length, COUNTRIES.length - 1, 'every country except Kosovo is covered');
});

test('shipping data follows the owner: change a charge in Delivery & Extra Charges and Google gets the new one', () => {
  const cfg = pricing.normalizeConfig(null);
  cfg.zones[0].charge = 275; cfg.rest.charge = 3100;
  const out = seo.shippingDetails(cfg);
  assert.equal(out[0].shippingRate.value, 275);
  assert.equal(out[out.length - 1].shippingRate.value, 3100);
  assert.deepEqual(seo.shippingDetails(null), []);
});

test('returns data: made to order, returns not permitted, with a link to the Refund Policy page (which spells out the exceptions)', () => {
  const r = seo.returnPolicy('https://example.com/');
  assert.equal(r['@type'], 'MerchantReturnPolicy');
  assert.equal(r.returnPolicyCategory, 'https://schema.org/MerchantReturnNotPermitted');
  assert.equal(r.merchantReturnLink, 'https://example.com/refund-policy');
  assert.ok(r.applicableCountry.includes('IN') && r.applicableCountry.includes('GB'));
  assert.match(read('views/refund-policy.ejs'), /not eligible for a refund/);
});

// The test database answers "no art types / sizes / steps" by default; give it the shop's real defaults.
const fakeDb = require('../db');
fakeDb.getArtTypes = async () => ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art', 'Canvas Art', 'Blood Art'];
fakeDb.getSizes = async () => ['A5', 'A4', 'A3', 'A2', 'Custom'];
fakeDb.getHowItWorks = async () => [1, 2, 3, 4].map((i) => ({ title: 'Step ' + i, text: 'Text ' + i }));

const ART = 'aaaaaaaaaaaaaaaaaaaaaaa1';
function seed() {
  mongo.reset();
  mongo.seed('services', [
    { _id: 's1', title: 'Graphite Pencil Art', description: 'Soft, detailed pencil portraits.', prices: { A5: '1500', A4: '2500', A3: '4000' }, created_at: new Date() },
    { _id: 's2', title: 'Charcoal Art', prices: { A4: '3000' }, created_at: new Date() }
  ]);
  mongo.seed('artworks', [
    { _id: ART, title: 'Asha', category: 'Graphite Pencil Art', size: 'A4', image: 'https://img.example/a.jpg', description: 'x', created_at: new Date('2026-01-02') },
    { _id: 'aaaaaaaaaaaaaaaaaaaaaaa2', title: 'Ravi', category: 'graphite pencil art ', size: 'A3', image: 'https://img.example/b.jpg', created_at: new Date('2026-01-01') },
    { _id: 'aaaaaaaaaaaaaaaaaaaaaaa3', title: 'Meera', category: 'Charcoal Art', size: 'A4', image: 'https://img.example/c.jpg', created_at: new Date('2026-01-03') }
  ]);
  mongo.seed('portfolio_items', [
    { _id: 'bbbbbbbbbbbbbbbbbbbbbbb1', title: 'Finished work', category: 'Graphite Pencil Art', size: 'A4', image_url: 'https://img.example/p.jpg', created_at: new Date('2026-02-01') }
  ]);
}

test('the artwork page gets the delivery and returns data for its price (and still opens if that data cannot be built)', async () => {
  seed();
  const r = await call('GET /portfolio/:id', { params: { id: ART } });
  assert.equal(r.rendered.view, 'artwork-detail');
  const m = r.rendered.data.merchant;
  assert.ok(m && m.shipping.length >= 2 && m.returns.returnPolicyCategory);
  assert.equal(m.shipping.find((d) => d.shippingDestination.some((x) => x.addressCountry === 'IN')).shippingRate.value, 150);
  const real = pricing.getConfig;
  pricing.getConfig = async () => { throw new Error('settings are down'); };
  try {
    const r2 = await call('GET /portfolio/:id', { params: { id: ART } });
    assert.equal(r2.rendered.view, 'artwork-detail', 'the page still opens');
    assert.equal(r2.rendered.data.merchant, null);
  } finally { pricing.getConfig = real; }
  const v = read('views/artwork-detail.ejs');
  assert.match(v, /"shippingDetails":/);
  assert.match(v, /"hasMerchantReturnPolicy":/);
  assert.deepEqual(ejsProblems(v), []);
});

// ---------------------------------------------------------------- style pages
test('a style page: its photos (finished work first, then shop pieces of that style, any capital letters), its priced sizes, and an Order link that already has the style chosen', async () => {
  seed();
  const r = await call('GET /art/:slug', { params: { slug: 'graphite-pencil-art' } });
  assert.equal(r.rendered.view, 'art-style');
  const d = r.rendered.data;
  assert.equal(d.style.name, 'Graphite Pencil Art');
  assert.equal(d.style.slug, 'graphite-pencil-art');
  assert.equal(d.style.description, 'Soft, detailed pencil portraits.');
  assert.deepEqual(d.priced.map((p) => [p.size, p.price]), [['A5', 1500], ['A4', 2500], ['A3', 4000]]);
  assert.equal(d.fromPrice, 1500);
  assert.deepEqual(d.cards.map((c) => c.title), ['Finished work', 'Asha', 'Ravi'], 'finished work first, then the shop pieces; Charcoal is not mixed in');
  assert.equal(d.cards[0].href, '/our-portfolio/bbbbbbbbbbbbbbbbbbbbbbb1');
  assert.equal(d.cards[1].href, '/portfolio/' + ART);
  assert.equal(d.orderHref, '/order?art_type=Graphite%20Pencil%20Art');
  assert.ok(!d.others.some((o) => o.name === 'Graphite Pencil Art'));
  assert.ok(d.others.some((o) => o.slug === 'charcoal-art'));
  assert.ok(d.steps.length >= 1 && d.steps.length <= 4);
});

test('a style with no prices or photos yet still opens (no price shown, no empty gallery), and an unknown address is a 404', async () => {
  seed();
  const r = await call('GET /art/:slug', { params: { slug: 'blood-art' } });
  assert.equal(r.rendered.view, 'art-style');
  assert.equal(r.rendered.data.fromPrice, 0);
  assert.deepEqual(r.rendered.data.priced, []);
  assert.deepEqual(r.rendered.data.cards, []);
  const bad = await call('GET /art/:slug', { params: { slug: 'not-a-style' } });
  assert.equal(bad.status, 404);
  assert.equal(bad.rendered.view, '404');
  const evil = await call('GET /art/:slug', { params: { slug: '<script>' } });
  assert.equal(evil.status, 404);
});

test('a style page shows whole rows of photos (4 across on a laptop), 12 at most, and says how many there are', async () => {
  seed();
  const add = (n) => { for (let i = 0; i < n; i += 1) mongo.all('artworks').push({ _id: 'cccccccccccccccccccccc' + String(10 + mongo.all('artworks').length), title: 'P' + i, category: 'Charcoal Art', size: 'A4', image: 'https://img.example/' + i + '.jpg', created_at: new Date(2026, 1, 1 + i) }); };
  const cards = async () => (await call('GET /art/:slug', { params: { slug: 'charcoal-art' } })).rendered.data;
  assert.equal((await cards()).cards.length, 1, 'one photo: shows that one');
  add(3);                                                              // 4 in total
  assert.equal((await cards()).cards.length, 4);
  add(1);                                                              // 5 in total: no lonely fifth photo on a second row
  let d = await cards();
  assert.equal(d.cards.length, 4);
  assert.equal(d.totalCards, 5);
  add(11);                                                             // 16 in total
  d = await cards();
  assert.equal(d.cards.length, 12);
  assert.equal(d.totalCards, 16);
  assert.match(read('views/art-style.ejs'), /See all <%= totalCards %> in the Shop/);
});

test('every style is in the sitemap, and the footer "Our Services" links go to the style pages', async () => {
  seed();
  const r = await call('GET /sitemap.xml', {});
  const xml = String(r.sent || '');
  ['graphite-pencil-art', 'charcoal-art', 'watercolour-art', 'canvas-art', 'blood-art'].forEach((s) => assert.match(xml, new RegExp('/art/' + s + '</loc>'), s));
  const footer = read('views/partials/footer.ejs');
  assert.match(footer, /href="\/art\/<%= String\(cat\)/);
  assert.doesNotMatch(footer, /\/portfolio\?category=<%= encodeURIComponent\(cat\)/);
});

test('the style page view: well-formed, one h1, an Order button near the top and again after the steps, breadcrumbs, only site theme colours', () => {
  const v = read('views/art-style.ejs');
  assert.deepEqual(ejsProblems(v), []);
  assert.equal((v.match(/<h1\b/g) || []).length, 1);
  assert.ok((v.match(/href="<%= orderHref %>"/g) || []).length >= 2);
  assert.match(v, /partials\/breadcrumbs/);
  assert.match(v, /partials\/portfolio-grid/);
  assert.match(v, /partials\/learn-card/);
  assert.match(v, /pageTitle = 'Custom ' \+ _name \+ ' from Your Photo'/);
  assert.doesNotMatch(v.replace(/var\([^)]*\)/g, ''), /#[0-9a-fA-F]{3,8}\b/, 'colours come from the site theme (var(--...)), never fixed');
});
