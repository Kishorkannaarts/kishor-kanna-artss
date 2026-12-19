// Real numbers: "Orders Received", "Happy Customers", "Portraits Completed" and "Average Rating" are COUNTED from the orders and approved reviews instead of typed or made up.
//   - services/real-numbers.js counts them (and keeps the answer for a minute), services/proof-numbers.js decides what to show.
//   - A number the artist typed always wins. A counted number is hidden until there is enough to be worth showing (10 customers, 10 portraits, 3 reviews).
//   - Every place that shows them (Numbers Bar, home reviews line, About page, artwork page) reads the same answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/admin/content', 'routes/admin/core']);
const { mongo, call, ADMIN } = H;
const db = require('../db');                       // the stand-in database the test harness installed
db.deleteById = async (name, id) => (await db.getDB()).collection(name).deleteMany({ _id: id });   // the shared stand-in only pretends to delete; here a delete must really happen
const realNumbers = require('../services/real-numbers');
const proof = require('../services/proof-numbers');
const siteLayout = require('../layout-config');
const homeConfig = require('../home-config');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const real = (customers, tenths, count, portraits, orders) => ({ orders: orders || 0, customers, portraits: portraits || 0, rating: tenths === null ? null : { tenths, count } });
const TEN_THOUSAND = { text: '10,000+', source: 'counted', n: 10000 };   // what the orders box shows with nothing typed: the 10,000 orders from before this website
const NO_OLD_ORDERS = { stat_orders_before: '0' };                         // "no orders before this website": the orders box then waits for 10 real ones
const ord = (over) => Object.assign({ status: 'Delivered', flow_status: 'Delivered', phone: '9876500001', email: '' }, over || {});
// the n-th different delivered customer (own phone, own email)
const person = (n, over) => ord(Object.assign({ _id: 'o' + n, phone: '98765' + String(10000 + n), email: 'c' + n + '@example.com' }, over || {}));
const review = (n, rating, over) => Object.assign({ _id: 'r' + n, name: 'Reviewer ' + n, message: 'Lovely work', rating, approved: true }, over || {});
const shown = (settings, r) => homeConfig.getProofNumbers(settings || {}, r);

// ------------------------------------------------------------------ the star average
test('rating: the average of the approved stars, CUT to one decimal, never rounded up', () => {
  assert.deepEqual(realNumbers.ratingStats([{ rating: 5 }, { rating: 4 }]), { count: 2, tenths: 45 });
  assert.deepEqual(realNumbers.ratingStats([{ rating: 5 }, { rating: 5 }, { rating: 4 }]), { count: 3, tenths: 46 }, '4.666 shows as 4.6, not 4.7');
  const almost = Array.from({ length: 25 }, (_, i) => ({ rating: i === 0 ? 4 : 5 }));      // 4.96
  assert.deepEqual(realNumbers.ratingStats(almost), { count: 25, tenths: 49 }, '4.96 shows as 4.9: the website never claims 5.0 it has not earned');
  assert.deepEqual(realNumbers.ratingStats(Array.from({ length: 7 }, () => ({ rating: 5 }))), { count: 7, tenths: 50 });
  assert.deepEqual(realNumbers.ratingStats([{ rating: 1 }, { rating: 2 }]), { count: 2, tenths: 15 });
});

test('rating: only stars from 1 to 5 count; empty, text, 0, 6, negative and broken values are left out', () => {
  const rows = [{ rating: 5 }, { rating: '4' }, { rating: ' 3 ' }, { rating: 0 }, { rating: 6 }, { rating: -2 }, { rating: '' }, { rating: 'abc' }, { rating: null },
    {}, null, undefined, { rating: NaN }, { rating: Infinity }, { rating: [5] }, { rating: true }, { rating: 9 }];
  assert.deepEqual(realNumbers.ratingStats(rows), { count: 3, tenths: 40 });
});

test('rating: no review (or something that is not a list) gives nothing, not a zero', () => {
  assert.equal(realNumbers.ratingStats([]), null);
  assert.equal(realNumbers.ratingStats(undefined), null);
  assert.equal(realNumbers.ratingStats('5'), null);
  assert.equal(realNumbers.ratingStats({ rating: 5 }), null);
  assert.equal(realNumbers.ratingStats([{ rating: 0 }, { rating: 7 }]), null);
});

// ------------------------------------------------------------------ the customer count
test('a customer is recognised by the last 10 digits of the phone, and by the email in any letter case', () => {
  assert.deepEqual(realNumbers.keysOf({ phone: '+91 98765-00001', email: ' Meera@Example.COM ' }), ['p:9876500001', 'e:meera@example.com']);
  assert.deepEqual(realNumbers.keysOf({ phone: '098765 00001' }), ['p:9876500001']);
  assert.deepEqual(realNumbers.keysOf({ phone: 9876500001 }), ['p:9876500001'], 'a number, not text');
  assert.deepEqual(realNumbers.keysOf({ phone: '12345', email: 'nope' }), [], 'too short to be a phone, no @ in the email');
  assert.deepEqual(realNumbers.keysOf({ email: '@nothing' }), [], 'an email cannot start with @');
  assert.deepEqual(realNumbers.keysOf(null), []);
  assert.deepEqual(realNumbers.keysOf({}), []);
  assert.deepEqual(realNumbers.keysOf({ phone: null, email: null }), []);
});

test('only DELIVERED orders count: waiting, cancelled and not-yet-delivered ones do not', () => {
  const orders = [
    ord({ phone: '9000000001' }),
    ord({ status: 'In Progress', phone: '9000000002' }),                                 // the new order flow says delivered
    ord({ flow_status: undefined, phone: '9000000003' }),                                 // an old order has no flow status
    ord({ status: 'Received', flow_status: 'Order Received', phone: '9000000004' }),
    ord({ status: 'Cancelled', phone: '9000000005' }),
    ord({ flow_status: 'Order Cancelled', phone: '9000000006' }),
    ord({ status: 'In Progress', flow_status: 'In Progress', phone: '9000000007' }),
    ord({ status: 'Confirmed', flow_status: 'Payment Pending', phone: '9000000008' })
  ];
  assert.equal(realNumbers.countCustomers(orders), 3);
});

test('the same person ordering again is ONE customer, however the phone is written', () => {
  const orders = [ord({ phone: '9876500001' }), ord({ phone: '+91 98765 00001' }), ord({ phone: '098765-00001' }), ord({ phone: '(+91) 9876500001' }), ord({ phone: '91-9876500001' })];
  assert.equal(realNumbers.countCustomers(orders), 1);
});

test('the same email in another letter case is one customer; different phones and emails are different customers', () => {
  assert.equal(realNumbers.countCustomers([ord({ phone: '', email: 'Meera@Example.com' }), ord({ phone: '', email: ' meera@example.COM ' })]), 1);
  assert.equal(realNumbers.countCustomers([ord({ phone: '9000000001', email: 'a@x.com' }), ord({ phone: '9000000002', email: 'b@x.com' })]), 2);
  assert.equal(realNumbers.countCustomers([ord({ phone: '9000000001' }), ord({ phone: '9000000002' }), ord({ phone: '9000000003' })]), 3);
});

test('a customer who changed phone but kept the email (or the other way round) is still one customer', () => {
  const orders = [
    ord({ phone: '9000000001', email: 'a@x.com' }),
    ord({ phone: '9000000002', email: 'a@x.com' }),     // same email, new phone
    ord({ phone: '9000000002', email: 'b@x.com' }),     // same new phone, another email
    ord({ phone: '9000000003', email: 'c@x.com' })      // somebody else
  ];
  assert.equal(realNumbers.countCustomers(orders), 2);
});

test('the answer does not depend on the order of the list', () => {
  const base = [
    ord({ phone: '9000000001', email: 'a@x.com' }), ord({ phone: '9000000002', email: 'a@x.com' }), ord({ phone: '9000000002', email: 'b@x.com' }),
    ord({ phone: '9000000003', email: '' }), ord({ phone: '', email: 'z@x.com' }), ord({ phone: '', email: '' })
  ];
  const permutations = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => permutations(a.slice(0, i).concat(a.slice(i + 1))).map((p) => [x].concat(p))));
  const counts = new Set(permutations(base.slice(0, 5)).map((p) => realNumbers.countCustomers(p.concat(base.slice(5)))));
  assert.deepEqual([...counts], [4], 'a+b+c are one person; the others are 3 more, plus the order with nothing to recognise it by');
});

