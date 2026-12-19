// Admin > Price check (services/price-check.js, /admin/price-check).
//   * it only LOOKS: it says in plain words if a style is saved twice with different prices, if a price looks like a typing mistake (A4 = 20),
//     if a bigger size is cheaper than a smaller one, if more people cost less than fewer, if a style cannot be ordered, and if a price is typed
//     inside a text (an FAQ, a post, an offer) where no price list can change it
//   * clean data gives a green "every page shows the same price"
//   * the page is for the owner only, opens from the Admin menu and from Pricing
//   * the Add Service form never saves a style a second time, and the home page card no longer has a typed "starting price"
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');
const miniEjs = require('./mini-ejs');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { mongo, call, ADMIN } = boot(['routes/public.js', 'routes/admin/catalog.js']);
const fakeDb = require('../db');
const helpers = require('../services/helpers');
const pricing = require('../services/pricing');
const priceGuide = require('../services/price-guide');
const priceFacts = require('../services/price-facts');
const pc = require('../services/price-check');
const { inr } = require('../services/money');
const core = pricing.core;

const ARTS = ['Blood Art', 'Graphite Pencil Art', 'Acrylic Art'];
const SIZES = ['A4', 'A3', 'A2', 'Custom'];
fakeDb.getArtTypes = async () => ARTS;
fakeDb.getSizes = async () => SIZES;

const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n));
const LEGACY = pricing.normalizeConfig({});                                                                    // the frame is added to the price
const INCLUDED = pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: { A4: 250, A3: 350, A2: 700 }, included: true } });   // the owner's own list: the frame is in the price

// The rows as they are saved (newest first) and the list the website reads (one entry for each style), the way a page loads them.
const row = (id, title, prices, extra) => Object.assign({ _id: id, id, title, prices, created_at: at(Number(String(id).replace(/\D/g, '')) || 1) }, extra || {});
const newestFirst = (rows) => rows.slice().sort((a, b) => b.created_at - a.created_at);
async function look(rows, over) {
  mongo.reset();
  mongo.seed('services', rows);
  const raw = newestFirst(rows);
  const services = await helpers.getAllServices();
  return pc.check(Object.assign({ raw, services, artTypes: ARTS, sizes: SIZES, cfg: LEGACY }, over || {}));
}
const codes = (r) => r.problems.map((p) => p.code);
const one = (r, code) => r.problems.find((p) => p.code === code);
const GOOD = () => [
  row('1', 'Blood Art', { A4: '2500', A3: '3500', A2: '4500' }),
  row('2', 'Graphite Pencil Art', { A4: '1500', A3: '2500', A2: '4000' }),
  row('3', 'Acrylic Art', {}, { from_price: '3000' })
];

// ---------------------------------------------------------------- clean data
test('clean prices: a green "every page shows the same price" and nothing to fix', async () => {
  const r = await look(GOOD());
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.counts, { fix: 0, check: 0, note: 0 });
  assert.deepEqual(r.problems, []);
  assert.equal(r.checked.styles, 3); assert.equal(r.checked.prices, 6);
});

test('what customers see: the same table as the Prices page', async () => {
  const r = await look(GOOD());
  const direct = priceGuide.build({ artTypes: ARTS, sizes: SIZES, services: await helpers.getAllServices(), cfg: LEGACY }, helpers.slugify);
  assert.deepEqual(r.guide.sizes, direct.sizes);
  assert.deepEqual(r.guide.styles.map((s) => [s.name, s.prices]), direct.styles.map((s) => [s.name, s.prices]));
  assert.deepEqual(r.guide.quoted.map((q) => [q.name, q.from]), [['Acrylic Art', 3000]]);
});

// ---------------------------------------------------------------- a style saved twice
test('a style saved twice with two prices for one size is a "fix": it says both prices and which one the website uses', async () => {
  const r = await look([row('1', 'blood art ', { A4: '20', A3: '3500' }), row('5', 'Blood Art', { A4: '3000', A3: '3500' }), ...GOOD().slice(1)]);
  const p = one(r, 'copies');
  assert.ok(p, codes(r).join());
  assert.equal(p.level, 'fix');
  assert.equal(p.title, 'blood art is saved 2 times with different prices'.replace('blood art', 'Blood Art'));
  assert.deepEqual(p.lines, ['A4 is ₹3,000 in one copy and ₹20 in another. The website uses ₹3,000.'], 'A3 is the same in both copies, so it is not mentioned');
  assert.equal(r.status, 'fix');
  assert.match(p.fix, /press "Save all prices"/);
  assert.equal(p.href, '/admin/services');
});

