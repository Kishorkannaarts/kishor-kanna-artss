// "Ready to ship by about <date>": the date rules, the order form promise, the early-date refusal, and the admin numbers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/orders', 'routes/admin/core']);
const { mongo, call, ADMIN } = H;
const rb = require('../services/ready-by');
const fakeDb = require('../db');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

fakeDb.getArtTypes = async () => ['Graphite Pencil Art'];
fakeDb.getSizes = async () => ['A4', 'Custom'];
fakeDb.getOccasions = async () => [];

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

const T = '2026-12-16'; // a Wednesday
const base = { today: T, leadDays: 2, weeklyCapacity: 10, active: 0, blocked: [] };
const est = (o) => rb.estimate(Object.assign({}, base, o));

// ---------------------------------------------------------------- the rules
test('no queue: ready after the days one portrait takes, counted from today', () => {
  assert.equal(est({}).date, '2026-12-18');
  assert.equal(est({ leadDays: 5 }).date, '2026-12-21');
  assert.equal(est({}).label, 'Fri 18 Dec');
  assert.equal(est({}).waitDays, 0);
});

test('every FULL week of waiting portraits moves the date one week later; a part week does not', () => {
  assert.equal(est({ active: 9 }).date, '2026-12-18', '9 waiting, 10 a week: no extra wait');
  assert.equal(est({ active: 10 }).date, '2026-12-25', '10 waiting: one week later');
  assert.equal(est({ active: 19 }).date, '2026-12-25');
  assert.equal(est({ active: 25 }).date, '2027-01-01', '25 waiting: two weeks later');
  assert.equal(est({ active: 25, weeklyCapacity: 5 }).date, '2027-01-22', 'a slower artist: five weeks later');
  assert.equal(est({ active: 25 }).waitDays, 14);
});

test('Express priority skips the queue wait but still needs the making days', () => {
  assert.equal(est({ active: 25, express: true }).date, '2026-12-18');
  assert.equal(est({ active: 0, express: true }).date, '2026-12-18');
});

test('blocked days do not count as working days, and a pushed date that lands on another blocked day moves on', () => {
  assert.equal(est({ blocked: ['2026-12-17'] }).date, '2026-12-19', 'one blocked day inside the stretch');
  assert.equal(est({ blocked: ['2026-12-17', '2026-12-18', '2026-12-19'] }).date, '2026-12-21', 'three in a row');
  assert.equal(est({ blocked: ['2026-12-17', '2026-12-19'] }).date, '2026-12-20', 'the pushed date lands on the next blocked day, so it moves again');
  assert.equal(est({ blocked: ['2026-12-17', '2026-12-19'] }).blockedDays, 2);
  assert.equal(est({ blocked: ['2026-12-19'] }).date, '2026-12-18', 'a blocked day after the finish date changes nothing');
  assert.equal(est({ blocked: ['2026-12-10', '2026-12-16', '2026-12-30'] }).date, '2026-12-18', 'days already gone, today, or far away do not matter');
  assert.equal(est({ blocked: ['not a date', null, 5, '2026-12-17'] }).date, '2026-12-19', 'junk in the list is ignored');
  assert.equal(est({ blocked: 'x' }).date, '2026-12-18');
});

test('bad numbers fall back to the safe defaults, never to NaN or a past date', () => {
  assert.equal(est({ leadDays: 'abc' }).date, '2026-12-18');
  assert.equal(est({ leadDays: 0 }).date, '2026-12-18');
  assert.equal(est({ leadDays: -3 }).date, '2026-12-18');
  assert.equal(est({ leadDays: 2.5 }).date, '2026-12-18');
  assert.equal(est({ weeklyCapacity: 0, active: 10 }).date, '2026-12-25', 'capacity 0 would divide by zero: default 10 is used');
  assert.equal(est({ weeklyCapacity: null, active: 10 }).date, '2026-12-25');
  assert.equal(est({ active: 'many' }).date, '2026-12-18');
  assert.equal(est({ active: -4 }).date, '2026-12-18');
});