test('an order with no usable phone or email counts on its own (it cannot be matched to anyone)', () => {
  assert.equal(realNumbers.countCustomers([ord({ phone: '', email: '' }), ord({ phone: '12345', email: 'x' }), ord({ phone: undefined, email: undefined })]), 3);
});

test('not a list gives 0 customers', () => {
  assert.equal(realNumbers.countCustomers(undefined), 0);
  assert.equal(realNumbers.countCustomers(null), 0);
  assert.equal(realNumbers.countCustomers('orders'), 0);
  assert.equal(realNumbers.countCustomers([]), 0);
  assert.equal(realNumbers.countCustomers([null, undefined, 5, 'x']), 0);
});

// ------------------------------------------------------------------ what is shown
test('nothing typed and nothing counted: no number at all (never a sample like 500+ or 4.9)', () => {
  const nothing = { orders: null, customers: null, portraits: null, rating: null };
  assert.deepEqual(proof.resolve(NO_OLD_ORDERS, undefined), nothing);
  assert.deepEqual(proof.resolve(NO_OLD_ORDERS, real(0, null)), nothing);
  assert.deepEqual(proof.resolve({ stat_customers: '   ', stat_portraits: ' ', stat_rating: '', stat_orders: '  ', stat_orders_before: '0' }, undefined), nothing);
  assert.deepEqual(proof.resolve(NO_OLD_ORDERS, { orders: 'x', customers: -4, portraits: 'x', rating: { tenths: 'x', count: 9 } }), nothing, 'broken numbers show nothing');
});

test('the only number that shows by itself is the 10,000 orders the owner had before this website', () => {
  assert.deepEqual(proof.resolve({}, undefined), { orders: TEN_THOUSAND, customers: null, portraits: null, rating: null });
  assert.deepEqual(proof.resolve(undefined, undefined), { orders: TEN_THOUSAND, customers: null, portraits: null, rating: null });
  assert.deepEqual(proof.resolve({}, real(0, null)), { orders: TEN_THOUSAND, customers: null, portraits: null, rating: null });
});

test('the minimums are 10 orders, 10 customers, 10 portraits and 3 reviews', () => {
  assert.equal(proof.MIN_ORDERS, 10);
  assert.equal(proof.MIN_CUSTOMERS, 10);
  assert.equal(proof.MIN_PORTRAITS, 10);
  assert.equal(proof.MIN_REVIEWS, 3);
});

test('customers appear from 10, not before', () => {
  assert.equal(proof.resolve({}, real(9, 50, 5)).customers, null);
  assert.deepEqual(proof.resolve({}, real(10, 50, 5)).customers, { text: '10+', source: 'counted', n: 10 });
  assert.equal(proof.resolve({}, real(462, 50, 5)).customers.text, '462+');
});

test('the rating appears from 3 reviews, not before', () => {
  assert.equal(proof.resolve({}, real(0, 50, 2)).rating, null);
  assert.deepEqual(proof.resolve({}, real(0, 50, 3)).rating, { text: '5.0', source: 'counted', count: 3 });
  assert.equal(proof.resolve({}, real(0, 48, 12)).rating.text, '4.8');
  assert.equal(proof.resolve({}, real(0, 38, 12)).rating.text, '3.8');
  assert.equal(proof.resolve({}, real(0, 10, 4)).rating.text, '1.0');
});

test('customers from before this website are added to the counted ones, and can reach the minimum together', () => {
  assert.equal(proof.resolve({ stat_customers_before: '450' }, real(5, null)).customers.text, '455+');
  assert.equal(proof.resolve({ stat_customers_before: '450' }, undefined).customers.text, '450+');
  assert.equal(proof.resolve({ stat_customers_before: '1,200' }, real(3, null)).customers.text, '1203+');
  assert.equal(proof.resolve({ stat_customers_before: '1 200' }, undefined).customers.text, '1200+');
  assert.equal(proof.resolve({ stat_customers_before: '5' }, real(4, null)).customers, null, '9 in all is still too few');
  assert.equal(proof.resolve({ stat_customers_before: '5' }, real(5, null)).customers.text, '10+');
});

test('a "before" number that is not a whole number counts as 0', () => {
  for (const bad of ['abc', '-5', '4.5', '', '  ', '1e3', '12345678901', '١٢٣', 'NaN', '0x10', '+50', null, undefined]) {
    assert.equal(proof.beforeCount({ stat_customers_before: bad }), 0, String(bad));
  }
  assert.equal(proof.beforeCount({}), 0);
  assert.equal(proof.beforeCount(undefined), 0);
  assert.equal(proof.beforeCount({ stat_customers_before: '999999999' }), 999999999);
});

test('a customers number you type always wins, and digits alone get a +', () => {
  assert.deepEqual(proof.resolve({ stat_customers: '500' }, real(900, 50, 9)).customers, { text: '500+', source: 'typed' });
  assert.equal(proof.resolve({ stat_customers: '500+' }, undefined).customers.text, '500+', 'no "500++"');
  assert.equal(proof.resolve({ stat_customers: ' 1,200+ ' }, undefined).customers.text, '1,200+');
  assert.equal(proof.resolve({ stat_customers: 'Over 300' }, undefined).customers.text, 'Over 300');
  assert.equal(proof.resolve({ stat_customers: '7' }, undefined).customers.text, '7+', 'a typed number shows even below the minimum: it is your word');
  assert.equal(proof.resolve({ stat_customers: '500', stat_customers_before: '450' }, real(30, null)).customers.text, '500+', 'typed wins over before + counted');
});

test('a rating you type always wins, exactly as typed', () => {
  assert.deepEqual(proof.resolve({ stat_rating: '4.9' }, real(0, 40, 20)).rating, { text: '4.9', source: 'typed' });
  assert.equal(proof.resolve({ stat_rating: ' 5.0★ ' }, undefined).rating.text, '5.0★');
  assert.equal(proof.resolve({ stat_rating: '4.5' }, real(0, 50, 1)).rating.text, '4.5');
});

test('typed text is cleaned and kept short', () => {
  assert.equal(proof.resolve({ stat_customers: 'Over\u0007 300' }, undefined).customers.text, 'Over 300');
  assert.equal(proof.resolve({ stat_customers: 'x'.repeat(40) }, undefined).customers.text.length, 20);
  assert.equal(proof.resolve({ stat_rating: '4'.repeat(30) }, undefined).rating.text.length, 10);
});

test('describe: plain sentences say what is shown and why', () => {
  const d = proof.describe({}, real(12, 48, 7));
  assert.equal(d.customers, 'Showing 12+: 12 customers whose orders were delivered here.');
  assert.equal(d.rating, 'Showing 4.8, the average of 7 approved reviews.');
  assert.deepEqual([d.showingCustomers, d.showingRating, d.counted, d.before, d.total, d.reviews, d.average, d.minCustomers, d.minReviews], ['12+', '4.8', 12, 0, 12, 7, '4.8', 10, 3]);
  assert.equal(proof.describe({ stat_customers_before: '450' }, real(12, 48, 7)).customers, 'Showing 462+: 12 customers whose orders were delivered here + 450 from before this website.');
  assert.equal(proof.describe({}, real(1, 50, 1)).customers, 'Not shown yet: so far 1 customer whose order was delivered here. It appears at 10 or more.');
  assert.equal(proof.describe({}, real(1, 50, 1)).rating, 'Not shown yet: 1 approved review so far (average 5.0). It appears at 3 or more.');
  assert.equal(proof.describe({}, real(0, null)).rating, 'Not shown yet: 0 approved reviews so far. It appears at 3 or more.');
  assert.equal(proof.describe({}, undefined).customers, 'Not shown yet: so far 0 customers whose orders were delivered here. It appears at 10 or more.');
  assert.equal(proof.describe({ stat_customers_before: '4' }, real(2, null)).customers, 'Not shown yet: so far 2 customers whose orders were delivered here + 4 from before this website. It appears at 10 or more.');
  assert.equal(proof.describe({ stat_customers: '500', stat_rating: '4.9' }, real(12, 48, 7)).customers, 'Showing the number you typed (500+). Empty the box and the website will count for you.');
  assert.equal(proof.describe({ stat_customers: '500', stat_rating: '4.9' }, real(12, 48, 7)).rating, 'Showing the number you typed (4.9). Empty the box and the website will work it out from your reviews.');
});