test('three different prices are counted, not strung together', async () => {
  const r = await look([row('1', 'Blood Art', { A4: '100' }), row('2', 'Blood Art', { A4: '2500' }), row('3', 'Blood Art', { A4: '3000' }), ...GOOD().slice(1)]);
  assert.equal(one(r, 'copies').lines[0], 'A4 is 3 different prices (₹3,000, ₹2,500, ₹100). The website uses ₹3,000.');
});

test('the old way of saving a price (one field for each size) counts as a price too', async () => {
  const r = await look([row('1', 'Blood Art', { A3: '3500' }, { price_a4: '20' }), row('5', 'Blood Art', { A4: '3000' }), ...GOOD().slice(1)]);
  assert.equal(one(r, 'copies').lines[0], 'A4 is ₹3,000 in one copy and ₹20 in another. The website uses ₹3,000.');
});

test('a style saved twice with the same prices is only "good to know", and does not change the green headline', async () => {
  const r = await look([row('1', 'Blood Art', { A4: '2500', A3: '3500', A2: '4500' }), row('5', 'blood art', { A4: '2500', A3: '3500', A2: '4500' }), ...GOOD().slice(1)]);
  assert.deepEqual(codes(r), ['copies-same']);
  assert.equal(one(r, 'copies-same').level, 'note');
  assert.equal(r.status, 'ok');
});

test('two different price lists for 2, 3 and 4 people (owner\'s own list) are a "fix"; with the older list they do not matter', async () => {
  const rows = [row('1', 'Blood Art', { A4: '2500' }, { people_prices: { A4: { 2: 3000 } } }), row('5', 'Blood Art', { A4: '2500' }, { people_prices: { A4: { 2: 3300 } } }), ...GOOD().slice(1)];
  assert.ok(codes(await look(rows, { cfg: INCLUDED })).includes('copies-people'));
  assert.ok(!codes(await look(rows, { cfg: LEGACY })).includes('copies-people'));
});

test('two different "from" prices are a "fix"', async () => {
  const rows = [row('1', 'Acrylic Art', {}, { from_price: '2000' }), row('5', 'Acrylic Art', {}, { from_price: '3000' }), ...GOOD().slice(0, 2)];
  const p = one(await look(rows), 'copies-from');
  assert.ok(p);
  assert.equal(p.lines[0], '₹3,000 and ₹2,000. The website uses ₹3,000.');
});

// ---------------------------------------------------------------- a price that looks wrong
test('A4 = 20 looks like a typing mistake', async () => {
  const r = await look([row('1', 'Blood Art', { A4: '20', A3: '3500' }), ...GOOD().slice(1)]);
  const p = one(r, 'too-low');
  assert.equal(p.level, 'fix');
  assert.equal(p.title, 'Blood Art A4 is only ₹20');
  assert.equal(r.status, 'fix');
});

test('a bigger size that costs less than the smaller one is a "fix" (only A sizes are compared, A0 is the biggest)', async () => {
  const r = await look([row('1', 'Blood Art', { A4: '2500', A3: '1800', A2: '4500', Custom: '10' }), ...GOOD().slice(1)]);
  const p = codes(r).filter((c) => c === 'size-order');
  assert.equal(p.length, 1);
  assert.equal(one(r, 'size-order').title, 'Blood Art: A3 costs less than A4');
  assert.equal(one(r, 'size-order').lines[0], 'A3 is ₹1,800 but the smaller A4 is ₹2,500.');
  assert.ok(!r.problems.some((x) => /Custom/.test(x.title) && x.code === 'size-order'), 'Custom has no size to compare');
});

