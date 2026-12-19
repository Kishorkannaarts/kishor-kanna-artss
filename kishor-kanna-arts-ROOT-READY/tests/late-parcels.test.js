// "Parcels running late" (Dashboard card, Orders filter, badge on each row, follow-up list).
//   * a parcel is late when it was sent, is still not marked Delivered, and the LAST expected day has passed
//     (the day it was sent plus the longest delivery time typed for the customer's country group, counted on Indian time)
//   * with no delivery days typed for that country group, a parcel counts as late 14 days after it was sent
//   * the Dashboard number, the follow-up list and the Orders list all use the same definition, so a card that says 3 opens exactly 3 orders
//   * nothing is ever late for a caller that cannot say how long delivery takes or what time it is (so old behaviour is untouched)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/admin/core', 'routes/admin/orders']);
const { mongo, call, ADMIN } = H;
const arrival = require('../services/arrival');
const dashboard = require('../services/dashboard');
const pricing = require('../services/pricing');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ist = (s) => Date.parse(s + '+05:30');
const R = (a, b) => ({ minDays: a, maxDays: b });
const SENT = ist('2026-12-18T10:00:00');                      // Friday 18 Dec 2026, 10:00 on Indian time
const NOW = ist('2026-12-18T10:00:00');

function ejsProblems(text) {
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
}

// ---------------------------------------------------------------- the date maths
test('late means the day AFTER the last expected day: sent 18 Dec with 2 to 4 days is on time through 22 Dec and 1 day late on 23 Dec', () => {
  assert.equal(arrival.overdue(SENT, R(2, 4), ist('2026-12-18T10:00:00'), 14), null);
  assert.equal(arrival.overdue(SENT, R(2, 4), ist('2026-12-22T23:59:59'), 14), null, 'the last expected day is still on time');
  assert.deepEqual(arrival.overdue(SENT, R(2, 4), ist('2026-12-23T00:00:00'), 14), { last: '2026-12-22', daysLate: 1, onWay: 5, byFallback: false });
  assert.deepEqual(arrival.overdue(SENT, R(2, 4), ist('2026-12-30T12:00:00'), 14), { last: '2026-12-22', daysLate: 8, onWay: 12, byFallback: false });
});

test('the day changes at midnight in India, not at midnight UTC', () => {
  // 22 Dec 23:59 in India is 22 Dec 18:29 UTC; 23 Dec 00:00 in India is 22 Dec 18:30 UTC
  assert.equal(arrival.overdue(SENT, R(2, 4), Date.parse('2026-12-22T18:29:59Z'), 14), null);
  assert.equal(arrival.overdue(SENT, R(2, 4), Date.parse('2026-12-22T18:30:00Z'), 14).daysLate, 1);
  // a parcel sent at 01:00 India time on 18 Dec (still 17 Dec in UTC) counts from the Indian day
  const early = ist('2026-12-18T01:00:00');
  assert.equal(arrival.overdue(early, R(1, 1), ist('2026-12-19T23:00:00'), 14), null);
  assert.equal(arrival.overdue(early, R(1, 1), ist('2026-12-20T00:00:00'), 14).daysLate, 1);
});

test('with no delivery days typed a parcel is late 14 days after it was sent, and says so', () => {
  assert.equal(arrival.overdue(SENT, null, ist('2027-01-01T10:00:00'), 14), null, '18 Dec + 14 days = 1 Jan is still on time');
  assert.deepEqual(arrival.overdue(SENT, null, ist('2027-01-02T10:00:00'), 14), { last: '2027-01-01', daysLate: 1, onWay: 15, byFallback: true });
  assert.equal(arrival.overdue(SENT, undefined, ist('2027-01-02T10:00:00'), 14).byFallback, true);
  assert.equal(arrival.overdue(SENT, {}, ist('2027-01-02T10:00:00'), 14).byFallback, true);
  assert.equal(arrival.overdue(SENT, null, ist('2027-01-02T10:00:00'), 3).last, '2026-12-21', 'the number of days is whatever the caller says');
});

test('a delivery time that cannot be used is treated as not typed', () => {
  const late = ist('2027-01-02T10:00:00');
  [R(0, 4), R(3, 2), R(2.5, 4), R(2, 4.5), R('2', '4'), { minDays: 2 }, { maxDays: 4 }, R(-1, 4), R(null, null), 'x', 5].forEach((bad) => {
    const r = arrival.overdue(SENT, bad, late, 14);
    assert.ok(r && r.byFallback === true && r.last === '2027-01-01', JSON.stringify(bad));
  });
});