test('describe tells when the Numbers Bar shows something different from what is counted', () => {
  const r = real(12, 48, 7);
  assert.deepEqual([proof.describe({}, r, { customers: '12+', rating: '4.8' }).barCustomers, proof.describe({}, r, { customers: '12+', rating: '4.8' }).barRating], ['', ''], 'the same: nothing to warn about');
  const d = proof.describe({}, r, { customers: '500+', rating: '4.9' });
  assert.deepEqual([d.barCustomers, d.barRating], ['500+', '4.9']);
  assert.deepEqual([proof.describe({}, r, { customers: '', rating: '' }).barCustomers, proof.describe({}, r, { customers: '', rating: '' }).barRating], ['', '']);
  assert.deepEqual([proof.describe({}, r).barCustomers, proof.describe({}, r).barRating], ['', ''], 'not told what visitors see: nothing to compare');
  assert.equal(proof.describe({}, real(3, null), { customers: '800+' }).barCustomers, '800+', 'a typed bar box over a number that is not ready yet');
});

// ------------------------------------------------------------------ the Numbers Bar
test('the original Numbers Bar has three counted boxes and no sample number: Orders Received first, and Worldwide Shipping', () => {
  const d = siteLayout.getStats({});
  assert.deepEqual(d.map((x) => [x.auto || '', x.label]), [['orders', 'Orders Received'], ['customers', 'Happy Customers'], ['rating', 'Average Rating'], ['', 'Hand-drawn'], ['', 'Shipping']]);
  assert.deepEqual(d.filter((x) => !x.auto).map((x) => x.value), ['100%', 'Worldwide']);
  d.filter((x) => x.auto).forEach((x) => assert.equal(x.value, '', 'a counted box carries no number of its own'));
  assert.ok(!/500|4\.9/.test(JSON.stringify(d)), 'no sample numbers');
  assert.deepEqual(siteLayout.defaultStats(), d);
});

test('sanitizeStats keeps "auto" only for orders, customers, portraits and rating, and ignores a typed value on a counted box', () => {
  const out = siteLayout.sanitizeStats([
    { icon: 'users', auto: 'customers', value: '99999+', label: 'Happy Customers' },
    { icon: 'palette', auto: 'portraits', value: '88888+', label: '' },
    { icon: 'star', auto: 'rating', value: '5.0', label: '' },
    { icon: 'star', auto: 'sales', value: '1+', label: 'Sales' },
    { icon: 'star', auto: '__proto__', value: '2', label: 'X' },
    { icon: 'star', auto: 'constructor', value: '3', label: 'Y' }
  ]);
  assert.deepEqual(out, [
    { icon: 'users', auto: 'customers', value: '', label: 'Happy Customers' },
    { icon: 'palette', auto: 'portraits', value: '', label: 'Portraits Completed' },
    { icon: 'star', auto: 'rating', value: '', label: 'Average Rating' },
    { icon: 'star', value: '1+', label: 'Sales' },
    { icon: 'star', value: '2', label: 'X' },
    { icon: 'star', value: '3', label: 'Y' }
  ]);
});

test('sanitizeStats keeps an orders box as a counted box too, with no number of its own', () => {
  assert.deepEqual(siteLayout.sanitizeStats([{ icon: 'package', auto: 'orders', value: '77777+', label: '' }]), [{ icon: 'package', auto: 'orders', value: '', label: 'Orders Received' }]);
  assert.deepEqual(siteLayout.sanitizeStats([{ icon: 'package', auto: 'orders', value: '1+', label: 'Orders done' }]), [{ icon: 'package', auto: 'orders', value: '', label: 'Orders done' }]);
});

test('sanitizeStats: a counted box keeps its own wording; an empty typed box is dropped; at most 6 boxes', () => {
  assert.deepEqual(siteLayout.sanitizeStats([{ icon: 'users', auto: 'customers', label: 'Our clients' }]), [{ icon: 'users', auto: 'customers', value: '', label: 'Our clients' }]);
  assert.deepEqual(siteLayout.sanitizeStats([{ icon: 'star', value: '', label: '' }, { icon: 'star', value: ' ', label: ' ' }, null, 'x', 5]), []);
  assert.equal(siteLayout.sanitizeStats(Array.from({ length: 9 }, (_, i) => ({ icon: 'star', value: String(i + 1), label: 'L' + i }))).length, 6);
  assert.equal(siteLayout.sanitizeStats('nope').length, 0);
});

test('the bar shows a counted box only when it has a true number, and keeps the typed boxes', () => {
  assert.deepEqual(siteLayout.getStatsView({}, undefined).map((x) => x.label), ['Orders Received', 'Hand-drawn', 'Shipping'], 'the 10,000 orders from before show at once; the others wait');
  assert.deepEqual(siteLayout.getStatsView({}, real(9, 50, 2)).map((x) => x.label), ['Orders Received', 'Hand-drawn', 'Shipping'], 'not enough customers or reviews yet');
  assert.deepEqual(siteLayout.getStatsView(NO_OLD_ORDERS, undefined).map((x) => x.label), ['Hand-drawn', 'Shipping'], 'with no orders from before, nothing is counted yet');
  const v = siteLayout.getStatsView({}, real(462, 48, 12));
  assert.deepEqual(v.map((x) => [x.label, x.value]), [['Orders Received', '10,000+'], ['Happy Customers', '462+'], ['Average Rating', '4.8'], ['Hand-drawn', '100%'], ['Shipping', 'Worldwide']]);
  assert.deepEqual(v.map((x) => x.icon), ['package', 'users', 'star', 'palette', 'truck']);
  v.forEach((x) => assert.ok(!('auto' in x), 'the page gets numbers, not markers'));
  assert.deepEqual(siteLayout.getStatsView({}, real(462, null)).map((x) => x.label), ['Orders Received', 'Happy Customers', 'Hand-drawn', 'Shipping'], 'one counted box can show while the other waits');
});

test('numbers typed in Trust Numbers still win in the bar, and digits get one +', () => {
  const v = siteLayout.getStatsView({ stat_customers: '500', stat_rating: '4.9' }, real(0, null));
  assert.deepEqual(v.slice(1, 3).map((x) => [x.label, x.value]), [['Happy Customers', '500+'], ['Average Rating', '4.9']]);
  assert.equal(siteLayout.getStatsView({ stat_customers: '500+' }, undefined)[1].value, '500+');
});

test('a bar saved before this change keeps the numbers that were typed into it', () => {
  const saved = JSON.stringify([{ icon: 'users', value: '500+', label: 'Happy Customers' }, { icon: 'star', value: '4.9', label: 'Average Rating' }]);
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: saved, stats_orders_decided: '1' }, real(462, 48, 12)).map((x) => x.value), ['500+', '4.9'], 'saved in Site Layout since: exactly as saved');
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: saved }, real(462, 48, 12)).map((x) => x.value), ['10,000+', '500+', '4.9'], 'not saved since: the Orders Received box is put in front, the typed numbers stay');
});

test('the editor gets the raw boxes (with their counted markers), the page gets the numbers', () => {
  const saved = JSON.stringify([{ icon: 'star', auto: 'rating', value: '', label: 'Average Rating' }, { icon: 'palette', value: '100%', label: 'Hand-drawn' }]);
  const decided = { trust_stats_json: saved, stats_orders_decided: '1' };
  assert.deepEqual(siteLayout.getStats(decided), [{ icon: 'star', auto: 'rating', value: '', label: 'Average Rating' }, { icon: 'palette', value: '100%', label: 'Hand-drawn' }]);
  assert.deepEqual(siteLayout.getStatsView(decided, real(0, 47, 9)).map((x) => x.value), ['4.7', '100%']);
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: saved }, real(0, 47, 9)).map((x) => x.value), ['10,000+', '4.7', '100%'], 'a bar nobody has saved since has the Orders Received box put in front');
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: '[]' }, real(500, 50, 9)), [], 'a bar emptied on purpose stays empty');
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: '[]', stats_orders_decided: '1' }, real(500, 50, 9)), [], 'also after saving');
});

// ------------------------------------------------------------------ the sentences on the pages
test('home proof numbers: no sample fallback', () => {
  assert.deepEqual(shown(NO_OLD_ORDERS, undefined), { orders: '', rating: '', customers: '', portraits: '' });
  assert.deepEqual(homeConfig.getProofNumbers({ stat_orders_before: '0' }, undefined), { orders: '', rating: '', customers: '', portraits: '' });
  assert.deepEqual(shown(NO_OLD_ORDERS, real(9, 50, 2)), { orders: '', rating: '', customers: '', portraits: '' });
  assert.deepEqual(shown({}, undefined), { orders: '10,000+', rating: '', customers: '', portraits: '' }, 'only the 10,000 from before this website');
  assert.deepEqual(homeConfig.getProofNumbers(undefined, undefined), { orders: '10,000+', rating: '', customers: '', portraits: '' });
});

