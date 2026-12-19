// The admin Dashboard: every number, every card and every filter, checked against a small pretend shop whose answers were
// worked out by hand (see the comments next to each order).
//  - India time: the greeting, "today", this month and the 14-day chart follow India (UTC+5:30), not the server's clock
//  - money: a payment is counted ONCE even when it shows in the ledger and on the old "paid" tick; refunds come off; cancelled orders owe nothing
//  - every card's number equals the number of rows on the page it opens (the Orders page uses the same definitions)
//  - bad data never breaks the page (no NaN, no crash), and a shop with no orders shows a calm "all clear"
//  - the real /admin/dashboard and /admin/orders routes, run against a pretend database
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { createFakeMongo } = require('./fake-mongo');
const D = require('../services/dashboard');

const NOW = new Date('2026-12-06T14:06:00.000Z');          // Sunday 6 December 2026, 7:36 pm in India
const TODAY = '2026-12-06';
const iso = (s) => new Date(s).toISOString();
const STATUSES = ['Received', 'Confirmed', 'In Progress', 'Completed', 'Artwork Sent - Awaiting Confirmation', 'Customer Confirmed', 'Packing', 'Shipped', 'Delivered', 'Cancelled'];

// ---- the pretend shop: 12 orders, each one a different situation
function shopOrders() {
  const O = (n, o) => Object.assign({ id: 'o' + n, order_code: 'KKA-' + n, name: 'Customer ' + n, phone: '90000000' + String(n).padStart(2, '0'), art_type: 'Pencil Art', size: 'A3', status: 'Received', estimated_price: '2500', created_at: iso('2026-11-20T10:00:00Z') }, o);
  return [
    O(1, { status: 'Confirmed', flow_status: 'Advance Payment Verification', estimated_price: '4000', created_at: iso('2026-12-06T08:00:00Z') }),   // customer says they paid: you must check the bank
    O(2, { status: 'Confirmed', flow_status: 'Advance Payment Pending', estimated_price: '2500', created_at: iso('2026-12-05T11:00:00Z') }),        // advance asked on the UPI flow
    O(3, { status: 'In Progress', flow_status: 'Artwork in Production', advance_paid: true, estimated_price: '3000', due_date: '2026-12-04', expenses: '300', created_at: iso('2026-11-28T10:00:00Z') }), // paid 1500 in the ledger, 2 days late
    O(4, { status: 'Completed', flow_status: 'Balance Payment Pending', advance_paid: true, estimated_price: '3000', delivery_date: '2026-12-08', created_at: iso('2026-11-25T10:00:00Z') }), // paid 1500 in the ledger, balance asked
    O(5, { status: 'Received', estimated_price: '1800', created_at: iso('2026-12-06T05:00:00Z') }),                                                 // brand new
    O(6, { status: 'Confirmed', estimated_price: '1800', advance_amount: '900', advance_paid: false, created_at: iso('2026-12-04T10:00:00Z') }),  // old-style order, advance asked
    O(7, { status: 'Artwork Sent - Awaiting Confirmation', estimated_price: '2000', advance_amount: '1000', advance_paid: true, balance_amount: '1000', balance_paid: false, delivery_date: '2026-12-07', expenses: '250', created_at: iso('2026-11-22T10:00:00Z') }), // old-style: 1000 in, balance asked
    O(8, { status: 'Customer Confirmed', estimated_price: '2200', advance_amount: '1100', advance_paid: true, balance_amount: '1100', balance_paid: true, created_at: iso('2026-11-18T10:00:00Z') }),     // fully paid, ready to pack
    O(9, { status: 'Shipped', estimated_price: '2200', advance_amount: '1100', advance_paid: true, balance_amount: '1100', balance_paid: true, created_at: iso('2026-11-10T10:00:00Z') }),
    O(10, { status: 'Delivered', estimated_price: '1500', advance_amount: '750', advance_paid: true, balance_amount: '750', balance_paid: true, expenses: '200', created_at: iso('2026-11-05T10:00:00Z') }), // delivered, review not asked yet
    O(11, { status: 'Cancelled', estimated_price: '1500', advance_amount: '750', advance_paid: true, refunded_amount_minor: 75000, created_at: iso('2026-11-02T10:00:00Z') }),                              // paid 750, refunded 750
    O(12, { status: 'Received', quote_status: 'quote_requested', estimated_price: '', created_at: iso('2026-12-03T10:00:00Z') })                    // asked for a custom price
  ];
}
const LEDGER = [
  { order_id: 'o3', type: 'payment', amount_minor: 150000, created_at: iso('2026-11-30T10:00:00Z') },
  { order_id: 'o4', type: 'payment', amount_minor: 150000, created_at: iso('2026-12-02T10:00:00Z') },
  { order_id: 'o11', type: 'payment', amount_minor: 75000, created_at: iso('2026-11-03T10:00:00Z') },
  { order_id: 'o11', type: 'refund', amount_minor: 75000, created_at: iso('2026-11-05T10:00:00Z') }
];
const EXTRA = { pendingPayments: 1, unreadMessages: 3, pendingReviews: 2, pendingGallery: 0, failedEmails: 0, refundWork: 1, leadsDue: 1 };
const build = (over) => D.buildDashboard(Object.assign({ now: NOW, orders: shopOrders(), ledgerRows: LEDGER, statuses: STATUSES, extra: EXTRA }, over || {}));

