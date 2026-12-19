// "10,000+ Orders Received" and "Worldwide Shipping" in the numbers bar.
//
// The owner's notes say: "Display 10,000+ Orders Received and Worldwide Shipping."
// What this file checks:
//  - the numbers bar starts with an Orders Received box that shows 10,000+ (the orders the owner had before this website)
//  - it grows with the real orders, in steps, and never shows more than there really is
//  - a number typed by the owner always wins, and the "before this website" box can be changed or emptied
//  - only real orders are counted: not cancelled ones, not price enquiries that were never accepted, not unfinished checkouts
//  - the bar reads "Worldwide" over "Shipping"
//  - a bar saved earlier gets the new box until the owner saves her own bar
//  - a counting problem never hides the other numbers or breaks a page
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');
const miniEjs = require('./mini-ejs');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { mongo, call, ADMIN } = boot(['routes/admin/content', 'routes/admin/core']);
// (loaded AFTER boot(), which puts the pretend database in place first)
const db = require('../db');
const realNumbers = require('../services/real-numbers');
const proof = require('../services/proof-numbers');
const siteLayout = require('../layout-config');
const homeConfig = require('../home-config');

const real = (orders, extra) => Object.assign({ orders, customers: 0, portraits: 0, rating: null }, extra || {});
const NONE_BEFORE = { stat_orders_before: '0' };
const textOf = (settings, orders) => { const r = proof.resolve(settings, real(orders)).orders; return r ? r.text : null; };

// ------------------------------------------------------------------ what is shown
test('stepText cuts the number down to a step: exact below 100, then 50, 100 and 500', () => {
  const want = [[10, '10+'], [99, '99+'], [100, '100+'], [149, '100+'], [150, '150+'], [999, '950+'], [1000, '1,000+'], [1099, '1,000+'], [1100, '1,100+'],
    [9999, '9,900+'], [10000, '10,000+'], [10499, '10,000+'], [10500, '10,500+'], [10999, '10,500+'], [11000, '11,000+'], [12345, '12,000+'], [98765, '98,500+']];
  want.forEach(([n, text]) => assert.equal(proof.stepText(n), text, String(n)));
});

test('with nothing typed the orders box shows 10,000+ and grows by itself', () => {
  assert.equal(textOf({}, 0), '10,000+');
  assert.equal(textOf(undefined, undefined), '10,000+');
  assert.equal(textOf({}, 499), '10,000+', '10,499 orders is not 10,500');
  assert.equal(textOf({}, 500), '10,500+');
  assert.equal(textOf({}, 999), '10,500+');
  assert.equal(textOf({}, 1000), '11,000+');
  assert.equal(textOf({}, 2600), '12,500+');
  assert.deepEqual(proof.resolve({}, real(37)).orders, { text: '10,000+', source: 'counted', n: 10037 });
});

test('it never shows more orders than the owner really has', () => {
  const shownNumber = (text) => parseInt(text.replace(/[^\d]/g, ''), 10);
  for (const before of [0, 10, 250, 10000, 123456]) {
    for (let counted = 0; counted <= 4000; counted += 13) {
      const total = before + counted;
      const text = textOf({ stat_orders_before: String(before) }, counted);
      if (total < proof.MIN_ORDERS) { assert.equal(text, null, 'too few to show: ' + total); continue; }
      const n = shownNumber(text);
      assert.ok(n <= total, text + ' is more than ' + total);
      assert.ok(total - n < (total >= 10000 ? 500 : total >= 1000 ? 100 : total >= 100 ? 50 : 1), text + ' is too far below ' + total);
      assert.ok(text.endsWith('+'));
    }
  }
});