test('home proof numbers: the counted numbers, the same ones the bar shows', () => {
  assert.deepEqual(shown({}, real(462, 48, 12)), { orders: '10,000+', rating: '4.8', customers: '462+', portraits: '' });
  assert.deepEqual(shown({}, real(462, null)), { orders: '10,000+', rating: '', customers: '462+', portraits: '' });
  assert.deepEqual(shown({ stat_customers_before: '450' }, real(12, 48, 12)), { orders: '10,000+', rating: '4.8', customers: '462+', portraits: '' });
  assert.deepEqual(shown({ stat_customers: '500', stat_rating: '4.9' }, real(0, null)), { orders: '10,000+', rating: '4.9', customers: '500+', portraits: '' });
});

test('home proof numbers: numbers typed into a Numbers Bar box come first, as before', () => {
  const typed = JSON.stringify([{ icon: 'users', value: '30000+', label: 'Portraits Created' }, { icon: 'users', value: '800+', label: 'Happy Customers' }, { icon: 'star', value: '5.0★', label: 'Customer Rating' }]);
  assert.deepEqual(shown({ trust_stats_json: typed }, real(462, 48, 12)), { orders: '10,000+', rating: '5.0', customers: '800+', portraits: '30000+' });
  const ratingFirst = JSON.stringify([{ icon: 'star', value: '5.0★', label: 'Customer Rating' }, { icon: 'users', value: '800+', label: 'Happy Customers' }]);
  assert.deepEqual(shown({ trust_stats_json: ratingFirst }, undefined), { orders: '10,000+', rating: '5.0', customers: '800+', portraits: '' }, '"Customer Rating" is the rating, not the customers');
});

test('home proof numbers: a bar without those boxes still lets the pages use the counted numbers', () => {
  const only = JSON.stringify([{ icon: 'palette', value: '100%', label: 'Hand-drawn' }]);
  assert.deepEqual(shown({ trust_stats_json: only }, real(462, 48, 12)), { orders: '10,000+', rating: '4.8', customers: '462+', portraits: '' });
  assert.deepEqual(shown({ trust_stats_json: only }, undefined), { orders: '10,000+', rating: '', customers: '', portraits: '' });
});

// ------------------------------------------------------------------ counting from the database (and keeping the answer)
function seedShop() {
  mongo.reset();
  mongo.seed('orders', [person(1), person(2), person(3, { status: 'Cancelled' }), person(4, { status: 'Received', flow_status: 'Order Received' }),
    person(5, { phone: '+91 98765 10001', email: '' }),                      // the same person as customer 1 (same phone, other way of writing it)
    person(6, { status: 'In Progress', flow_status: 'Delivered' }),          // delivered according to the new order flow
    person(7, { flow_status: undefined })]);                                 // an old order: only the old status says Delivered
  mongo.seed('testimonials', [review(1, 5), review(2, 4), review(3, 5), review(4, 1, { approved: false }), review(5, 'x'), review(6, 3, { approved: true })]);
}

test('compute: counts different delivered customers and the stars of the approved reviews', async () => {
  seedShop();
  const got = await realNumbers.compute(db);
  assert.equal(got.customers, 4, 'customers 1 (twice), 2, 6 and 7; the cancelled and the waiting orders are not counted');
  assert.equal(got.portraits, 5, 'orders 1, 2, 5, 6 and 7 are delivered: five portraits, even though orders 1 and 5 are one customer');
  assert.deepEqual(got.rating, { count: 4, tenths: 42 }, '5+4+5+3 = 17 / 4 = 4.25 -> 4.2; the hidden review and the broken one are left out');
  assert.equal(got.orders, 6, 'seven orders came in; the cancelled one is not an order received');
});

test('compute: an empty shop counts nothing', async () => {
  mongo.reset();
  assert.deepEqual(await realNumbers.compute(db), { orders: 0, customers: 0, portraits: 0, rating: null });
});

function watchDb() {
  const original = db.find;
  const seen = [];
  db.find = async function (name, ...rest) { seen.push(name); return original.call(this, name, ...rest); };
  return { seen, restore() { db.find = original; } };
}
function fakeClock(start) {
  const real = Date.now; let t = start || 1_800_000_000_000;
  Date.now = () => t;
  return { advance(ms) { t += ms; }, restore() { Date.now = real; } };
}

test('the answer is kept for a minute: pages do not ask the database again', async () => {
  seedShop(); realNumbers.reset();
  const clock = fakeClock(), watch = watchDb();
  try {
    const first = await realNumbers.get();
    assert.equal(first.customers, 4);
    assert.deepEqual(watch.seen.sort(), ['orders', 'testimonials']);
    clock.advance(realNumbers.TTL_MS - 1);
    assert.equal(await realNumbers.get(), first, 'the same answer');
    assert.equal(watch.seen.length, 2, 'the database was not asked again');
    clock.advance(1);
    await realNumbers.get();
    assert.equal(watch.seen.length, 4, 'after a minute it counts again');
  } finally { watch.restore(); clock.restore(); realNumbers.reset(); }
});

test('invalidate: the next page counts again at once', async () => {
  seedShop(); realNumbers.reset();
  const watch = watchDb();
  try {
    await realNumbers.get();
    mongo.seed('testimonials', mongo.all('testimonials').concat([review(9, 5)]));
    assert.equal((await realNumbers.get()).rating.count, 4, 'still the kept answer');
    realNumbers.invalidate();
    assert.equal((await realNumbers.get()).rating.count, 5, 'counted again');
    assert.equal(watch.seen.length, 4);
  } finally { watch.restore(); realNumbers.reset(); }
});

test('many pages asking at the same moment share ONE count', async () => {
  seedShop(); realNumbers.reset();
  const watch = watchDb();
  try {
    const answers = await Promise.all(Array.from({ length: 12 }, () => realNumbers.get()));
    assert.equal(watch.seen.length, 2, 'one look at orders and one at reviews, not 24');
    answers.forEach((a) => assert.equal(a, answers[0]));
  } finally { watch.restore(); realNumbers.reset(); }
});

test('a database problem never breaks a page: the last good answer is used, and it tries again after a short wait', async () => {
  seedShop(); realNumbers.reset();
  const clock = fakeClock(), original = db.find, errors = [], logged = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  let asked = 0, broken = false;
  db.find = async function (...a) { asked += 1; if (broken) throw new Error('database is busy'); return original.apply(this, a); };
  try {
    const good = await realNumbers.get();
    assert.equal(good.customers, 4);
    broken = true;
    clock.advance(realNumbers.TTL_MS);
    const during = await realNumbers.get();
    assert.equal(during, good, 'the last good answer');
    assert.equal(errors.length, 1);
    assert.match(errors[0], /database is busy/);
    const askedBefore = asked;
    clock.advance(realNumbers.RETRY_MS - 1);
    assert.equal(await realNumbers.get(), good);
    assert.equal(asked, askedBefore, 'no new try during the short wait: a broken database is not hammered');
    assert.equal(errors.length, 1, 'and the log is not flooded');
    broken = false;
    clock.advance(1);
    const again = await realNumbers.get();
    assert.equal(again.customers, 4, 'after the wait it counts again');
    assert.ok(asked > askedBefore);
  } finally { db.find = original; console.error = logged; clock.restore(); realNumbers.reset(); }
});

test('after a database problem, a change made by the artist is counted at once (no waiting for the retry pause)', async () => {
  seedShop(); realNumbers.reset();
  const clock = fakeClock(), original = db.find, logged = console.error;
  console.error = () => {};
  let broken = true, asked = 0;
  db.find = async function (...a) { asked += 1; if (broken) throw new Error('database is busy'); return original.apply(this, a); };
  try {
    assert.deepEqual(await realNumbers.get(), { orders: 0, customers: 0, portraits: 0, rating: null });
    const askedBefore = asked;
    await realNumbers.get();
    assert.equal(asked, askedBefore, 'paused after the problem');
    broken = false;
    realNumbers.invalidate();
    assert.equal((await realNumbers.get()).customers, 4, 'a review was approved: count now');
  } finally { db.find = original; console.error = logged; clock.restore(); realNumbers.reset(); }
});

