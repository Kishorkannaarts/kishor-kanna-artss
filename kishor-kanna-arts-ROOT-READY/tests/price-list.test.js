// The owner's own price list (the WhatsApp list of 17 December): frame price by size, prices for 1 to 4 people, Acrylic and Canvas "from 3000",
// the notes for Blood Art, and the ONE button that switches it on (with a way back).
//  - Every number in the list is checked against the calculator the order form and the server share, with the frame and without.
//  - Until the button is pressed the site works exactly as before (the older tests keep guarding that).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/public', 'routes/admin/core', 'routes/admin/catalog', 'routes/orders']);
const { mongo, call, ADMIN } = H;
const fakeDb = require('../db');
const pricing = require('../services/pricing');
const priceList = require('../services/price-list');
const guideSvc = require('../services/price-guide');
const { slugify } = require('../services/helpers');
const core = pricing.core;
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ARTS = ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art', 'Canvas Art', 'Blood Art'];
const SIZES = ['A5', 'A4', 'A3', 'A2', 'Custom'];
fakeDb.getArtTypes = async () => ARTS;
fakeDb.getSizes = async () => SIZES;
fakeDb.deleteById = async (name, id) => { const rows = mongo.all(name); const i = rows.findIndex((d) => String(d._id) === String(id)); if (i >= 0) rows.splice(i, 1); };

// What the owner's list says, typed out again here on purpose (not read from the code) so a slip in the code cannot hide.
const FRAME = { A4: 250, A3: 350, A2: 700 };
const LIST = {
  'Blood Art': { A4: { 1: 2500 }, A3: { 1: 3500, 2: 4200 }, A2: { 1: 4500, 2: 6000, 3: 6700, 4: 7500 } },
  'Watercolour Art': { A4: { 1: 2200 }, A3: { 1: 4000, 2: 5200 }, A2: { 1: 5200, 2: 6200, 3: 7200, 4: 8000 } },
  'Graphite Pencil Art': { A4: { 1: 1500 }, A3: { 1: 2500, 2: 3200 }, A2: { 1: 4600, 2: 5400, 3: 6200, 4: 6800 } },
  'Charcoal Art': { A4: { 1: 1500 }, A3: { 1: 2500, 2: 3200 }, A2: { 1: 4600, 2: 5400, 3: 6200, 4: 6800 } }
};

const OLD_PRICES = { 'Graphite Pencil Art': { A5: '700', A4: '1000', A3: '1800', A2: '3000' }, 'Blood Art': { A4: '2000', A3: '3000', A2: '4000' }, 'Canvas Art': { A4: '2500', A3: '3500' } };
let sv = 0;
const oldServices = () => Object.keys(OLD_PRICES).map((title) => ({ _id: 'dddddddddddddddddddd' + String(1000 + (++sv)), title, prices: OLD_PRICES[title], created_at: new Date(Date.UTC(2026, 0, 1, 0, sv)).toISOString() }));
const resetShop = (extraSettings) => {
  mongo.reset();
  mongo.seed('services', oldServices());
  mongo.seed('__settings', [Object.assign({}, extraSettings || {})]);
};

// A shop that has already switched the list on: the same data the button writes, built by the code under test.
async function switchedOn() {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  const services = await require('../services/helpers').getAllServices();
  const cfg = await pricing.getConfig();
  return { services, cfg, pub: pricing.publicConfig(cfg) };
}

// ---------------------------------------------------------------- frame price by size
test('frame price by size: the size\'s own price, otherwise the one price for every size; capitals and spaces in the size do not matter; 0 is a real (free) price', () => {
  const cfg = { frame: { enabled: true, price: 499, prices: { A4: 250, ' a3 ': 350, A2: 0 } } };
  assert.equal(core.frameFor(cfg, 'A4'), 250);
  assert.equal(core.frameFor(cfg, 'a3'), 350);
  assert.equal(core.frameFor(cfg, 'A2'), 0);
  assert.equal(core.frameFor(cfg, 'A5'), 499, 'a size without its own price');
  assert.equal(core.frameFor(cfg, undefined), 499);
  assert.equal(core.frameFor({ frame: { enabled: true, price: 100 } }, 'A4'), 100, 'no table at all');
  assert.equal(core.frameFor(null, 'A4'), 0);
});

test('frame price by size: cleaned when saved (blanks, words and negative numbers are left out; 0 stays), and a normal save keeps what the prices mean', () => {
  const c = pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: { A4: '250', A3: '', A2: 'abc', A1: '-5', A5: 0, '  ': 9 }, included: true } });
  assert.deepEqual(c.frame.prices, { A4: 250, A5: 0 });
  assert.equal(c.frame.included, true);
  assert.deepEqual(pricing.normalizeConfig({}).frame, { enabled: true, price: 499, prices: {}, included: false }, 'the starting settings are the old ones: nothing changes until the button is pressed');
  assert.deepEqual(pricing.cleanFramePrices(null), {});
  assert.deepEqual(pricing.cleanFramePrices([1, 2]), {});
});