test('a number typed in Trust Numbers always wins, and digits get their comma and one +', () => {
  assert.deepEqual(proof.resolve({ stat_orders: '12000' }, real(900)).orders, { text: '12,000+', source: 'typed' });
  assert.equal(textOf({ stat_orders: '12,000+' }, 0), '12,000+', 'no "12,000++"');
  assert.equal(textOf({ stat_orders: ' 12 000 ' }, 0), '12,000+');
  assert.equal(textOf({ stat_orders: '7' }, 0), '7+', 'typed shows even below the minimum: it is her word');
  assert.equal(textOf({ stat_orders: 'Over 9000' }, 0), 'Over 9000');
  assert.equal(textOf({ stat_orders: 'Over\u0007 9000' }, 0), 'Over 9000');
  assert.equal(textOf({ stat_orders: 'x'.repeat(40) }, 0).length, 20);
  assert.equal(textOf({ stat_orders: '   ' }, 0), '10,000+', 'spaces are not a number: it counts again');
  assert.equal(proof.typedOrders({ stat_orders: '250' }), '250+');
  assert.equal(proof.typedOrders({}), '');
});

test('the "orders from before this website" box: never saved is 10,000, emptied is 0, and only whole numbers count', () => {
  assert.equal(proof.ordersBefore({}), 10000);
  assert.equal(proof.ordersBefore(undefined), 10000);
  assert.equal(proof.ordersBefore({ stat_orders_before: null }), 10000);
  assert.equal(proof.ordersBefore({ stat_orders_before: '' }), 0, 'she emptied it on purpose');
  assert.equal(proof.ordersBefore({ stat_orders_before: '  ' }), 0);
  assert.equal(proof.ordersBefore({ stat_orders_before: '0' }), 0);
  assert.equal(proof.ordersBefore({ stat_orders_before: '2,500' }), 2500);
  assert.equal(proof.ordersBefore({ stat_orders_before: ' 7 500 ' }), 7500);
  ['abc', '-5', '4.5', '1e3', '12345678901', '+50', '0x10'].forEach((v) => assert.equal(proof.ordersBefore({ stat_orders_before: v }), 0, v));
  assert.equal(textOf({ stat_orders_before: '2,500' }, 3), '2,500+');
  assert.equal(textOf({ stat_orders_before: '2,500' }, 140), '2,600+');
});

test('with no orders from before, the box waits until there are 10 real orders', () => {
  assert.equal(textOf(NONE_BEFORE, 0), null);
  assert.equal(textOf(NONE_BEFORE, 9), null);
  assert.equal(textOf(NONE_BEFORE, 10), '10+');
  assert.equal(textOf(NONE_BEFORE, 11), '11+');
  assert.equal(textOf({ stat_orders_before: '' }, 9), null);
  assert.equal(proof.MIN_ORDERS, 10);
  assert.equal(proof.ORDERS_BEFORE_DEFAULT, 10000);
});

test('broken counted values never show as a number', () => {
  [-4, 'x', NaN, Infinity, null, undefined, 0].forEach((v) => assert.equal(textOf(NONE_BEFORE, v), null, String(v)));
  [-4, 'x', NaN, Infinity, null, undefined].forEach((v) => assert.equal(textOf({}, v), '10,000+', 'only the 10,000 from before: ' + String(v)));
});

test('describe: plain sentences for the admin say what is shown and why', () => {
  const d = proof.describe({}, real(12));
  assert.equal(d.orders, 'Showing 10,000+: 12 orders received here + 10,000 from before this website. It grows by itself as orders come in.');
  assert.deepEqual([d.showingOrders, d.ordersCounted, d.ordersBefore, d.ordersTotal, d.minOrders], ['10,000+', 12, 10000, 10012, 10]);
  assert.equal(proof.describe({}, real(1)).orders, 'Showing 10,000+: 1 order received here + 10,000 from before this website. It grows by itself as orders come in.');
  assert.equal(proof.describe(NONE_BEFORE, real(3)).orders, 'Not shown yet: so far 3 orders received here. It appears at 10 or more.');
  assert.equal(proof.describe(NONE_BEFORE, real(12)).orders, 'Showing 12+: 12 orders received here. It grows by itself as orders come in.');
  assert.equal(proof.describe({ stat_orders: '12000' }, real(12)).orders, 'Showing the number you typed (12,000+). Empty the box and the website will count for you.');
  assert.equal(proof.describe({}, undefined).orders, 'Showing 10,000+: 0 orders received here + 10,000 from before this website. It grows by itself as orders come in.');
  assert.equal(proof.describe({}, real(12), { orders: '30,000+' }).barOrders, '30,000+', 'a number typed in the bar that is not the counted one');
  assert.equal(proof.describe({}, real(12), { orders: '10,000+' }).barOrders, '', 'the same: nothing to warn about');
  assert.equal(proof.describe({}, real(12)).barOrders, '');
});

