// ONE price everywhere.
//
// The owner's worry: "at one place Blood Art A4 shows 20 and at another place the same Blood Art A4 shows 3000".
// This file makes the shop as MESSY as a real one can get, then asks every page that shows a price for the same style and size, and fails
// if any two of them ever give a different number:
//   - Blood Art saved twice (an old copy with A4 = 20 and a legacy A3 = 99, a newer copy with A4 = 3000), the style name typed in another case
//   - prices typed with commas and the rupee sign, a size written in another case, a price with paise (1299.5)
//   - an artwork with an old price typed on it (20, and a ready-made original with 9000), a home page card with a typed "starting price" (777)
//   - a style that is quoted instead of priced (Acrylic: "from 3000")
// The numbers every page must show are written out here by hand (EXPECT), not worked out with the code that is being tested.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');
const miniEjs = require('./mini-ejs');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { mongo, call, ADMIN } = boot(['routes/public.js', 'routes/orders.js', 'routes/account.js', 'routes/admin/catalog.js']);
// (loaded AFTER boot(), which puts the pretend database in place first)
const fakeDb = require('../db');
const helpers = require('../services/helpers');
const pricing = require('../services/pricing');
const priceGuide = require('../services/price-guide');
const priceFacts = require('../services/price-facts');
const chatbot = require('../chatbot');
const homeConfig = require('../home-config');
const { inr } = require('../services/money');
const { slugify } = helpers;
const core = pricing.core;

const ARTS = ['Blood Art', 'Graphite Pencil Art', 'Acrylic Art'];
const SIZES = ['A4', 'A3', 'A2', 'Custom'];
fakeDb.getArtTypes = async () => ARTS;
fakeDb.getSizes = async () => SIZES;
fakeDb.getOccasions = async () => [{ name: 'Birthday', emoji: '🎂', line: '' }];

// The price of each style and size, for 1 person, as the owner would read it out loud (0 = no price).
const EXPECT = {
  'Blood Art': { A4: 3000, A3: 3600, A2: 5000, Custom: 0 },                  // A4: the newest copy wins over the old 20. A3: the newest copy's 3,600 wins over the old copy's 99. A2: only the old copy has one.
  'Graphite Pencil Art': { A4: 1500, A3: 2500, A2: 1300, Custom: 0 },        // "₹ 2,500" is 2500, "a2: 1299.5" rounds to 1300
  'Acrylic Art': { A4: 0, A3: 0, A2: 0, Custom: 0 }                          // quoted, not priced
};
const FROM = { 'Blood Art': 3000, 'Graphite Pencil Art': 1300, 'Acrylic Art': 3000 };    // the cheapest size of each style; Acrylic: its own "from" price
const OVERALL = 1300;
// Numbers that are only typed leftovers: they must not show up anywhere a customer looks.
const STALE = [20, 99, 777, 4321, 9000];
// Is this amount written in the text as a price: "₹3,000" (a rupee sign, then the amount), or in a data-price="3000" / data-fp="250" of a button?
// (Not just any number: "within 20 days" is not the price 20.) "₹2,000" is not the price 20, and "₹200" is not either.
const hasMoney = (text, n) => new RegExp('(?:₹|Rs\\.?)\\s*' + String(n).replace(/\B(?=(\d{3})+$)/g, ',?') + '(?!\\d|,\\d|\\.\\d)').test(text)
  || new RegExp('data-(?:price|fp)="' + n + '"').test(text);