test('the older kind of list (price without the frame) now adds the frame of that size when the owner has set one', () => {
  const cfg = pricing.publicConfig(pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: { A4: 250 } } }));
  const svc = { title: 'Graphite Pencil Art', prices: { A4: '1000', A5: '700' } };
  const a4 = core.calculate({ service: svc, size: 'A4', frame: 'With Frame' }, cfg);
  assert.equal(a4.itemsSubtotal, 1250);
  assert.equal(a4.framePrice, 250);
  assert.equal(core.calculate({ service: svc, size: 'A5', frame: 'With Frame' }, cfg).framePrice, 499, 'A5 has no price of its own: the one price');
  assert.equal(core.calculate({ service: svc, size: 'A4', frame: 'No Frame' }, cfg).itemsSubtotal, 1000);
});

// ---------------------------------------------------------------- every number in the list
test('the owner\'s list, number by number: with a frame the customer pays exactly the listed price, without a frame the listed price less the frame of that size', async () => {
  const { services, pub } = await switchedOn();
  let checked = 0;
  Object.keys(LIST).forEach((style) => {
    Object.keys(LIST[style]).forEach((size) => {
      Object.keys(LIST[style][size]).forEach((n) => {
        const listed = LIST[style][size][n];
        const withFrame = pricing.quote({ services, artType: style, size, subjects: n, frame: 'With Frame', country: '', discountPercent: 0 }, pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: FRAME, included: true } }));
        const without = pricing.quote({ services, artType: style, size, subjects: n, frame: 'No Frame', country: '', discountPercent: 0 }, pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: FRAME, included: true } }));
        assert.equal(withFrame.priceKnown, true, style + ' ' + size + ' ' + n);
        assert.equal(withFrame.itemsSubtotal, listed, style + ' ' + size + ' ' + n + ' people, with frame');
        assert.equal(withFrame.framePrice, FRAME[size], 'the frame is its own line, as in every order before');
        assert.equal(without.itemsSubtotal, listed - FRAME[size], style + ' ' + size + ' ' + n + ' people, without frame');
        assert.equal(without.framePrice, 0);
        // the lines add up to the total, and the portrait line never carries the frame
        assert.equal(withFrame.basePrice + withFrame.subjectsExtra + withFrame.framePrice, withFrame.itemsSubtotal);
        checked += 1;
      });
    });
  });
  assert.equal(checked, 4 * 7, '7 prices for each of the 4 styles');
  assert.ok(pub.frame.included);
});

test('the list in the code is the owner\'s list (a second typed copy, so neither can drift)', () => {
  assert.deepEqual(priceList.FRAME, FRAME);
  const mine = {};
  priceList.STYLES.filter((s) => s.prices).forEach((s) => {
    const key = { blood: 'Blood Art', watercolour: 'Watercolour Art', graphite: 'Graphite Pencil Art', charcoal: 'Charcoal Art' }[s.id];
    mine[key] = s.prices;
  });
  assert.deepEqual(JSON.parse(JSON.stringify(mine)), JSON.parse(JSON.stringify(LIST)));
  assert.equal(priceList.STYLES.find((s) => s.from).from, 3000);
});

test('with delivery and a discount the numbers still follow the old rules: delivery is never discounted, the discount is on the art, frame and extras', async () => {
  const { services } = await switchedOn();
  const cfg = pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: FRAME, included: true } });
  const q = pricing.quote({ services, artType: 'Graphite Pencil Art', size: 'A4', subjects: '1', frame: 'With Frame', country: 'India', discountPercent: 10 }, cfg);
  assert.equal(q.itemsSubtotal, 1500);
  assert.equal(q.discountAmount, 150);
  assert.equal(q.shippingCharge, 150);
  assert.equal(q.total, 1500 - 150 + 150);
});

// ---------------------------------------------------------------- number of people
test('which numbers of people each size takes, from the list: A4 one person, A3 up to two, A2 up to four (and a style without an exact list keeps 1, 2, 3)', async () => {
  const { services, pub } = await switchedOn();
  const blood = core.findService(services, 'Blood Art');
  assert.deepEqual(core.peopleOffered(blood, 'A4', pub), ['1']);
  assert.deepEqual(core.peopleOffered(blood, 'A3', pub), ['1', '2']);
  assert.deepEqual(core.peopleOffered(blood, 'A2', pub), ['1', '2', '3', '4']);
  assert.deepEqual(core.peopleOffered(blood, 'A5', pub), [], 'a size that has no price takes nobody');
  assert.equal(core.tableMode(blood, pub), true);
  const plain = { title: 'Oil', prices: { A4: '1000' } };
  assert.equal(core.tableMode(plain, pub), false);
  assert.deepEqual(core.peopleOffered(plain, 'A4', pub), ['1', '2', '3']);
});