// ================================================================== India time
test('India time: a moment late in the evening in UTC is already tomorrow in India', () => {
  assert.equal(D.istDay('2026-12-05T19:00:00Z'), '2026-12-06', '12:30 am in India');
  assert.equal(D.istDay('2026-12-05T18:29:00Z'), '2026-12-05', '11:59 pm in India');
  assert.equal(D.istDay('2026-12-05T18:30:00Z'), '2026-12-06', 'midnight in India');
});

test('India time: the month and the year roll over at India midnight', () => {
  assert.equal(D.istMonth('2026-11-30T19:00:00Z'), '2026-12', '1 Dec 12:30 am in India');
  assert.equal(D.istMonth('2026-12-31T18:30:00Z'), '2027-01');
  assert.equal(D.previousMonth('2027-01'), '2026-12');
  assert.equal(D.previousMonth('2026-12'), '2026-11');
});

test('India time: good morning / afternoon / evening follow the clock in India', () => {
  assert.equal(D.greeting('2026-12-05T18:30:00Z'), 'Good morning', 'midnight in India');
  assert.equal(D.greeting('2026-12-06T04:00:00Z'), 'Good morning', '9:30 am');
  assert.equal(D.greeting('2026-12-06T06:30:00Z'), 'Good afternoon', 'noon');
  assert.equal(D.greeting('2026-12-06T11:29:00Z'), 'Good afternoon', '4:59 pm');
  assert.equal(D.greeting('2026-12-06T11:30:00Z'), 'Good evening', '5:00 pm');
  assert.equal(D.greeting('2026-12-06T14:06:00Z'), 'Good evening');
});