// ------------------------------------------------------------------ the bar
test('the default bar reads: Orders Received, Happy Customers, Average Rating, 100% Hand-drawn, Worldwide Shipping', () => {
  const d = siteLayout.getStats({});
  assert.deepEqual(d.map((x) => [x.icon, x.auto || '', x.value, x.label]), [
    ['package', 'orders', '', 'Orders Received'], ['users', 'customers', '', 'Happy Customers'], ['star', 'rating', '', 'Average Rating'],
    ['palette', '', '100%', 'Hand-drawn'], ['truck', '', 'Worldwide', 'Shipping']]);
  const v = siteLayout.getStatsView({}, real(0, { customers: 462, rating: { tenths: 48, count: 12 } }));
  assert.deepEqual(v.map((x) => [x.value, x.label]), [['10,000+', 'Orders Received'], ['462+', 'Happy Customers'], ['4.8', 'Average Rating'], ['100%', 'Hand-drawn'], ['Worldwide', 'Shipping']]);
  assert.ok(siteLayout.ICONS.package || siteLayout.iconSvg('package', 22), 'the box icon exists');
  assert.match(siteLayout.iconSvg('package', 22), /<svg/);
  assert.match(siteLayout.iconSvg('truck', 22), /<svg/);
});

test('the numbers bar page part prints 10,000+ Orders Received and Worldwide Shipping', () => {
  const html = (settings, rn) => miniEjs.render(path.join(ROOT, 'views', 'partials', 'trust-bar.ejs'), { siteLayout, locals: { settings, realNumbers: rn }, settings });
  const bar = html({ site_name: 'KKA' }, real(0));
  assert.match(bar, /<strong>10,000\+<\/strong>\s*<span>Orders Received<\/span>/);
  assert.match(bar, /<strong>Worldwide<\/strong>\s*<span>Shipping<\/span>/);
  assert.match(bar, /data-count="3"/, 'orders, hand-drawn and shipping show now; customers and rating wait for a real number');
  assert.ok(!/Delivery/.test(bar), 'it says Shipping, as the owner asked');
  assert.ok(bar.indexOf('Orders Received') < bar.indexOf('Hand-drawn'), 'Orders Received comes first');
  const full = html({ site_name: 'KKA' }, real(0, { customers: 462, rating: { tenths: 48, count: 12 } }));
  assert.match(full, /data-count="5"/);
  assert.match(full, /462\+/);
});

