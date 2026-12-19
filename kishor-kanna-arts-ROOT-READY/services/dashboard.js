// What the admin Dashboard counts and shows.
//
// Why this file exists: every number on the Dashboard comes from ONE definition here, and the Orders page uses the
// very same definitions for its "show=" filters. So a card that says "3" opens a list of exactly 3 orders, and the
// money on the Dashboard is the same money you see on each order.
//
// Everything here is a plain function: no database, no clock of its own. The route hands in the data and "now",
// which keeps it easy to test. Dates and the greeting use INDIA time (UTC+5:30, no daylight saving) no matter where
// the server runs (Render's servers run in UTC, so a plain `new Date().getHours()` would say "good morning" at night).

'use strict';

const arrival = require('./arrival');       // pure date maths for "when should the parcel arrive" (no database, no clock of its own)
const backup = require('./backup');         // when a new backup is due (no database, no clock of its own)

const IST_OFFSET_MS = 330 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ------------------------------------------------------------------ India time
function toDate(v) {
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
// A Date shifted by +5:30, so its UTC getters read like an Indian wall clock.
function istShift(v) { const d = toDate(v); return d ? new Date(d.getTime() + IST_OFFSET_MS) : null; }
const istDay = (v) => { const s = istShift(v); return s ? s.toISOString().slice(0, 10) : ''; };          // '2026-12-06'
const istMonth = (v) => istDay(v).slice(0, 7);                                                              // '2026-12'
const istHour = (v) => { const s = istShift(v); return s ? s.getUTCHours() : 0; };

// A plain calendar date typed into a date box ('2026-12-10'); anything else gives ''.
function dayOnly(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '').trim());
  return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
}
function addDays(day, n) {
  const p = day.split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
}
function daysBetween(a, b) {                     // how many days from a to b (negative if b is earlier)
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}
const shortDay = (day) => day ? day.slice(8, 10) + ' ' + MONTHS[Number(day.slice(5, 7)) - 1] : '';            // '06 Dec'
const longDay = (day) => day ? shortDay(day) + ' ' + day.slice(0, 4) : '';                                      // '06 Dec 2026'
const isMonthKey = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));                                         // '2026-12' (not '2026-13')
function monthName(key) { return isMonthKey(key) ? MONTHS_LONG[Number(key.slice(5, 7)) - 1] + ' ' + key.slice(0, 4) : ''; } // 'December 2026'
const monthShort = (key) => key ? MONTHS[Number(key.slice(5, 7)) - 1] + ' ' + key.slice(2, 4) : '';                  // 'Dec 26'
function previousMonth(key) {
  const y = Number(key.slice(0, 4)), m = Number(key.slice(5, 7));
  return m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0');
}
function istStamp(v) {                                                                                          // '06 Dec 2026, 7:36 pm'
  const s = istShift(v);
  if (!s) return '';
  const h = s.getUTCHours(), mi = String(s.getUTCMinutes()).padStart(2, '0');
  return longDay(istDay(v)) + ', ' + ((h % 12) || 12) + ':' + mi + ' ' + (h < 12 ? 'am' : 'pm');
}
// '2026-12-06 19:36': India date and time written the way a spreadsheet reads them (used in the downloaded orders file).
function istDateTime(v) {
  const s = v === null ? null : istShift(v);
  return s ? istDay(v) + ' ' + String(s.getUTCHours()).padStart(2, '0') + ':' + String(s.getUTCMinutes()).padStart(2, '0') : '';
}
function greeting(now) { const h = istHour(now); return h < 12 ? 'Good morning' : (h < 17 ? 'Good afternoon' : 'Good evening'); }
function todayText(now) {
  const day = istDay(now), p = day.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()] + ', ' + p[2] + ' ' + MONTHS_LONG[p[1] - 1] + ' ' + p[0];
}
// "Today", "Tomorrow", "3 days late", "in 4 days" ... for a delivery date seen from today.
function dueWords(due, today) {
  if (!due) return '';
  const d = daysBetween(today, due);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  if (d < -1) return (-d) + ' days late';
  if (d <= 6) return 'in ' + d + ' days';
  return shortDay(due);
}