test('dates are India\'s calendar: after 18:30 UTC it is already tomorrow in India', () => {
  assert.equal(rb.istToday(Date.UTC(2026, 11, 16, 18, 29)), '2026-12-16');
  assert.equal(rb.istToday(Date.UTC(2026, 11, 16, 18, 30)), '2026-12-17');
  assert.match(rb.istToday(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(rb.label('2026-12-23'), 'Wed 23 Dec');
  assert.equal(rb.label('2027-01-01'), 'Fri 1 Jan');
  assert.equal(rb.label('nope'), '');
  assert.equal(rb.label(null), '');
});

test('the owner\'s settings are read safely: text, lists and out-of-range numbers fall back, "0" switches it off', () => {
  assert.deepEqual(rb.settingsFrom(null), { enabled: true, leadDays: 2, weeklyCapacity: 10 });
  assert.deepEqual(rb.settingsFrom({}), { enabled: true, leadDays: 2, weeklyCapacity: 10 });
  assert.deepEqual(rb.settingsFrom({ ready_by_lead_days: '5', ready_by_weekly_capacity: '8' }), { enabled: true, leadDays: 5, weeklyCapacity: 8 });
  assert.equal(rb.settingsFrom({ ready_by_lead_days: 'abc' }).leadDays, 2);
  assert.equal(rb.settingsFrom({ ready_by_lead_days: ['9'] }).leadDays, 2);
  assert.equal(rb.settingsFrom({ ready_by_lead_days: { $gt: '' } }).leadDays, 2);
  assert.equal(rb.settingsFrom({ ready_by_lead_days: '0' }).leadDays, 2);
  assert.equal(rb.settingsFrom({ ready_by_lead_days: '121' }).leadDays, 2);
  assert.equal(rb.settingsFrom({ ready_by_lead_days: '120' }).leadDays, 120);
  assert.equal(rb.settingsFrom({ ready_by_weekly_capacity: '501' }).weeklyCapacity, 10);
  assert.equal(rb.settingsFrom({ ready_by_weekly_capacity: '-5' }).weeklyCapacity, 10);
  assert.equal(rb.settingsFrom({ ready_by_enabled: '0' }).enabled, false);
  assert.equal(rb.settingsFrom({ ready_by_enabled: '1' }).enabled, true);
});

test('a date that is too early is refused with the earliest date, and Express is offered only when it would really work', () => {
  const ready = { enabled: true, normal: { date: '2026-12-25', label: 'Fri 25 Dec' }, express: { date: '2026-12-18', label: 'Fri 18 Dec' } };
  assert.equal(rb.tooEarlyMessage('2026-12-25', ready, false), '', 'the earliest day itself is fine');
  assert.equal(rb.tooEarlyMessage('2027-02-01', ready, false), '');
  assert.equal(rb.tooEarlyMessage('', ready, false), '', 'no date chosen: nothing to refuse');
  assert.equal(rb.tooEarlyMessage('before Diwali', ready, false), '', 'not a date: not our check');
  assert.equal(rb.tooEarlyMessage(undefined, ready, false), '');
  assert.equal(rb.tooEarlyMessage('2026-12-01', null, false), '', 'switched off or failed: nothing is refused');
  assert.equal(rb.tooEarlyMessage('2026-12-01', { enabled: false, normal: ready.normal, express: ready.express }, false), '');
  const m = rb.tooEarlyMessage('2026-12-20', ready, false);
  assert.match(m, /Fri 25 Dec/);
  assert.match(m, /Express priority it can be ready by Fri 18 Dec/);
  const tooEarlyForExpress = rb.tooEarlyMessage('2026-12-17', ready, false);
  assert.match(tooEarlyForExpress, /Fri 25 Dec/);
  assert.doesNotMatch(tooEarlyForExpress, /Express/, 'Express would not help for that date');
  assert.equal(rb.tooEarlyMessage('2026-12-20', ready, true), '', 'with Express the date is fine');
  assert.match(rb.tooEarlyMessage('2026-12-17', ready, true), /Fri 18 Dec/);
});

// ---------------------------------------------------------------- what the shop knows (the queue)
const order = (extra) => Object.assign({ advance_paid: true, status: 'In Progress', order_type: 'commission', production_stage: 'Painting' }, extra);
function reset(settings, orders, blocked) {
  mongo.reset(); H.mail.length = 0; rb.clearCache();
  mongo.seed('__settings', [Object.assign({ site_name: 'KKA' }, settings || {})]);
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 1000 }, created_at: '2026-01-01' }]);
  if (orders) mongo.seed('orders', orders.map((o, i) => Object.assign({ _id: 'o' + i }, o)));
  if (blocked) mongo.seed('blocked_dates', blocked.map((d) => ({ date: d, reason: '' })));
}