test('a bar saved before the Orders Received box existed gets it in front, until she saves her own bar', () => {
  const saved = JSON.stringify([{ icon: 'users', value: '500+', label: 'Happy Customers' }, { icon: 'star', value: '4.9', label: 'Average Rating' }]);
  const old = siteLayout.getStats({ trust_stats_json: saved });
  assert.deepEqual(old.map((x) => x.label), ['Orders Received', 'Happy Customers', 'Average Rating']);
  assert.equal(old[0].auto, 'orders');
  const mine = siteLayout.getStats({ trust_stats_json: saved, stats_orders_decided: '1' });
  assert.deepEqual(mine.map((x) => x.label), ['Happy Customers', 'Average Rating'], 'after she saved: exactly her bar');
  const ownBox = JSON.stringify([{ icon: 'package', value: '30000+', label: 'Orders Delivered' }, { icon: 'star', value: '4.9', label: 'Average Rating' }]);
  assert.deepEqual(siteLayout.getStats({ trust_stats_json: ownBox }).map((x) => x.label), ['Orders Delivered', 'Average Rating'], 'a bar that already has an orders box is left alone');
  const counted = JSON.stringify([{ icon: 'package', auto: 'orders', value: '', label: 'Our orders' }]);
  assert.deepEqual(siteLayout.getStats({ trust_stats_json: counted }).map((x) => x.label), ['Our orders'], 'a renamed counted box is still the orders box');
  assert.deepEqual(siteLayout.getStats({ trust_stats_json: '[]' }), [], 'a bar she emptied stays empty');
  assert.equal(siteLayout.getStats({ trust_stats_json: saved })[0].icon, 'package');
  assert.notEqual(siteLayout.getStats({ trust_stats_json: saved })[0], siteLayout.getStats({ trust_stats_json: saved })[0], 'each page gets its own copy of the box');
});

test('saving the bar in Site Layout remembers that she chose it; "back to the original design" forgets that', async () => {
  mongo.reset();
  const stats = [{ icon: 'star', auto: 'rating', value: '', label: 'Average Rating' }, { icon: 'palette', value: '100%', label: 'Hand-drawn' }];
  const save = await call('POST /admin/site-layout/save', { session: ADMIN, body: { nav_json: '[]', stats_json: JSON.stringify(stats), promises_json: '[]', footer_json: '{}' }, locals: { settings: { site_name: 'KKA' } } });
  assert.match(save.redirected, /^\/admin\/site-layout\?saved=1/);
  let settings = await db.getAllSettings();
  assert.equal(settings.stats_orders_decided, '1');
  assert.deepEqual(siteLayout.getStats(settings).map((x) => x.label), ['Average Rating', 'Hand-drawn'], 'her bar, with no orders box she did not ask for');
  await call('POST /admin/site-layout/reset', { session: ADMIN, locals: { settings: { site_name: 'KKA' } } });
  settings = await db.getAllSettings();
  assert.equal(settings.stats_orders_decided, '');
  assert.deepEqual(siteLayout.getStats(settings).map((x) => x.label), ['Orders Received', 'Happy Customers', 'Average Rating', 'Hand-drawn', 'Shipping']);
});

test('the home, About and artwork pages read the same orders number', () => {
  assert.equal(homeConfig.getProofNumbers({}, real(0)).orders, '10,000+');
  assert.equal(homeConfig.getProofNumbers(NONE_BEFORE, real(0)).orders, '');
  assert.equal(homeConfig.getProofNumbers({ stat_orders: '12000' }, real(0)).orders, '12,000+');
  const typedBar = (label, value) => JSON.stringify([{ icon: 'package', value, label }]);
  assert.equal(homeConfig.getProofNumbers({ trust_stats_json: typedBar('Orders Received', '30,000+') }, real(0)).orders, '30,000+', 'typed in the bar comes first');
  assert.equal(homeConfig.getProofNumbers({ trust_stats_json: typedBar('Customer Orders', '800+') }, real(0)).customers, '800+', '"Customer Orders" is the customers box, as before');
  assert.equal(homeConfig.getProofNumbers({ trust_stats_json: typedBar('Customer Orders', '800+') }, real(0)).orders, '10,000+');
  const about = read('views/about.ejs');
  assert.match(about, /<% if \(_proofA\.orders\) \{ %><div class="about-stat"><strong><%= _proofA\.orders %><\/strong><span>Orders Received<\/span><\/div><% \} %>/);
  assert.ok(about.indexOf('_proofA.orders') < about.indexOf('_proofA.portraits'), 'orders first, as in the bar');
});

// ------------------------------------------------------------------ counting
const order = (over) => Object.assign({ status: 'Received', flow_status: 'Order Received', phone: '9876500001', email: '' }, over || {});