const ROSE = 'a1a1a1a1a1a1a1a1a1a1a1a1', LION = 'b2b2b2b2b2b2b2b2b2b2b2b2', OWL = 'c3c3c3c3c3c3c3c3c3c3c3c3';
const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n));
function seed() {
  mongo.reset();
  mongo.seed('services', [
    { _id: 's1', title: 'blood art ', prices: { A4: '20', A2: '5000' }, price_a3: '99', created_at: at(1) },              // an OLD copy of Blood Art
    { _id: 's2', title: 'Blood Art', prices: { A4: '3000', A3: '3,600' }, created_at: at(5) },                              // the NEWEST copy
    { _id: 's3', title: 'Graphite Pencil Art', prices: { A4: '1500', A3: '₹ 2,500', a2: '1299.5' }, created_at: at(2) },
    { _id: 's4', title: 'Acrylic Art', prices: {}, from_price: '3000', created_at: at(3) }
  ]);
  mongo.seed('artworks', [
    { _id: ROSE, title: 'Rose', category: 'Blood Art', size: 'A4', image: 'https://x/rose.jpg', price: '20', created_at: at(9) },
    { _id: LION, title: 'Lion', category: 'Blood Art', size: 'A3', image: 'https://x/lion.jpg', artwork_mode: 'original', price: '9000', created_at: at(8) },
    { _id: OWL, title: 'Owl', category: 'Graphite Pencil Art', size: 'A2', image: 'https://x/owl.jpg', price: '4321', created_at: at(7) }
  ]);
  mongo.seed('category_cards', [{ art_type: 'Blood Art', starting_price: '777', description: 'Drawn with real blood.', button_text: 'View Collection' }]);
  mongo.seed('customers', [{ _id: 'cu1', name: 'Asha', email: 'asha@example.com' }]);
  mongo.seed('wishlist', [{ customer_id: 'cu1', artwork_id: ROSE, created_at: at(10) }, { customer_id: 'cu1', artwork_id: LION, created_at: at(9) }]);
}
const merged = () => helpers.getAllServices();

// What a page needs besides the data the route hands over (the real server puts these on every response).
const cfg = pricing.normalizeConfig({});
const pageLocals = () => ({
  settings: { site_name: 'KKA', whatsapp_number: '919999999999' }, sizes: SIZES, isCustomer: false, cld: (u) => u, crumbs: [], include: () => '', locals: {},
  priceForSize: helpers.priceForSize, pricingCfg: cfg, siteUrl: 'https://shop.test', currentPath: '/portfolio', homeConfig, _m: (v) => '₹' + v, safeJson: (o) => JSON.stringify(o)
});
const htmlOf = (view, data, extra) => miniEjs.render(path.join(ROOT, 'views', view + '.ejs'), Object.assign(pageLocals(), data, extra || {}));

// ---------------------------------------------------------------- the one list
test('the price list the whole site reads gives the numbers written down above, however messy the saved rows are', async () => {
  seed();
  const services = await merged();
  assert.equal(services.filter((s) => /blood art/i.test(s.title)).length, 1, 'Blood Art saved twice is one entry');
  ARTS.forEach((art) => SIZES.forEach((size) => {
    assert.equal(Math.round(core.servicePrice(core.findService(services, art), size)), EXPECT[art][size], art + ' ' + size);
  }));
});

test('the server calculator charges exactly that price (1 person, no frame, as the order is charged)', async () => {
  seed();
  const services = await merged();
  ARTS.forEach((art) => SIZES.forEach((size) => {
    const q = pricing.quote({ services, artType: art, size, subjects: '1', frame: 'No Frame', country: '' }, cfg);
    assert.equal(q.priceKnown ? q.basePrice : 0, EXPECT[art][size], art + ' ' + size);
  }));
});

test('the price of a size, the way the Pricing grid and the artwork page read it, is the same number', async () => {
  seed();
  const services = await merged();
  ARTS.forEach((art) => SIZES.forEach((size) => {
    const got = helpers.priceForSize(core.findService(services, art), size);
    assert.equal(got, EXPECT[art][size] ? String(EXPECT[art][size]) : '', art + ' ' + size);
  }));
  assert.equal(helpers.priceForSize(core.findService(services, 'blood art'), 'a4'), '3000', 'a style or size typed in another case finds the same price');
  assert.equal(helpers.priceForSize({ title: 'Old', price_a4: '1800', price_a3: 2600 }, 'A4'), '1800', 'a style saved the old way (one field per size)');
});