test('India time: dates and times read the way you say them', () => {
  assert.equal(D.todayText(NOW), 'Sunday, 6 December 2026');
  assert.equal(D.istStamp('2026-12-06T14:06:00Z'), '06 Dec 2026, 7:36 pm');
  assert.equal(D.istStamp('2026-12-06T06:30:00Z'), '06 Dec 2026, 12:00 pm');
  assert.equal(D.istStamp('2026-12-06T18:30:00Z'), '07 Dec 2026, 12:00 am');
  assert.equal(D.istStamp('not a date'), '');
  assert.equal(D.istDay('not a date'), '');
  assert.equal(D.addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(D.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(D.daysBetween('2026-12-06', '2026-12-04'), -2);
  assert.equal(D.monthName('2026-12'), 'December 2026');
  assert.equal(D.monthName('2026-13'), '', 'not a real month');
  assert.equal(D.shortDay('2026-12-06'), '06 Dec');
});

test('India time: a delivery date is described from today ("2 days late", "Tomorrow", "in 4 days")', () => {
  assert.equal(D.dueWords('2026-12-06', TODAY), 'Today');
  assert.equal(D.dueWords('2026-12-07', TODAY), 'Tomorrow');
  assert.equal(D.dueWords('2026-12-05', TODAY), 'Yesterday');
  assert.equal(D.dueWords('2026-12-04', TODAY), '2 days late');
  assert.equal(D.dueWords('2026-12-10', TODAY), 'in 4 days');
  assert.equal(D.dueWords('2026-12-25', TODAY), '25 Dec');
  assert.equal(D.dueWords('', TODAY), '');
});

test('India time: the whole Dashboard follows India, also just after midnight and on 1 January', () => {
  const lateNight = D.buildDashboard({ now: new Date('2026-12-05T19:00:00Z'), orders: [], ledgerRows: [], statuses: [], extra: {} });
  assert.equal(lateNight.today, '2026-12-06');
  assert.equal(lateNight.greeting, 'Good morning');
  assert.equal(lateNight.todayText, 'Sunday, 6 December 2026');
  assert.equal(lateNight.days[13].key, '2026-12-06');

  const orders = [
    { id: 'a', order_code: 'A', status: 'Received', created_at: '2026-12-31T18:30:00Z' },   // 1 Jan 00:00 in India
    { id: 'b', order_code: 'B', status: 'Received', created_at: '2026-12-31T18:29:00Z' },   // 31 Dec 23:59 in India
    { id: 'c', order_code: 'C', status: 'Received', created_at: '2026-12-10T10:00:00Z' }
  ];
  const ny = D.buildDashboard({ now: new Date('2026-12-31T20:00:00Z'), orders, ledgerRows: [], statuses: [], extra: {} });   // 1:30 am on 1 Jan 2027 in India
  assert.equal(ny.month.key, '2027-01');
  assert.equal(ny.month.lastKey, '2026-12');
  assert.equal(ny.month.label, 'January 2027');
  assert.equal(ny.month.orders, 1, 'only order A was placed in January in India');
  assert.equal(ny.month.lastOrders, 2, 'B and C were placed in December');
});

// ================================================================== money
const led = (rows) => D.ledgerIndex(rows);

test('money: what the ledger recorded is what was received', () => {
  const m = D.moneyOf({ id: 'x', estimated_price: '2000', status: 'Confirmed' }, led([{ order_id: 'x', type: 'payment', amount_minor: 150000 }])['x']);
  assert.deepEqual([m.price, m.paid, m.received, m.toCollect], [2000, 1500, 1500, 500]);
});

test('money: the old "advance paid" tick counts too, when there is no ledger row', () => {
  const m = D.moneyOf({ id: 'x', estimated_price: '2000', advance_amount: '1000', advance_paid: true, status: 'Confirmed' }, undefined);
  assert.deepEqual([m.received, m.toCollect], [1000, 1000]);
});

test('money: the same payment in the ledger AND on the old tick is counted once, not twice', () => {
  const o = { id: 'x', estimated_price: '2000', advance_amount: '1000', advance_paid: true, status: 'Confirmed' };
  const m = D.moneyOf(o, led([{ order_id: 'x', type: 'payment', amount_minor: 100000 }])['x']);
  assert.equal(m.received, 1000);
  assert.equal(m.toCollect, 1000);
});

test('money: the old "balance paid" tick never wrote a ledger row, so the larger of the two is used', () => {
  const o = { id: 'x', estimated_price: '2000', advance_amount: '1000', advance_paid: true, balance_amount: '1000', balance_paid: true, status: 'Shipped' };
  const m = D.moneyOf(o, led([{ order_id: 'x', type: 'payment', amount_minor: 100000 }])['x']);
  assert.equal(m.received, 2000);
  assert.equal(m.toCollect, 0);
});

test('money: refunds come off, whether they are in the ledger or only noted on the order', () => {
  const a = D.moneyOf({ id: 'x', estimated_price: '1000', status: 'Cancelled' }, led([{ order_id: 'x', type: 'payment', amount_minor: 100000 }, { order_id: 'x', type: 'refund', amount_minor: 40000 }])['x']);
  assert.equal(a.received, 600);
  const b = D.moneyOf({ id: 'y', estimated_price: '1000', advance_amount: '1000', advance_paid: true, refunded_amount_minor: 40000, status: 'Confirmed' }, undefined);
  assert.equal(b.received, 600);
  assert.equal(b.refunded, 400);
  const both = D.moneyOf({ id: 'z', estimated_price: '1000', refunded_amount_minor: 40000, status: 'Confirmed' }, led([{ order_id: 'z', type: 'payment', amount_minor: 100000 }, { order_id: 'z', type: 'refund', amount_minor: 40000 }])['z']);
  assert.equal(both.refunded, 400, 'the same refund in both places is not taken off twice');
  assert.equal(both.received, 600);
});

test('money: a cancelled order owes nothing, and an overpaid order never shows a negative amount to collect', () => {
  assert.equal(D.moneyOf({ id: 'x', estimated_price: '1500', status: 'Cancelled' }, undefined).toCollect, 0);
  const over = D.moneyOf({ id: 'x', estimated_price: '1000', advance_amount: '1500', advance_paid: true, status: 'Confirmed' }, undefined);
  assert.equal(over.toCollect, 0);
  assert.equal(over.received, 1500);
  assert.equal(D.moneyOf({ id: 'x', estimated_price: '1000', refunded_amount_minor: 999999, status: 'Confirmed' }, undefined).received, 0, 'received never goes below zero');
});

test('money: missing or odd amounts count as zero (never NaN)', () => {
  const m = D.moneyOf({ id: 'x', estimated_price: 'abc', advance_amount: null, advance_paid: true, expenses: '' }, undefined);
  assert.deepEqual([m.price, m.paid, m.received, m.toCollect, m.expenses], [0, 0, 0, 0, 0]);
});

test('money: the Dashboard totals match the hand-worked answers', () => {
  const d = build();
  // received: 1500 (o3) + 1500 (o4) + 1000 (o7) + 2200 (o8) + 2200 (o9) + 1500 (o10) + 0 (o11: paid 750, refunded 750)
  // to collect: 4000 + 2500 + 1500 + 1500 + 1800 + 1800 + 1000 (o8 to o12 owe nothing; o12 has no price yet)
  // expenses: 300 + 250 + 200
  assert.deepEqual(d.money, { received: 9900, toCollect: 14100, expenses: 750, profit: 9150, unpaidOrders: 7 });
});

test('money: this month and last month, with refunds taken off and old ticks counted in the month the order was placed', () => {
  const d = build();
  assert.equal(d.month.key, '2026-12');
  assert.equal(d.month.label, 'December 2026');
  assert.equal(d.month.orders, 5);              // o1, o2, o5, o6, o12
  assert.equal(d.month.lastOrders, 7);          // o3, o4, o7, o8, o9, o10, o11
  assert.equal(d.month.received, 1500);         // o4's payment on 2 Dec
  assert.equal(d.month.lastReceived, 8400);     // o3 1500 + o11 (750 in, 750 out) + old ticks of o7 1000, o8 2200, o9 2200, o10 1500
  assert.equal(d.month.ordersDelta.text, '▼ 29% vs last month');
  assert.equal(d.month.ordersDelta.cls, 'down');
  assert.equal(d.month.receivedDelta.text, '▼ 82% vs last month');
  assert.deepEqual(D.monthDelta(5, 0), { text: 'New this month', cls: '' });
  assert.deepEqual(D.monthDelta(0, 0), { text: '', cls: '' });
  assert.equal(D.monthDelta(10, 5).text, '▲ 100% vs last month');
});

// ================================================================== definitions
test('which payment is being asked for: the UPI flow and the older orders', () => {
  const ask = (o) => D.paymentAsked(Object.assign({ status: 'Confirmed' }, o));
  assert.equal(ask({ flow_status: 'Advance Payment Pending' }), 'advance');
  assert.equal(ask({ flow_status: 'Balance Payment Pending' }), 'balance');
  assert.equal(ask({ flow_status: 'Payment Rejected', rejected_stage: 'balance' }), 'balance');
  assert.equal(ask({ flow_status: 'Payment Rejected' }), 'advance');
  assert.equal(ask({ flow_status: 'Advance Payment Verification' }), '', 'already paid, you check it: nothing is being asked of the customer');
  assert.equal(ask({ flow_status: 'Fully Paid' }), '');
  assert.equal(ask({ advance_amount: '500', advance_paid: false }), 'advance');
  assert.equal(ask({ advance_amount: '500', advance_paid: true, balance_amount: '500', balance_paid: false }), 'balance');
  assert.equal(ask({ advance_amount: '500', advance_paid: true, balance_amount: '500', balance_paid: true }), '');
  assert.equal(ask({}), '');
  assert.equal(ask({ status: 'Delivered', flow_status: 'Balance Payment Pending' }), '', 'a closed order asks for nothing');
  assert.equal(ask({ status: 'Cancelled', advance_amount: '500', advance_paid: false }), '');
});

test('running late: only paid orders in production, past their date (today is not late; sent, delivered and cancelled never are)', () => {
  const late = (o) => D.productionOverdue(Object.assign({ status: 'In Progress', advance_paid: true }, o), TODAY);
  assert.equal(late({ due_date: '2026-12-05' }), true);
  assert.equal(late({ due_date: '2026-12-06' }), false, 'due today');
  assert.equal(late({ due_date: '2026-12-07' }), false);
  assert.equal(late({ delivery_date: '2026-12-01' }), true, 'the customer date is used when you set none');
  assert.equal(late({ due_date: '2026-12-10', delivery_date: '2026-12-01' }), false, 'your own date wins');
  assert.equal(late({ due_date: '2026-12-05', advance_paid: false }), false, 'not started until the advance is paid');
  assert.equal(late({ due_date: '2026-12-05', status: 'Shipped' }), false);
  assert.equal(late({ due_date: '2026-12-05', status: 'Delivered' }), false);
  assert.equal(late({ due_date: '2026-12-05', status: 'Cancelled' }), false);
  assert.equal(late({ due_date: '2026-12-05', order_type: 'original' }), false, 'ready-made artworks have no production');
  assert.equal(late({}), false, 'no date, not late');
});

test('follow-up: the most urgent reason wins', () => {
  const f = (o) => D.followUpOf(Object.assign({ status: 'Confirmed' }, o), TODAY);
  assert.equal(f({ flow_status: 'Advance Payment Verification', advance_paid: true, due_date: '2026-12-01' }).rank, 1, 'payment to check beats everything');
  assert.equal(f({ flow_status: 'Advance Payment Verification' }).href, '/admin/payment-verification');
  assert.equal(f({ status: 'In Progress', advance_paid: true, due_date: '2026-12-01', flow_status: 'Balance Payment Pending' }).rank, 2, 'late beats a pending payment');
  assert.equal(f({ flow_status: 'Advance Payment Pending' }).rank, 3);
  assert.equal(f({ flow_status: 'Balance Payment Pending' }).rank, 4);
  assert.equal(f({ status: 'Artwork Sent - Awaiting Confirmation' }).rank, 5);
  const soon = f({ status: 'In Progress', advance_paid: true, due_date: '2026-12-09' });
  assert.equal(soon.rank, 6);
  assert.equal(soon.reason, 'Delivery due in 3 days');
  assert.equal(f({ status: 'In Progress', advance_paid: true, due_date: '2026-12-10' }), null, 'more than 3 days away: not yet');
  assert.equal(f({ status: 'Delivered', flow_status: 'Balance Payment Pending' }), null);
  assert.equal(f({ status: 'Cancelled' }), null);
  assert.equal(f({}), null);
});

// ================================================================== the whole page, worked out by hand
test('Dashboard: the "What needs you today" cards show the right numbers, most urgent first, and quiet ones are tucked away', () => {
  const d = build();
  assert.deepEqual(d.hot.map((c) => c.key + ':' + c.n), [
    'verify:1', 'new:2', 'quotes:1', 'advance:2', 'making:1', 'late:1', 'approval:1', 'balance:2', 'ship:1', 'way:1', 'review:1', 'refunds:1', 'messages:3', 'reviews:2', 'leads:1'
  ]);
  assert.deepEqual(d.quiet.map((c) => c.key), ['vouchers', 'parcels-late', 'photos', 'emails']);
  assert.equal(d.allClear, false);
  assert.equal(d.hot.length + d.quiet.length, d.cards.length);
});

test('Dashboard: orders that need follow-up are listed urgent first, then by delivery date, with a total', () => {
  const d = build();
  assert.deepEqual(d.followUp.map((f) => f.order_code + ' ' + f.reason), [
    'KKA-1 Payment waiting for you to check',
    'KKA-3 Delivery date has passed',
    'KKA-2 Advance payment pending',
    'KKA-6 Advance payment pending',
    'KKA-7 Balance payment pending',          // due 7 Dec comes before
    'KKA-4 Balance payment pending'           // due 8 Dec
  ]);
  assert.equal(d.followUpTotal, 6);
  assert.equal(d.followUp[0].href, '/admin/payment-verification', 'a payment to check opens the checking page');
  assert.equal(d.followUp[1].href, '/admin/orders?q=KKA-3');
});

test('Dashboard: "coming up" lists open orders that have a date, soonest first, and says how late or soon', () => {
  const d = build();
  assert.deepEqual(d.upcoming.map((u) => [u.order_code, u.when, u.late]), [['KKA-3', '2 days late', true], ['KKA-7', 'Tomorrow', false], ['KKA-4', 'in 2 days', false]]);
  assert.equal(d.upcomingTotal, 3);
});

test('Dashboard: the 14-day chart and the status bars add up', () => {
  const d = build();
  assert.equal(d.days.length, 14);
  assert.equal(d.days[13].key, '2026-12-06');
  assert.equal(d.days[0].key, '2026-11-23');
  assert.equal(d.days[13].count, 2, 'o1 and o5 were placed today');
  assert.equal(d.days.find((x) => x.key === '2026-12-05').count, 1);
  assert.equal(d.maxDay, 2);
  assert.equal(d.statusCounts.reduce((s, x) => s + x.count, 0), 12, 'every order is in exactly one status bar');
  assert.deepEqual(d.statusCounts.find((s) => s.status === 'Confirmed'), { status: 'Confirmed', count: 3 });
  assert.equal(d.totalOrders, 12);
  assert.equal(d.recent.length, 5);
  assert.deepEqual(d.recent.map((r) => r.order_code), ['KKA-1', 'KKA-5', 'KKA-2', 'KKA-6', 'KKA-12']);
  assert.equal(d.recent[0].placed, '06 Dec 2026, 1:30 pm');
});

// ================================================================== a card's number equals the rows on the page it opens
const queryOf = (href) => new URLSearchParams(href.split('?')[1] || '');

test('every card that opens the Orders list shows exactly as many rows as its number', () => {
  const orders = shopOrders();
  const d = build({ orders });
  const ctx = { today: TODAY, led: D.ledgerIndex(LEDGER) };
  let checked = 0;
  d.cards.forEach((c) => {
    if (!c.href.startsWith('/admin/orders?')) return;
    const q = queryOf(c.href);
    const rows = q.get('show')
      ? D.filterOrders(orders, { show: q.get('show') }, ctx).length
      : orders.filter((o) => o.status === q.get('status')).length;
    assert.equal(rows, c.n, c.key + ' says ' + c.n + ' but ' + c.href + ' shows ' + rows);
    checked += 1;
  });
  assert.ok(checked >= 8, 'checked ' + checked + ' cards');
});

test('the money cards and the follow-up list open lists with matching rows', () => {
  const orders = shopOrders();
  const d = build({ orders });
  const ctx = { today: TODAY, led: D.ledgerIndex(LEDGER) };
  assert.equal(D.filterOrders(orders, { show: 'unpaid' }, ctx).length, d.money.unpaidOrders, '"Still to collect" -> orders with money to collect');
  assert.equal(D.filterOrders(orders, { show: 'attention' }, ctx).length, d.followUpTotal, '"See all" in follow-up');
  assert.equal(D.filterOrders(orders, { month: d.month.key }, ctx).length, d.month.orders, '"Orders in December"');
  assert.equal(D.filterOrders(orders, { month: d.month.lastKey }, ctx).length, d.month.lastOrders);
  const withExpenses = D.filterOrders(orders, { show: 'expenses' }, ctx);
  assert.equal(withExpenses.reduce((s, o) => s + Number(o.expenses), 0), d.money.expenses, '"Expenses" -> the orders that add up to it');
  assert.equal(D.filterOrders(orders, { show: 'overdue' }, ctx).length, d.cards.find((c) => c.key === 'late').n);
});

test('the Orders list filters: a word it does not know shows everything, a month must be a real month', () => {
  const orders = shopOrders();
  const ctx = { today: TODAY, led: D.ledgerIndex(LEDGER) };
  assert.equal(D.filterOrders(orders, { show: 'nonsense' }, ctx).length, 12);
  assert.equal(D.filterOrders(orders, { show: '' }, ctx).length, 12);
  assert.equal(D.filterOrders(orders, { month: '2026-13' }, ctx).length, 12, 'an impossible month is ignored');
  assert.equal(D.filterOrders(orders, { show: 'unpaid', month: '2026-12' }, ctx).length, 4, 'both filters together: o1, o2, o5, o6');
  assert.equal(D.showLabel('unpaid', '2026-12'), 'orders with money still to collect, placed in December 2026');
  assert.equal(D.showLabel('', ''), '');
  assert.equal(D.showLabel('nonsense', '2026-13'), '');
  Object.keys(D.SHOW_LABELS).forEach((k) => assert.ok(D.showLabel(k, '').length > 10, k + ' has words'));
});

// ================================================================== bad data and an empty shop
function everyNumberIsFinite(value, where) {
  if (typeof value === 'number') assert.ok(Number.isFinite(value), where + ' is ' + value);
  else if (Array.isArray(value)) value.forEach((v, i) => everyNumberIsFinite(v, where + '[' + i + ']'));
  else if (value && typeof value === 'object' && !(value instanceof Date)) Object.keys(value).forEach((k) => { if (k !== 'order') everyNumberIsFinite(value[k], where + '.' + k); });
}

test('a shop with no orders shows a calm all-clear, with every number a real number', () => {
  const d = D.buildDashboard({ now: NOW, orders: [], ledgerRows: [], statuses: STATUSES, extra: {} });
  assert.equal(d.allClear, true);
  assert.equal(d.hot.length, 0);
  assert.equal(d.quiet.length, d.cards.length);
  assert.deepEqual(d.money, { received: 0, toCollect: 0, expenses: 0, profit: 0, unpaidOrders: 0 });
  assert.equal(d.maxDay, 1, 'no divide-by-zero in the chart');
  assert.equal(d.maxStatus, 1);
  assert.deepEqual(d.statusCounts, []);
  assert.deepEqual([d.followUp.length, d.upcoming.length, d.recent.length, d.days.length], [0, 0, 0, 14]);
  assert.equal(d.month.ordersDelta.text, '');
  everyNumberIsFinite(d, 'd');
});

test('odd data in an order never crashes the page or makes a NaN', () => {
  const weird = [
    { id: 'w1', order_code: 'W1', status: 'Received', estimated_price: 'abc', advance_amount: null, advance_paid: true, created_at: 'not a date', due_date: 'soon', expenses: '' },
    { id: 'w2' },
    { id: 'w3', order_code: 'W3', status: 'Cancelled', estimated_price: '1000', advance_paid: true, advance_amount: '500' },
    null && {}
  ].filter(Boolean);
  const d = D.buildDashboard({ now: NOW, orders: weird, ledgerRows: [{ order_id: 'w1', type: 'payment', amount_minor: 'abc' }, { type: 'payment', amount_minor: 100 }, null], statuses: STATUSES, extra: { pendingPayments: undefined, unreadMessages: null } });
  everyNumberIsFinite(d, 'd');
  assert.equal(d.money.received, 500, 'only the cancelled order carries a paid advance');
  assert.equal(d.days.reduce((s, x) => s + x.count, 0), 0, 'an order without a real date is not drawn on the chart');
  assert.equal(d.hot.find((c) => c.key === 'messages'), undefined);
});

// ================================================================== the real routes, against a pretend database
const mongo = createFakeMongo();
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload() { return { secure_url: 'https://res.cloudinary.com/x/image/upload/v1/y.png' }; }, async destroy() {} } } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(),
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  bcryptjs: { hash: async () => 'hash', compare: async () => false, hashSync: () => 'hash', compareSync: () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };
const failing = new Set();     // collections whose count() should fail, to prove one broken number cannot take the page down
const fakeDb = Object.assign({}, mongo.db, {
  async count(name, filter) { if (failing.has(name)) throw new Error('pretend failure in ' + name); return mongo.db.count(name, filter); },
  async deleteById() {}, async getArtTypes() { return []; }, async getSizes() { return []; }, async getOccasions() { return []; }, async getHowItWorks() { return []; }
});
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
for (const [mod, exp] of [['../mailer', { sendMail: () => Promise.resolve({ sent: true }), isConfigured: () => true }], ['../notify', { notifyOrder() {}, isConfigured: () => false }]]) {
  const p = require.resolve(mod); require.cache[p] = { id: p, filename: p, loaded: true, exports: exp };
}
const routes = {};
const app = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() {} };
require('../routes/admin/orders')(app);
require('../routes/admin/core')(app);