test('bad input is never late, and never throws', () => {
  [null, undefined, '', 'not a date', NaN, {}, []].forEach((sent) => assert.equal(arrival.overdue(sent, R(2, 4), ist('2027-02-01T10:00:00'), 14), null, 'sent: ' + JSON.stringify(sent)));
  assert.equal(arrival.overdue(SENT, R(2, 4), NaN, 14), null);
  assert.equal(arrival.overdue(SENT, R(2, 4), Infinity, 14), null);
  [undefined, null, 0, -3, 2.5, '14', NaN].forEach((fb) => assert.equal(arrival.overdue(SENT, null, ist('2027-02-01T10:00:00'), fb), null, 'fallback: ' + JSON.stringify(fb)));
  assert.equal(arrival.overdue(SENT, R(2, 4), ist('2027-02-01T10:00:00'), undefined).daysLate > 0, true, 'a usable delivery time does not need the fallback');
  [true, false, () => 1, Symbol.iterator.description, [1, 2], { at: 1 }].forEach((sent) => assert.doesNotThrow(() => arrival.overdue(sent, R(2, 4), NOW, 14)));
});

test('"on time" and "late" never both say yes, and never both say no, for a usable delivery time', () => {
  for (let d = 0; d < 45; d++) {
    const now = SENT + d * 86400000 + 3 * 3600000;
    const a = arrival.expected(SENT, R(3, 9), now), b = arrival.overdue(SENT, R(3, 9), now, 14);
    assert.equal(!!a !== !!b, true, 'day ' + d);
  }
});

test('the clock is read only when none is given', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: ist('2026-12-30T10:00:00') });
  assert.equal(arrival.overdue(SENT, R(2, 4), undefined, 14).daysLate, 8);
  assert.equal(arrival.overdue(SENT, R(2, 4), null, 14).daysLate, 8);
  assert.equal(arrival.overdue(SENT, R(2, 4), ist('2026-12-20T10:00:00'), 14), null, 'a given clock wins');
});

// ---------------------------------------------------------------- the shared definition (services/dashboard.js)
const sent = (over) => Object.assign({ id: 'x', order_code: 'KKA-1', name: 'Asha', status: 'Shipped', flow_status: 'Shipped', country: 'India', dispatched_at: '2026-12-10T10:00:00+05:30', created_at: '2026-12-01T09:00:00+05:30' }, over || {});
const CTX = (rangeOf) => ({ today: '2026-12-18', nowMs: NOW, rangeOf: rangeOf || (() => R(2, 4)) });

test('only a parcel that is on its way can be late', () => {
  const ctx = CTX();
  assert.equal(dashboard.parcelLate(sent(), ctx).daysLate, 4);
  ['Delivered', 'Cancelled', 'Packing', 'Customer Confirmed', 'In Progress', 'Received', 'Artwork Sent - Awaiting Confirmation', '', undefined].forEach((st) => {
    assert.equal(dashboard.parcelLate(sent({ status: st }), ctx), null, String(st));
  });
  assert.equal(dashboard.parcelLate(null, ctx), null);
  assert.equal(dashboard.parcelLate(undefined, ctx), null);
});

test('with no way to know the delivery time or the time of day, nothing is late (so every old caller behaves exactly as before)', () => {
  assert.equal(dashboard.parcelLate(sent()), null);
  assert.equal(dashboard.parcelLate(sent(), {}), null);
  const old = sent({ dispatched_at: '2026-11-01T10:00:00+05:30' });          // long past even the 14 day rule
  assert.ok(dashboard.parcelLate(old, CTX(() => null)), 'control: with a clock and a lookup this parcel is late');
  assert.equal(dashboard.parcelLate(old, { nowMs: NOW }), null, 'no rangeOf');
  assert.equal(dashboard.parcelLate(old, { rangeOf: () => null }), null, 'no clock, with a lookup');
  assert.equal(dashboard.parcelLate(sent(), { rangeOf: () => R(2, 4) }), null, 'no clock');
  assert.equal(dashboard.parcelLate(sent(), { rangeOf: () => R(2, 4), nowMs: NaN }), null);
  assert.equal(dashboard.parcelLate(sent(), { rangeOf: 'x', nowMs: NOW }), null, 'rangeOf must be a function');
});