// ---------------------------------------------------------------- the pages
test('the Prices page shows those numbers', async () => {
  seed();
  const g = (await call('GET /prices')).rendered.data.guide;
  ARTS.forEach((art) => {
    const row = g.styles.find((s) => s.name === art);
    SIZES.forEach((size) => {
      const col = g.sizes.indexOf(size);
      assert.equal(row && col !== -1 ? row.prices[col] : 0, EXPECT[art][size], art + ' ' + size);
    });
  });
  assert.deepEqual(g.quoted.map((q) => [q.name, q.from]), [['Acrylic Art', 3000]]);
});

test('every style page shows those numbers, and "from" is the cheapest of them', async () => {
  seed();
  for (const art of ARTS) {
    const r = await call('GET /art/:slug', { params: { slug: slugify(art) }, locals: { sizes: SIZES } });
    assert.equal(r.rendered.view, 'art-style', art);
    const d = r.rendered.data;
    assert.deepEqual(d.priced.map((p) => [p.size, p.price]), SIZES.filter((sz) => EXPECT[art][sz]).map((sz) => [sz, EXPECT[art][sz]]), art);
    assert.equal(d.quoteFrom || d.fromPrice, FROM[art], art + ': the "from" price');
    assert.equal(d.quoteFrom > 0, art === 'Acrylic Art', art + ': only the quoted style says "quotation from"');
  }
});

test('the gift pages show the same "from" price for every style', async () => {
  seed();
  const r = await call('GET /gifts/:slug', { params: { slug: 'birthday' } });
  assert.equal(r.rendered.view, 'gift-occasion');
  assert.deepEqual(r.rendered.data.styles.map((s) => [s.name, s.from]).sort(), ARTS.map((a) => [a, FROM[a]]).sort());
  assert.equal(r.rendered.data.fromPrice, OVERALL);
});

test('the home page style cards say "From" the same price, and the typed "starting price" of 777 is ignored', async () => {
  seed();
  const r = await call('GET /', { locals: { sizes: SIZES } });
  assert.equal(r.rendered.view, 'index');
  const cards = r.rendered.data.categoryPreviews;
  assert.deepEqual(cards.map((c) => [c.name, Number(c.starting_price)]), ARTS.map((a) => [a, FROM[a]]));
  assert.equal(r.res.locals.fromPriceBar, OVERALL, 'the phone bottom bar: the cheapest price of the whole shop');
  const html = miniEjs.render(path.join(ROOT, 'views/partials/home/styles.ejs'), Object.assign(pageLocals(), r.rendered.data, { categoryPreviews: cards, sec: { heading: 'Choose your style', sub: '' }, inr }));   // (the real server gives every page `inr`)
  assert.ok(!hasMoney(html, 777), 'the typed number is nowhere on the cards');
  assert.match(html, /From ₹3,000/);
  assert.match(html, /From ₹1,300/);
});

test('the Shop page shows the list price on every piece, never a price typed on the artwork, and the bottom bar says the same "from"', async () => {
  seed();
  const r = await call('GET /portfolio', { locals: { sizes: SIZES } });
  assert.equal(r.rendered.view, 'portfolio');
  const price = (t) => r.rendered.data.artworks.find((a) => a.title === t).price;
  assert.equal(price('Rose'), '3000'); assert.equal(price('Lion'), '3600'); assert.equal(price('Owl'), '1300');   // not 20, 9000 or 4321
  assert.equal(r.res.locals.fromPriceBar, OVERALL);
  const html = htmlOf('portfolio', r.rendered.data, { activeCategory: null, wishlistIds: [] });
  STALE.forEach((n) => assert.ok(!hasMoney(html, n), n + ' is not on the Shop page'));
});