test('only portraits being made count: paid, not shipped, not finished, not an original', async () => {
  const rows = [];
  for (let i = 0; i < 10; i += 1) rows.push(order({}));
  rows.push(order({ advance_paid: false }));                  // not paid yet
  rows.push(order({ status: 'Delivered' }));
  rows.push(order({ status: 'Shipped' }));
  rows.push(order({ status: 'Cancelled' }));
  rows.push(order({ order_type: 'original' }));               // ready-made, ships from stock
  rows.push(order({ production_stage: 'QC passed' }));        // painted, waiting to ship
  reset({}, rows);
  const f = await rb.forForm(fakeDb, Date.UTC(2026, 11, 16, 6, 0));
  assert.equal(f.active, 10);
  assert.equal(f.busy, true, '10 waiting with 10 a week is a full week of work');
  assert.equal(f.normal.date, '2026-12-25');
  assert.equal(f.express.date, '2026-12-18');
  assert.equal(f.leadDays, 2);
  assert.equal(f.weeklyCapacity, 10);
});

test('an empty shop is not busy; blocked dates push both dates; the owner\'s numbers are used', async () => {
  reset({ ready_by_lead_days: '4', ready_by_weekly_capacity: '3' }, [order({}), order({}), order({})], ['2026-12-18']);
  const f = await rb.forForm(fakeDb, Date.UTC(2026, 11, 16, 6, 0));
  assert.equal(f.active, 3);
  assert.equal(f.normal.date, '2026-12-28', '4 days + one week wait (3 waiting, 3 a week) = 27 Dec, + 1 blocked day');
  assert.equal(f.express.date, '2026-12-21', '4 days + 1 blocked day');
  reset({}, []);
  const g = await rb.forForm(fakeDb, Date.UTC(2026, 11, 16, 6, 0));
  assert.equal(g.busy, false);
  assert.equal(g.normal.date, '2026-12-18');
});

test('switched off: no date at all; a failing database never breaks the order form; the count is remembered for a minute', async () => {
  reset({ ready_by_enabled: '0' }, []);
  assert.equal(await rb.forForm(fakeDb, Date.UTC(2026, 11, 16, 6, 0)), null);

  const broken = { getAllSettings: async () => { throw new Error('db down'); } };
  const log = console.error; console.error = () => {};
  try { assert.equal(await rb.forForm(broken, Date.UTC(2026, 11, 16, 6, 0)), null); } finally { console.error = log; }

  reset({}, [order({})]);
  const t0 = Date.UTC(2026, 11, 16, 6, 0);
  assert.equal((await rb.forForm(fakeDb, t0)).active, 1);
  mongo.seed('orders', [Object.assign({ _id: 'o0' }, order({})), Object.assign({ _id: 'late1' }, order({})), Object.assign({ _id: 'late2' }, order({}))]);
  assert.equal((await rb.forForm(fakeDb, t0 + 30 * 1000)).active, 1, 'within a minute the earlier count is reused');
  assert.equal((await rb.forForm(fakeDb, t0 + rb.CACHE_MS + 1000)).active, 3, 'after a minute it counts again');
});

// ---------------------------------------------------------------- the order form
const todayIst = () => rb.istToday(Date.now());
const plus = (n) => rb.addDays(todayIst(), n);
let seq = 0;
const form = (extra) => Object.assign({
  name: 'Customer ' + (++seq), phone: '98765' + String(10000 + seq), email: 'c' + seq + '@example.com', checkout_token: 'rb-' + seq,
  art_type: 'Graphite Pencil Art', size: 'A4', delivery_date: '', country: 'India',
  address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', notes: '',
  compressed_image_data: 'data:image/jpeg;base64,' + Buffer.from('reference-photo-' + seq + '-................').toString('base64')
}, extra);
const placed = (r) => r.rendered && r.rendered.view === 'order' && r.rendered.data.success;
const orders = () => mongo.all('orders');

test('the order page opens with both dates; busy weeks show a later date', async () => {
  reset({}, []);
  let r = await call('GET /order');
  assert.equal(r.rendered.view, 'order');
  const ready = r.res.locals.readyBy;
  assert.equal(ready.normal.date, plus(2));
  assert.equal(ready.express.date, plus(2));
  assert.equal(ready.busy, false);

  const rows = []; for (let i = 0; i < 20; i += 1) rows.push(order({}));
  reset({}, rows);
  r = await call('GET /order');
  assert.equal(r.res.locals.readyBy.normal.date, plus(16), '2 days + 2 weeks');
  assert.equal(r.res.locals.readyBy.express.date, plus(2));
  assert.equal(r.res.locals.readyBy.busy, true);
});