test('a box left empty or with 0 in the people prices means "not offered" (old or hand-edited data cannot open a number of people with no price)', async () => {
  const { cfg, pub } = await switchedOn();
  const odd = { title: 'Oil', prices: { A3: '3000', A2: '5000' }, people_prices: { A3: { '2': 3600, '3': '', '4': 0 }, A2: { '2': 'abc', '3': null, '4': 6000 } } };
  assert.deepEqual(core.peopleOffered(odd, 'A3', pub), ['1', '2'], 'only the number that has a real price is offered');
  assert.deepEqual(core.peopleOffered(odd, 'A2', pub), ['1', '4']);
  assert.equal(pricing.peopleAllowed({ services: [odd], artType: 'Oil', size: 'A3', people: '3' }, cfg), false);
  assert.equal(pricing.peopleAllowed({ services: [odd], artType: 'Oil', size: 'A3', people: '2' }, cfg), true);
});

test('a number of people the size does not take is never charged as one person: the calculator says the price is not known', async () => {
  const { services } = await switchedOn();
  const cfg = pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: FRAME, included: true } });
  const q = pricing.quote({ services, artType: 'Blood Art', size: 'A4', subjects: '2', frame: 'With Frame', country: 'India', discountPercent: 0 }, cfg);
  assert.equal(q.peopleOk, false);
  assert.equal(q.priceKnown, false);
  assert.equal(q.total, null);
  assert.equal(pricing.peopleAllowed({ services, artType: 'Blood Art', size: 'A4', people: '2' }, cfg), false);
  assert.equal(pricing.peopleAllowed({ services, artType: 'Blood Art', size: 'A2', people: '4' }, cfg), true);
});

test('before the button: the old people multipliers and the old frame add-on work exactly as they did', () => {
  const cfg = pricing.normalizeConfig({});
  const svc = { title: 'Graphite Pencil Art', prices: { A4: '1000' }, people_prices: { A4: { 2: 9999 } } };
  const pub = pricing.publicConfig(cfg);
  assert.equal(core.tableMode(svc, pub), false, 'a price for 2 people is ignored while the list is not switched on');
  const r = core.calculate({ service: svc, size: 'A4', subjects: '2', frame: 'With Frame' }, pub);
  assert.equal(r.basePrice, 1000);
  assert.equal(r.subjectsExtra, 350);
  assert.equal(r.framePrice, 499);
  assert.equal(r.itemsSubtotal, 1000 + 350 + 499);
});

test('a style without an exact list still uses the multipliers after the switch: they apply to the portrait without the frame', () => {
  const pub = pricing.publicConfig(pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: FRAME, included: true } }));
  const svc = { title: 'Oil', prices: { A4: '2000' } };
  const withFrame = core.calculate({ service: svc, size: 'A4', subjects: '2', frame: 'With Frame' }, pub);
  assert.equal(withFrame.basePrice, 1750);
  assert.equal(withFrame.subjectsExtra, Math.round(1750 * 1.35) - 1750);
  assert.equal(withFrame.itemsSubtotal, Math.round(1750 * 1.35) + 250);
  assert.equal(core.calculate({ service: svc, size: 'A4', subjects: '1', frame: 'With Frame' }, pub).itemsSubtotal, 2000);
});

test('a ready-made original is not touched by the list: its price is fixed and the frame is an extra on it', () => {
  const pub = pricing.publicConfig(pricing.normalizeConfig({ frame: { enabled: true, price: 499, prices: FRAME, included: true } }));
  const r = core.calculate({ isOriginal: true, basePrice: 8000, size: 'A3', subjects: '3', frame: 'With Frame' }, pub);
  assert.equal(r.basePrice, 8000);
  assert.equal(r.subjectsExtra, 0);
  assert.equal(r.framePrice, 350);
  assert.equal(r.itemsSubtotal, 8350);
});

// ---------------------------------------------------------------- Acrylic and Canvas: from 3000, a quotation in 24 hours
test('a style with only a "from" price is quoted: no size has a price, and it is not reported as a missing price', () => {
  const svc = { title: 'Canvas Art', prices: {}, from_price: 3000 };
  assert.equal(core.quoteOnly(svc, SIZES), true);
  assert.equal(core.fromPrice(svc), 3000);
  assert.equal(core.quoteOnly({ title: 'Canvas Art', prices: { A4: '2500' }, from_price: 3000 }, SIZES), false, 'a style with a fixed price is not quoted');
  assert.equal(core.quoteOnly({ title: 'Canvas Art', prices: {} }, SIZES), false, 'no "from" price: just an unpriced style');
  assert.deepEqual(pricing.unpricedArtTypes(['Canvas Art', 'Oil'], SIZES, [svc]), ['Oil']);
  const q = pricing.quote({ services: [svc], artType: 'Canvas Art', size: 'A3', subjects: '1', frame: 'With Frame', country: 'India' }, pricing.normalizeConfig({}));
  assert.equal(q.priceKnown, false);
  assert.equal(q.total, null);
});