async function call(key, { query = {} } = {}) {
  const chain = routes[key];
  assert.ok(chain, 'route registered: ' + key);
  const req = { get: () => 'shop.test', protocol: 'https', params: {}, body: {}, query, headers: {}, ip: '1.1.1.1', originalUrl: key.split(' ')[1], session: { isAdmin: true, adminUser: 'kishor', csrfToken: 'tok' } };
  const out = { rendered: null, redirected: null };
  const res = { locals: { csrfToken: 'tok', settings: {} }, render(v, d) { out.rendered = { view: v, data: d }; }, redirect(u) { out.redirected = u; }, status() { return res; }, send() {} };
  for (const step of chain) {
    let nexted = false;
    await new Promise((resolve, reject) => {
      const next = (e) => { nexted = true; e ? reject(e) : resolve(); };
      let r; try { r = step(req, res, next); } catch (e) { return reject(e); }
      if (r && r.then) r.then(() => resolve(), reject); else if (!nexted) setImmediate(() => resolve());
    });
    if (out.rendered || out.redirected) break;
  }
  return out;
}

// Keep the clock still at 7:36 pm India time while a route runs (the routes ask for "now" themselves).
async function atNow(fn) {
  const RealDate = Date, t = NOW.getTime();
  class FrozenDate extends RealDate { constructor(...a) { if (a.length === 0) super(t); else super(...a); } static now() { return t; } }
  global.Date = FrozenDate;
  try { return await fn(); } finally { global.Date = RealDate; }
}