test('a delivery date earlier than the earliest is refused with a clear message and NO order is saved', async () => {
  reset({}, []);
  const r = await call('POST /order', { body: form({ delivery_date: plus(1) }) });
  assert.ok(!placed(r));
  assert.equal(r.rendered.view, 'order');
  assert.match(r.rendered.data.error, /earliest we can have it ready to ship/);
  assert.equal(orders().length, 0);
  assert.equal(r.rendered.data.old.delivery_date, plus(1), 'what they typed is kept');
});

test('the earliest day itself, a later day, or no date at all are accepted, and the order keeps the date we promised', async () => {
  reset({}, []);
  let r = await call('POST /order', { body: form({ delivery_date: plus(2) }) });
  assert.ok(placed(r), JSON.stringify(r.rendered.data.error));
  assert.equal(orders()[0].ready_by_estimate, plus(2));
  assert.equal(r.res.locals.promisedReadyBy.date, plus(2));
  assert.equal(r.res.locals.promisedReadyBy.label, rb.label(plus(2)));

  r = await call('POST /order', { body: form({ delivery_date: plus(40) }) });
  assert.ok(placed(r));
  r = await call('POST /order', { body: form({ delivery_date: '' }) });
  assert.ok(placed(r));
  assert.equal(orders().length, 3);
  assert.ok(orders().every((o) => o.ready_by_estimate === plus(2)));
});

test('a busy shop: the later date is promised, an early date is refused, Express gets the early date', async () => {
  const rows = []; for (let i = 0; i < 10; i += 1) rows.push(order({}));
  reset({}, rows);
  const mine = (tok) => orders().find((o) => o.checkout_token === tok);
  let r = await call('POST /order', { body: form({ delivery_date: plus(3), checkout_token: 'busy-1' }) });
  assert.ok(!placed(r), 'plus(3) is before plus(9)');
  assert.match(r.rendered.data.error, /Express priority it can be ready by/, 'Express would work for that date, so it is offered');
  assert.equal(mine('busy-1'), undefined);

  r = await call('POST /order', { body: form({ delivery_date: plus(3), express: '1', checkout_token: 'busy-2' }) });
  assert.ok(placed(r), JSON.stringify(r.rendered.data.error));
  assert.equal(mine('busy-2').ready_by_estimate, plus(2), 'an Express order is promised the Express date');

  r = await call('POST /order', { body: form({ delivery_date: plus(9), checkout_token: 'busy-3' }) });
  assert.ok(placed(r));
  assert.equal(mine('busy-3').ready_by_estimate, plus(9), 'a normal order is promised the later date');
});

test('custom work gets no promised date and no early-date refusal: custom size, custom requirements', async () => {
  reset({}, []);
  let r = await call('POST /order', { body: form({ size: 'Custom', delivery_date: plus(1) }) });
  assert.ok(placed(r), JSON.stringify(r.rendered.data.error));
  assert.equal(orders()[0].ready_by_estimate, null);
  assert.equal(r.res.locals.promisedReadyBy, null);

  r = await call('POST /order', { body: form({ custom_requirements: '1', delivery_date: plus(1) }) });
  assert.ok(placed(r), JSON.stringify(r.rendered.data.error));
  assert.equal(orders()[1].ready_by_estimate, null);
});

test('a ready-made original cannot be ordered any more: the form is refused and nothing is created or promised', async () => {
  const ART = 'a1a1a1a1a1a1a1a1a1a1a1a1';
  const rows = []; for (let i = 0; i < 10; i += 1) rows.push(order({}));
  reset({}, rows);
  mongo.seed('artworks', [{ _id: ART, title: 'Lion', artwork_mode: 'original', category: 'Graphite Pencil Art', size: 'A4', price: '9000' }]);
  const before = orders().length;
  const r = await call('POST /order', { body: form({ artwork_id: ART, delivery_date: plus(1), checkout_token: 'orig-1', reference_image: undefined, compressed_image_data: undefined }) });
  assert.ok(!placed(r));
  assert.equal(r.status, 400);
  assert.match(r.rendered.data.error, /no longer sell ready-made originals/);
  assert.equal(orders().length, before, 'no order is created');
  assert.ok(!orders().some((x) => x.checkout_token === 'orig-1'));
});

test('switched off: any date is accepted and nothing is promised', async () => {
  reset({ ready_by_enabled: '0' }, []);
  const r = await call('POST /order', { body: form({ delivery_date: plus(1) }) });
  assert.ok(placed(r), JSON.stringify(r.rendered.data.error));
  assert.equal(orders()[0].ready_by_estimate, null);
  assert.equal((await call('GET /order')).res.locals.readyBy, null);
});

