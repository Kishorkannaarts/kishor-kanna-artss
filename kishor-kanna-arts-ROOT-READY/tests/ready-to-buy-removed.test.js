// Ready-to-Buy is gone from the public website.
//
// The owner's notes say: "Remove public-facing Buy Original buttons and Ready-to-Buy promotions." (Ready-to-Buy section: not required.)
// What this file checks:
//  - an old ready-made original is shown like any other finished piece (the price-list price, never "Sold", "Reserved" or "Available original")
//  - no customer page has a Buy Original / Buy This Original button any more; the button of a piece is "Create Artwork Like This"
//  - an old "buy this original" link opens the normal order form for that style and size, and an old form that still carries an original is refused
//  - orders for originals that were placed EARLIER keep working (their tracking page and payment page still understand them)
//  - the admin still sees the truth about an old original, and is told it is not for sale
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');
const miniEjs = require('./mini-ejs');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { mongo, call, ADMIN } = boot(['routes/public.js', 'routes/orders.js', 'routes/admin/catalog.js']);
// (these are loaded AFTER boot(), which puts the pretend database in place first)
const helpers = require('../services/helpers');
const pricing = require('../services/pricing');
const homeConfig = require('../home-config');

const SOLD = 'a1a1a1a1a1a1a1a1a1a1a1a1', FREE = 'b2b2b2b2b2b2b2b2b2b2b2b2', HELD = 'c3c3c3c3c3c3c3c3c3c3c3c3', MADE = 'd4d4d4d4d4d4d4d4d4d4d4d4';
const SERVICES = [{ _id: 's1', title: 'Pencil Art', prices: { A4: '1500', A3: '2500' }, created_at: new Date() }];
function seed() {
  mongo.reset && mongo.reset();
  mongo.seed('services', SERVICES);
  mongo.seed('artworks', [
    { _id: SOLD, title: 'Lion', category: 'Pencil Art', size: 'A4', image: 'https://x/lion.jpg', artwork_mode: 'original', price: '9000', sold: true, sold_to_order: 'o1', featured: true, created_at: new Date(5) },
    { _id: FREE, title: 'Tiger', category: 'Pencil Art', size: 'A3', image: 'https://x/tiger.jpg', artwork_mode: 'original', price: '12000', created_at: new Date(4) },
    { _id: HELD, title: 'Deer', category: 'Pencil Art', size: 'A4', image: 'https://x/deer.jpg', artwork_mode: 'original', price: '7000', reserved_by_order: 'o2', reserved_until: new Date(Date.now() + 3600e3).toISOString(), created_at: new Date(3) },
    { _id: MADE, title: 'Owl', category: 'Pencil Art', size: 'A4', image: 'https://x/owl.jpg', artwork_mode: 'commission', price: '', created_at: new Date(2) }
  ]);
}

// What a page needs besides the data the route hands over (the real server puts these on every response).
const cfg = pricing.normalizeConfig({});
const pageLocals = () => ({
  settings: { site_name: 'KKA', whatsapp_number: '919999999999' }, sizes: ['A4', 'A3', 'A2'], isCustomer: false, cld: (u) => u, crumbs: [], include: () => '', locals: {},
  priceForSize: helpers.priceForSize, pricingCfg: cfg, siteUrl: 'https://shop.test', currentPath: '/portfolio', homeConfig, _m: (v) => '₹' + v, safeJson: (o) => JSON.stringify(o)
});
const htmlOf = (view, data, extra) => miniEjs.render(path.join(ROOT, 'views', view + '.ejs'), Object.assign(pageLocals(), data, extra || {}));
const WORDS = /Buy Original|Buy This Original|Available original|Signed original|one of a kind|Ready-to-Buy|Ready to Buy|● Sold|● Reserved|reserved for another customer/i;