// ------------------------------------------------------------------ money
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const rs2 = (n) => Math.round(n * 100) / 100;

// The payment ledger (payment_transactions) grouped by order, in minor units (paise).
function ledgerIndex(rows) {
  const idx = {};
  (rows || []).forEach((r) => {
    if (!r || !r.order_id) return;
    const e = idx[r.order_id] || (idx[r.order_id] = { paid: 0, refunded: 0 });
    const amt = Number(r.amount_minor) || 0;
    if (r.type === 'refund') e.refunded += amt; else if (r.type === 'payment') e.paid += amt;
  });
  return idx;
}

// What was paid on the OLD screens (advance / balance "paid" ticks), in rupees.
const legacyPaidOf = (o) => (o.advance_paid ? num(o.advance_amount) : 0) + (o.balance_paid ? num(o.balance_amount) : 0);

// Money for one order, in rupees. Orders have been paid through three different doors over time: the payment ledger
// (UPI checks, Razorpay), and the older "advance paid / balance paid" ticks (the old balance tick never wrote a ledger
// row). Each door can only MISS a payment, never invent one, so the larger of the two is the best estimate and
// nothing is ever counted twice.
function moneyOf(o, led) {
  const price = rs2(num(o.estimated_price));
  const paid = Math.max(led ? led.paid / 100 : 0, legacyPaidOf(o));
  const refunded = Math.max(led ? led.refunded / 100 : 0, num(o.refunded_amount_minor) / 100);
  const received = rs2(Math.max(0, paid - refunded));
  const cancelled = o.status === 'Cancelled';
  return { price, paid: rs2(paid), refunded: rs2(refunded), received, toCollect: cancelled ? 0 : rs2(Math.max(0, price - received)), expenses: rs2(num(o.expenses)) };
}

// ------------------------------------------------------------------ one definition per idea
const isOpen = (o) => o.status !== 'Delivered' && o.status !== 'Cancelled';

// Which payment the customer is being asked for right now: 'advance', 'balance' or ''.
function paymentAsked(o) {
  if (!isOpen(o)) return '';
  const f = o.flow_status;
  if (f) {                                       // orders on the UPI payment workflow
    if (f === 'Advance Payment Pending') return 'advance';
    if (f === 'Balance Payment Pending') return 'balance';
    if (f === 'Payment Rejected') return o.rejected_stage === 'balance' ? 'balance' : 'advance';
    return '';
  }
  if (num(o.advance_amount) > 0 && !o.advance_paid) return 'advance';   // older orders
  if (num(o.balance_amount) > 0 && !o.balance_paid) return 'balance';
  return '';
}

// The day the order is due: your own due date from the Production Queue, else the customer's wanted date.
const dueOf = (o) => dayOnly(o.due_date) || dayOnly(o.delivery_date);

// The Production Queue page lists orders whose advance is paid and that are not sent yet. Same rule here.
const PRODUCTION_DONE = ['Delivered', 'Cancelled', 'Shipped'];
const inProduction = (o) => o.advance_paid === true && !PRODUCTION_DONE.includes(o.status) && o.order_type !== 'original';
const productionOverdue = (o, today) => { const d = dueOf(o); return inProduction(o) && !!d && d < today; };