test('a database problem on the very first look shows no number, instead of an error page', async () => {
  seedShop(); realNumbers.reset();
  const original = db.find, logged = console.error;
  console.error = () => {};
  db.find = async () => { throw new Error('no connection'); };
  try {
    const got = await realNumbers.get();
    assert.deepEqual(got, { orders: 0, customers: 0, portraits: 0, rating: null });
    assert.deepEqual(proof.resolve(NO_OLD_ORDERS, got), { orders: null, customers: null, portraits: null, rating: null });
  } finally { db.find = original; console.error = logged; realNumbers.reset(); }
});

test('a change made while the count is running is not lost: the next page counts again', async () => {
  seedShop(); realNumbers.reset();
  const original = db.find; let release; const gate = new Promise((r) => { release = r; });
  let asked = 0;
  db.find = async function (...a) { asked += 1; if (asked === 1) await gate; return original.apply(this, a); };
  try {
    const slow = realNumbers.get();
    realNumbers.invalidate();            // the artist approves a review while the count is still running
    release();
    await slow;
    const before = asked;
    await realNumbers.get();
    assert.ok(asked > before, 'the answer that was being counted when the change happened is not trusted for a minute');
  } finally { db.find = original; realNumbers.reset(); }
});

// ------------------------------------------------------------------ the admin pages
const settingsOf = (over) => Object.assign({ site_name: 'KKA' }, over || {});
function seedForAdmin(customers, ratings) {
  mongo.reset();
  mongo.seed('orders', Array.from({ length: customers }, (_, i) => person(i + 1)));
  mongo.seed('testimonials', ratings.map((r, i) => review(i + 1, r)));
  realNumbers.reset();
}

test('Homepage Content gets the status: what is counted and what is shown', async () => {
  seedForAdmin(12, [5, 5, 4, 5]);
  const r = await call('GET /admin/homepage-content', { session: ADMIN, locals: { settings: settingsOf() } });
  assert.equal(r.rendered.view, 'admin/homepage-content');
  const n = r.rendered.data.numbers;
  assert.equal(n.showingCustomers, '12+');
  assert.equal(n.showingRating, '4.7');
  assert.equal(n.customers, 'Showing 12+: 12 customers whose orders were delivered here.');
  assert.equal(n.rating, 'Showing 4.7, the average of 4 approved reviews.');
  assert.equal(n.barCustomers, '');
  assert.equal(n.barRating, '');
});

test('Homepage Content counts again on every visit, so the artist never sees an old number', async () => {
  seedForAdmin(12, [5, 5, 4, 5]);
  await realNumbers.get();                                                       // a page was shown a moment ago
  mongo.seed('testimonials', mongo.all('testimonials').concat([review(9, 1)]));  // then a review changed (anywhere)
  const r = await call('GET /admin/homepage-content', { session: ADMIN, locals: { settings: settingsOf() } });
  assert.equal(r.rendered.data.numbers.reviews, 5);
});

test('Homepage Content says so when the Numbers Bar has a number typed by hand', async () => {
  seedForAdmin(12, [5, 5, 4, 5]);
  const bar = JSON.stringify([{ icon: 'users', value: '500+', label: 'Happy Customers' }, { icon: 'star', value: '4.9', label: 'Average Rating' }]);
  const r = await call('GET /admin/homepage-content', { session: ADMIN, locals: { settings: settingsOf({ trust_stats_json: bar }) } });
  assert.equal(r.rendered.data.numbers.barCustomers, '500+');
  assert.equal(r.rendered.data.numbers.barRating, '4.9');
});

test('Homepage Content with not enough yet explains how far it is', async () => {
  seedForAdmin(4, [5, 5]);
  const r = await call('GET /admin/homepage-content', { session: ADMIN, locals: { settings: settingsOf({ stat_customers_before: '3' }) } });
  assert.equal(r.rendered.data.numbers.showingCustomers, '');
  assert.equal(r.rendered.data.numbers.customers, 'Not shown yet: so far 4 customers whose orders were delivered here + 3 from before this website. It appears at 10 or more.');
  assert.equal(r.rendered.data.numbers.rating, 'Not shown yet: 2 approved reviews so far (average 5.0). It appears at 3 or more.');
});

test('the Numbers Bar editor gets the raw boxes and the counted status', async () => {
  seedForAdmin(12, [5, 5, 4, 5]);
  const r = await call('GET /admin/site-layout', { session: ADMIN, locals: { settings: settingsOf(), navItems: [] } });
  assert.equal(r.rendered.view, 'admin/site-layout');
  const cfg = r.rendered.data.cfg;
  assert.deepEqual(cfg.stats.map((x) => x.auto || ''), ['orders', 'customers', 'rating', '', '']);
  assert.equal(cfg.numbers.showingOrders, '10,000+');
  assert.deepEqual([cfg.numbers.ordersCounted, cfg.numbers.ordersBefore, cfg.numbers.ordersTotal], [12, 10000, 10012], '12 orders here on top of the 10,000 from before');
  assert.equal(cfg.numbers.showingCustomers, '12+');
  assert.equal(cfg.numbers.showingRating, '4.7');
  assert.equal(cfg.numbers.total, 12);
  assert.equal(cfg.numbers.reviews, 4);
});

test('saving the Numbers Bar keeps the counted boxes as counted boxes', async () => {
  mongo.reset();
  const stats = [{ icon: 'users', auto: 'customers', value: '9999+', label: 'Happy Customers' }, { icon: 'star', auto: 'rating', value: '', label: '' }, { icon: 'palette', value: '100%', label: 'Hand-drawn' }, { icon: 'star', auto: 'bogus', value: '7', label: 'Seven' }];
  const r = await call('POST /admin/site-layout/save', { session: ADMIN, body: { nav_json: '[]', stats_json: JSON.stringify(stats), promises_json: '[]', footer_json: '{}' }, locals: { settings: settingsOf() } });
  assert.match(r.redirected, /^\/admin\/site-layout\?saved=1/);
  const saved = JSON.parse((await db.getAllSettings()).trust_stats_json);
  assert.deepEqual(saved, [
    { icon: 'users', auto: 'customers', value: '', label: 'Happy Customers' },
    { icon: 'star', auto: 'rating', value: '', label: 'Average Rating' },
    { icon: 'palette', value: '100%', label: 'Hand-drawn' },
    { icon: 'star', value: '7', label: 'Seven' }
  ]);
});

test('Trust Numbers: the typed numbers and the "customers from before" box are saved by the normal settings save, and change what is shown at once', async () => {
  seedForAdmin(5, [5, 5, 4]);
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_customers_before: '450', stat_customers: '', stat_rating: '' } });
  const saved = await db.getAllSettings();
  assert.equal(saved.stat_customers_before, '450');
  assert.deepEqual(shown(saved, await realNumbers.get()), { orders: '10,000+', rating: '4.6', customers: '455+', portraits: '' }, '5 delivered customers + 450 from before; (5+5+4)/3 = 4.66 shows as 4.6');
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_customers: '500', stat_rating: '4.9' } });
  assert.deepEqual(shown(await db.getAllSettings(), await realNumbers.get()), { orders: '10,000+', rating: '4.9', customers: '500+', portraits: '' }, 'typed numbers win');
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_customers: '', stat_rating: '' } });
  assert.deepEqual(shown(await db.getAllSettings(), await realNumbers.get()), { orders: '10,000+', rating: '4.6', customers: '455+', portraits: '' }, 'emptied again: counted again');
});

// ------------------------------------------------------------------ Portraits Completed
const orderMix = () => [person(1), person(1, { _id: 'again' }), person(2), person(3, { status: 'Cancelled' }), person(4, { status: 'Received', flow_status: 'Order Received' }),
  person(5, { status: 'In Progress', flow_status: 'Delivered' }), person(6, { flow_status: undefined }), person(7, { flow_status: 'Order Cancelled' })];

test('countPortraits: every delivered order is one portrait, even when one customer ordered twice', () => {
  assert.equal(realNumbers.countPortraits(orderMix()), 5, 'order 1 twice, 2, 5 (new flow) and 6 (old status); not the cancelled, the waiting or the cancelled-in-the-flow one');
  assert.equal(realNumbers.countCustomers(orderMix()), 4, 'while those are four different customers');
  assert.equal(realNumbers.countPortraits([person(1), person(1, { _id: 'again' })]), 2, 'one customer, two portraits');
});