function world() {
  mongo.reset(); failing.clear();
  mongo.settings({ site_name: 'KKA' });
  mongo.seed('orders', shopOrders().map((o) => { const d = Object.assign({}, o, { _id: o.id }); delete d.id; return d; }));
  mongo.seed('payment_transactions', LEDGER.map((r, i) => Object.assign({ _id: 'p' + i }, r)));
  mongo.seed('manual_payments', [{ _id: 'm1', status: 'awaiting' }, { _id: 'm2', status: 'verified' }]);
  mongo.seed('messages', [{ _id: 'g1', read: false }, { _id: 'g2', read: false }, { _id: 'g3', read: false }, { _id: 'g4', read: true }]);
  mongo.seed('testimonials', [{ _id: 't1', approved: false }, { _id: 't2', approved: false }, { _id: 't3', approved: true }]);
  mongo.seed('refund_requests', [{ _id: 'r1', status: 'requested' }, { _id: 'r2', status: 'refunded' }]);
  mongo.seed('parcel_claims', [{ _id: 'pc1', status: 'closed' }]);
  mongo.seed('artworks', [1, 2, 3, 4, 5].map((n) => ({ _id: 'a' + n })));
  mongo.seed('customers', [{ _id: 'c1', wallet_balance: 400 }, { _id: 'c2', wallet_balance: 200 }, { _id: 'c3', wallet_balance: 0 }, { _id: 'c4' }]);
  mongo.seed('newsletter', [1, 2, 3, 4, 5, 6].map((n) => ({ _id: 'n' + n })));
  mongo.seed('leads', [
    { _id: 'l1', status: 'new', follow_up_date: '2026-12-06' },            // due today: counts
    { _id: 'l2', status: 'contacted', follow_up_date: '2026-12-20' },      // later: does not
    { _id: 'l3', status: 'converted', follow_up_date: '2026-12-01' },      // already a customer: does not
    { _id: 'l4', status: 'lost', follow_up_date: '2026-12-01' }
  ]);
  mongo.seed('offers', [{ _id: 'f1', title: 'Winter 10% off', active: true, created_at: iso('2026-12-01T00:00:00Z') }]);
  mongo.seed('coupons', [
    { _id: 'k1', code: 'LIVE', active: true, max_uses: 10, used_count: 3 },
    { _id: 'k2', code: 'USEDUP', active: true, max_uses: 5, used_count: 5 },
    { _id: 'k3', code: 'OLD', active: true, expires_at: '2026-12-05' },
    { _id: 'k4', code: 'OFF', active: false },
    { _id: 'k5', code: 'TODAY', active: true, expires_at: '2026-12-06' }
  ]);
}

