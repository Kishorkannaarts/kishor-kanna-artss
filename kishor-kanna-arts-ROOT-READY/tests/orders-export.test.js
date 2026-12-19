// Admin > Orders: "Download CSV" and the Month box.
//   * the spreadsheet holds EXACTLY the orders the page lists for the same search, status, month and Dashboard card (one shared filter)
//   * a month is an India month (an order placed at 00:30 on 1 December in India is a December order, even though it is still 30 November in UTC)
//   * "Placed" is written as an India date and time a spreadsheet understands; the file is named after the month
//   * nothing odd in the address bar can reach the database or change what is shown; only the admin can download
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/admin/orders']);
const { mongo, call, ADMIN } = H;
const dashboard = require('../services/dashboard');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ist = (s) => Date.parse(s + '+05:30');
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

// A spreadsheet file read back: every cell quoted, "" for a quote, line breaks allowed inside a cell.
function parseCsv(text) {
  const t = text.replace(/^\ufeff/, ''), rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) { if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' && t[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const HEAD = ['Order ID', 'Placed (India time)', 'Customer', 'Phone', 'Email', 'Art type', 'Size', 'Status', 'Price', 'Advance', 'Advance paid', 'Balance', 'Balance paid', 'Expenses', 'Delivery date', 'Address', 'Country', 'Delivery charge', 'Frame', 'Courier', 'Tracking no.'];

const order = (n, over) => Object.assign({ _id: 'o' + n, order_code: 'KKA-' + (2000 + n), name: 'Customer ' + n, phone: '9876510' + String(100 + n), email: 'c' + n + '@example.com', art_type: 'Portrait', size: 'A3', status: 'Received', estimated_price: 5000 }, over || {});
const SET = () => [
  order(1, { created_at: '2026-12-17T09:00:00+05:30' }),                                           // December
  order(2, { created_at: '2026-12-01T00:30:00+05:30', status: 'Confirmed' }),                     // December in India, 30 November in UTC
  order(3, { created_at: '2026-11-30T23:30:00+05:30' }),                                           // November
  order(4, { created_at: '2026-10-05T12:00:00+05:30', status: 'Customer Confirmed' }),             // October, ready to pack
  order(5, { created_at: undefined, name: 'Old Order' }),                                          // no date at all
  order(6, { created_at: '2026-12-10T10:00:00+05:30', name: 'Meena Rao' })                          // December
];
function world(rows) { mongo.reset(); mongo.settings({ site_name: 'KKA' }); mongo.seed('orders', rows || SET()); }
const exportOf = async (query, session) => call('GET /admin/orders/export', { session: session === undefined ? ADMIN : session, query: query || {} });
const codes = (r) => parseCsv(r.sent).slice(1).map((c) => c[0]);
const listOf = (query) => call('GET /admin/orders', { session: ADMIN, query: query || {} });

// ---------------------------------------------------------------- India date and time for the file
test('Placed is the India date and time written for a spreadsheet', () => {
  assert.equal(dashboard.istDateTime('2026-12-17T03:30:00.000Z'), '2026-12-17 09:00');
  assert.equal(dashboard.istDateTime('2026-11-30T20:00:00Z'), '2026-12-01 01:30', 'past midnight in India means the next day');
  assert.equal(dashboard.istDateTime(new Date('2026-01-04T18:35:00Z')), '2026-01-05 00:05', 'hours and minutes are always two digits');
  assert.equal(dashboard.istDateTime(Date.parse('2026-12-17T09:07:00+05:30')), '2026-12-17 09:07');
  assert.equal(dashboard.istDateTime('2026-12-17T23:59:59+05:30'), '2026-12-17 23:59');
  [undefined, null, '', 'soon', NaN, {}].forEach((v) => assert.equal(dashboard.istDateTime(v), '', String(v)));
});

// ---------------------------------------------------------------- the months offered
test('the Month box lists every India month that has orders, newest first, with how many', () => {
  const set = SET().map((o) => Object.assign({ id: o._id }, o));
  assert.deepEqual(dashboard.monthChoices(set, ''), [
    { key: '2026-12', label: 'December 2026', count: 3 },
    { key: '2026-11', label: 'November 2026', count: 1 },
    { key: '2026-10', label: 'October 2026', count: 1 }
  ]);
  assert.deepEqual(dashboard.monthChoices([], ''), []);
  assert.deepEqual(dashboard.monthChoices(null, ''), []);
  assert.deepEqual(dashboard.monthChoices([null, undefined, {}, { created_at: 'nonsense' }, { created_at: null }, { created_at: '' }], ''), [], 'orders with no usable date are not in any month (and never in January 1970)');
});

test('a date written in UTC is put in its India month: 20:00 UTC on 30 November is December in India', () => {
  const found = dashboard.monthChoices([{ created_at: '2026-11-30T20:00:00.000Z' }, { created_at: new Date('2026-12-31T19:00:00Z') }, { created_at: new Date('2026-12-31T17:00:00Z') }, { created_at: Date.parse('2026-06-30T19:00:00Z') }], '');
  assert.deepEqual(found.map((m) => [m.key, m.count]), [['2027-01', 1], ['2026-12', 2], ['2026-07', 1]]);
});

test('the month you are looking at is always there, even with no orders; a bad month is never added', () => {
  const set = SET();
  assert.deepEqual(dashboard.monthChoices(set, '2027-05').map((m) => [m.key, m.count]), [['2027-05', 0], ['2026-12', 3], ['2026-11', 1], ['2026-10', 1]]);
  assert.deepEqual(dashboard.monthChoices(set, '2026-11').map((m) => m.key), ['2026-12', '2026-11', '2026-10'], 'no double entry');
  ['2026-13', '2026-00', 'x', '', null, undefined, 5, '2026-1', ['2026-12']].forEach((bad) => assert.equal(dashboard.monthChoices(set, bad).length, 3, String(bad)));
});

test('only the latest months are offered (36 unless told otherwise), but an older month you are looking at stays', () => {
  const many = [];
  for (let i = 0; i < 40; i++) many.push({ created_at: new Date(Date.UTC(2023, i, 15, 6)).toISOString() });   // Jan 2023 ... Apr 2026
  const all = dashboard.monthChoices(many, '');
  assert.equal(all.length, 36); assert.equal(all[0].key, '2026-04'); assert.equal(all[35].key, '2023-05');
  assert.equal(dashboard.monthChoices(many, '', 3).length, 3);
  assert.deepEqual(dashboard.monthChoices(many, '', 2).map((m) => m.key), ['2026-04', '2026-03']);
  assert.equal(dashboard.monthChoices(many, '', 0).length, 36, 'zero means the usual 36');
  assert.equal(dashboard.monthChoices(many, '', 'x').length, 36);
  const older = dashboard.monthChoices(many, '2023-02');
  assert.equal(older.length, 37); assert.deepEqual(older[36], { key: '2023-02', label: 'February 2023', count: 1 }, 'with its real count');
  assert.equal(older.map((m) => m.key).join() === older.map((m) => m.key).sort().reverse().join(), true, 'still newest first');
});

// ---------------------------------------------------------------- the download
test('the download is a spreadsheet file: a byte-order mark, the header row, one row per order, newest first', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  world();
  const r = await exportOf();
  assert.equal(r.status, 200); assert.ok(r.sent.startsWith('\ufeff"Order ID","Placed (India time)","Customer"'));
  assert.equal(r.headers['content-type'], 'text/csv; charset=utf-8');
  assert.equal(r.headers['content-disposition'], 'attachment; filename=orders-2026-12-18.csv');
  const rows = parseCsv(r.sent);
  assert.deepEqual(rows[0], HEAD); assert.equal(rows.length, 7);
  rows.forEach((row) => assert.equal(row.length, HEAD.length));
  const dated = codes(r).filter((c) => c !== 'KKA-2005');
  assert.deepEqual(dated, ['KKA-2001', 'KKA-2006', 'KKA-2002', 'KKA-2003', 'KKA-2004'], 'newest first');
  assert.ok(codes(r).includes('KKA-2005'), 'an order with no date is still in the full file');
});