test('a bigger size that costs the same as the smaller one is fine', async () => {
  const r = await look([row('1', 'Blood Art', { A4: '2500', A3: '2500', A2: '4500' }), ...GOOD().slice(1)]);
  assert.ok(!codes(r).includes('size-order'));
});

test('more people that cost less than fewer are a "fix" (only for a style with an exact price for each number of people)', async () => {
  const rows = [row('1', 'Blood Art', { A4: '2500', A3: '3500' }, { people_prices: { A4: { 2: 3000, 3: 2800 }, A3: { 2: 4200, 3: 4800 } } }), ...GOOD().slice(1)];
  const r = await look(rows, { cfg: INCLUDED });
  assert.deepEqual(r.problems.filter((p) => p.code === 'people-order').map((p) => p.title), ['Blood Art A4: 3 people costs less than 2']);
  assert.ok(!codes(await look(rows, { cfg: LEGACY })).includes('people-order'), 'with the older list the prices for more people are not used');
});

test('a price for more people in a size with no 1-person price can never be ordered', async () => {
  const rows = [row('1', 'Blood Art', { A4: '2500' }, { people_prices: { A4: { 2: 3000 }, A2: { 2: 6000 } } }), ...GOOD().slice(1)];
  const p = one(await look(rows, { cfg: INCLUDED }), 'people-no-base');
  assert.ok(p);
  assert.equal(p.title, 'Blood Art A2 has prices for more people but no price for 1 person');
});

test('a price for a size that is not in the list of sizes is never shown', async () => {
  const r = await look([row('1', 'Blood Art', { A4: '2500', A0: '9000' }), ...GOOD().slice(1)]);
  assert.equal(one(r, 'unknown-size').title, 'Blood Art has a price for A0, but A0 is not one of your sizes');
  assert.equal(one(r, 'unknown-size').level, 'check');
});

// ---------------------------------------------------------------- a style nobody can order
test('a style with no price (and no "from" price) cannot be ordered', async () => {
  const r = await look(GOOD().slice(0, 2));
  assert.equal(one(r, 'no-price').title, 'Acrylic Art has no price yet');
  assert.equal(r.status, 'check');
});

test('a price saved for a name that is not an art style is only "good to know"', async () => {
  const r = await look([...GOOD(), row('9', 'Sand Art', { A4: '999' })]);
  assert.equal(one(r, 'unknown-style').title, '"Sand Art" has a price, but it is not one of your art styles');
  assert.equal(one(r, 'unknown-style').level, 'note');
  assert.equal(r.status, 'ok');
});

// ---------------------------------------------------------------- old typed prices
test('an old price typed on an artwork or on a home page card is listed as "not used any more"', async () => {
  const r = await look(GOOD(), {
    artworks: [{ title: 'Rose', category: 'Blood Art', size: 'A4', price: '20' }, { title: 'Owl', category: 'Blood Art', size: 'A3', price: '3500' }, { title: 'Bat', category: 'Blood Art', size: 'A4' }],
    cards: [{ art_type: 'Blood Art', starting_price: '777' }, { art_type: 'Graphite Pencil Art', starting_price: '1500' }]
  });
  assert.deepEqual(r.leftovers.artworks, [{ title: 'Rose', category: 'Blood Art', size: 'A4', typed: 20, shown: 2500 }], 'Owl has the list price typed on it, Bat has none');
  assert.deepEqual(r.leftovers.cards, [{ style: 'Blood Art', typed: 777, shown: 2500 }]);
  assert.equal(one(r, 'old-artwork-prices').level, 'note');
  assert.equal(one(r, 'old-artwork-prices').lines[0], '"Rose" (Blood Art A4): typed ₹20, customers see ₹2,500.');
  assert.equal(one(r, 'old-card-prices').lines[0], 'Blood Art: typed ₹777, the home page shows From ₹2,500.');
  assert.equal(r.status, 'ok', 'they are never shown to customers, so they are not a problem');
});