test('route /admin/dashboard: puts the hand-worked numbers on the page', async () => {
  world();
  const r = await atNow(() => call('GET /admin/dashboard'));
  assert.equal(r.rendered.view, 'admin/dashboard');
  const { d, shop } = r.rendered.data;
  assert.deepEqual(d.money, { received: 9900, toCollect: 14100, expenses: 750, profit: 9150, unpaidOrders: 7 });
  assert.equal(d.greeting, 'Good evening');
  assert.equal(d.todayText, 'Sunday, 6 December 2026');
  assert.deepEqual(d.hot.map((c) => c.key + ':' + c.n), [
    'verify:1', 'new:2', 'quotes:1', 'advance:2', 'making:1', 'late:1', 'approval:1', 'balance:2', 'ship:1', 'way:1', 'review:1', 'refunds:1', 'messages:3', 'reviews:2', 'leads:1'
  ]);
  assert.deepEqual(shop, { artworks: 5, customers: 4, subscribers: 6, liveCoupons: 2, walletOwed: 600, offerTitle: 'Winter 10% off' });
});

test('route /admin/dashboard: a number that cannot be loaded shows 0 and the rest of the page still works', async () => {
  world();
  failing.add('messages'); failing.add('manual_payments');
  const realError = console.error; const logged = []; console.error = (...a) => logged.push(a.join(' '));
  let r;
  try { r = await atNow(() => call('GET /admin/dashboard')); } finally { console.error = realError; }
  const d = r.rendered.data.d;
  assert.equal(d.cards.find((c) => c.key === 'messages').n, 0);
  assert.equal(d.cards.find((c) => c.key === 'verify').n, 0);
  assert.equal(d.cards.find((c) => c.key === 'new').n, 2, 'the other cards are fine');
  assert.equal(d.money.received, 9900);
  assert.ok(logged.some((l) => /could not load a number/.test(l)), 'the problem is written to the log for you');
});