// ---------------------------------------------------------------- plan, switch on, go back
test('the plan: what each style gets, and every other price gets the frame added so nobody pays less than before', () => {
  const services = oldServices();
  const p = priceList.plan({ artTypes: ARTS, sizes: SIZES, services, cfg: pricing.normalizeConfig({}) });
  const by = (n) => p.styles.find((s) => s.artType === n);
  assert.equal(by('Graphite Pencil Art').kind, 'list');
  assert.equal(by('Canvas Art').kind, 'quote');
  assert.equal(by('Canvas Art').from, 3000);
  assert.equal(by('Charcoal Art').kind, 'list', 'a style that is in the list but not in the shop yet still gets its prices');
  const g = by('Graphite Pencil Art').rows;
  assert.deepEqual(g.map((r) => [r.size, r.before, r.after]), [['A5', 700, 1199], ['A4', 1000, 1500], ['A3', 1800, 2500], ['A2', 3000, 4600], ['Custom', 0, 0]], 'A5 is not in the list: it keeps what a framed one cost before (700 + the frame)');
  assert.deepEqual(by('Graphite Pencil Art').rows.find((r) => r.size === 'A2').people, { 2: 5400, 3: 6200, 4: 6800 });
  assert.match(by('Blood Art').note, /real blood/);
  assert.match(by('Blood Art').note, /Morning 9:00 AM/);
  assert.match(by('Blood Art').note, /4 to 5 days/);
  assert.equal(p.included, false);
});

test('switch on: the list is written, the frame prices are saved, and the calculator is told the prices include the frame', async () => {
  resetShop();
  const result = await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  assert.ok(result.styles >= 5);
  const cfg = await pricing.getConfig();
  assert.equal(cfg.frame.included, true);
  assert.deepEqual(cfg.frame.prices, FRAME);
  assert.equal(cfg.frame.price, 499, 'the one price for any other size is kept');
  const services = await require('../services/helpers').getAllServices();
  const get = (t) => core.findService(services, t);
  assert.equal(core.servicePrice(get('Graphite Pencil Art'), 'A4'), 1500);
  assert.equal(core.servicePrice(get('Graphite Pencil Art'), 'A5'), 1199);
  assert.equal(core.peoplePrice(get('Graphite Pencil Art'), 'A2', '4'), 6800);
  assert.equal(core.servicePrice(get('Blood Art'), 'A2'), 4500);
  assert.match(get('Blood Art').style_note, /Prices include: blood sample collection/);
  assert.equal(core.servicePrice(get('Canvas Art'), 'A4'), 0, 'the fixed prices of a quoted style are removed');
  assert.equal(core.fromPrice(get('Canvas Art')), 3000);
  assert.ok(get('Charcoal Art'), 'a style that was not in the price list at all is added');
  assert.equal(core.servicePrice(get('Charcoal Art'), 'A3'), 2500);
  assert.ok(get('Watercolour Art'));
});

test('switch on twice never adds the frame twice, and the first copy of the old prices is kept', async () => {
  resetShop();
  const args = { db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES };
  await priceList.apply(args);
  const firstBackup = (await fakeDb.getAllSettings()).price_list_backup;
  assert.ok(firstBackup);
  await priceList.apply(args);
  const services = await require('../services/helpers').getAllServices();
  assert.equal(core.servicePrice(core.findService(services, 'Graphite Pencil Art'), 'A5'), 1199, 'A5 is still 700 + 499, not 700 + 499 + 499');
  assert.equal((await fakeDb.getAllSettings()).price_list_backup, firstBackup, 'the old prices are still the ones from before the first press');
});

test('go back: every price, the settings and the added styles are exactly what they were before', async () => {
  resetShop({ pricing_config: JSON.stringify({ frame: { enabled: true, price: 450 }, expressFee: 300 }) });
  const before = JSON.stringify(mongo.all('services').map((d) => ({ t: d.title, p: d.prices })));
  const args = { db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES };
  await priceList.apply(args);
  assert.ok(mongo.all('services').length > 3, 'two styles were added');
  assert.equal(await priceList.undo({ db: fakeDb }), true);
  assert.equal(JSON.stringify(mongo.all('services').map((d) => ({ t: d.title, p: d.prices }))), before);
  const cfg = await pricing.getConfig();
  assert.equal(cfg.frame.included, false);
  assert.equal(cfg.frame.price, 450);
  assert.equal(cfg.expressFee, 300);
  assert.deepEqual(cfg.frame.prices, {});
  const services = await require('../services/helpers').getAllServices();
  assert.equal(core.fromPrice(core.findService(services, 'Canvas Art')), 0);
  assert.equal(core.hasPeopleTable(core.findService(services, 'Graphite Pencil Art')), false);
  assert.equal(core.servicePrice(core.findService(services, 'Canvas Art'), 'A4'), 2500, 'the old fixed price is back');
  assert.equal(priceList.status(await fakeDb.getAllSettings()).canUndo, false);
  assert.equal(await priceList.undo({ db: fakeDb }), false, 'nothing left to go back to');
});