test('only real orders are counted: not cancelled ones, not price enquiries nobody accepted, not unfinished checkouts', async () => {
  mongo.reset();
  mongo.seed('orders', [
    order({ _id: 'a1' }),                                                              // a new order: counts
    order({ _id: 'a2', status: 'Delivered', flow_status: 'Delivered' }),               // delivered: counts
    order({ _id: 'a3', status: 'In Progress', flow_status: 'In Progress' }),           // counts
    order({ _id: 'a4', flow_status: undefined, status: 'Confirmed' }),                 // an old order that only has the old status: counts
    order({ _id: 'a5', quote_status: 'quote_accepted' }),                              // a price enquiry the customer accepted: it is an order now
    order({ _id: 'a6', quote_status: 'payment_pending' }),                             // accepted and waiting for the payment: counts
    order({ _id: 'x1', status: 'Cancelled' }),                                         // cancelled (old status)
    order({ _id: 'x2', flow_status: 'Order Cancelled' }),                              // cancelled (order flow)
    order({ _id: 'x3', quote_status: 'quote_requested', enquiry: 'custom_artwork' }),  // waiting for her price: not an order yet
    order({ _id: 'x4', quote_status: 'quote_sent' }),                                  // price sent, not accepted: not an order yet
    order({ _id: 'x5', quote_status: 'quote_declined' })                               // the customer said no
  ]);
  mongo.seed('order_progress', [{ _id: 'u1', email: 'a@x.com' }, { _id: 'u2', email: 'b@x.com' }]);   // unfinished checkouts are kept apart
  const got = await realNumbers.compute(db);
  assert.equal(got.orders, 6);
  assert.equal(realNumbers.RECEIVED_FILTER.quote_status.$nin.includes('quote_accepted'), false);
});

test('an empty shop has 0 orders, and the bar shows the 10,000 from before', async () => {
  mongo.reset(); realNumbers.reset();
  const got = await realNumbers.get();
  assert.equal(got.orders, 0);
  assert.equal(textOf({}, got.orders), '10,000+');
  assert.equal(realNumbers.NOTHING.orders, 0);
});

test('a problem while counting orders never hides the other numbers, and the last good count is kept', async () => {
  mongo.reset(); realNumbers.reset();
  mongo.seed('orders', [order({ _id: 'b1' }), order({ _id: 'b2', status: 'Delivered', flow_status: 'Delivered', phone: '9876500002' })]);
  const good = await realNumbers.compute(db);
  assert.deepEqual([good.orders, good.customers, good.portraits], [2, 1, 1]);
  const original = db.count;
  db.count = async () => { throw new Error('count is busy'); };
  try {
    const during = await realNumbers.compute(db);
    assert.equal(during.orders, 0, 'nothing kept yet on a very first look');
    assert.deepEqual([during.customers, during.portraits], [1, 1], 'the other numbers are still counted');
  } finally { db.count = original; }
  const odd = db.count;
  db.count = async () => 'many';
  try { assert.equal((await realNumbers.compute(db)).orders, 0, 'not a number: nothing'); } finally { db.count = odd; }
  db.count = async () => -7;
  try { assert.equal((await realNumbers.compute(db)).orders, 0, 'a negative number is never shown'); } finally { db.count = odd; }
  realNumbers.reset();
});

// ------------------------------------------------------------------ the admin
test('Trust Numbers: the orders boxes are saved by the normal settings save, and change what is shown at once', async () => {
  mongo.reset(); realNumbers.reset();
  mongo.seed('orders', Array.from({ length: 5 }, (_, i) => order({ _id: 'c' + i, phone: '98765' + String(10000 + i) })));
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_orders_before: '2400', stat_orders: '' } });
  let saved = await db.getAllSettings();
  assert.equal(saved.stat_orders_before, '2400');
  assert.equal(homeConfig.getProofNumbers(saved, await realNumbers.get()).orders, '2,400+', '5 orders here + 2,400 from before');
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_orders: '12000' } });
  assert.equal(homeConfig.getProofNumbers(await db.getAllSettings(), await realNumbers.get()).orders, '12,000+', 'typed wins');
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_orders: '', stat_orders_before: '' } });
  saved = await db.getAllSettings();
  assert.equal(homeConfig.getProofNumbers(saved, await realNumbers.get()).orders, '', 'no orders from before and only 5 here: nothing to show yet');
});