test('an artwork page shows the list price for every size (also for the size of the artwork itself), and its bottom bar says the same', async () => {
  seed();
  const r = await call('GET /portfolio/:id', { params: { id: ROSE }, locals: { sizes: SIZES } });
  assert.equal(r.rendered.view, 'artwork-detail');
  assert.equal(r.rendered.data.artwork.price, '3000', 'the artwork has "20" typed on it: the page shows the list price');
  assert.equal(r.res.locals.fromPriceBar, FROM['Blood Art'], 'the cheapest size of THIS style');
  const html = htmlOf('artwork-detail', r.rendered.data, { currentPath: '/portfolio/' + ROSE });
  const buttons = [...html.matchAll(/class="pd-size-btn[^"]*"[^>]*data-size="([^"]+)"[^>]*data-price="(\d*)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(buttons, [['A4', '3000'], ['A3', '3600'], ['A2', '5000']], 'a size button for each priced size, each with the list price');
  STALE.forEach((n) => assert.ok(!hasMoney(html, n), n + ' is not on the artwork page'));
});

test('the artwork page says what the frame costs for the size chosen (the older price list: the frame is added to the price)', async () => {
  seed();
  const r = await call('GET /portfolio/:id', { params: { id: ROSE }, locals: { sizes: SIZES } });
  const frame499 = pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: { A4: 250, A3: 350, A2: 700 } } });
  const html = htmlOf('artwork-detail', r.rendered.data, { pricingCfg: frame499 });
  assert.match(html, /id="pdYesFrameBtn"[^>]*>With frame \(\+₹250\)</, 'the frame of the size shown (A4), not one price for every size');
  const buttons = [...html.matchAll(/class="pd-size-btn[^"]*"[^>]*data-size="([^"]+)"[^>]*data-fp="(\d*)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(buttons, [['A4', '250'], ['A3', '350'], ['A2', '700']], 'each size button carries its own frame price, so the label follows the size chosen');
});

test("a customer's wishlist shows the list price (the price typed on the artwork is never used, nor in the Order link)", async () => {
  seed();
  const r = await call('GET /account/wishlist', { session: { customerId: 'cu1' } });
  assert.equal(r.rendered.view, 'account/wishlist');
  const list = r.rendered.data.artworks;
  assert.deepEqual(list.map((a) => [a.title, a.price]), [['Rose', '3000'], ['Lion', '3600']]);
  const html = miniEjs.render(path.join(ROOT, 'views/account/wishlist.ejs'), Object.assign(pageLocals(), r.rendered.data));
  [20, 9000].forEach((n) => assert.ok(!hasMoney(html, n), n + ' is not on the wishlist page'));
});

test('the order form: the piece it is based on has the list price (not the 20 typed on it), and the page no longer carries a price of its own', async () => {
  seed();
  const r = await call('GET /order', { query: { artwork_id: ROSE } });
  assert.equal(r.rendered.view, 'order');
  assert.equal(r.res.locals.commissionRef.price, '3000');
  const services = r.rendered.data.services;
  ARTS.forEach((art) => SIZES.forEach((size) => {
    assert.equal(Math.round(core.servicePrice(core.findService(services, art), size)), EXPECT[art][size], 'the list the order form works from: ' + art + ' ' + size);
  }));
  const src = read('views/order.ejs');
  assert.ok(!/COMMISSION_REF|refPriceFor/.test(src), "the order form's own price for the chosen piece is gone");
  assert.match(src, /KKAPricing\.servicePrice\(KKAPricing\.findService\(servicesData, artTypeSelect\.value\), sizeSelect\.value\)/, 'the live price is the list price of the chosen style and size');
});

// ---------------------------------------------------------------- the chat assistant
test('the chat assistant knows the list prices and no other: not the old copy, a typed starting price, nor an artwork price', async () => {
  seed();
  const services = await merged();
  const facts = await chatbot.priceFactsFor({ artTypes: ARTS, sizes: SIZES, services });
  const text = facts.priceLines.join('\n');
  [3000, 3600, 5000, 1500, 2500, 1300].forEach((n) => assert.ok(hasMoney(text, n), n + ' is in what the assistant knows'));
  assert.match(text, /Acrylic Art: from ₹3,000/);
  STALE.forEach((n) => assert.ok(!hasMoney(text, n), n + ' is not'));
  // asked for nothing, it reads the same list by itself
  const alone = await chatbot.priceFactsFor({});
  assert.deepEqual(alone.priceLines, facts.priceLines);
});

test('the whole prompt the assistant works from carries no leftover number either', async () => {
  seed();
  const services = await merged();
  const k = Object.assign({}, await chatbot.getKnowledge(), await chatbot.priceFactsFor({ artTypes: ARTS, sizes: SIZES, services }));
  const prompt = chatbot.buildSystemPrompt(k);
  STALE.forEach((n) => assert.ok(!hasMoney(prompt, n), n + ' is not in the prompt'));
  assert.ok(hasMoney(prompt, 3000) && hasMoney(prompt, 1300));
});

test('asked "how much", the assistant (with or without the AI) answers with the list price', async () => {
  seed();
  delete process.env.GEMINI_API_KEY;
  const services = await merged();
  const reply = await chatbot.chat([{ role: 'user', content: 'How much is a Blood Art portrait?' }], { artTypes: ARTS, sizes: SIZES, services });
  assert.ok(hasMoney(reply, 3000), reply);
  STALE.forEach((n) => assert.ok(!hasMoney(reply, n), n + ' is not in the reply'));
});

test('the assistant never reads the saved rows by itself: no typed starting price, no raw price lines', () => {
  const src = read('chatbot.js');
  assert.ok(!/starting_price/.test(src), 'no typed starting price');
  assert.ok(!/db\.find\('services'/.test(src), 'no raw saved rows');
  assert.ok(!/servicePrices\(/.test(src), 'no second way of reading a price');
  assert.ok(!/a\.price\b/.test(src), 'no price typed on an artwork');
});

// ---------------------------------------------------------------- nothing else can disagree
test('both kinds of price list agree page to page: with the frame added (older list) and with the frame in the price (owner\'s own list)', async () => {
  seed();
  const services = await merged();
  const modes = [
    pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: {}, included: false } }),
    pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: { A4: 250, A3: 350, A2: 700 }, included: true } })
  ];
  modes.forEach((c) => {
    const g = priceGuide.build({ artTypes: ARTS, sizes: SIZES, services, cfg: c }, slugify);
    const facts = priceFacts.lines({ artTypes: ARTS, sizes: SIZES, services, cfg: c }).join('\n');
    ARTS.forEach((art) => SIZES.forEach((size) => {
      const row = g.styles.find((s) => s.name === art);
      const col = g.sizes.indexOf(size);
      const table = row && col !== -1 ? row.prices[col] : 0;
      assert.equal(table, EXPECT[art][size], art + ' ' + size + ' in the table');
      if (table) assert.ok(facts.includes(size + ' ' + inr(table)), art + ' ' + size + ' is told to the assistant as ' + inr(table));
      const q = pricing.quote({ services, artType: art, size, subjects: '1', frame: 'With Frame', country: 'India' }, c);
      if (table) {
        const frame = c.frame.included ? 0 : core.frameFor(pricing.publicConfig(c), size);
        assert.equal(q.total - q.shippingCharge, table + frame, art + ' ' + size + ': what the customer pays for the art with a frame');
      }
    }));
    STALE.forEach((n) => assert.ok(!hasMoney(facts, n), n + ' is not told to the assistant'));
  });
});

test('no page works out a "starting price" by itself or reads one that was typed: only the shared rule does', () => {
  const allowed = new Set(['routes/public.js', 'views/partials/home/styles.ejs', 'routes/admin/catalog.js', 'services/price-check.js']);
  const hits = [];
  const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).forEach((e) => {
    const rel = dir ? dir + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!['node_modules', 'tests', '.git', 'public'].includes(e.name)) walk(rel); return; }
    if (/\.(js|ejs)$/.test(rel) && /starting_price/.test(read(rel)) && !allowed.has(rel)) hits.push(rel);
  });
  walk('');
  assert.deepEqual(hits, [], 'a page reads or writes a typed starting price');
  const pub = read('routes/public.js');
  assert.ok(!/c\.starting_price|card\.starting_price|card\s*&&\s*card\.starting/.test(pub), 'the home page never reads the typed price of a card');
  assert.match(pub, /priceGuide\.fromPrices\(/);
  assert.match(read('views/partials/footer.ejs'), /fromPriceBar/, 'the bottom bar reads what the route worked out with the shared rule');
  assert.ok(!/categoryPreviews|artwork\.price|starting_price/.test(read('views/partials/footer.ejs')), 'the bottom bar works nothing out itself');
});