test('countPortraits: not a list, or a list of nonsense, is 0', () => {
  [undefined, null, 'orders', 5, {}, []].forEach((x) => assert.equal(realNumbers.countPortraits(x), 0));
  assert.equal(realNumbers.countPortraits([null, undefined, 5, 'x', {}]), 0);
});

test('portraits appear from 10, not before', () => {
  assert.equal(proof.resolve({}, real(0, null, 0, 9)).portraits, null);
  assert.deepEqual(proof.resolve({}, real(0, null, 0, 10)).portraits, { text: '10+', source: 'counted', n: 10 });
  assert.equal(proof.resolve({}, real(0, null, 0, 1043)).portraits.text, '1043+');
  assert.equal(proof.resolve({}, { customers: 0, portraits: 12.9, rating: null }).portraits.text, '12+', 'a whole number: cut down, never rounded up');
});

test('portraits from before this website are added to the delivered ones ("1,200" and "1 200" are 1200)', () => {
  assert.equal(proof.resolve({ stat_portraits_before: '1200' }, real(0, null, 0, 35)).portraits.text, '1235+');
  assert.equal(proof.resolve({ stat_portraits_before: '1200' }, undefined).portraits.text, '1200+');
  assert.equal(proof.resolve({ stat_portraits_before: '1,200' }, undefined).portraits.text, '1200+');
  assert.equal(proof.resolve({ stat_portraits_before: '1 200' }, undefined).portraits.text, '1200+');
  assert.equal(proof.resolve({ stat_portraits_before: '5' }, real(0, null, 0, 4)).portraits, null, '9 in all is still too few');
  assert.equal(proof.resolve({ stat_portraits_before: '5' }, real(0, null, 0, 5)).portraits.text, '10+');
  assert.equal(proof.portraitsBefore({ stat_portraits_before: ' 7 ' }), 7);
});

test('a "before" box that is not a whole number counts as 0', () => {
  ['lots', '-5', '12.5', '', '   ', '1e3', '99999999999', null, undefined].forEach((v) => {
    assert.equal(proof.portraitsBefore({ stat_portraits_before: v }), 0, String(v));
    assert.equal(proof.beforeCount({ stat_customers_before: v }), 0, String(v));
  });
  assert.equal(proof.portraitsBefore(undefined), 0);
  assert.equal(proof.beforeCount(undefined), 0);
});

test('the customers and the portraits "before" boxes do not mix', () => {
  assert.equal(proof.resolve({ stat_customers_before: '450' }, real(0, null, 0, 3)).portraits, null);
  assert.equal(proof.resolve({ stat_portraits_before: '1200' }, real(3, null, 0)).customers, null);
  const both = proof.resolve({ stat_customers_before: '450', stat_portraits_before: '1200' }, real(5, null, 0, 35));
  assert.deepEqual([both.customers.text, both.portraits.text], ['455+', '1235+']);
});

test('broken counted portraits show nothing, and take nothing away from the portraits typed as "before"', () => {
  [-4, 'x', NaN, Infinity, null, undefined, 0].forEach((v) => assert.equal(proof.resolve({}, { customers: 0, portraits: v, rating: null }).portraits, null, String(v)));
  [-4, 'x', NaN, Infinity, null, undefined].forEach((v) => assert.equal(proof.resolve({ stat_portraits_before: '1000' }, { customers: 0, portraits: v, rating: null }).portraits.text, '1000+', String(v)));
});

test('a portraits number typed by hand wins, digits get one +', () => {
  assert.deepEqual(proof.resolve({ stat_portraits: '1500' }, real(0, null, 0, 900)).portraits, { text: '1500+', source: 'typed' });
  assert.equal(proof.resolve({ stat_portraits: '1500+' }, undefined).portraits.text, '1500+', 'no "1500++": the old About page added a second +');
  assert.equal(proof.resolve({ stat_portraits: ' 1,500+ ' }, undefined).portraits.text, '1,500+');
  assert.equal(proof.resolve({ stat_portraits: 'Over 1000' }, undefined).portraits.text, 'Over 1000');
  assert.equal(proof.resolve({ stat_portraits: '7' }, undefined).portraits.text, '7+', 'a typed number shows even below the minimum: it is your word');
  assert.equal(proof.resolve({ stat_portraits: '1500', stat_portraits_before: '1200' }, real(0, null, 0, 30)).portraits.text, '1500+', 'typed wins over before + counted');
  assert.equal(proof.resolve({ stat_portraits: 'Over\u0007 1000' }, undefined).portraits.text, 'Over 1000');
  assert.equal(proof.resolve({ stat_portraits: 'x'.repeat(40) }, undefined).portraits.text.length, 20);
  assert.equal(proof.typedPortraits({ stat_portraits: '250' }), '250+');
  assert.equal(proof.typedPortraits({}), '');
});

test('typing a portraits number does not change the customers number, and the other way round', () => {
  const r = real(12, null, 0, 40);
  assert.deepEqual([proof.resolve({ stat_portraits: '1500' }, r).customers.text, proof.resolve({ stat_portraits: '1500' }, r).customers.source], ['12+', 'counted']);
  assert.deepEqual([proof.resolve({ stat_customers: '800' }, r).portraits.text, proof.resolve({ stat_customers: '800' }, r).portraits.source], ['40+', 'counted']);
});

test('describe: the portraits sentence says what is shown and why', () => {
  const d = proof.describe({}, real(0, null, 0, 12));
  assert.equal(d.portraits, 'Showing 12+: 12 portraits delivered here.');
  assert.deepEqual([d.showingPortraits, d.portraitsCounted, d.portraitsBefore, d.portraitsTotal, d.minPortraits], ['12+', 12, 0, 12, 10]);
  assert.equal(proof.describe({ stat_portraits_before: '1200' }, real(0, null, 0, 35)).portraits, 'Showing 1235+: 35 portraits delivered here + 1200 from before this website.');
  assert.equal(proof.describe({}, real(0, null, 0, 1)).portraits, 'Not shown yet: so far 1 portrait delivered here. It appears at 10 or more.');
  assert.equal(proof.describe({}, undefined).portraits, 'Not shown yet: so far 0 portraits delivered here. It appears at 10 or more.');
  assert.equal(proof.describe({ stat_portraits_before: '4' }, real(0, null, 0, 2)).portraits, 'Not shown yet: so far 2 portraits delivered here + 4 from before this website. It appears at 10 or more.');
  assert.equal(proof.describe({ stat_portraits: '1500' }, real(0, null, 0, 12)).portraits, 'Showing the number you typed (1500+). Empty the box and the website will count for you.');
  const mixed = proof.describe({ stat_portraits_before: '1200', stat_customers_before: '450' }, real(5, null, 0, 35));
  assert.deepEqual([mixed.portraitsTotal, mixed.total, mixed.portraitsBefore, mixed.before], [1235, 455, 1200, 450], 'the two totals do not mix');
});

test('describe tells when the Numbers Bar shows another portraits number', () => {
  const r = real(0, null, 0, 12);
  assert.equal(proof.describe({}, r, { portraits: '12+' }).barPortraits, '', 'the same: nothing to warn about');
  assert.equal(proof.describe({}, r, { portraits: '30000+' }).barPortraits, '30000+');
  assert.equal(proof.describe({}, r, { portraits: '' }).barPortraits, '');
  assert.equal(proof.describe({}, r).barPortraits, '', 'not told what visitors see: nothing to compare');
  assert.equal(proof.describe({}, real(0, null, 0, 3), { portraits: '800+' }).barPortraits, '800+', 'a typed bar box over a number that is not ready yet');
  assert.equal(proof.describe({}, r, { portraits: '30000+' }).barCustomers, '', 'only the portraits differ');
});