// A parcel that was sent and is still not marked Delivered after the last day it was expected (services/arrival.js).
// ctx.rangeOf(order) gives the delivery days typed in Admin for that customer's country group ({ minDays, maxDays } or null);
// with none typed, a parcel counts as late after PARCEL_FALLBACK_DAYS. Without ctx.rangeOf and ctx.nowMs nothing is ever late, so a caller
// that has no delivery times (or no clock) simply sees no late parcels. Returns { last, daysLate, onWay, byFallback } or null.
const PARCEL_FALLBACK_DAYS = 14;
function parcelLate(o, ctx) {
  const c = ctx || {};
  if (!o || o.status !== 'Shipped' || typeof c.rangeOf !== 'function' || !Number.isFinite(c.nowMs)) return null;
  let range = null;
  try { range = c.rangeOf(o) || null; } catch (e) { range = null; }
  return arrival.overdue(arrival.shippedAtMs(o), range, c.nowMs, PARCEL_FALLBACK_DAYS);
}
const dayWord = (n) => n + (n === 1 ? ' day' : ' days');
// The short words shown on the Orders list: "3 days late (expected by 27 Dec)" or, with no delivery days typed, "On the way for 16 days".
function parcelWords(p) {
  if (!p) return '';
  return p.byFallback ? 'On the way for ' + dayWord(p.onWay) : dayWord(p.daysLate) + ' late (expected by ' + shortDay(p.last) + ')';
}

const toShip = (o) => o.status === 'Customer Confirmed' || o.status === 'Packing';
const toReview = (o) => o.status === 'Delivered' && !o.review_requested;
const PAYMENT_CHECK = ['Advance Payment Verification', 'Balance Payment Verification'];

// Why an order needs you, or null. Lower rank = more urgent.
function followUpOf(o, today, ctx) {
  if (!isOpen(o)) return null;
  if (PAYMENT_CHECK.includes(o.flow_status)) return { rank: 1, reason: 'Payment waiting for you to check', tone: 'danger', href: '/admin/payment-verification' };
  if (productionOverdue(o, today)) return { rank: 2, reason: 'Delivery date has passed', tone: 'danger' };
  const late = parcelLate(o, ctx);
  if (late) return { rank: 2, reason: late.byFallback ? 'Parcel has been on the way for ' + dayWord(late.onWay) : 'Parcel is ' + dayWord(late.daysLate) + ' late', tone: 'danger' };
  const asked = paymentAsked(o);
  if (asked === 'advance') return { rank: 3, reason: 'Advance payment pending', tone: 'warn' };
  if (asked === 'balance') return { rank: 4, reason: 'Balance payment pending', tone: 'warn' };
  if (o.status === 'Artwork Sent - Awaiting Confirmation') return { rank: 5, reason: 'Waiting for customer approval', tone: 'info' };
  const due = dueOf(o);
  if (due && due >= today && due <= addDays(today, 3) && !PRODUCTION_DONE.includes(o.status) && o.order_type !== 'original') {
    return { rank: 6, reason: 'Delivery due ' + dueWords(due, today).toLowerCase(), tone: 'warn' };
  }
  return null;
}

// ------------------------------------------------------------------ the Orders page "show=" filters
const SHOW_LABELS = {
  'advance-due': 'orders waiting for the advance payment',
  'balance-due': 'orders waiting for the balance payment',
  'unpaid': 'orders with money still to collect',
  'ship': 'orders ready to pack or send',
  'review': 'delivered orders where you have not asked for a review yet',
  'attention': 'orders that need a follow-up',
  'overdue': 'orders that are running late',
  'parcel-late': 'parcels past their expected arrival and not marked Delivered',
  'expenses': 'orders with expenses added'
};

function matchShow(show, o, ctx) {
  const c = ctx || {};
  switch (show) {
    case 'advance-due': return paymentAsked(o) === 'advance';
    case 'balance-due': return paymentAsked(o) === 'balance';
    case 'unpaid': return moneyOf(o, (c.led || {})[o.id]).toCollect > 0.5;
    case 'ship': return toShip(o);
    case 'review': return toReview(o);
    case 'attention': return !!followUpOf(o, c.today, c);
    case 'overdue': return productionOverdue(o, c.today);
    case 'parcel-late': return !!parcelLate(o, c);
    case 'expenses': return num(o.expenses) > 0;
    default: return true;                                    // unknown word: show everything rather than nothing
  }
}

// Words for the grey line above the Orders list when it was opened from a Dashboard card ('' when no filter).
function showLabel(show, month) {
  const parts = [];
  if (SHOW_LABELS[show]) parts.push(SHOW_LABELS[show]);
  if (isMonthKey(month)) parts.push('placed in ' + monthName(month));
  return parts.join(', ');
}