test('duplicate entries of the same style (written two ways) are all updated, and all put back', async () => {
  mongo.reset();
  mongo.seed('services', [
    { _id: 'eeeeeeeeeeeeeeeeeeee0001', title: 'Blood Art', prices: { A4: '2000' }, created_at: '2026-01-01T00:00:00.000Z' },
    { _id: 'eeeeeeeeeeeeeeeeeeee0002', title: 'blood art ', prices: { A2: '4000' }, created_at: '2026-01-02T00:00:00.000Z' }
  ]);
  mongo.seed('__settings', [{}]);
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ['Blood Art'], sizes: SIZES });
  mongo.all('services').forEach((d) => assert.equal(d.prices.A4, '2500'));
  await priceList.undo({ db: fakeDb });
  assert.deepEqual(mongo.all('services').map((d) => d.prices), [{ A4: '2000' }, { A2: '4000' }].map((p) => p));
});

test('admin: nobody but the logged-in owner can open or press anything on the price list pages', async () => {
  resetShop();
  const open = await call('GET /admin/price-list', {});
  assert.equal(open.redirected, '/admin/login');
  assert.ok(!open.rendered, 'no page is shown');
  for (const route of ['POST /admin/price-list/apply', 'POST /admin/price-list/undo', 'POST /admin/services/people-prices', 'POST /admin/services/details']) {
    const r = await call(route, { body: {} });
    assert.equal(r.redirected, '/admin/login', route);
  }
  assert.equal(mongo.all('services').every((d) => !d.people_prices && !d.style_note), true, 'nothing was written');
  assert.equal(mongo.all('__settings')[0].price_list_applied_at, undefined, 'the list was not switched on');
});

test('a note typed in the admin is kept as plain lines: markup is only text, at most 8 lines of 240 characters', () => {
  assert.equal(priceList.cleanNote('  Delivery: 4 to 5 days\r\n\r\n<b>Clinic</b> Morning \u0007 9 AM  '), 'Delivery: 4 to 5 days\n<b>Clinic</b> Morning 9 AM');
  assert.equal(priceList.cleanNote(42), '');
  assert.equal(priceList.noteLines(new Array(20).fill('x').join('\n')).length, 8);
  assert.equal(priceList.noteLines('y'.repeat(500))[0].length, 240);
});

// ---------------------------------------------------------------- the admin pages and buttons
test('admin: the price list page shows the plan, and the Switch on and Go back buttons work', async () => {
  resetShop();
  const page = await call('GET /admin/price-list', { session: ADMIN });
  assert.equal(page.status || 200, 200);
  const html = page.rendered ? JSON.stringify(page.rendered.data.plan.styles.map((s) => s.artType)) : '';
  assert.match(html, /Graphite Pencil Art/);
  assert.equal(page.rendered.data.included, false);
  const on = await call('POST /admin/price-list/apply', { session: ADMIN });
  assert.match(String(on.redirected), /\/admin\/price-list\?done=applied/);
  assert.equal((await pricing.getConfig()).frame.included, true);
  const after = await call('GET /admin/price-list', { session: ADMIN, query: { done: 'applied' } });
  assert.equal(after.rendered.data.included, true);
  assert.equal(after.rendered.data.state.canUndo, true);
  const off = await call('POST /admin/price-list/undo', { session: ADMIN });
  assert.match(String(off.redirected), /done=undone/);
  assert.equal((await pricing.getConfig()).frame.included, false);
  const again = await call('POST /admin/price-list/undo', { session: ADMIN });
  assert.match(String(again.redirected), /done=nothing/);
});

test('admin: the frame price of each size is saved from the Delivery & Extra Charges page, and a normal save never changes what the prices mean', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  // sizes are A5, A4, A3, A2, Custom -> the boxes are frame_size_0 ... frame_size_4
  const body = { frame_enabled: '1', frame_price: '499', frame_size_0: '', frame_size_1: '300', frame_size_2: '400', frame_size_3: '800', subjects_2: '1.35', subjects_3: '1.65', custom_fee: '0', express_fee: '499', rest_name: 'Rest of the world', rest_charge: '2000', zone_name: 'India', zone_charge: '150', zone_countries: 'India', zone_min_days: '', zone_max_days: '' };
  const r = await call('POST /admin/extra-charges/save', { session: ADMIN, body });
  assert.match(String(r.redirected), /saved=1/);
  const cfg = await pricing.getConfig();
  assert.deepEqual(cfg.frame.prices, { A4: 300, A3: 400, A2: 800 });
  assert.equal(cfg.frame.included, true, 'saving this page does not switch the meaning of the prices back');
  const page = await call('GET /admin/extra-charges', { session: ADMIN });
  assert.deepEqual(page.rendered.data.sizeList, SIZES);
});