test('a row holds the order, the India date and time, and Yes or No for the payments', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  world([order(1, { created_at: '2026-12-17T09:05:00+05:30', advance_amount: 2000, advance_paid: true, balance_amount: 3000, balance_paid: false, expenses: 400, delivery_date: '2026-12-30',
    address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', country: 'India', shipping_charge: 150, frame: 'Black', courier_name: 'DTDC', tracking_number: 'D123' })]);
  const row = parseCsv((await exportOf()).sent)[1];
  assert.deepEqual(row, ['KKA-2001', '2026-12-17 09:05', 'Customer 1', '9876510101', 'c1@example.com', 'Portrait', 'A3', 'Received', '5000', '2000', 'Yes', '3000', 'No', '400', '2026-12-30',
    '12 Rose Street, Chennai, Tamil Nadu, 600001', 'India', '150', 'Black', 'DTDC', 'D123']);
  world([order(2, { created_at: '2026-12-17T09:05:00+05:30' })]);
  const bare = parseCsv((await exportOf()).sent)[1];
  assert.deepEqual([bare[10], bare[12], bare[15], bare[2]], ['No', 'No', '', 'Customer 2'], 'nothing paid, no address: No, No and an empty address');
});

test('the file name is the month when a month is chosen, and today\'s India date otherwise (not the UTC date)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: ist('2026-12-18T01:00:00') });         // still 17 Dec in UTC
  world();
  assert.equal((await exportOf()).headers['content-disposition'], 'attachment; filename=orders-2026-12-18.csv');
  assert.equal((await exportOf({ month: '2026-11' })).headers['content-disposition'], 'attachment; filename=orders-2026-11.csv');
  assert.equal((await exportOf({ month: '2026-13' })).headers['content-disposition'], 'attachment; filename=orders-2026-12-18.csv', 'a month that does not exist is ignored');
});

test('choosing a month gives only that India month\'s orders', async () => {
  world();
  assert.deepEqual(codes(await exportOf({ month: '2026-12' })).sort(), ['KKA-2001', 'KKA-2002', 'KKA-2006']);
  assert.deepEqual(codes(await exportOf({ month: '2026-11' })), ['KKA-2003']);
  assert.deepEqual(codes(await exportOf({ month: '2026-10' })), ['KKA-2004']);
  const none = await exportOf({ month: '2026-09' });
  assert.deepEqual(parseCsv(none.sent), [HEAD], 'a month with no orders is just the header row');
  assert.ok(none.sent.startsWith('\ufeff"Order ID"'));
});

test('a month is an India month: 00:30 on 1 December in India is December, 23:30 on 30 November is November', async () => {
  world();
  const dec = parseCsv((await exportOf({ month: '2026-12' })).sent).slice(1);
  assert.ok(dec.some((r) => r[0] === 'KKA-2002' && r[1] === '2026-12-01 00:30'));
  assert.ok(!codes(await exportOf({ month: '2026-11' })).includes('KKA-2002'));
  assert.ok(codes(await exportOf({ month: '2026-11' })).includes('KKA-2003'));
  assert.ok(!codes(await exportOf({ month: '2026-12' })).includes('KKA-2003'));
});

test('a month works together with the search box, the status and the Dashboard card', async () => {
  world();
  assert.deepEqual(codes(await exportOf({ month: '2026-12', status: 'Confirmed' })), ['KKA-2002']);
  assert.deepEqual(codes(await exportOf({ month: '2026-12', q: 'meena' })), ['KKA-2006'], 'search is not case sensitive');
  assert.deepEqual(codes(await exportOf({ month: '2026-11', q: 'meena' })), []);
  assert.deepEqual(codes(await exportOf({ q: 'KKA-2004' })), ['KKA-2004'], 'by order number');
  assert.deepEqual(codes(await exportOf({ q: 'c3@example' })), ['KKA-2003'], 'by e-mail');
  assert.deepEqual(codes(await exportOf({ q: '9876510106' })), ['KKA-2006'], 'by phone');
  assert.deepEqual(codes(await exportOf({ status: 'Received' })).sort(), ['KKA-2001', 'KKA-2003', 'KKA-2005', 'KKA-2006']);
  assert.deepEqual(codes(await exportOf({ show: 'ship' })), ['KKA-2004'], 'the Dashboard card "ready to pack or send"');
  assert.deepEqual(codes(await exportOf({ show: 'ship', month: '2026-10' })), ['KKA-2004']);
  assert.deepEqual(codes(await exportOf({ show: 'ship', month: '2026-12' })), []);
  assert.deepEqual(codes(await exportOf({ q: '.*' })), [], 'a search is plain text, not a pattern');
  assert.deepEqual(codes(await exportOf({ q: '  meena  ', month: '2026-12' })), ['KKA-2006'], 'spaces around the search are ignored');
  assert.equal((await listOf({ q: '  meena ' })).rendered.data.q, 'meena');
});

test('the Dashboard "money still to collect" card downloads the same orders it lists, using the payments ledger', async () => {
  world([order(1, { created_at: '2026-12-17T09:00:00+05:30', estimated_price: 5000 }), order(2, { created_at: '2026-12-16T09:00:00+05:30', estimated_price: 5000 })]);
  mongo.seed('payment_transactions', [{ _id: 't1', order_id: 'o1', type: 'payment', amount_minor: 500000 }]);
  const listed = (await listOf({ show: 'unpaid' })).rendered.data.orders.map((o) => o.order_code);
  assert.deepEqual(listed, ['KKA-2002'], 'order 1 is fully paid by the ledger');
  assert.deepEqual(codes(await exportOf({ show: 'unpaid' })), listed);
});

test('the file lists exactly what the page lists, for every way of searching', async () => {
  world();
  const queries = [{}, { month: '2026-12' }, { month: '2026-11' }, { status: 'Received' }, { status: 'Received', month: '2026-12' }, { q: 'customer' }, { q: 'meena', month: '2026-12' }, { show: 'ship' },
    { month: '2026-09' }, { sort: 'oldest' }, { sort: 'oldest', month: '2026-12' }, { month: '2026-13' }, { show: 'nonsense' }, { status: 'Shipped' }];
  for (const query of queries) {
    const page = (await listOf(query)).rendered.data, file = await exportOf(query);
    assert.deepEqual(codes(file), page.orders.map((o) => o.order_code), JSON.stringify(query));
    assert.equal(parseCsv(file.sent).length - 1, page.totalMatching, JSON.stringify(query));
  }
});

test('the order of the rows follows the page: newest first, or oldest first when asked', async () => {
  world();
  const dated = (r) => codes(r).filter((c) => c !== 'KKA-2005');
  assert.deepEqual(dated(await exportOf({ sort: 'oldest' })), ['KKA-2004', 'KKA-2003', 'KKA-2002', 'KKA-2006', 'KKA-2001']);
  assert.deepEqual(dated(await exportOf({ sort: 'newest' })), ['KKA-2001', 'KKA-2006', 'KKA-2002', 'KKA-2003', 'KKA-2004']);
  assert.deepEqual(dated(await exportOf({ sort: 'sideways' })), ['KKA-2001', 'KKA-2006', 'KKA-2002', 'KKA-2003', 'KKA-2004'], 'anything else means newest first');
  assert.equal((await listOf({ sort: 'sideways' })).rendered.data.sort, 'newest'); assert.equal((await listOf({ sort: ['oldest'] })).rendered.data.sort, 'newest'); assert.equal((await listOf({ sort: 'oldest' })).rendered.data.sort, 'oldest'); assert.equal((await listOf()).rendered.data.sort, 'newest');
});

test('a name that starts like a spreadsheet formula is defused, and commas, quotes and line breaks stay inside their cell', async () => {
  world([order(1, { created_at: '2026-12-17T09:00:00+05:30', name: '=HYPERLINK("http://x.test","click")', email: '+a@b.test', phone: '@sum', address_line: 'Flat 4, "Rose" Apts\nSecond street', city: 'Chennai' })]);
  const row = parseCsv((await exportOf()).sent)[1];
  assert.equal(row[2], '\'=HYPERLINK("http://x.test","click")'); assert.equal(row[4], '\'+a@b.test'); assert.equal(row[3], '\'@sum');
  assert.equal(row[15], 'Flat 4, "Rose" Apts\nSecond street, Chennai'); assert.equal(row.length, HEAD.length);
});

test('only the admin can download: a visitor is sent to the login page and nothing is given', async () => {
  world();
  const r = await exportOf({}, {});
  assert.match(String(r.redirected), /\/admin\/login/); assert.equal(r.sent, null);
});

// ---------------------------------------------------------------- nothing odd in the address bar gets through
test('tricks in the address bar are ignored: they never reach the database and never change what is shown', async () => {
  world();
  const every = codes(await exportOf()).sort();
  assert.equal(every.length, 6);
  const tricks = [{ status: { $ne: 'Received' } }, { q: { $regex: '.*' } }, { q: ['a', 'b'] }, { status: ['Received', 'Confirmed'] }, { month: ['2026-12', '2026-11'] }, { month: ['2026-12'] }, { month: { $gt: '' } }, { show: ['ship'] },
    { show: 'constructor' }, { show: '__proto__' }, { show: 'toString' }, { show: 'hasOwnProperty' }, { sort: ['oldest'] }, { month: '2026-12 ' }, { month: '2026-12\n' }, { month: '2026-1' }, { month: '2026-00' }, { month: '2026-13' }, { month: 'abc' }];
  for (const query of tricks) {
    assert.deepEqual(codes(await exportOf(query)).sort(), every, 'file: ' + JSON.stringify(query));
    const page = await listOf(query);
    assert.equal(page.rendered.view, 'admin/orders', 'page: ' + JSON.stringify(query));
    assert.equal(page.rendered.data.totalMatching, 6, 'page: ' + JSON.stringify(query));
    assert.equal(page.rendered.data.showText, '', 'no strange wording above the list: ' + JSON.stringify(query));
  }
});

// ---------------------------------------------------------------- the page: month box and download button
test('the page offers the months that have orders and keeps the one you chose', async () => {
  world();
  let d = (await listOf()).rendered.data;
  assert.deepEqual(d.months.map((m) => [m.key, m.label, m.count]), [['2026-12', 'December 2026', 3], ['2026-11', 'November 2026', 1], ['2026-10', 'October 2026', 1]]);
  assert.equal(d.month, ''); assert.equal(d.totalMatching, 6);
  d = (await listOf({ month: '2026-12' })).rendered.data;
  assert.equal(d.month, '2026-12'); assert.equal(d.totalMatching, 3); assert.equal(d.showText, 'placed in December 2026'); assert.deepEqual(d.orders.map((o) => o.order_code).sort(), ['KKA-2001', 'KKA-2002', 'KKA-2006']);
  assert.equal(d.months.length, 3, 'the list of months is for all orders, not only the ones shown');
  d = (await listOf({ month: '2027-05' })).rendered.data;
  assert.equal(d.months[0].key, '2027-05'); assert.equal(d.months[0].count, 0); assert.equal(d.totalMatching, 0);
});

test('the status counts on the page are still for all orders, and the month list needs each order\'s date', async () => {
  world();
  const d = (await listOf({ month: '2026-11' })).rendered.data;
  assert.equal(d.statusTotals.all, 6); assert.equal(d.statusTotals.Received, 4); assert.equal(d.statusTotals.Confirmed, 1); assert.equal(d.statusTotals['Customer Confirmed'], 1);
  assert.match(read('routes/admin/orders.js'), /db\.find\('orders', \{\}, \{ created_at: -1 \}, 0, \{ status: 1, created_at: 1 \}\)/, 'the real database is asked for the date too');
});

function drawOrders(locals) {
  const src = read('views/admin/orders.ejs').replace(/<%- include\('partials\/(sidebar|page-help)'\) %>/g, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-orders-'));
  const f = path.join(dir, 'page.ejs'); fs.writeFileSync(f, src);
  const base = { orders: [], q: '', status: '', sort: 'newest', show: '', month: '', showText: '', statuses: ['Received', 'Confirmed'], statusTotals: { all: 0, Received: 0, Confirmed: 0 }, months: [], page: 1, pages: 1, totalMatching: 0, notice: '', noticeWarn: false };
  try { return render(f, Object.assign(base, locals)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const MONTHS = [{ key: '2026-12', label: 'December 2026', count: 3 }, { key: '2026-11', label: 'November 2026', count: 1 }];

test('the Month box: "All months" first, then each month with its count, the chosen one selected', () => {
  const none = drawOrders({ months: MONTHS });
  const box = /<select name="month" aria-label="Month placed">([\s\S]*?)<\/select>/.exec(none);
  assert.ok(box, 'a Month box');
  assert.deepEqual([...box[1].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1], m[2]]), [['', 'All months'], ['2026-12', 'December 2026 (3)'], ['2026-11', 'November 2026 (1)']]);
  assert.ok(!/<option[^>]* selected/.test(box[1].split('</option>')[0]), 'All months is not selected when a month is');
  assert.equal((box[1].match(/ selected/g) || []).length, 0, 'nothing chosen: no month is marked');
  const chosen = /<select name="month"[^>]*>([\s\S]*?)<\/select>/.exec(drawOrders({ months: MONTHS, month: '2026-11' }))[1];
  assert.ok(/<option value="2026-11" selected>November 2026 \(1\)<\/option>/.test(chosen) && (chosen.match(/ selected/g) || []).length === 1);
  assert.ok(!/<input type="hidden" name="month"/.test(drawOrders({ months: MONTHS, month: '2026-11' })), 'the month is chosen in the box, not carried in a hidden field');
  assert.ok(/<input type="hidden" name="show" value="ship">/.test(drawOrders({ months: MONTHS, show: 'ship' })), 'a Dashboard card is still carried along');
  assert.ok(!/name="show"/.test(none));
});

test('the Download button says how many orders it will hold and carries every filter, the month too', () => {
  const link = (html) => /<a class="btn btn-ghost btn-sm" href="(\/admin\/orders\/export[^"]*)">([^<]*)<\/a>/.exec(html);
  assert.deepEqual(link(drawOrders({ totalMatching: 6 })).slice(1), ['/admin/orders/export', '⬇ Download CSV (6 orders)']);
  assert.equal(link(drawOrders({ totalMatching: 1 }))[2], '⬇ Download CSV (1 order)');
  assert.equal(link(drawOrders({ totalMatching: 0 }))[2], '⬇ Download CSV (0 orders)');
  const filtered = link(drawOrders({ totalMatching: 3, month: '2026-12', status: 'Received', q: 'meena', show: 'ship', sort: 'oldest', page: 2 }));
  const qs = new URLSearchParams(filtered[1].split('?')[1].replace(/&amp;/g, '&'));
  assert.deepEqual([...qs.entries()].sort(), [['month', '2026-12'], ['q', 'meena'], ['show', 'ship'], ['sort', 'oldest'], ['status', 'Received']], 'every filter, and not the page number');
});

test('the Orders page and its Month box are well formed and follow the admin rules', () => {
  const v = read('views/admin/orders.ejs');
  assert.deepEqual(ejsProblems(v), []); assert.ok(!/\sonclick=/.test(v));
  assert.match(v, /admin\.css\?v=5/);
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(/<select name="month"[\s\S]*?<\/select>/.exec(v)[0]), 'no fixed colours');
});

test('the list and the download use the one shared filter', () => {
  const src = read('routes/admin/orders.js');
  assert.equal((src.match(/await selectOrders\(req, res\)/g) || []).length, 2, 'the page and the download');
  assert.match(src, /app\.get\('\/admin\/orders\/export', requireAdmin, ah\(/);
  assert.match(src, /app\.get\('\/admin\/orders', requireAdmin, ah\(/);
  const helper = /async function selectOrders[\s\S]*?\n\}\n/.exec(src)[0];
  assert.ok(/typeof v === 'string'/.test(helper) && /hasOwnProperty\.call\(dashboard\.SHOW_LABELS/.test(helper), 'only plain text, and only real card names');
});