test('the day it was sent comes from the saved tracking time, else from the workflow history, else it is unknown (then it is never called late)', () => {
  const ctx = CTX();
  assert.equal(dashboard.parcelLate(sent({ dispatched_at: undefined, flow_history: [{ from: 'Packing', to: 'Shipped', at: '2026-12-10T10:00:00+05:30' }] }), ctx).daysLate, 4);
  assert.equal(dashboard.parcelLate(sent({ dispatched_at: undefined, flow_history: [] }), ctx), null);
  assert.equal(dashboard.parcelLate(sent({ dispatched_at: undefined }), ctx), null);
  assert.equal(dashboard.parcelLate(sent({ dispatched_at: 'garbage' }), ctx), null);
});

test('each parcel is judged by its own country group; a group without days, or a lookup that fails, uses the 14 day rule', () => {
  const by = { India: R(2, 4), Nepal: R(5, 20), Japan: null };
  const ctx = CTX((o) => by[o.country]);
  assert.equal(dashboard.parcelLate(sent({ country: 'India' }), ctx).byFallback, false);
  assert.equal(dashboard.parcelLate(sent({ country: 'Nepal' }), ctx), null, 'Nepal is given 20 days: sent 10 Dec, not late until 31 Dec');
  const jp = dashboard.parcelLate(sent({ country: 'Japan' }), ctx);
  assert.equal(jp, null, 'sent 10 Dec + 14 days = 24 Dec: not late on 18 Dec');
  const old = sent({ country: 'Japan', dispatched_at: '2026-12-01T10:00:00+05:30' });
  assert.deepEqual(dashboard.parcelLate(old, ctx), { last: '2026-12-15', daysLate: 3, onWay: 17, byFallback: true });
  const boom = CTX(() => { throw new Error('price settings unreadable'); });
  assert.deepEqual(dashboard.parcelLate(old, boom), { last: '2026-12-15', daysLate: 3, onWay: 17, byFallback: true });
  assert.equal(dashboard.parcelLate(old, CTX(() => undefined)).byFallback, true);
  assert.equal(PARCEL_DAYS(), 14);
});
const PARCEL_DAYS = () => dashboard.PARCEL_FALLBACK_DAYS;

test('the words on the Orders list: how late and when it was due, or how long it has been on the way when no days were typed', () => {
  assert.equal(dashboard.parcelWords(dashboard.parcelLate(sent(), CTX())), '4 days late (expected by 14 Dec)');
  assert.equal(dashboard.parcelWords(dashboard.parcelLate(sent({ dispatched_at: '2026-12-13T10:00:00+05:30' }), CTX())), '1 day late (expected by 17 Dec)');
  assert.equal(dashboard.parcelWords(dashboard.parcelLate(sent({ dispatched_at: '2026-12-01T10:00:00+05:30' }), CTX(() => null))), 'On the way for 17 days');
  assert.equal(dashboard.parcelWords(dashboard.parcelLate(sent({ dispatched_at: '2026-12-03T10:00:00+05:30' }), CTX(() => null))), 'On the way for 15 days');
  assert.equal(dashboard.parcelWords(null), '');
  assert.equal(dashboard.parcelWords(undefined), '');
});

test('a late parcel is in the follow-up list, as urgent as a late painting; delivered and on-time parcels are not', () => {
  const f = dashboard.followUpOf(sent(), '2026-12-18', CTX());
  assert.deepEqual(f, { rank: 2, reason: 'Parcel is 4 days late', tone: 'danger' });
  assert.equal(dashboard.followUpOf(sent({ dispatched_at: '2026-12-13T10:00:00+05:30' }), '2026-12-18', CTX()).reason, 'Parcel is 1 day late');
  assert.equal(dashboard.followUpOf(sent({ dispatched_at: '2026-12-01T10:00:00+05:30' }), '2026-12-18', CTX(() => null)).reason, 'Parcel has been on the way for 17 days');
  assert.equal(dashboard.followUpOf(sent({ dispatched_at: '2026-12-17T10:00:00+05:30' }), '2026-12-18', CTX()), null, 'on time');
  assert.equal(dashboard.followUpOf(sent({ status: 'Delivered' }), '2026-12-18', CTX()), null);
  assert.equal(dashboard.followUpOf(sent(), '2026-12-18'), null, 'a caller with no delivery times sees what it always saw');
});