test('admin: prices for 2, 3 and 4 people and the notes are saved from the Services page', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  // art types: Graphite 0, Charcoal 1, Watercolour 2, Canvas 3, Blood 4. sizes: A5 0, A4 1, A3 2, A2 3
  const r = await call('POST /admin/services/people-prices', { session: ADMIN, body: { pp_4_2_2: '4300', pp_4_3_2: '6100', pp_4_3_3: '6800', pp_4_3_4: '7600', pp_4_3_4x: 'junk', pp_0_1_2: '0', pp_0_1_3: 'abc' } });
  assert.match(String(r.redirected), /saved=1/);
  const services = await require('../services/helpers').getAllServices();
  const blood = core.findService(services, 'Blood Art');
  assert.deepEqual(blood.people_prices, { A3: { 2: 4300 }, A2: { 2: 6100, 3: 6800, 4: 7600 } });
  assert.equal(core.hasPeopleTable(core.findService(services, 'Graphite Pencil Art')), false, 'a box with 0 or a word is the same as empty: that many people cannot be ordered');
  const d = await call('POST /admin/services/details', { session: ADMIN, body: { note_4: 'Delivery time: 5 days\n\n  Clinic 9 to 1  ', from_4: '', note_3: '', from_3: '3,500' } });
  assert.match(String(d.redirected), /saved=1/);
  const again = await require('../services/helpers').getAllServices();
  assert.equal(core.findService(again, 'Blood Art').style_note, 'Delivery time: 5 days\nClinic 9 to 1');
  assert.equal(core.fromPrice(core.findService(again, 'Canvas Art')), 3500);
  const page = await call('GET /admin/services', { session: ADMIN });
  assert.equal(page.rendered.data.included, true);
});

test('admin: the Services page says plainly whether the new price list is on', () => {
  const v = read('views/admin/services.ejs');
  assert.match(v, /Your new price list is ready but NOT switched on yet/);
  assert.match(v, /Your own price list is ON/);
  assert.match(v, /href="\/admin\/price-list"/);
  assert.match(v, /action="\/admin\/services\/people-prices"/);
  assert.match(v, /action="\/admin\/services\/details"/);
  const pl = read('views/admin/price-list.ejs');
  assert.match(pl, /action="\/admin\/price-list\/apply"/);
  assert.match(pl, /action="\/admin\/price-list\/undo"/);
  assert.match(pl, /data-confirm=/);
});

// ---------------------------------------------------------------- the order, on the server
const ORDER = (over) => Object.assign({
  name: 'Asha', phone: '9876543210', email: 'asha@example.com', art_type: 'Graphite Pencil Art', size: 'A3', faces_count: '2', frame: 'With Frame', country: 'India',
  address_line: '1 Main Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', checkout_token: 'tok-' + Math.random().toString(36).slice(2)
}, over || {});
const placeOrder = async (over, locals) => {
  const r = await call('POST /order', { body: ORDER(over), locals: Object.assign({ pricingCfg: await pricing.getConfig(), settings: { site_name: 'Kishor Kanna Arts', tmpl_order_received_subject: 'Hi', tmpl_order_received_body: 'Hi' } }, locals || {}) });
  return r;
};

test('order on the server: 2 people in A3 with a frame is the owner\'s price, delivery added; the order keeps the portrait, people and frame as separate lines', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  const r = await placeOrder({});
  const o = mongo.all('orders')[0];
  assert.ok(o, 'the order was saved: ' + JSON.stringify(r.rendered && r.rendered.data && r.rendered.data.error));
  assert.equal(o.frame, 'With Frame');
  assert.equal(o.frame_price, 350);
  assert.equal(o.faces_count, '2');
  assert.equal(o.shipping_charge, 150);
  assert.equal(Number(o.estimated_price), 3200 + 150, 'the owner\'s price for A3 and 2 people (3,200), plus delivery in India');
  assert.match(o.notes, /Faces: 2 people \/ couple/);
});

test('order on the server: the same order without a frame costs the frame less', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  await placeOrder({ frame: 'No Frame' });
  const o = mongo.all('orders')[0];
  assert.equal(o.frame_price, 0);
  assert.equal(Number(o.estimated_price), 3200 - 350 + 150);
});

test('order on the server: 4 people in A2 is the owner\'s 6,800 for graphite', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  await placeOrder({ size: 'A2', faces_count: '4' });
  const o = mongo.all('orders')[0];
  assert.equal(Number(o.estimated_price), 6800 + 150);
  assert.match(o.notes, /Faces: 4 people/);
});