test('a counted portraits box in the Numbers Bar shows the counted number and waits until it is worth showing', () => {
  const D = { stats_orders_decided: '1' };   // a bar that was saved in Site Layout: used exactly as saved
  const saved = JSON.stringify([{ icon: 'palette', auto: 'portraits', value: '', label: 'Portraits Completed' }, { icon: 'palette', value: '100%', label: 'Hand-drawn' }]);
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: saved, ...D }, real(0, null, 0, 9)).map((x) => x.label), ['Hand-drawn']);
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: saved, ...D }, real(0, null, 0, 1043)).map((x) => [x.label, x.value]), [['Portraits Completed', '1043+'], ['Hand-drawn', '100%']]);
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: saved, stat_portraits_before: '1200', ...D }, real(0, null, 0, 35)).map((x) => x.value), ['1235+', '100%']);
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: saved, stat_portraits: '1500', ...D }, real(0, null, 0, 35)).map((x) => x.value), ['1500+', '100%'], 'typed in Trust Numbers wins here too');
  const both = JSON.stringify([{ icon: 'users', auto: 'customers', value: '', label: 'Happy Customers' }, { icon: 'palette', auto: 'portraits', value: '', label: 'Portraits Completed' }]);
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: both, ...D }, real(462, null, 0, 3)).map((x) => x.label), ['Happy Customers'], 'one counted box can show while the other waits');
  assert.deepEqual(siteLayout.getStatsView({ trust_stats_json: both, ...D }, real(3, null, 0, 462)).map((x) => x.label), ['Portraits Completed']);
});

test('home proof numbers: the portraits number, from the bar or from the count', () => {
  assert.equal(shown({}, real(0, null, 0, 1043)).portraits, '1043+');
  assert.equal(shown({}, real(0, null, 0, 9)).portraits, '');
  assert.equal(shown({ stat_portraits_before: '1200' }, real(0, null, 0, 35)).portraits, '1235+');
  assert.equal(shown({ stat_portraits: '1500' }, undefined).portraits, '1500+');
  const bar = (label, value) => JSON.stringify([{ icon: 'palette', value, label }]);
  ['Portraits Created', 'Portraits Completed', 'portraits delivered', 'Portrait Drawn', 'Portraits', 'Portrait'].forEach((label) => {
    assert.equal(shown({ trust_stats_json: bar(label, '30000+') }, real(0, null, 0, 40)).portraits, '30000+', '"' + label + '" is the portraits box and was typed by hand');
  });
  ['Portrait Styles', 'Portrait Sizes', 'Art Styles', 'Years of portraits'].forEach((label) => {
    assert.equal(shown({ trust_stats_json: bar(label, '6') }, real(0, null, 0, 40)).portraits, '40+', '"' + label + '" is not a count of portraits, so the counted number is used');
  });
  const auto = JSON.stringify([{ icon: 'palette', auto: 'portraits', value: '', label: 'Our portraits' }]);
  assert.equal(shown({ trust_stats_json: auto }, real(0, null, 0, 40)).portraits, '40+', 'a renamed counted box gives the same number');
});

test('Homepage Content gets the portraits status too', async () => {
  seedForAdmin(12, [5, 5, 4, 5]);
  const r = await call('GET /admin/homepage-content', { session: ADMIN, locals: { settings: settingsOf() } });
  const n = r.rendered.data.numbers;
  assert.equal(n.showingPortraits, '12+');
  assert.equal(n.portraits, 'Showing 12+: 12 portraits delivered here.');
  assert.equal(n.barPortraits, '');
  const bar = JSON.stringify([{ icon: 'palette', value: '30000+', label: 'Portraits Created' }]);
  const typed = await call('GET /admin/homepage-content', { session: ADMIN, locals: { settings: settingsOf({ trust_stats_json: bar }) } });
  assert.equal(typed.rendered.data.numbers.barPortraits, '30000+');
  assert.equal(typed.rendered.data.numbers.barCustomers, '', 'only the portraits box was typed');
});

test('the Numbers Bar editor gets the portraits status', async () => {
  seedForAdmin(12, [5, 5, 4, 5]);
  mongo.seed('orders', mongo.all('orders').concat([person(40, { _id: 'again40', phone: person(1).phone, email: person(1).email })]));   // customer 1 ordered a second portrait
  realNumbers.reset();
  const r = await call('GET /admin/site-layout', { session: ADMIN, locals: { settings: settingsOf({ stat_portraits_before: '100' }), navItems: [] } });
  const n = r.rendered.data.cfg.numbers;
  assert.deepEqual([n.showingCustomers, n.showingPortraits, n.portraitsTotal, n.portraitsCounted, n.total], ['12+', '113+', 113, 13, 12], '13 portraits for 12 customers, plus 100 from before');
});

test('Trust Numbers: the portraits boxes are saved by the normal settings save, and change what is shown at once', async () => {
  seedForAdmin(12, [5, 5, 4]);
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_portraits_before: '1200', stat_portraits: '' } });
  const saved = await db.getAllSettings();
  assert.equal(saved.stat_portraits_before, '1200');
  assert.equal(shown(saved, await realNumbers.get()).portraits, '1212+', '12 delivered portraits + 1200 from before');
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_portraits: '2000' } });
  assert.equal(shown(await db.getAllSettings(), await realNumbers.get()).portraits, '2000+', 'typed wins');
  await call('POST /admin/settings/save', { session: ADMIN, body: { stat_portraits: '' } });
  assert.equal(shown(await db.getAllSettings(), await realNumbers.get()).portraits, '1212+', 'emptied again: counted again');
});

// every review change refreshes the numbers at once
async function changeThenCount(route, params, body) {
  mongo.reset();
  mongo.seed('testimonials', [review(1, 5), review(2, 5), review(3, 5), review(4, 1, { approved: false, _id: 'hidden' }), review(5, 5, { _id: 'other' })]);
  realNumbers.reset();
  const before = await realNumbers.get();
  assert.deepEqual(before.rating, { count: 4, tenths: 50 }, 'four approved 5-star reviews');
  const r = await call(route, { session: ADMIN, params, body: body || {}, locals: { settings: settingsOf() } });
  assert.match(r.redirected, /^\/admin\/testimonials/);
  return (await realNumbers.get()).rating;      // no waiting for the minute to pass
}

test('approving a review changes the average at once', async () => {
  assert.deepEqual(await changeThenCount('POST /admin/testimonials/:id/approve', { id: 'hidden' }), { count: 5, tenths: 42 }, '(5+5+5+5+1) / 5 = 4.2');
});
test('hiding a review changes the average at once', async () => {
  assert.deepEqual(await changeThenCount('POST /admin/testimonials/:id/unapprove', { id: 'other' }), { count: 3, tenths: 50 });
});
test('deleting a review changes the average at once', async () => {
  assert.deepEqual(await changeThenCount('POST /admin/testimonials/:id/delete', { id: 'r1' }), { count: 3, tenths: 50 });
});
test('changing the stars of a review changes the average at once', async () => {
  assert.deepEqual(await changeThenCount('POST /admin/testimonials/:id/update', { id: 'r1' }, { name: 'A', message: 'B', rating: '1' }), { count: 4, tenths: 40 });
});
test('adding a review yourself changes the average at once', async () => {
  assert.deepEqual(await changeThenCount('POST /admin/testimonials/add', {}, { name: 'Anita', message: 'Nice', rating: '2' }), { count: 5, tenths: 44 });
});