// ---------------------------------------------------------------- a price typed inside a text
test('amounts in a text: ₹, Rs, INR, /- and "rupees" are found; "hrs 24" and a plain number are not', () => {
  assert.deepEqual(pc.amountsIn('Only ₹2,500 or Rs. 3000 or Rs3500 or INR 4,500 or 5000/- or 6,000 rupees. Ready in 24 hrs. Call 98765 43210. Mrs 5.').map((a) => a.value), [2500, 3000, 3500, 4500, 5000, 6000]);
  assert.deepEqual(pc.amountsIn(''), []); assert.deepEqual(pc.amountsIn(null), []);
  assert.deepEqual(pc.amountsIn('₹1,299.50').map((a) => a.value), [1300]);
});

test('a price typed in a text that is in the price list is "same", one that is not is "look" (and makes the headline amber)', async () => {
  const r = await look(GOOD(), {
    texts: [
      { where: 'FAQ', label: 'How much is Blood Art?', href: '/admin/faqs', text: 'Blood Art A4 is ₹2,500 and A3 is ₹3,500. Delivery in India is ₹150.' },
      { where: 'Blog post', label: 'Sale', href: '/admin/blog', text: 'Blood Art A4 only Rs. 20 this week!' },
      { where: 'Offer', label: 'No amount here', href: '/admin/offers', text: '10% off everything' }
    ]
  });
  assert.deepEqual(r.texts.map((t) => [t.label, t.amounts.map((a) => [a.value, a.match])]), [['How much is Blood Art?', [[2500, true], [3500, true], [150, true]]], ['Sale', [[20, false]]]]);
  const p = one(r, 'typed-amount');
  assert.equal(p.level, 'check');
  assert.equal(p.title, '1 text has a price typed in it that is not in your price list');
  assert.equal(p.lines[0], 'Blog post "Sale": Rs. 20');
  assert.equal(r.status, 'check');
});

test('the frame, the price with and without a frame, more people, "from" and delivery all count as prices in your list', async () => {
  const rows = [row('1', 'Blood Art', { A4: '2500' }, { people_prices: { A4: { 2: 3200 } } }), ...GOOD().slice(1)];
  mongo.reset(); mongo.seed('services', rows);
  const services = await helpers.getAllServices();
  const texts = [{ where: 'FAQ', label: 'x', href: '', text: 'Without a frame ₹2,250. Two people ₹3,200. Frame ₹499. Acrylic from ₹3,000. Express ₹499. Delivery abroad ₹1,500 or ₹900.' }];
  const r = pc.check({ raw: newestFirst(rows), services, artTypes: ARTS, sizes: SIZES, cfg: INCLUDED, texts });
  assert.deepEqual(r.texts[0].amounts.filter((a) => !a.match).map((a) => a.value), [], 'every one of them is in the list');
});

test('the texts to look in: FAQs, posts, offers, blocks, home page cards, notes in Pricing and the settings (never a secret)', () => {
  const t = pc.collectTexts({
    faqs: [{ question: 'Q?', answer: 'A ₹10' }], posts: [{ title: 'P', excerpt: 'e', content: 'c' }], offers: [{ title: 'O', message: 'm' }], blocks: [{ title: 'B', text: 't' }],
    cards: [{ art_type: 'Blood Art', description: 'd' }], services: [{ title: 'Blood Art', description: 'desc', style_note: 'note' }],
    settings: { announcement_text: 'Sale ₹99', smtp_password: 'Rs 5', api_key: 'Rs 6', razorpay_secret: 'Rs 7', hero: { line: 'From Rs. 1,500' }, empty: '' }
  });
  assert.deepEqual(t.map((x) => x.where + ':' + x.label), ['FAQ:Q?', 'Blog post:P', 'Offer:O', 'Homepage block:B', 'Home page style card:Blood Art', 'Note in Pricing:Blood Art', 'Setting:Announcement text', 'Setting:Hero']);
  assert.ok(!t.some((x) => /smtp|api key|secret/i.test(x.label)), 'a password, a key or a secret is never looked at');
  assert.deepEqual(pc.collectTexts(), []);
});

// ---------------------------------------------------------------- never fails, only reads
test('with nothing at all the check still answers (it never stops the page)', () => {
  const r = pc.check({});
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.guide.styles, []);
  assert.doesNotThrow(() => pc.check(null));
  assert.doesNotThrow(() => pc.check({ raw: [null, {}, { title: null }], services: [null], artTypes: [null, ''], sizes: [undefined], texts: [null, {}, { text: 5 }], artworks: [null], cards: [null] }));
});