test('order on the server: an order priced from the owner\'s list remembers that the frame is inside the price, so the lines add up and read like the list; an order priced the old way keeps the old lines', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  await placeOrder({ art_type: 'Blood Art', size: 'A2', faces_count: '4' });
  const b = mongo.all('orders')[0].price_breakdown;
  assert.equal(b.frame_in_price, true);
  assert.equal(b.art_base + b.frame, 4500, 'the portrait and its frame together are the owner\'s 1-person price');
  assert.equal(b.art_base + b.frame + b.subjects_extra, 7500, 'and with 4 people the owner\'s 7,500');
  assert.equal(b.art_base + b.frame + b.subjects_extra + b.shipping, b.total);
  // a shop that never switched the list on: the order is written exactly as before
  resetShop();
  await placeOrder({ art_type: 'Graphite Pencil Art', size: 'A3', faces_count: '1', frame: 'With Frame' });
  const old = mongo.all('orders')[0].price_breakdown;
  assert.equal(old.frame_in_price, undefined, 'no new key on an order priced the old way');
  assert.ok(old.frame > 0 && old.art_base > 0);
});

test('the note kept with an order (shown to the owner, in emails and on Track Order): with the owner\'s list the frame is "included in the price", never a "+" amount; priced the old way it keeps its "+" amount', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  await placeOrder({ art_type: 'Blood Art', size: 'A2', faces_count: '4', frame: 'With Frame' });
  const n = mongo.all('orders')[0].notes;
  assert.match(n, /Frame: With Frame \(included in the price\)/);
  assert.ok(!/Frame: With Frame \(\+/.test(n), 'no "+₹700" that looks like an extra charge');
  assert.match(n, /Faces: 4 people/);
  resetShop();
  await placeOrder({ art_type: 'Graphite Pencil Art', size: 'A3', faces_count: '1', frame: 'With Frame' });
  assert.match(mongo.all('orders')[0].notes, /Frame: With Frame \(\+₹\d/, 'an order priced the old way is written exactly as before');
});

test('the order page script does not stop on the "order placed" page, where the review buttons are not there', () => {
  const src = read('views/order.ejs');
  assert.match(src, /if \(document\.getElementById\('backToReviewBtn'\)\) document\.getElementById\('backToReviewBtn'\)\.addEventListener\('click', backToReview\);/, 'the button is only used when it exists');
  assert.ok(!/^\s*document\.getElementById\('backToReviewBtn'\)\.addEventListener/m.test(src), 'no unguarded use of it');
});

test('the price lines shown to the owner and the customer (admin Orders, Track Order, invoice): one line from the list when the frame is in the price, the old separate frame line otherwise', () => {
  const miniEjs = require('./mini-ejs');
  const show = (order) => miniEjs.render(path.join(__dirname, '..', 'views/partials/price-breakdown.ejs'), { order });
  const base = { art_type: 'Blood Art', size: 'A2', country: 'India', shipping_zone: '' };
  const withFrame = show(Object.assign({}, base, { frame: 'With Frame', price_breakdown: { art_base: 3800, subjects_extra: 3000, frame: 700, frame_in_price: true, shipping: 150, total: 7650 } }));
  assert.ok(withFrame.includes('₹4,500') && withFrame.includes('(with frame)'), 'portrait and frame as one line, like the list');
  assert.ok(withFrame.includes('₹3,000') && withFrame.includes('₹7,650'));
  assert.ok(!withFrame.includes('<td>Frame</td>'), 'no separate frame line');
  const noFrame = show(Object.assign({}, base, { frame: 'No Frame', price_breakdown: { art_base: 3800, subjects_extra: 3000, frame: 0, frame_in_price: true, shipping: 150, total: 6950 } }));
  assert.ok(noFrame.includes('(without frame)') && noFrame.includes('₹3,800'));
  const oldWay = show(Object.assign({}, base, { frame: 'With Frame', price_breakdown: { art_base: 3800, subjects_extra: 0, frame: 700, shipping: 150, total: 4650 } }));
  assert.ok(oldWay.includes('<td>Frame</td>') && oldWay.includes('+ ₹700') && oldWay.includes('₹3,800'), 'an old order still shows its frame on a line of its own');
  assert.ok(!oldWay.includes('(with frame)'));
});

test('order on the server: a number of people the size does not take is refused with the reason, and nothing is saved', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  const r = await placeOrder({ size: 'A4', faces_count: '2' });
  assert.equal(mongo.all('orders').length, 0);
  assert.match(String(r.rendered.data.error), /not available for 2 people/);
  assert.match(String(r.rendered.data.error), /bigger size/);
  const r3 = await placeOrder({ size: 'A3', faces_count: '3' });
  assert.equal(mongo.all('orders').length, 0);
  assert.match(String(r3.rendered.data.error), /not available for 3 people/);
});