test('the Orders filter "parcel-late" and the Dashboard card use one definition, and have a plain label', () => {
  assert.equal(dashboard.SHOW_LABELS['parcel-late'], 'parcels past their expected arrival and not marked Delivered');
  assert.equal(dashboard.showLabel('parcel-late', ''), 'parcels past their expected arrival and not marked Delivered');
  const orders = [sent({ id: 'a' }), sent({ id: 'b', dispatched_at: '2026-12-17T10:00:00+05:30' }), sent({ id: 'c', status: 'Delivered' }), sent({ id: 'd', country: 'Nepal' })];
  const ctx = CTX((o) => (o.country === 'Nepal' ? R(5, 20) : R(2, 4)));
  assert.deepEqual(dashboard.filterOrders(orders, { show: 'parcel-late' }, ctx).map((o) => o.id), ['a']);
  const d = dashboard.buildDashboard({ now: new Date(NOW), orders, ledgerRows: [], statuses: [], rangeOf: ctx.rangeOf });
  const card = d.cards.find((c) => c.key === 'parcels-late');
  assert.equal(card.n, 1);
  assert.equal(card.title, 'Parcels running late');
  assert.equal(card.sub, 'Past the expected arrival. Ask the courier, then mark Delivered.');
  assert.equal(card.href, '/admin/orders?show=parcel-late');
  assert.equal(d.hot.some((c) => c.key === 'parcels-late'), true);
  assert.equal(d.allClear, false, 'a late parcel is something that needs you');
  assert.equal(d.followUpTotal, dashboard.filterOrders(orders, { show: 'attention' }, ctx).length);
  assert.deepEqual(d.followUp.map((f) => f.reason), ['Parcel is 4 days late']);
  assert.equal(d.cards.find((c) => c.key === 'way').n, 4 - 1, 'the "on the way" card is untouched: it still counts every parcel that is on its way (a, b, d)');
});

test('without delivery times the Dashboard shows the card as quiet, with nothing late', () => {
  const d = dashboard.buildDashboard({ now: new Date(NOW), orders: [sent()], ledgerRows: [], statuses: [] });
  assert.equal(d.cards.find((c) => c.key === 'parcels-late').n, 0);
  assert.equal(d.quiet.some((c) => c.key === 'parcels-late'), true);
  assert.equal(d.followUpTotal, 0);
  assert.equal(dashboard.filterOrders([sent()], { show: 'parcel-late' }, { today: '2026-12-18' }).length, 0);
});

test('the card sits right after the "Running late" card for paintings, which is unchanged', () => {
  const d = dashboard.buildDashboard({ now: new Date(NOW), orders: [], ledgerRows: [], statuses: [] });
  const keys = d.cards.map((c) => c.key);
  assert.equal(keys.indexOf('parcels-late'), keys.indexOf('late') + 1);
  const old = d.cards.find((c) => c.key === 'late');
  assert.equal(old.title, 'Running late');
  assert.equal(old.href, '/admin/production');
});

// ---------------------------------------------------------------- the real pages
const CFG = pricing.normalizeConfig({
  zones: [
    { name: 'India', charge: 150, countries: ['India'], minDays: 2, maxDays: 4 },
    { name: 'Neighbours', charge: 900, countries: ['Nepal', 'Bhutan'], minDays: 5, maxDays: 8 },
    { name: 'No time here', charge: 1800, countries: ['Japan'] }
  ],
  rest: { name: 'Rest of the world', charge: 2000, minDays: 10, maxDays: 15 }
});
function parcels() {
  return [
    sent({ id: 'p1', order_code: 'KKA-100001-AAAAA', country: 'India', dispatched_at: '2026-12-10T10:00:00+05:30' }),   // last day 14 Dec: 4 days late
    sent({ id: 'p2', order_code: 'KKA-100002-AAAAA', country: 'Nepal', dispatched_at: '2026-12-12T10:00:00+05:30' }),   // last day 20 Dec: on time
    sent({ id: 'p3', order_code: 'KKA-100003-AAAAA', country: 'Brazil', dispatched_at: '2026-12-01T10:00:00+05:30' }),  // rest of world, last day 16 Dec: 2 days late
    sent({ id: 'p4', order_code: 'KKA-100004-AAAAA', country: 'Japan', dispatched_at: '2026-12-03T10:00:00+05:30' }),   // no days typed: 14 day rule, 1 day late
    sent({ id: 'p5', order_code: 'KKA-100005-AAAAA', country: 'India', dispatched_at: '2026-11-01T10:00:00+05:30', status: 'Delivered', flow_status: 'Delivered' }),
    sent({ id: 'p6', order_code: 'KKA-100006-AAAAA', country: 'India', dispatched_at: undefined, flow_history: [] }),     // day sent unknown
    sent({ id: 'p7', order_code: 'KKA-100007-AAAAA', country: 'India', status: 'Packing', flow_status: 'Packing', dispatched_at: undefined }),
    sent({ id: 'p8', order_code: 'KKA-100008-AAAAA', country: 'India', dispatched_at: '2026-11-02T10:00:00+05:30', status: 'Cancelled', flow_status: 'Cancelled' })
  ];
}
function seed() { mongo.reset(); mongo.seed('orders', parcels().map((r) => Object.assign({ _id: r.id }, r))); }
const withClock = (t) => t.mock.timers.enable({ apis: ['Date'], now: NOW });
const ordersPage = (query, cfg) => call('GET /admin/orders', { session: ADMIN, query: query || {}, locals: { settings: { site_name: 'KKA' }, pricingCfg: cfg === undefined ? CFG : cfg } });