// Applies ?show= and ?month= (the Dashboard links) to a list of orders.
function filterOrders(orders, opts, ctx) {
  const o = opts || {};
  const month = isMonthKey(o.month) ? o.month : '';
  return orders.filter((x) => (!SHOW_LABELS[o.show] || matchShow(o.show, x, ctx)) && (!month || istMonth(x.created_at) === month));
}

// The months that have orders (India time), newest first, for the Month box on the Orders page: [{ key: '2026-12', label: 'December 2026', count: 12 }].
// Only the latest `limit` months (36 unless told otherwise) are offered, but the month being looked at is always in the list, even with no orders.
function monthChoices(orders, selected, limit) {
  const max = Number(limit) > 0 ? Math.floor(Number(limit)) : 36;
  const counts = {};
  (orders || []).forEach((o) => { const k = o && o.created_at !== null ? istMonth(o.created_at) : ''; if (isMonthKey(k)) counts[k] = (counts[k] || 0) + 1; });
  const keys = Object.keys(counts).sort().reverse().slice(0, max);
  if (isMonthKey(selected) && keys.indexOf(String(selected)) === -1) keys.push(String(selected));
  return keys.sort().reverse().map((k) => ({ key: k, label: monthName(k), count: counts[k] || 0 }));
}

// ------------------------------------------------------------------ month figures
// Money that CAME IN during a month (cash in, minus refunds paid out), by the day it was received. A payment only on the
// old "paid" ticks has no date, so it is counted in the month the order was placed.
function monthReceived(monthKey, orders, ledgerRows, led) {
  let sum = 0;
  (ledgerRows || []).forEach((r) => {
    if (!r || istMonth(r.created_at) !== monthKey) return;
    const amt = (Number(r.amount_minor) || 0) / 100;
    if (r.type === 'payment') sum += amt; else if (r.type === 'refund') sum -= amt;
  });
  orders.forEach((o) => {
    const l = led[o.id];
    const undated = legacyPaidOf(o) - (l ? l.paid / 100 : 0);
    if (undated > 0 && istMonth(o.created_at) === monthKey) sum += undated;
  });
  return rs2(sum);
}

function monthDelta(now, before) {
  if (before === 0) return { text: now > 0 ? 'New this month' : '', cls: '' };
  const pct = Math.abs(Math.round(((now - before) / Math.abs(before)) * 100));
  return { text: (now >= before ? '▲ ' : '▼ ') + pct + '% vs last month', cls: now >= before ? 'up' : 'down' };
}