test('order on the server: Acrylic and Canvas become a quotation request, with no price, and the shop is told a quotation is owed in 24 hours', async () => {
  resetShop();
  await priceList.apply({ db: fakeDb, pricing, getServices: require('../services/helpers').getAllServices, artTypes: ARTS, sizes: SIZES });
  const r = await placeOrder({ art_type: 'Canvas Art', size: 'A3', faces_count: '1', notes: 'A sunset over the sea' });
  const o = mongo.all('orders')[0];
  assert.ok(o);
  assert.equal(o.quote_status, 'quote_requested');
  assert.equal(o.estimated_price, null);
  assert.match(o.notes, /QUOTATION REQUEST \(from ₹3,000\) — send the price within 24 hours/);
  assert.match(o.notes, /Frame: With Frame \(the price comes in the quotation\)/, 'no "+₹0" next to the frame on a quotation request');
  assert.equal(r.rendered.data.lead.type, 'quote_request');
});

test('order on the server: before the button, an old-style order is priced exactly as before (people multiplier, one frame price)', async () => {
  resetShop();
  await placeOrder({ art_type: 'Graphite Pencil Art', size: 'A4', faces_count: '2', frame: 'With Frame' });
  const o = mongo.all('orders')[0];
  assert.equal(o.frame_price, 499);
  assert.equal(Number(o.estimated_price), Math.round(1000 * 1.35) + 499 + 150);
});

// ---------------------------------------------------------------- the pages customers read
test('Prices page: with the list on it shows the owner\'s with-frame prices, the people table, the quoted styles, the Blood Art notes and the frame by size', async () => {
  const { services, cfg } = await switchedOn();
  const g = guideSvc.build({ artTypes: ARTS, services, sizes: SIZES, cfg }, slugify);
  assert.equal(g.included, true);
  assert.deepEqual(g.sizes, ['A5', 'A4', 'A3', 'A2']);
  const graphite = g.styles.find((s) => s.name === 'Graphite Pencil Art');
  assert.deepEqual(graphite.prices, [1199, 1500, 2500, 4600], 'A5 keeps its old price plus the frame');
  assert.equal(g.fromPrice, 1199);
  assert.deepEqual(g.frame.bySize.map((f) => [f.size, f.price]), [['A5', 499], ['A4', 250], ['A3', 350], ['A2', 700]]);
  const blood = g.peopleTables.find((p) => p.name === 'Blood Art');
  assert.deepEqual(blood.lines.map((l) => [l.size, l.prices.map((x) => x.price)]), [['A3', [3500, 4200]], ['A2', [4500, 6000, 6700, 7500]]]);
  assert.deepEqual(g.quoted, [{ name: 'Canvas Art', slug: 'canvas-art', from: 3000 }]);
  assert.ok(g.notes.find((n) => n.name === 'Blood Art' && n.lines.length === 4));
  assert.deepEqual(g.people, [], 'every style that is priced has an exact list, so the "plus 35%" lines are not needed');
  const html = (await call('GET /prices', { locals: { pricingCfg: cfg } })).rendered;
  assert.ok(html);
});

test('Prices page: it says "with a frame" and shows each section, and the older page is unchanged', () => {
  const v = read('views/prices.ejs');
  assert.match(v, /<%= _incl \? 'with a frame' : 'without a frame' %>/);
  assert.match(v, /More than 1 person/);
  assert.match(v, /Made to your requirements/);
  assert.match(v, /quotation within 24 hours/);
  assert.match(v, /Included in the prices/);
});

test('order form: the new choices are in the page (4 people, the frame wording, the style note, the quotation note) and the calculator file is a new version', () => {
  const v = read('views/order.ejs');
  assert.match(v, /\['4','4 people'\]/);
  assert.match(v, /id="peopleNote"/);
  assert.match(v, /id="peopleHint"/);
  assert.match(v, /id="styleNote"/);
  assert.match(v, /id="quoteNote"/);
  assert.match(v, /quotation within 24 hours<\/strong> to your email or WhatsApp/);
  assert.match(v, /pricing-core\.js\?v=3/, 'a new file name, so no browser keeps using the old calculator');
  assert.match(v, /KKAPricing\.peopleOffered/);
  assert.match(v, /KKAPricing\.frameFor/);
  assert.match(v, /service: IS_ORIGINAL \? null : currentService\(\)/);
  // text from the admin is only ever put in as text, never as HTML
  const script = v.slice(v.indexOf('function showStyleExtras'));
  assert.doesNotMatch(script.slice(0, script.indexOf('function calcNow')), /innerHTML/);
});

test('order page success: a quotation request says a quotation comes within 24 hours, and an ordinary order still shows the payment steps', () => {
  const v = read('views/order.ejs');
  assert.match(v, /lead\.type === 'quote_request'/);
  assert.match(v, /We will send you a quotation within 24 hours<\/b> to your email or WhatsApp/);
  assert.match(v, /Order placed successfully!/);
});