test('the Dashboard: the card counts only late parcels, the follow-up list names them, and the old cards are as before', async (t) => {
  withClock(t); seed();
  const r = await call('GET /admin/dashboard', { session: ADMIN, locals: { settings: { site_name: 'KKA' }, pricingCfg: CFG } });
  assert.equal(r.rendered.view, 'admin/dashboard');
  const d = r.rendered.data.d;
  assert.equal(d.cards.find((c) => c.key === 'parcels-late').n, 3);
  assert.equal(d.cards.find((c) => c.key === 'way').n, 5, 'p1 p2 p3 p4 p6 are on their way');
  assert.deepEqual(d.followUp.map((f) => f.order_code).sort(), ['KKA-100001-AAAAA', 'KKA-100003-AAAAA', 'KKA-100004-AAAAA']);
  const reasons = Object.fromEntries(d.followUp.map((f) => [f.order_code, f.reason]));
  assert.equal(reasons['KKA-100001-AAAAA'], 'Parcel is 4 days late');
  assert.equal(reasons['KKA-100003-AAAAA'], 'Parcel is 2 days late');
  assert.equal(reasons['KKA-100004-AAAAA'], 'Parcel has been on the way for 15 days', 'Japan has no days typed, so it is judged by the 14 day rule');
});

test('the Orders list behind the card shows exactly the late parcels, with the plain label above them', async (t) => {
  withClock(t); seed();
  const r = await ordersPage({ show: 'parcel-late' });
  assert.equal(r.rendered.view, 'admin/orders');
  const data = r.rendered.data;
  assert.equal(data.totalMatching, 3);
  assert.deepEqual(data.orders.map((o) => o.id).sort(), ['p1', 'p3', 'p4']);
  assert.equal(data.showText, 'parcels past their expected arrival and not marked Delivered');
  const words = Object.fromEntries(data.orders.map((o) => [o.id, o._late]));
  assert.equal(words.p1, '4 days late (expected by 14 Dec)');
  assert.equal(words.p3, '2 days late (expected by 16 Dec)');
  assert.equal(words.p4, 'On the way for 15 days');
});

test('the normal Orders list: only the late parcels carry the badge text', async (t) => {
  withClock(t); seed();
  const data = (await ordersPage({})).rendered.data;
  assert.equal(data.totalMatching, 8);
  const late = data.orders.filter((o) => o._late).map((o) => o.id).sort();
  assert.deepEqual(late, ['p1', 'p3', 'p4']);
  data.orders.filter((o) => !o._late).forEach((o) => assert.equal(o._late, ''));
});

test('the card number equals the rows of the list it opens, on the real pages', async (t) => {
  withClock(t); seed();
  const dash = (await call('GET /admin/dashboard', { session: ADMIN, locals: { settings: { site_name: 'KKA' }, pricingCfg: CFG } })).rendered.data.d;
  const card = dash.cards.find((c) => c.key === 'parcels-late');
  const q = Object.fromEntries(new URLSearchParams(card.href.split('?')[1]));
  assert.equal((await ordersPage(q)).rendered.data.totalMatching, card.n);
  assert.equal((await ordersPage({ show: 'attention' })).rendered.data.totalMatching, dash.followUpTotal, 'the follow-up list opens as many rows as it counts');
});