test('route /admin/dashboard: an empty shop opens without errors', async () => {
  mongo.reset(); failing.clear(); mongo.settings({ site_name: 'KKA' });
  const r = await atNow(() => call('GET /admin/dashboard'));
  const { d, shop } = r.rendered.data;
  assert.equal(d.allClear, true);
  assert.deepEqual(shop, { artworks: 0, customers: 0, subscribers: 0, liveCoupons: 0, walletOwed: 0, offerTitle: '' });
  everyNumberIsFinite(d, 'd');
});

test('route /admin/orders: each Dashboard link opens a list with exactly the rows its number promised', async () => {
  world();
  const { d } = (await atNow(() => call('GET /admin/dashboard'))).rendered.data;
  let checked = 0;
  for (const c of d.cards) {
    if (!c.href.startsWith('/admin/orders?')) continue;
    const q = Object.fromEntries(queryOf(c.href));
    const out = await atNow(() => call('GET /admin/orders', { query: q }));
    assert.equal(out.rendered.data.totalMatching, c.n, c.key + ' (' + c.href + ')');
    checked += 1;
  }
  assert.ok(checked >= 8);
  const rows = async (query) => (await atNow(() => call('GET /admin/orders', { query }))).rendered.data;
  assert.equal((await rows({ show: 'unpaid' })).totalMatching, d.money.unpaidOrders, 'Still to collect');
  assert.equal((await rows({ show: 'attention' })).totalMatching, d.followUpTotal, 'follow-up "See all"');
  assert.equal((await rows({ month: d.month.key })).totalMatching, d.month.orders, 'Orders in December');
  assert.equal((await rows({ show: 'expenses' })).totalMatching, 3);
});