test('Homepage Content shows the status of the orders number, and what the form starts with', async () => {
  mongo.reset(); realNumbers.reset();
  mongo.seed('orders', Array.from({ length: 12 }, (_, i) => order({ _id: 'd' + i, phone: '98765' + String(20000 + i) })));
  const r = await call('GET /admin/homepage-content', { session: ADMIN, locals: { settings: { site_name: 'KKA' } } });
  const n = r.rendered.data.numbers;
  assert.equal(n.showingOrders, '10,000+');
  assert.equal(n.orders, 'Showing 10,000+: 12 orders received here + 10,000 from before this website. It grows by itself as orders come in.');
  const bar = JSON.stringify([{ icon: 'package', value: '30,000+', label: 'Orders Received' }]);
  const typed = await call('GET /admin/homepage-content', { session: ADMIN, locals: { settings: { site_name: 'KKA', trust_stats_json: bar, stats_orders_decided: '1' } } });
  assert.equal(typed.rendered.data.numbers.barOrders, '30,000+', 'told that the bar shows a number typed by hand');
  const view = read('views/admin/homepage-content.ejs');
  assert.match(view, /name="stat_orders_before" value="<%= settings\.stat_orders_before === undefined \? '10000' : settings\.stat_orders_before %>"/);
  assert.match(view, /<strong>Orders Received<\/strong> starts from the <code>10000<\/code> orders you had before this website/);
});

test('the Numbers Bar editor offers "Count my orders" and knows how far the orders number is', async () => {
  mongo.reset(); realNumbers.reset();
  mongo.seed('orders', Array.from({ length: 12 }, (_, i) => order({ _id: 'e' + i, phone: '98765' + String(30000 + i) })));
  const r = await call('GET /admin/site-layout', { session: ADMIN, locals: { settings: { site_name: 'KKA' }, navItems: [] } });
  const cfg = r.rendered.data.cfg;
  assert.deepEqual(cfg.stats.map((x) => x.auto || ''), ['orders', 'customers', 'rating', '', '']);
  assert.deepEqual([cfg.numbers.showingOrders, cfg.numbers.ordersTotal, cfg.numbers.minOrders], ['10,000+', 10012, 10]);
  const view = read('views/admin/site-layout.ejs');
  assert.match(view, /\['orders', 'Count my orders'\]/);
  assert.match(view, /orders: 'Orders Received'/);
  assert.match(view, /You can have up to 6 boxes/, 'the editor allows what the website really keeps');
  assert.equal(siteLayout.sanitizeStats(Array.from({ length: 9 }, (_, i) => ({ icon: 'star', value: String(i + 1), label: 'L' + i }))).length, 6);
});

// ------------------------------------------------------------------ the look
test('the numbers bar has a rule for five boxes: no box is left alone on a row on a tablet or small laptop', () => {
  const css = read('public/css/style.css');
  assert.match(css, /@media \(min-width: 601px\) and \(max-width: 1170px\) \{\s*\.trust-bar-inner\[data-count="5"\] \{ grid-template-columns: repeat\(6, 1fr\); \}\s*\.trust-bar-inner\[data-count="5"\] > \.trust-stat \{ grid-column: span 2; \}\s*\.trust-bar-inner\[data-count="5"\] > \.trust-stat:nth-child\(n\+4\) \{ grid-column: span 3; \}/);
  assert.match(css, /\.trust-bar-inner > \.trust-stat:last-child:nth-child\(odd\) \{ grid-column: 1 \/ -1; \}/, 'on a phone an odd last box spans the width');
  assert.match(read('views/partials/trust-bar.ejs'), /data-count="<%= _stats\.length %>"/);
});