// ------------------------------------------------------------------ the templates and the server
const ejsProblems = (text) => {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => text.slice(0, i).split('\n').length;
  while ((m = re.exec(text))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
};
const FILES = ['views/partials/trust-bar.ejs', 'views/partials/home/reviews.ejs', 'views/about.ejs', 'views/artwork-detail.ejs', 'views/admin/site-layout.ejs', 'views/admin/homepage-content.ejs'];

test('the changed templates are well formed', () => {
  FILES.forEach((f) => assert.deepEqual(ejsProblems(read(f)), [], f));
});

test('the server hands every page the counted numbers, inside the protected part of the page setup', () => {
  const s = read('server.js');
  assert.match(s, /const realNumbers = require\('\.\/services\/real-numbers'\)/);
  const line = s.indexOf('res.locals.realNumbers = await realNumbers.get();');
  assert.ok(line > 0);
  assert.ok(line > s.indexOf('res.locals.settings = siteLayout.applyTheme'), 'after the settings');
  assert.ok(line < s.indexOf('} catch (err) { next(err); }', line), 'before the end of the try');
  assert.ok(s.lastIndexOf('app.use(async (req, res, next) => {', line) > 0 && s.lastIndexOf('try {', line) > s.lastIndexOf('app.use(async (req, res, next) => {', line));
});

test('the Numbers Bar page uses the numbers that are really there', () => {
  const t = read('views/partials/trust-bar.ejs');
  assert.match(t, /siteLayout\.getStatsView\(locals\.settings \|\| \{\}, locals\.realNumbers\)/);
  assert.ok(!/siteLayout\.getStats\(/.test(t), 'not the raw boxes');
});

test('the home reviews line leaves out what it cannot back up', () => {
  const t = read('views/partials/home/reviews.ejs');
  assert.match(t, /homeConfig\.getProofNumbers\(settings, locals\.realNumbers\)/);
  assert.match(t, /<% if \(_proofR\.rating\) \{ %>[\s\S]*<% \} else if \(_proofR\.customers\) \{ %>[\s\S]*<% \} %>/);
  assert.match(t, /<strong><%= _proofR\.rating %>\/5<\/strong> average rating<% if \(_proofR\.customers\) \{ %> from <strong><%= _proofR\.customers %><\/strong> customers<% \} %>/);
  assert.match(t, /<strong><%= _proofR\.customers %><\/strong> happy customers/);
  assert.ok(!/review-summary[^\n]*<strong><%= _proofR\.rating %>\/5<\/strong> average rating from <strong>/.test(t.replace(/<% if \(_proofR\.customers\)[\s\S]*?<% \} %>/, '')), 'the sentence is no longer built unconditionally');
});

test('the About page shows Happy Customers and Portraits Completed only when there is a true number', () => {
  const t = read('views/about.ejs');
  assert.match(t, /const _proofA = homeConfig\.getProofNumbers\(settings, locals\.realNumbers\);/);
  assert.match(t, /<% if \(_proofA\.customers\) \{ %><div class="about-stat"><strong><%= _proofA\.customers %><\/strong><span>Happy Customers<\/span><\/div><% \} %>/);
  assert.match(t, /<% if \(_proofA\.portraits\) \{ %><div class="about-stat"><strong><%= _proofA\.portraits %><\/strong><span>Portraits Completed<\/span><\/div><% \} %>/);
  assert.ok(!/stat_customers|stat_portraits|'1000'|_pick/.test(t), 'no typed-or-sample customers or portraits any more');
});

test('the artwork page shows the overall rating only when there is one, and always keeps the link to all reviews', () => {
  const t = read('views/artwork-detail.ejs');
  assert.match(t, /const _proofW = homeConfig\.getProofNumbers\(settings, locals\.realNumbers\);/);
  assert.match(t, /<% if \(_proofW\.rating\) \{ %><span>⭐ <%= _proofW\.rating %>\/5 overall rating from our customers<\/span><% \} %>\s*<a href="\/#reviewsTrack"[^>]*>Read all reviews<\/a>/);
  assert.ok(!/stat_rating/.test(t));
  assert.ok(!/"4\.9"/.test(t));
});

test('no public page holds a typed-or-sample customers, portraits or rating number any more', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const views = walk(path.join(__dirname, '..', 'views')).filter((f) => f.endsWith('.ejs') && !f.includes(path.sep + 'admin' + path.sep));
  assert.ok(views.length > 20);
  views.forEach((f) => assert.ok(!/stat_customers|stat_portraits|stat_rating/.test(fs.readFileSync(f, 'utf8')), path.relative(path.join(__dirname, '..'), f)));
  ['layout-config.js', 'home-config.js'].forEach((f) => assert.ok(!/stat_customers|stat_portraits|stat_rating|'500'|'4\.9'|'1000'/.test(read(f).replace(/\/\/.*$/gm, '')), f));
});

test('the Numbers Bar editor offers "I type the number / Count my orders / Count my customers / Count my portraits / Average of my reviews"', () => {
  const t = read('views/admin/site-layout.ejs');
  assert.match(t, /var SOURCES = \[\['', 'I type the number'\], \['orders', 'Count my orders'\], \['customers', 'Count my customers'\], \['portraits', 'Count my portraits'\], \['rating', 'Average of my reviews'\]\];/);
  assert.match(t, /var AUTO_LABEL = \{ orders: 'Orders Received', customers: 'Happy Customers', portraits: 'Portraits Completed', rating: 'Average Rating' \};/);
  assert.match(t, /s\.auto = sel\.value;/);
  assert.match(t, /s\.auto \? countedBox\(s\) : textInput\(s\.value, 'Value e\.g\. 30000\+'/);
  assert.match(t, /disabled: 'disabled'/, 'a counted box cannot be typed into');
  assert.match(t, /style: 'opacity:\.7;cursor:not-allowed'/, 'and it looks locked');
  assert.match(t, /JSON\.stringify\(stats\)/, 'the markers travel with the boxes when saved');
  assert.match(t, /<%= _num\.minOrders \|\| 10 %> orders, <%= _num\.minCustomers \|\| 10 %> customers, <%= _num\.minPortraits \|\| 10 %> portraits, <%= _num\.minReviews \|\| 3 %> reviews/);
  assert.match(t, /placeholder: 'Hidden: ' \+ have \+ ' of ' \+ need/, 'a hidden counted box says how far it is, in a few words that fit the box');
  assert.match(t, /var now = s\.auto === 'orders' \? NUM\.showingOrders : s\.auto === 'customers' \? NUM\.showingCustomers : s\.auto === 'portraits' \? NUM\.showingPortraits : NUM\.showingRating;/);
  assert.match(t, /var have = s\.auto === 'orders' \? \(NUM\.ordersTotal \|\| 0\) : s\.auto === 'customers' \? \(NUM\.total \|\| 0\) : s\.auto === 'portraits' \? \(NUM\.portraitsTotal \|\| 0\) : \(NUM\.reviews \|\| 0\);/);
  assert.match(t, /var need = s\.auto === 'orders' \? \(NUM\.minOrders \|\| 10\) : s\.auto === 'customers' \? \(NUM\.minCustomers \|\| 10\) : s\.auto === 'portraits' \? \(NUM\.minPortraits \|\| 10\) : \(NUM\.minReviews \|\| 3\);/);
});

test('Trust Numbers explains the empty boxes and has the "from before" boxes and the status', () => {
  const t = read('views/admin/homepage-content.ejs');
  assert.match(t, /name="stat_customers_before"/);
  assert.match(t, /name="stat_portraits_before" value="<%= settings\.stat_portraits_before %>" placeholder="0" inputmode="numeric"/);
  assert.match(t, /name="stat_customers" value="<%= settings\.stat_customers %>" placeholder="Empty = count for me"/);
  assert.match(t, /name="stat_portraits" value="<%= settings\.stat_portraits %>" placeholder="Empty = count for me"/);
  assert.match(t, /name="stat_rating" value="<%= settings\.stat_rating %>" placeholder="Empty = use my reviews"/);
  assert.match(t, /Leave Orders Received, Happy Customers, Portraits Completed and Average Rating empty/);
  assert.match(t, /name="stat_orders" value="<%= settings\.stat_orders %>" placeholder="Empty = count for me"/);
  assert.match(t, /name="stat_orders_before" value="<%= settings\.stat_orders_before === undefined \? '10000' : settings\.stat_orders_before %>"/, 'the box shows the 10,000 that the website really uses');
  assert.match(t, /<%= _n\.orders %>/);
  assert.match(t, /const _n = locals\.numbers \|\| null;/);
  assert.match(t, /id="numbersNow"/);
  assert.match(t, /<%= _n\.customers %>/);
  assert.match(t, /<%= _n\.portraits %>/);
  assert.match(t, /<%= _n\.rating %>/);
  assert.match(t, /_n\.barCustomers \|\| _n\.barPortraits \|\| _n\.barRating/);
  assert.match(t, /<strong>Count my portraits<\/strong>/);
  assert.match(t, /_n\.barPortraits \? 'portraits ' \+ _n\.barPortraits : ''/, 'the warning names the portraits number that was typed in the bar');
  assert.match(t, /href="\/admin\/site-layout"/);
  assert.ok(!/placeholder="500"|placeholder="4\.9"/.test(t), 'no sample numbers as hints');
  assert.ok(!/colou?r:\s*#/.test(t.slice(t.indexOf('numbersNow') - 200, t.indexOf('numbersNow') + 1500)), 'no hard-coded colours in the new panel');
});

test('the review pages of the admin refresh the counter (every route that changes a review)', () => {
  const s = read('routes/admin/content.js');
  ['add', ':id/approve', ':id/unapprove', ':id/update', ':id/delete'].forEach((r) => {
    const start = s.indexOf("'/admin/testimonials/" + r + "'");
    assert.ok(start > 0, r);
    const end = s.indexOf('}));', start);
    assert.match(s.slice(start, end), /realNumbers\.invalidate\(\);/, r);
  });
  const verify = s.indexOf("'/admin/testimonials/:id/verify'");
  assert.ok(!/realNumbers/.test(s.slice(verify, s.indexOf('}));', verify))), 'the Verified tag does not change any number');
});