test('route /admin/orders: tells you which filter is on, shows the right money on each order, and ignores nonsense', async () => {
  world();
  const get = async (query) => (await atNow(() => call('GET /admin/orders', { query }))).rendered.data;
  const unpaid = await get({ show: 'unpaid', month: '2026-12' });
  assert.equal(unpaid.show, 'unpaid');
  assert.equal(unpaid.month, '2026-12');
  assert.equal(unpaid.showText, 'orders with money still to collect, placed in December 2026');
  assert.equal(unpaid.totalMatching, 4);
  const o1 = unpaid.orders.find((o) => o.order_code === 'KKA-1');
  assert.equal(o1._money.toCollect, 4000);
  assert.equal(o1._placed, '06 Dec 2026, 1:30 pm', 'the time is India time');
  const all = await get({});
  assert.equal(all.totalMatching, 12);
  assert.equal(all.showText, '');
  const o3 = all.orders.find((o) => o.order_code === 'KKA-3');
  assert.deepEqual([o3._money.received, o3._money.toCollect], [1500, 1500], 'an order paid through the UPI ledger shows what was paid, not ₹0');
  const o7 = all.orders.find((o) => o.order_code === 'KKA-7');
  assert.deepEqual([o7._money.received, o7._money.toCollect], [1000, 1000], 'an older order shows its ticked advance');
  const junk = await get({ show: 'nonsense', month: '2026-13' });
  assert.equal(junk.totalMatching, 12);
  assert.equal(junk.show, '');
  assert.equal(junk.month, '');
});