// ------------------------------------------------------------------ the whole Dashboard
// input: { now, orders (with .id), ledgerRows, statuses (the status list, in order), extra (counts from other collections),
//          rangeOf (optional: order -> delivery days typed for its country group, so late parcels can be found) }
function buildDashboard(input) {
  const now = input.now || new Date();
  const orders = (input.orders || []).filter(Boolean);
  const ledgerRows = (input.ledgerRows || []).filter(Boolean);
  const x = input.extra || {};
  const today = istDay(now);
  const led = ledgerIndex(ledgerRows);
  const nowDate = toDate(now);
  const ctx = { today, led, nowMs: nowDate ? nowDate.getTime() : NaN, rangeOf: input.rangeOf };

  // ---- money
  let received = 0, toCollect = 0, expenses = 0, unpaidOrders = 0;
  orders.forEach((o) => {
    const m = moneyOf(o, led[o.id]);
    received += m.received; toCollect += m.toCollect; expenses += m.expenses;
    if (m.toCollect > 0.5) unpaidOrders += 1;
  });
  received = rs2(received); toCollect = rs2(toCollect); expenses = rs2(expenses);
  const money = { received, toCollect, expenses, profit: rs2(received - expenses), unpaidOrders };

  // ---- this month and last month
  const thisKey = istMonth(now), lastKey = previousMonth(thisKey);
  const ordersIn = (key) => orders.filter((o) => istMonth(o.created_at) === key).length;
  const month = {
    key: thisKey, lastKey, label: monthName(thisKey),
    orders: ordersIn(thisKey), lastOrders: ordersIn(lastKey),
    received: monthReceived(thisKey, orders, ledgerRows, led), lastReceived: monthReceived(lastKey, orders, ledgerRows, led)
  };
  month.ordersDelta = monthDelta(month.orders, month.lastOrders);
  month.receivedDelta = monthDelta(month.received, month.lastReceived);

  // ---- what needs you (every card: one number, one page, and the page shows exactly that many)
  const count = (fn) => orders.filter(fn).length;
  // A card about orders also carries the first few order numbers (never names or phone numbers), for the morning e-mail.
  const card = (key, fn, title, sub, href) => ({ key, n: count(fn), title, sub, href, codes: orders.filter(fn).map((o) => String(o.order_code || '')).filter(Boolean).slice(0, 8) });
  const cards = [
    { key: 'verify',     n: x.pendingPayments || 0, title: 'UPI payments to check', sub: 'Customer paid. Match it with your bank, then approve.', href: '/admin/payment-verification' },
    { key: 'vouchers',   n: x.pendingVouchers || 0, title: 'Gift voucher payments to check', sub: 'Someone paid for a gift voucher. Check your bank, then send the code.', href: '/admin/vouchers?show=check' },
    card('new', (o) => o.status === 'Received', 'New orders to accept', 'Check the photo and details, then ask for the advance', '/admin/orders?status=Received'),
    card('quotes', (o) => o.quote_status === 'quote_requested', 'Price requests to answer', 'Customers asked for a custom price', '/admin/quotes?stage=requested'),
    card('advance', (o) => paymentAsked(o) === 'advance', 'Waiting for advance payment', 'The customer was asked to pay the advance', '/admin/orders?show=advance-due'),
    card('making', (o) => o.status === 'In Progress', 'Artworks being made', 'Send a progress photo or video', '/admin/orders?status=In%20Progress'),
    card('late', (o) => productionOverdue(o, today), 'Running late', 'Past the delivery date. Open the production queue.', '/admin/production'),
    card('parcels-late', (o) => !!parcelLate(o, ctx), 'Parcels running late', 'Past the expected arrival. Ask the courier, then mark Delivered.', '/admin/orders?show=parcel-late'),
    card('approval', (o) => o.status === 'Artwork Sent - Awaiting Confirmation', 'Waiting for customer approval', 'Final artwork was sent to them', '/admin/orders?status=Artwork%20Sent%20-%20Awaiting%20Confirmation'),
    card('balance', (o) => paymentAsked(o) === 'balance', 'Waiting for balance payment', 'Collect it before sending', '/admin/orders?show=balance-due'),
    card('ship', toShip, 'Ready to pack or send', 'Customer approved. Pack it and add tracking.', '/admin/orders?show=ship'),
    card('way', (o) => o.status === 'Shipped', 'On the way to customers', 'Mark delivered when it arrives', '/admin/orders?status=Shipped'),
    card('review', toReview, 'Delivered: ask for a review', 'Send a review request', '/admin/orders?show=review'),
    { key: 'refunds',    n: x.refundWork || 0, title: 'Refunds and parcel claims', sub: 'Customers waiting for your answer', href: '/admin/fulfilment' },
    { key: 'messages',   n: x.unreadMessages || 0, title: 'Unread messages', sub: 'Visitors are waiting for a reply', href: '/admin/messages' },
    { key: 'reviews',    n: x.pendingReviews || 0, title: 'Reviews to approve', sub: 'Show them on your website', href: '/admin/testimonials' },
    { key: 'photos',     n: x.pendingGallery || 0, title: 'Customer photos to approve', sub: 'Show them in the customer gallery', href: '/admin/customer-gallery' },
    { key: 'leads',      n: x.leadsDue || 0, title: 'Follow-ups due', sub: 'People you planned to call back', href: '/admin/leads' },
    { key: 'emails',     n: x.failedEmails || 0, title: 'Emails that did not send', sub: 'Open the email queue and tap Retry', href: '/admin/outbox' }
  ];
  const hot = cards.filter((c) => c.n > 0);
  const quiet = cards.filter((c) => c.n === 0);

  // ---- orders that need a follow-up
  const follow = [];
  orders.forEach((o) => { const f = followUpOf(o, today, ctx); if (f) follow.push(Object.assign({ order: o, due: dueOf(o) }, f)); });
  follow.sort((a, b) => (a.rank - b.rank) || ((a.due || '9999') < (b.due || '9999') ? -1 : ((a.due || '9999') > (b.due || '9999') ? 1 : 0)) || String(b.order.created_at || '').localeCompare(String(a.order.created_at || '')));
  const followUp = follow.slice(0, 8).map((f) => ({
    id: f.order.id, order_code: f.order.order_code, name: f.order.name, phone: f.order.phone,
    reason: f.reason, tone: f.tone, href: f.href || ('/admin/orders?q=' + encodeURIComponent(f.order.order_code))
  }));

  // ---- coming up: open orders with a date, soonest first (late ones first of all)
  const dated = orders
    .filter((o) => isOpen(o) && o.status !== 'Shipped' && o.order_type !== 'original' && dueOf(o))
    .sort((a, b) => (dueOf(a) < dueOf(b) ? -1 : (dueOf(a) > dueOf(b) ? 1 : 0)));
  const upcoming = dated.slice(0, 6).map((o) => ({
    id: o.id, order_code: o.order_code, name: o.name, art_type: o.art_type, status: o.status, due: dueOf(o),
    dueText: longDay(dueOf(o)), when: dueWords(dueOf(o), today), late: dueOf(o) < today, today: dueOf(o) === today,
    href: '/admin/orders?q=' + encodeURIComponent(o.order_code)
  }));

  // ---- charts
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const key = addDays(today, -i);
    days.push({ key, label: shortDay(key), count: orders.filter((o) => istDay(o.created_at) === key).length });
  }
  const statusCounts = (input.statuses || []).map((s) => ({ status: s, count: orders.filter((o) => o.status === s).length })).filter((s) => s.count > 0);

  const recent = orders.slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, 5)
    .map((o) => ({ id: o.id, order_code: o.order_code, name: o.name, art_type: o.art_type, status: o.status, placed: istStamp(o.created_at) }));

  // The weekly backup reminder (services/backup.js): a note on the Dashboard, not a to-do card, so a shop with nothing waiting still looks calm.
  const bk = backup.status(x.lastBackupAt, ctx.nowMs);
  const backupReminder = { due: bk.due, never: bk.never, days: bk.days, href: '/admin/backup',
    text: bk.never ? 'You have not saved a backup of your data yet. It takes a few seconds and protects all your orders.' : 'Your last backup was ' + dayWord(bk.days) + ' ago. Save a new one every week.' };

  return {
    today, greeting: greeting(now), todayText: todayText(now),
    backup: backupReminder,
    cards, hot, quiet, allClear: hot.length === 0,
    money, month,
    followUp, followUpTotal: follow.length,
    upcoming, upcomingTotal: dated.length,
    days, maxDay: Math.max(1, ...days.map((d) => d.count)),
    statusCounts, maxStatus: Math.max(1, ...statusCounts.map((s) => s.count)),
    recent, totalOrders: orders.length
  };
}

module.exports = {
  // India time
  istDay, istMonth, istHour, istStamp, istDateTime, dayOnly, addDays, daysBetween, shortDay, longDay, isMonthKey, monthName, monthShort, previousMonth, greeting, todayText, dueWords,
  // money
  ledgerIndex, moneyOf, legacyPaidOf, monthReceived, monthDelta,
  // definitions
  isOpen, paymentAsked, dueOf, inProduction, productionOverdue, parcelLate, parcelWords, PARCEL_FALLBACK_DAYS, toShip, toReview, followUpOf,
  // orders page filters
  SHOW_LABELS, matchShow, showLabel, filterOrders, monthChoices,
  // the dashboard
  buildDashboard
};