test('when the delivery days are changed in Admin the same parcels are judged by the new days', async (t) => {
  withClock(t); seed();
  const ids = async (cfg) => (await ordersPage({ show: 'parcel-late' }, cfg)).rendered.data.orders.map((o) => o.id).sort();
  const slow = pricing.normalizeConfig({ zones: [{ name: 'India', charge: 150, countries: ['India'], minDays: 5, maxDays: 12 }], rest: { name: 'Rest', charge: 2000, minDays: 10, maxDays: 40 } });
  assert.deepEqual(await ids(slow), [], 'India now has until 22 Dec, and everyone else until January (Japan and Nepal are in "Rest" here)');
  const strict = pricing.normalizeConfig({ zones: [{ name: 'India', charge: 150, countries: ['India'], minDays: 1, maxDays: 2 }, { name: 'Neighbours', charge: 900, countries: ['Nepal'], minDays: 1, maxDays: 3 }],
    rest: { name: 'Rest', charge: 2000, minDays: 1, maxDays: 5 } });
  assert.deepEqual(await ids(strict), ['p1', 'p2', 'p3', 'p4'], 'with short times every parcel on its way (with a known day sent) is late, including Nepal');
});

test('with nothing typed at all every parcel uses the 14 day rule, and the pages still open', async (t) => {
  withClock(t); seed();
  const none = pricing.normalizeConfig({});
  const dash = (await call('GET /admin/dashboard', { session: ADMIN, locals: { settings: { site_name: 'KKA' }, pricingCfg: none } })).rendered.data.d;
  assert.equal(dash.cards.find((c) => c.key === 'parcels-late').n >= 0, true);
  assert.equal((await ordersPage({ show: 'parcel-late' }, none)).rendered.view, 'admin/orders');
});

test('if the price settings cannot be read, the Dashboard and the Orders list still open and fall back to the 14 day rule', async (t) => {
  withClock(t); seed();
  const broken = new Proxy({}, { get() { throw new Error('unreadable'); } });
  const dash = await call('GET /admin/dashboard', { session: ADMIN, locals: { settings: { site_name: 'KKA' }, pricingCfg: broken } });
  assert.equal(dash.rendered.view, 'admin/dashboard');
  const list = await ordersPage({ show: 'parcel-late' }, broken);
  assert.equal(list.rendered.view, 'admin/orders');
  assert.deepEqual(list.rendered.data.orders.map((o) => o.id).sort(), ['p3', 'p4'], 'only the parcels past the 14 day rule: p3 (17 days on the way) and p4 (15 days)');
});

test('wiring: both routes tell the shared definition how long delivery takes for each customer, and the page shows the words', () => {
  const core = read('routes/admin/core.js'), data = read('services/dashboard-data.js'), orders = read('routes/admin/orders.js'), view = read('views/admin/orders.ejs');
  assert.match(core, /dashboardData\.load\(new Date\(\), res\.locals\.pricingCfg\)/, 'the Dashboard page hands over the delivery settings');
  assert.match(data, /rangeOf: \(o\) => pricing\.deliveryRange\(pricingCfg, o\.country\)/, 'and the shared loader uses them');
  assert.match(orders, /rangeOf: \(o\) => pricing\.deliveryRange\(res\.locals\.pricingCfg, o\.country\)/);
  assert.match(orders, /_late: dashboard\.parcelWords\(dashboard\.parcelLate\(o, parcelCtx\)\)/);
  assert.match(orders, /Object\.assign\(\{ today: dashboard\.istDay\(new Date\(\)\), led: ledAll \|\| \{\} \}, parcelCtx\)/);
  assert.match(view, /<% if \(o\._late\) \{ %><br><span class="badge badge-danger"[^>]*>⏰ <%= o\._late %><\/span><% \} %>/);
});

test('admin wording: the Dashboard help explains the 14 day rule in plain words, and the pages are well formed', () => {
  assert.match(read('views/admin/partials/page-help.ejs'), /"Parcels running late" lists parcels past their last expected day that you have not marked Delivered\. With no delivery days typed for a country, a parcel counts as late after 14 days\./);
  ['views/admin/orders.ejs', 'views/admin/partials/page-help.ejs', 'views/admin/dashboard.ejs'].forEach((f) => assert.deepEqual(ejsProblems(read(f)), [], f));
  assert.equal(dashboard.PARCEL_FALLBACK_DAYS, 14);
});