test('a blocked delivery date is still refused as before', async () => {
  reset({}, [], [plus(10)]);
  const r = await call('POST /order', { body: form({ delivery_date: plus(10) }) });
  assert.ok(!placed(r));
  assert.match(r.rendered.data.error, /not available/);
});

// ---------------------------------------------------------------- the admin box
test('admin Calendar page shows the numbers and what customers see right now', async () => {
  reset({ ready_by_lead_days: '3', ready_by_weekly_capacity: '6' }, [order({}), order({})]);
  const r = await call('GET /admin/calendar', { session: ADMIN });
  assert.equal(r.rendered.view, 'admin/calendar');
  assert.deepEqual(r.rendered.data.ready, { enabled: true, leadDays: 3, weeklyCapacity: 6 });
  assert.equal(r.rendered.data.shown.active, 2);
  assert.equal(r.rendered.data.shown.normal.date, plus(3));
});

test('admin saves the two numbers and the switch; the order form sees them straight away', async () => {
  reset({}, []);
  await call('GET /order'); // the queue count is remembered for a minute, the owner's numbers are not
  const r = await call('POST /admin/calendar/lead-time', { session: ADMIN, body: { enabled: '1', lead_days: '5', weekly_capacity: '4' } });
  assert.match(r.redirected, /^\/admin\/calendar\?msg=Saved/);
  const s = mongo.all('__settings')[0];
  assert.equal(s.ready_by_lead_days, '5');
  assert.equal(s.ready_by_weekly_capacity, '4');
  assert.equal(s.ready_by_enabled, '1');
  assert.equal((await call('GET /order')).res.locals.readyBy.normal.date, plus(5));

  await call('POST /admin/calendar/lead-time', { session: ADMIN, body: { enabled: '0', lead_days: '5', weekly_capacity: '4' } });
  assert.equal(mongo.all('__settings')[0].ready_by_enabled, '0');
  assert.equal((await call('GET /order')).res.locals.readyBy, null);
});

test('admin: numbers that are not whole numbers in range are refused and nothing changes', async () => {
  reset({ ready_by_lead_days: '3', ready_by_weekly_capacity: '6' }, []);
  for (const bad of [{ lead_days: '0', weekly_capacity: '5' }, { lead_days: '2', weekly_capacity: '0' }, { lead_days: 'two', weekly_capacity: '5' },
    { lead_days: '2.5', weekly_capacity: '5' }, { lead_days: '500', weekly_capacity: '5' }, { lead_days: '2', weekly_capacity: '9999' },
    { lead_days: ['2'], weekly_capacity: '5' }, { lead_days: '', weekly_capacity: '' }, { weekly_capacity: '5' }]) {
    const r = await call('POST /admin/calendar/lead-time', { session: ADMIN, body: Object.assign({ enabled: '1' }, bad) });
    assert.match(r.redirected, /Not%20saved/, JSON.stringify(bad));
  }
  const s = mongo.all('__settings')[0];
  assert.equal(s.ready_by_lead_days, '3');
  assert.equal(s.ready_by_weekly_capacity, '6');
});

test('only the admin can change the numbers', async () => {
  reset({}, []);
  const r = await call('POST /admin/calendar/lead-time', { body: { enabled: '1', lead_days: '9', weekly_capacity: '9' } });
  assert.ok(!(r.redirected || '').includes('Saved'));
  assert.equal(mongo.all('__settings')[0].ready_by_lead_days, undefined);
});

// ---------------------------------------------------------------- the pages
test('both pages are well formed and carry the pieces the browser script needs', () => {
  const order_ = read('views/order.ejs'), cal = read('views/admin/calendar.ejs');
  assert.deepEqual(ejsProblems(order_), []);
  assert.deepEqual(ejsProblems(cal), []);
  assert.match(order_, /id="readyByNote"/);
  assert.match(order_, /name="delivery_date" id="deliveryDate"[^\n]*min="/);
  assert.match(order_, /dateInput\.min = /);
  assert.match(order_, /IS_ORIGINAL \|\| !priced/, 'originals and unpriced art get no early-date rule');
  assert.match(order_, /<% const _rb = /);
  assert.match(cal, /action="\/admin\/calendar\/lead-time"/);
  assert.match(cal, /name="lead_days"/);
  assert.match(cal, /name="weekly_capacity"/);
  assert.match(read('views/admin/partials/page-help.ejs'), /'calendar'/);
});