test('it only reads: the saved rows are exactly as they were afterwards', async () => {
  const rows = [row('1', 'blood art ', { A4: '20' }), row('5', 'Blood Art', { A4: '3000' }), ...GOOD().slice(1)];
  const before = JSON.stringify(rows);
  await look(rows, { texts: [{ where: 'FAQ', label: 'q', text: '₹20' }] });
  assert.equal(JSON.stringify(rows), before);
  assert.ok(!/\.(insertOne|updateById|deleteById|setSetting)\(/.test(read('services/price-check.js')), 'the module has no way to write');
});

// ---------------------------------------------------------------- "from" prices (one rule for every page)
test('"from": the cheapest size that has a price; a quoted style has its own "from"; nothing typed is used', () => {
  const services = [
    { title: 'Blood Art', prices: { A4: '3000', A3: '3,600', a2: '1299.5' } },
    { title: 'Acrylic Art', prices: {}, from_price: '3000' },
    { title: 'Charcoal Art', prices: { Custom: '5000' } }
  ];
  const f = priceGuide.fromPrices({ artTypes: ['Blood Art', 'Acrylic Art', 'Charcoal Art', 'Sand Art'], services, sizes: ['A4', 'A3', 'a2', 'A2', 'Custom'] });
  assert.deepEqual(f.byStyle, { 'blood art': { from: 1300, quote: false }, 'acrylic art': { from: 3000, quote: true }, 'charcoal art': { from: 5000, quote: false }, 'sand art': { from: 0, quote: false } });
  assert.equal(f.overall, 1300);
  assert.deepEqual(priceGuide.styleFrom(null, ['A4']), { from: 0, quote: false });
  assert.deepEqual(priceGuide.styleFrom(services[0], []), { from: 0, quote: false });
  assert.deepEqual(priceGuide.fromPrices({ artTypes: [], services: [], sizes: [] }), { byStyle: {}, overall: 0 });
});

// ---------------------------------------------------------------- the sentences for the chat assistant
test('the price sentences (the chat assistant): older list and the owner\'s own list', async () => {
  const rows = [row('1', 'Blood Art', { A4: '2500', A3: '3500' }, { people_prices: { A4: { 2: 3000, 3: 3400 } } }), ...GOOD().slice(1)];
  mongo.reset(); mongo.seed('services', rows);
  const services = await helpers.getAllServices();
  const old = priceFacts.lines({ artTypes: ARTS, sizes: SIZES, services, cfg: LEGACY });
  assert.equal(old[0], 'Blood Art prices (one person, without a frame, before delivery): A4 ₹2,500, A3 ₹3,500.');
  assert.ok(old.includes('Acrylic Art: from ₹3,000. We send a quotation within 24 hours, and the customer pays nothing until they accept it.'));
  assert.ok(old.includes('The prices above are without a frame. A frame adds ₹499.'));
  assert.ok(old.includes('2 people / couple: adds 35% to the price.'));
  assert.ok(!old.some((l) => /for more people/.test(l)), 'the exact prices for more people are not used with the older list');
  const mine = priceFacts.lines({ artTypes: ARTS, sizes: SIZES, services, cfg: INCLUDED });
  assert.equal(mine[0], 'Blood Art prices (one person, with a frame, before delivery): A4 ₹2,500, A3 ₹3,500.');
  assert.ok(mine.includes('Blood Art for more people (with a frame): A4: 2 people ₹3,000, 3 people ₹3,400.'));
  assert.ok(mine.includes('The prices above already include the frame. Without a frame, take off: A4 ₹250, A3 ₹350, A2 ₹700.'));
  assert.ok(mine.some((l) => /^Delivery charge by country group: India ₹150;/.test(l)));
  assert.deepEqual(priceFacts.lines({ artTypes: [], sizes: [], services: [], cfg: LEGACY }), [], 'no prices: nothing to say');
  assert.deepEqual(priceFacts.lines({}), []);
});

// ---------------------------------------------------------------- the admin page
test('the Price check page opens for the owner only', async () => {
  mongo.reset(); mongo.seed('services', GOOD());
  const anon = await call('GET /admin/price-check');
  assert.ok(anon.redirected && /login/.test(anon.redirected), 'a visitor is sent to the login page');
  const r = await call('GET /admin/price-check', { session: ADMIN });
  assert.equal(r.rendered.view, 'admin/price-check');
  assert.equal(r.rendered.data.result.status, 'ok');
});

const adminHtml = (data) => miniEjs.render(path.join(ROOT, 'views/admin/price-check.ejs'), Object.assign({ inr, newOrders: 0, counts: {}, adminUser: 'kishor', csrfToken: 'tok', settings: { site_name: 'KKA' } }, data));

test('the page says it in plain words: green when all is well', async () => {
  mongo.reset(); mongo.seed('services', GOOD());
  const html = adminHtml((await call('GET /admin/price-check', { session: ADMIN })).rendered.data);
  assert.match(html, /Every page shows the same price\./);
  assert.match(html, /I looked at 6 prices for 3 art styles and nothing looks wrong\./);
  assert.match(html, /The price every page shows/);
  assert.match(html, /<td><strong>Blood Art<\/strong><\/td><td>₹2,500<\/td><td>₹3,500<\/td><td>₹4,500<\/td>/);
  assert.match(html, /Quotation styles:<\/strong>\s*Acrylic Art from ₹3,000/);
  assert.match(html, /This page only looks\. It never changes a price\./);
  assert.ok(!/<form/.test(html.slice(html.indexOf('class="admin-main"'))), 'there is nothing on the page that changes anything');
});

test('the page says it in plain words: red with the fix, a button to Pricing, and the old copy named', async () => {
  mongo.reset(); mongo.seed('services', [row('1', 'blood art ', { A4: '20', A3: '3500' }), row('5', 'Blood Art', { A4: '3000', A3: '3500' }), ...GOOD().slice(1)]);
  const html = adminHtml((await call('GET /admin/price-check', { session: ADMIN })).rendered.data);
  assert.match(html, /class="alert alert-error"[\s\S]*?<strong>1 price needs fixing\.<\/strong>/);
  assert.match(html, /<span class="pc-tag">Fix<\/span><strong>Blood Art is saved 2 times with different prices<\/strong>/);
  assert.match(html, /A4 is ₹3,000 in one copy and ₹20 in another\. The website uses ₹3,000\./);
  assert.match(html, /<a class="btn btn-primary" href="\/admin\/services">Open Pricing<\/a>/);
});

test('the page says it in plain words: amber, and the texts with a typed price are in a list that can be opened', async () => {
  mongo.reset(); mongo.seed('services', GOOD());
  mongo.seed('faqs', [{ _id: 'f1', question: 'How much?', answer: 'Blood Art A4 is just Rs. 20 today.' }, { _id: 'f2', question: 'Delivery?', answer: 'India delivery is ₹150.' }]);
  const html = adminHtml((await call('GET /admin/price-check', { session: ADMIN })).rendered.data);
  assert.match(html, /class="alert alert-warn"[\s\S]*?<strong>The prices agree\. 1 thing is worth a look\.<\/strong>/);
  assert.match(html, /<summary[^>]*>Prices typed inside your texts \(2\)<\/summary>/);
  assert.match(html, /<span class="pc-off">Rs\. 20 \(look\)<\/span>/);
  assert.match(html, /<span class="pc-ok">₹150 \(same\)<\/span>/);
  assert.match(html, /<a href="\/admin\/faqs">How much\?<\/a>/);
});

test('the Price check page is linked from the Admin menu and from Pricing, and has its help box', () => {
  assert.match(read('views/admin/partials/sidebar.ejs'), /key: 'price-check', href: '\/admin\/price-check'/);
  assert.match(read('views/admin/partials/page-help.ejs'), /'price-check': \{ what:/);
  assert.match(read('views/admin/services.ejs'), /href="\/admin\/price-check"/);
  assert.ok(!/a price saved on an artwork \(category \+ size\) fills this grid/.test(read('views/admin/services.ejs')), 'the old sentence that said an artwork fills the grid is gone');
  assert.match(read('views/admin/services.ejs'), /This is the ONLY place a price is set/);
});

// ---------------------------------------------------------------- fixing it
test('pressing "Save all prices" in Pricing puts one price in every copy, and the check turns green', async () => {
  mongo.reset(); mongo.seed('services', [row('1', 'blood art ', { A4: '20', A3: '3500' }), row('5', 'Blood Art', { A4: '3000', A3: '3500' }), ...GOOD().slice(1)]);
  assert.equal((await call('GET /admin/price-check', { session: ADMIN })).rendered.data.result.status, 'fix');
  const body = {};
  const services = await helpers.getAllServices();
  ARTS.forEach((a, i) => SIZES.forEach((sz, j) => { body['pr_' + i + '_' + j] = helpers.priceForSize(core.findService(services, a), sz); }));   // the boxes as the page fills them in
  const saved = await call('POST /admin/services/prices', { session: ADMIN, body });
  assert.equal(saved.redirected, '/admin/services?saved=1');
  assert.equal(mongo.all('services').filter((s) => /blood art/i.test(s.title)).every((s) => String(s.prices.A4) === '3000'), true, 'both copies say 3000 now');
  assert.equal((await call('GET /admin/price-check', { session: ADMIN })).rendered.data.result.status, 'ok');
});

test('the Add Service form never saves a style a second time: it updates the one that is there and keeps the sizes it was not given', async () => {
  mongo.reset(); mongo.seed('services', [row('1', 'Blood Art', { A4: '2500', A3: '3500' }, { description: 'Old words', price_a2: '4500' })]);
  const r = await call('POST /admin/services/save', { session: ADMIN, body: { title: ' blood ART', description: '', 'prices[A4]': '2600', 'prices[A3]': '', 'prices[A2]': '' } });
  assert.equal(r.redirected, '/admin/services');
  const rows = mongo.all('services');
  assert.equal(rows.length, 1, 'still one copy of Blood Art');
  assert.deepEqual(rows[0].prices, { A4: '2600', A3: '3500', A2: '4500' }, 'A4 is the new price; A3 and the old A2 keep theirs');
  assert.equal(rows[0].price_a2, '', 'the old way of saving a size is tidied away');
  assert.equal(rows[0].description, 'Old words', 'a description left empty keeps the old one');
});

test('the Add Service form still adds a style that is new', async () => {
  mongo.reset(); mongo.seed('services', GOOD());
  await call('POST /admin/services/save', { session: ADMIN, body: { title: 'Sand Art', description: 'Sand', 'prices[A4]': '999' } });
  assert.equal(mongo.all('services').length, 4);
  assert.deepEqual(mongo.all('services').find((s) => s.title === 'Sand Art').prices, { A4: '999' });
});

test('a style that was already saved twice is made into one price again by the Add Service form (every copy gets the same prices)', async () => {
  mongo.reset(); mongo.seed('services', [row('1', 'Blood Art', { A4: '20', A2: '4500' }), row('5', 'Blood Art', { A4: '3000' })]);
  await call('POST /admin/services/save', { session: ADMIN, body: { title: 'Blood Art', description: '', 'prices[A3]': '3500' } });
  mongo.all('services').forEach((s) => assert.deepEqual(s.prices, { A4: '3000', A2: '4500', A3: '3500' }, 'copy ' + s._id));
});

test('the home page card has no typed "starting price" any more, and saving a card clears an old one', async () => {
  assert.ok(!/name="starting_price"/.test(read('views/admin/taxonomy.ejs')), 'no box to type it in');
  assert.match(read('views/admin/taxonomy.ejs'), /Nothing to type\. The card shows <strong>From<\/strong> the cheapest price in <a href="\/admin\/services">Pricing<\/a>/);
  mongo.reset(); mongo.seed('category_cards', [{ _id: 'cc1', art_type: 'Blood Art', starting_price: '777', description: 'x' }]);
  await call('POST /admin/taxonomy/category-card/save', { session: ADMIN, body: { art_type: 'Blood Art', description: 'y', starting_price: '999' } });
  const card = mongo.all('category_cards').find((c) => c.art_type === 'Blood Art');
  assert.equal(card.starting_price, '', 'a price posted by an old form is not kept');
  assert.equal(card.description, 'y');
});