test('no customer page template sells or promotes a ready-made original', () => {
  const skip = new Set(['views/pay.ejs', 'views/order.ejs']);   // the payment page of an order placed EARLIER, and the order form's (now unreachable) original branch
  const bad = [];
  const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).forEach((e) => {
    const rel = dir + '/' + e.name;
    if (e.isDirectory()) { if (rel !== 'views/admin') walk(rel); return; }
    if (!rel.endsWith('.ejs') || skip.has(rel)) return;
    const src = read(rel).replace(/<%#[\s\S]*?%>/g, '');
    const hit = src.split('\n').filter((l) => WORDS.test(l.replace(/<%[\s\S]*?%>/g, (m) => (/^<%[=-]/.test(m) ? '' : ' '))) && !/^\s*(\/\/|\/\*|\*)/.test(l.trim()));
    if (hit.length) bad.push(rel + ': ' + hit[0].trim().slice(0, 120));
  });
  walk('views');
  assert.deepEqual(bad, []);
});

test('an old original is shown as an ordinary piece with the price-list price on the Shop page', async () => {
  seed();
  const r = await call('GET /portfolio');
  assert.equal(r.rendered.view, 'portfolio');
  const list = r.rendered.data.artworks;
  assert.equal(list.length, 4);
  list.forEach((a) => {
    assert.notEqual(a.artwork_mode, 'original', a.title);
    assert.ok(!a.sold, a.title + ' is not marked sold');
    assert.ok(!('reserved_by_order' in a) && !('reserved_until' in a) && !('sold_to_order' in a), a.title + ' carries no reservation details');
  });
  const by = (t) => list.find((a) => a.title === t);
  assert.equal(by('Lion').price, '1500'); assert.equal(by('Tiger').price, '2500'); assert.equal(by('Deer').price, '1500');   // the price list, not 9000 / 12000 / 7000
  const html = htmlOf('portfolio', r.rendered.data, { activeCategory: null, wishlistIds: [], sizes: ['A4', 'A3', 'A2'] });
  assert.ok(!WORDS.test(html), 'no original wording on the Shop page');
  assert.ok(!/9000|12000|7000/.test(html.replace(/data-[a-z-]+="[^"]*"/g, '')), 'no one-off price is shown');
  assert.match(html, /Order Now/);
});

test('the page of an old original (sold, free or reserved) is the page of an ordinary piece: Create Artwork Like This', async () => {
  for (const id of [SOLD, FREE, HELD]) {
    seed();
    const r = await call('GET /portfolio/:id', { params: { id } });
    assert.equal(r.rendered.view, 'artwork-detail', id);
    const art = r.rendered.data.artwork;
    assert.equal(art.artwork_mode, 'commission'); assert.equal(art.sold, false);
    assert.ok(!('reserved_by_order' in art) && !('reserved_until' in art) && !('sold_to_order' in art));
    assert.ok(!('reserved' in r.rendered.data) && !('reservedUntil' in r.rendered.data), 'no reservation state reaches the page');
    const html = htmlOf('artwork-detail', r.rendered.data, { currentPath: '/portfolio/' + id });
    assert.ok(!WORDS.test(html), 'no original wording');
    assert.ok(!/Sold<|Reserved<|Commission something similar/.test(html), 'no sold / reserved button');
    assert.match(html, /id="pdOrderBtn"[^>]*>Create Artwork Like This</);
    assert.match(html, /id="pdStickyBtn"[^>]*>Create Artwork Like This</);
    assert.ok(!/"availability": "https:\/\/schema.org\/SoldOut"/.test(html) && !/SoldOut/.test(html), 'Google is never told a piece is sold out');
  }
});

test('a piece in the related list of another page is shown the same way', async () => {
  seed();
  const r = await call('GET /portfolio/:id', { params: { id: MADE } });
  const rel = r.rendered.data.related;
  assert.ok(rel.length >= 1);
  rel.forEach((a) => { assert.notEqual(a.artwork_mode, 'original'); assert.ok(!a.sold); });
});

test('the home page shows an old original in the featured pieces with no sold or original mark', async () => {
  seed();
  const r = await call('GET /');
  const feat = r.rendered.data.featured;
  const lion = feat.find((a) => a.title === 'Lion');
  assert.ok(lion, 'the featured piece is there');
  assert.equal(lion.price, '1500'); assert.ok(!lion.sold); assert.notEqual(lion.artwork_mode, 'original');
});

test('an old "buy this original" link opens the normal form for that style and size, with that piece as the picture to follow', async () => {
  seed();
  const r = await call('GET /order', { query: { artwork_id: FREE, frame: 'No Frame' } });
  assert.equal(r.rendered.view, 'order');
  assert.equal(r.rendered.data.error, null, 'no "unavailable" message');
  assert.equal(r.rendered.data.old.art_type, 'Pencil Art'); assert.equal(r.rendered.data.old.size, 'A3');
  assert.equal(r.res.locals.commissionRef && r.res.locals.commissionRef.id, FREE, 'the piece is the reference');
  assert.ok(!r.res.locals.originalArtwork, 'it is not treated as an original to buy');
  assert.equal(r.rendered.data.presetPrice, '', 'no one-off price is carried into the form');
  // a sold or reserved one behaves the same (no "reserved for another customer" message either)
  for (const id of [SOLD, HELD]) {
    const x = await call('GET /order', { query: { artwork_id: id } });
    assert.equal(x.rendered.data.error, null);
    assert.equal(x.res.locals.commissionRef && x.res.locals.commissionRef.id, id);
  }
});

test('an old form that still carries an original is refused kindly and creates nothing', async () => {
  seed();
  const before = mongo.all('orders').length;
  const r = await call('POST /order', { body: { artwork_id: FREE, name: 'Asha', phone: '9999999999', email: 'a@example.com', art_type: 'Pencil Art', size: 'A3', checkout_token: 'old-form-1' } });
  assert.equal(r.status, 400);
  assert.equal(r.rendered.view, 'order');
  assert.match(r.rendered.data.error, /no longer sell ready-made originals/);
  assert.equal(mongo.all('orders').length, before, 'no order');
  assert.equal(JSON.stringify(mongo.all('artworks').find((a) => a._id === FREE)), JSON.stringify({ _id: FREE, title: 'Tiger', category: 'Pencil Art', size: 'A3', image: 'https://x/tiger.jpg', artwork_mode: 'original', price: '12000', created_at: new Date(4) }), 'the stored piece is untouched');
});

test('helpers: nothing can be bought directly any more, and the message says what to do instead', async () => {
  seed();
  assert.equal(await helpers.getBuyableOriginal(FREE), null);
  assert.equal(await helpers.getBuyableOriginal(SOLD), null);
  assert.match(await helpers.originalUnavailableText(FREE), /order a portrait made just for you/);
  // the lower-level "where does it stand" answer is still there for orders placed earlier
  assert.equal((await helpers.originalAvailability(FREE)).state, 'available');
  assert.equal((await helpers.originalAvailability(SOLD)).state, 'sold');
  assert.equal((await helpers.originalAvailability(HELD)).state, 'reserved');
});

test('an order for an original placed EARLIER still shows on the tracking page', async () => {
  seed();
  const { buildJourney } = require('../services/journey');
  const order = { order_code: 'KKA-100001-AAAAA', order_type: 'original', artwork_id: SOLD, artwork_title: 'Lion', status: 'Received', flow_status: 'Advance Payment Pending', created_at: new Date().toISOString() };
  const j = buildJourney(order, { now: Date.now() });
  assert.ok(j && Array.isArray(j.steps) && j.steps.length > 3);
  assert.ok(j.steps.some((s) => /original/i.test(s.title + ' ' + s.text)), 'the tracking steps still speak about the original');
});

test('the admin sees the truth about an old original, and the form says it is not for sale', async () => {
  seed();
  const list = await call('GET /admin/artworks', { session: ADMIN });
  assert.equal(list.rendered.view, 'admin/artworks');
  const lion = list.rendered.data.artworks.find((a) => a.title === 'Lion');
  assert.equal(lion.artwork_mode, 'original'); assert.equal(lion.sold, true); assert.equal(lion.price, '9000');
  const form = read('views/admin/artwork-form.ejs');
  assert.match(form, /Not for sale on the website any more/);
  const pay = read('views/admin/payment-settings.ejs');
  assert.match(pay, /no longer sells ready-made originals/);
});

test('the owner can still save an old original without turning it into something else', async () => {
  seed();
  const r = await call('POST /admin/artworks/save', { session: ADMIN, body: { id: FREE, title: 'Tiger (renamed)', category: 'Pencil Art', size: 'A3', artwork_mode: 'original', price: '12000' } });
  assert.ok(r.redirected, 'saved');
  const a = mongo.all('artworks').find((x) => x._id === FREE);
  assert.equal(a.title, 'Tiger (renamed)'); assert.equal(a.artwork_mode, 'original');
});
