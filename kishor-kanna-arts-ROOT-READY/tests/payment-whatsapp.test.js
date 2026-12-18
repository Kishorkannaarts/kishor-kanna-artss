// "Send payment details" / "Send payment reminder" for a customer who was asked to pay (the advance or the balance) and has not (services/payment-share.js).
//   * asked to pay less than a day ago: "details" (a first message); after that: a "friendly reminder" (the same day the automatic email reminder waits)
//   * the message goes to the customer's own number, holds the exact amount still due, the shop's UPI ID, the name to pay and the Order ID to write
//     in the payment note, and asks the customer to reply with the UTR. It has NO web address: some customers feel a link may be a scam, so the
//     customer pays from their own UPI app and the artist types the UTR in (tests/record-utr.test.js)
//   * it is offered only while it is TRUE: waiting for the advance or the balance, something really due, UPI set up, a phone number,
//     and (for a ready-made original) the piece is still free for that customer
//   * the amount is the amount the customer's payment page would ask for, never a guess
//   * the website sends nothing by itself: it is a chat link the artist opens from their own WhatsApp
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/orders', 'routes/admin/orders', 'routes/admin/payflow']);
const { mongo, call, mail, ADMIN } = H;
const share = require('../services/payment-share');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ADDRESS = /https?:|www\.|:\/\/|\b[a-z0-9-]+\.(com|in|org|net|app|io|co|test|example)\b/i;   // anything that looks like a web address
const INFO = { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts' };
const CFG = { _id: 'upi', value: INFO };
const ADV = { id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: '', status: 'Received', flow_status: 'Advance Payment Pending',
  estimated_price: '2500', advance_due_minor: 125000 };
const BAL = Object.assign({}, ADV, { id: 'o2', order_code: 'KKA-100002-BBBBB', flow_status: 'Balance Payment Pending' });
const adv = (over) => Object.assign({}, ADV, over || {});
const bal = (over) => Object.assign({}, BAL, over || {});
const sentText = (s) => decodeURIComponent(s.url.split('?text=')[1]);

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

// the shop's data: UPI set up, orders, and money received so far
function reset(orders, opts) {
  const o = opts || {};
  mongo.reset();
  mongo.seed('payment_config', o.noUpi ? [] : [CFG]);
  mongo.seed('orders', (orders || []).map((r) => Object.assign({ _id: r.id }, r)));
  mongo.seed('payment_transactions', o.paid || []);
  mongo.seed('artworks', o.artworks || []);
  mail.length = 0;
}
const paid = (orderId, minor, id) => ({ _id: id || 't-' + orderId, type: 'payment', order_id: orderId, amount_minor: minor });
const ask = (order, over) => share.share(order, Object.assign({ siteName: 'Kishor Kanna Arts' }, over || {}));
const SIGN = '\n\n- Kishor Kanna Arts';

// ---------------------------------------------------------------- the message
test('the advance reminder goes to the customer, uses the first name, and holds the amount, the UPI ID and the Order ID', async () => {
  reset([ADV]);
  const s = await ask(adv());
  assert.ok(s.url.startsWith('https://wa.me/919876500002?text='), 'their own number, country code added');
  assert.equal(s.stage, 'advance');
  assert.equal(s.amountMinor, 125000);
  const t = sentText(s);
  assert.equal(t, s.text, 'the preview is exactly what will be typed into WhatsApp');
  assert.equal(t, [
    'Hi Meera, a friendly reminder: your advance payment of ₹1,250.00 for order KKA-100001-AAAAA has not reached us yet.',
    'To pay, open any UPI app (GPay, PhonePe, Paytm or any other) and send ₹1,250.00 to:\nUPI ID: kishor@okhdfcbank\nPay to: Kishor Kanna Arts\nPayment note: KKA-100001-AAAAA',
    'After paying, please reply here with the UTR (reference) number shown in your UPI app.',
    '- Kishor Kanna Arts'].join('\n\n'));
  assert.equal(ADDRESS.test(t), false, 'no web address: nothing in it asks the customer to open a page');
  assert.equal(/I Have Paid|tap |click|link/i.test(t), false, 'and nothing that sounds like a page or a link');
});

test('the balance reminder asks only for what is still due, after the advance that was already received', async () => {
  reset([BAL], { paid: [paid('o2', 125000)] });
  const s = await ask(bal());
  assert.equal(s.stage, 'balance');
  assert.equal(s.amountMinor, 125000, '₹2,500 total less the ₹1,250 already received');
  assert.ok(sentText(s).startsWith('Hi Meera, a friendly reminder: your remaining balance of ₹1,250.00 for order KKA-100002-BBBBB'));
  reset([BAL], { paid: [paid('o2', 125000, 'a'), paid('o2', 25000, 'b')] });
  assert.equal((await ask(bal())).amountMinor, 100000, 'every received payment is counted');
  reset([BAL], { paid: [paid('o2', 125000, 'a'), { _id: 'r', type: 'refund', order_id: 'o2', amount_minor: 25000 }] });
  assert.equal((await ask(bal())).amountMinor, 150000, 'a refund puts that money back on what is due');
});

test('the amount is the amount the payment page asks for', async () => {
  const orderflow = require('../services/orderflow');
  for (const [order, rows] of [[ADV, []], [BAL, [paid('o2', 125000)]], [adv({ advance_due_minor: 80000 }), []], [bal({ estimated_price: '3999.50' }), [paid('o2', 100000)]]]) {
    reset([order], { paid: rows });
    const stage = order.flow_status === 'Advance Payment Pending' ? 'advance' : 'balance';
    assert.equal((await ask(order)).amountMinor, await orderflow.dueFor(order, stage));
  }
});

test('names and numbers are written safely, and other countries work', async () => {
  reset([ADV]);
  assert.equal((await ask(adv({ name: '' }))).text.startsWith('Hi there, '), true);
  assert.equal((await ask(adv({ name: null }))).text.startsWith('Hi there, '), true);
  assert.equal((await ask(adv({ name: '  Ravi   Kumar ' }))).text.startsWith('Hi Ravi, '), true);
  const odd = await ask(adv({ name: 'Tom&Jerry#1?x=2 Kumar' }));
  assert.equal(odd.url.split('?text=').length, 2, 'one text value, nothing can break out of it');
  assert.equal(/[&#]/.test(odd.url.split('?text=')[1]), false, '& and # in a name are written safely, so they cannot cut the message short');
  assert.equal(sentText(odd).startsWith('Hi Tom&Jerry#1?x=2, '), true);
  assert.ok((await ask(adv({ phone: '+44 7911 123456' }))).url.startsWith('https://wa.me/447911123456?text='));
  assert.ok((await ask(adv({ phone: '098765 00002' }))).url.startsWith('https://wa.me/919876500002?text='));
  assert.equal((await ask(adv(), { siteName: '' })).text.endsWith(SIGN), true, 'the shop name has a safe default');
  assert.equal((await ask(adv(), { siteName: 'My Shop' })).text.endsWith('\n\n- My Shop'), true);
});

// ---------------------------------------------------------------- when it is offered
test('it is offered only while it is true', async () => {
  const cases = [
    ['payment already submitted, waiting for the bank check', adv({ flow_status: 'Advance Payment Verification' })],
    ['balance submitted, waiting for the bank check', bal({ flow_status: 'Balance Payment Verification' })],
    ['payment was rejected (the customer was already told)', adv({ flow_status: 'Payment Rejected', rejected_stage: 'advance' })],
    ['advance paid, artwork in production', adv({ flow_status: 'Advance Payment Confirmed' })],
    ['in production', adv({ flow_status: 'Artwork in Production' })],
    ['artwork completed', adv({ flow_status: 'Artwork Completed' })],
    ['fully paid', adv({ flow_status: 'Balance Payment Confirmed' })],
    ['not confirmed yet', adv({ flow_status: 'Order Placed' })],
    ['awaiting the artist', adv({ flow_status: 'Awaiting Admin Confirmation' })],
    ['cancelled', adv({ flow_status: 'Order Cancelled' })],
    ['refunded', adv({ flow_status: 'Refund Completed' })],
    ['older order without a workflow status', adv({ flow_status: undefined })],
    ['no phone', adv({ phone: '' })], ['junk phone', adv({ phone: 'n/a' })], ['phone missing', adv({ phone: undefined })]
  ];
  reset(cases.map(([, o], i) => Object.assign({}, o, { id: 'c' + i })));
  for (const [why, order] of cases) assert.equal(await ask(order), null, why);
  assert.equal(await share.share(null, {}), null);
  assert.equal(await share.share(undefined), null);
  const bare = await share.share(adv());
  assert.ok(bare && !ADDRESS.test(bare.text), 'no website address is needed: there is no link to build');
  assert.ok(await ask(adv(), { baseUrl: '' }), 'an address passed in by an older caller changes nothing');
  assert.equal((await ask(adv(), { baseUrl: 'https://other.example' })).text, (await ask(adv())).text, 'and is never written into the message');
});

test('nothing is offered when nothing is due, or UPI is not set up', async () => {
  reset([ADV], { paid: [paid('o1', 125000)] });
  assert.equal(await ask(adv()), null, 'the advance was already received in full');
  reset([ADV], { paid: [paid('o1', 130000)] });
  assert.equal(await ask(adv()), null, 'overpaid: nothing more is due');
  reset([BAL], { paid: [paid('o2', 250000)] });
  assert.equal(await ask(bal()), null, 'the balance is already received');
  reset([adv({ estimated_price: '' })]);
  assert.equal(await ask(adv({ estimated_price: '' })), null, 'no price, so no amount');
  reset([adv({ advance_due_minor: 0 })]);
  assert.equal(await ask(adv({ advance_due_minor: 0 })), null, 'no advance was set');
  reset([ADV], { noUpi: true });
  assert.equal(await ask(adv()), null, 'no UPI ID set up: there is nothing to pay to');
  reset([ADV]);
  assert.equal(await ask(adv(), { info: null }), null, 'the shop details a page passes in are used as given');
  assert.ok(await ask(adv(), { info: INFO }), 'and passing them in works without another lookup');
  assert.equal(await ask(adv(), { info: { payee_name: 'Kishor Kanna Arts' } }), null, 'details without a UPI ID are not enough');
  assert.equal(await ask(adv(), { info: { upi_id: '', payee_name: 'X' } }), null);
  for (const bad of ['kishor', 'kishor at okhdfcbank', 'kishor@', '@okhdfcbank', 'kishor@ok hdfc', 'https://pay.example/kishor']) {
    assert.equal(await ask(adv(), { info: { upi_id: bad, payee_name: 'X' } }), null, 'a UPI ID that is not a real one is never sent to a customer: ' + bad);
  }
});

test('the shop name to pay is optional, and the UPI ID always comes from the shop settings', async () => {
  reset([ADV]);
  const t = (await ask(adv(), { info: { upi_id: 'kishor@okhdfcbank' } })).text;
  assert.equal(/Pay to:/.test(t), false, 'no name set: that line is left out, not written empty');
  assert.match(t, /UPI ID: kishor@okhdfcbank\nPayment note: KKA-100001-AAAAA\n\nAfter paying/);
  const named = (await ask(adv(), { info: { upi_id: 'other.shop@ybl', payee_name: 'Other Shop' } })).text;
  assert.match(named, /UPI ID: other\.shop@ybl\nPay to: Other Shop\nPayment note:/);
  reset([ADV]);
  mongo.seed('payment_config', [{ _id: 'upi', value: { upi_id: 'saved@oksbi', payee_name: 'Saved Name' } }]);
  const looked = (await ask(adv())).text;
  assert.match(looked, /UPI ID: saved@oksbi\nPay to: Saved Name\n/, 'looked up from the saved payment settings when the page gives none');
  assert.equal(looked.includes('kishor@okhdfcbank'), false);
});

test('every kind of message has the same five things and no web address', async () => {
  const AID = 'aaaaaaaaaaaaaaaaaaaaaaa1';
  const cases = [
    ['advance, first message', askedAgo(HOUR), [], 125000, 'KKA-100001-AAAAA'],
    ['advance, reminder', adv(), [], 125000, 'KKA-100001-AAAAA'],
    ['balance, first message', askedBalAgo(HOUR), [paid('o2', 125000)], 125000, 'KKA-100002-BBBBB'],
    ['balance, reminder', bal(), [paid('o2', 125000)], 125000, 'KKA-100002-BBBBB'],
    ['original, first message', askedAgo(HOUR, { artwork_id: AID }), [], 125000, 'KKA-100001-AAAAA'],
    ['original, reminder', adv({ artwork_id: AID }), [], 125000, 'KKA-100001-AAAAA']
  ];
  for (const [why, order, rows, minor, code] of cases) {
    reset([order], { paid: rows, artworks: [{ _id: AID, title: 'Sunrise' }] });
    const s = await at(order);
    assert.ok(s, why);
    const t = sentText(s);
    assert.ok(t.includes('send ₹1,250.00 to:\nUPI ID: kishor@okhdfcbank\n'), why + ': the amount and the UPI ID');
    assert.ok(t.includes('Pay to: Kishor Kanna Arts\nPayment note: ' + code + '\n\n'), why + ': who to pay and the Order ID for the note');
    assert.ok(t.includes('please reply here with the UTR (reference) number shown in your UPI app.'), why + ': asks for the UTR');
    assert.ok(t.endsWith(SIGN), why + ': signed with the shop name');
    assert.equal(ADDRESS.test(t), false, why + ': no web address');
    assert.equal(s.amountMinor, minor, why);
  }
});

test('a ready-made original is offered only while it is still free for that customer', async () => {
  const AID = 'aaaaaaaaaaaaaaaaaaaaaaa1';   // artwork ids are 24-character database ids
  const ORIG = adv({ artwork_id: AID, artwork_title: 'Sunrise' });
  reset([ORIG], { artworks: [{ _id: AID, title: 'Sunrise' }] });
  const ok = await ask(ORIG);
  assert.ok(ok, 'free');
  assert.ok(sentText(ok).startsWith('Hi Meera, a friendly reminder: your payment of ₹1,250.00 for order'), 'an original is paid in one go, so it is just "payment"');
  reset([ORIG], { artworks: [{ _id: AID, title: 'Sunrise', sold: true, sold_to_order: 'someone-else' }] });
  assert.equal(await ask(ORIG), null, 'sold to another customer: never ask them to pay');
  reset([ORIG], { artworks: [{ _id: AID, title: 'Sunrise', reserved_by_order: 'someone-else', reserved_until: '2099-01-01T00:00:00.000Z' }] });
  assert.equal(await ask(ORIG), null, 'reserved for another customer');
  reset([ORIG], { artworks: [] });
  assert.equal(await ask(ORIG), null, 'the artwork was removed from the shop');
  reset([adv({ artwork_id: AID, original_conflict: true })], { artworks: [{ _id: AID, title: 'Sunrise' }] });
  assert.equal(await ask(adv({ artwork_id: AID, original_conflict: true })), null, 'flagged as sold to someone else');
  reset([ORIG], { artworks: [{ _id: AID, title: 'Sunrise', reserved_by_order: 'o1', reserved_until: '2099-01-01T00:00:00.000Z' }] });
  assert.ok(await ask(ORIG), 'reserved for THIS customer is fine');
});

test('a problem while working it out means no button, never a broken page', async () => {
  reset([ADV]);
  const db = require('../db');
  const real = db.getDB;
  db.getDB = async () => { throw new Error('database is down'); };
  try { assert.equal(await ask(adv()), null); } finally { db.getDB = real; }
  assert.equal(await ask(adv()) !== null, true, 'and it works again afterwards');
});

// ---------------------------------------------------------------- details first, reminder later
const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const HOUR = 3600 * 1000;
const iso = (agoMs) => new Date(NOW - agoMs).toISOString();
const askedAgo = (agoMs, over) => adv(Object.assign({ flow_history: [{ from: 'Awaiting Admin Confirmation', to: 'Advance Payment Pending', at: iso(agoMs), by: 'admin', note: '' }] }, over || {}));
const askedBalAgo = (agoMs, over) => bal(Object.assign({ flow_history: [{ from: 'Artwork Completed', to: 'Balance Payment Pending', at: iso(agoMs), by: 'admin', note: '' }] }, over || {}));
const at = (order, extra) => ask(order, Object.assign({ nowMs: NOW }, extra || {}));

test('asked to pay less than a day ago: the message gives the payment details, not a "reminder"', async () => {
  reset([ADV]);
  const s = await at(askedAgo(2 * HOUR));
  assert.equal(s.kind, 'details');
  const t = sentText(s);
  assert.ok(t.startsWith('Hi Meera, thank you for your order! Your advance payment of ₹1,250.00 for order KKA-100001-AAAAA is due so we can start your artwork.\n\nTo pay, open any UPI app'), t);
  assert.equal(/reminder|has not reached us/i.test(t), false, 'nothing that sounds like a chase');
  assert.ok(t.endsWith('shown in your UPI app.' + SIGN), t);
  assert.equal(ADDRESS.test(t), false);
  const later = sentText(await at(askedAgo(30 * HOUR)));
  assert.equal(t.slice(t.indexOf('To pay,')), later.slice(later.indexOf('To pay,')), 'the payment lines are the same as in the reminder: only the first sentence changes');
});

test('after a day it is a friendly reminder, and the day is counted exactly', async () => {
  reset([ADV]);
  assert.equal((await at(askedAgo(25 * HOUR))).kind, 'reminder');
  assert.ok(sentText(await at(askedAgo(25 * HOUR))).startsWith('Hi Meera, a friendly reminder: your advance payment of ₹1,250.00 for order KKA-100001-AAAAA has not reached us yet.'));
  assert.equal((await at(askedAgo(24 * HOUR - 1))).kind, 'details', 'one moment before a day');
  assert.equal((await at(askedAgo(24 * HOUR))).kind, 'reminder', 'a day exactly');
  assert.equal((await at(askedAgo(0))).kind, 'details', 'this very moment');
  assert.equal((await at(askedAgo(-HOUR))).kind, 'reminder', 'a time in the future is not believed');
  assert.equal((await at(askedAgo(30 * 24 * HOUR))).kind, 'reminder', 'a month ago');
});

test('when nobody can tell when the customer was asked, it stays a reminder', async () => {
  reset([ADV]);
  assert.equal((await at(adv())).kind, 'reminder', 'no history at all');
  assert.equal((await at(adv({ flow_history: [] }))).kind, 'reminder');
  assert.equal((await at(adv({ flow_history: [{ to: 'Advance Payment Pending', at: 'not a date' }] }))).kind, 'reminder', 'junk date');
  assert.equal((await at(adv({ flow_history: [{ to: 'Advance Payment Pending' }] }))).kind, 'reminder', 'missing date');
  assert.equal((await at(adv({ flow_history: 'oops' }))).kind, 'reminder', 'history of the wrong kind');
  assert.equal((await at(adv({ flow_history: [{ to: 'Artwork in Production', at: iso(HOUR) }] }))).kind, 'reminder', 'a line about another step does not count');
  assert.equal((await at(adv({ flow_status_at: iso(HOUR) }))).kind, 'details', 'the time of the last status change is used when there is no history');
  assert.equal((await at(adv({ flow_status_at: iso(48 * HOUR) }))).kind, 'reminder');
  assert.equal((await at(adv({ flow_status_at: 'nope' }))).kind, 'reminder');
  assert.equal((await ask(adv({ flow_history: [{ to: 'Advance Payment Pending', at: new Date(Date.now() - HOUR).toISOString() }] }))).kind, 'details', 'the real clock is used when no time is given');
});

test('the newest time the order reached this step is the one that counts', async () => {
  reset([ADV]);
  const twice = adv({ flow_history: [{ to: 'Advance Payment Pending', at: iso(5 * 24 * HOUR) }, { to: 'Payment Rejected', at: iso(4 * 24 * HOUR) }, { to: 'Advance Payment Pending', at: iso(HOUR) }] });
  assert.equal((await at(twice)).kind, 'details', 'asked again an hour ago');
  const inOrder = adv({ flow_history: [{ to: 'Advance Payment Pending', at: iso(3 * 24 * HOUR) }, { to: 'Advance Payment Pending', at: iso(HOUR) }] });
  assert.equal((await at(inOrder)).kind, 'details', 'the history is written in time order, so the last matching line is the newest (the same as the automatic reminder reads it)');
  const reminders = require('../services/reminders');
  assert.equal(reminders.enteredAt(inOrder, 'Advance Payment Pending'), NOW - HOUR, 'both read the same moment');
});

test('the balance and original wordings', async () => {
  reset([BAL], { paid: [paid('o2', 125000)] });
  const b = await at(askedBalAgo(3 * HOUR));
  assert.equal(b.kind, 'details');
  assert.ok(sentText(b).startsWith('Hi Meera, your remaining balance of ₹1,250.00 for order KKA-100002-BBBBB is now due.\n\nTo pay, open any UPI app'), sentText(b));
  assert.equal(/thank you for your order/.test(sentText(b)), false, 'the balance comes after the artwork: no first-order thanks');
  assert.equal((await at(askedBalAgo(2 * 24 * HOUR))).kind, 'reminder');
  assert.ok(sentText(await at(askedBalAgo(2 * 24 * HOUR))).includes('a friendly reminder: your remaining balance of ₹1,250.00'));
  const AID = 'aaaaaaaaaaaaaaaaaaaaaaa1';
  reset([askedAgo(HOUR, { artwork_id: AID })], { artworks: [{ _id: AID, title: 'Sunrise' }] });
  const o = await at(askedAgo(HOUR, { artwork_id: AID }));
  assert.equal(o.kind, 'details');
  assert.ok(sentText(o).startsWith('Hi Meera, thank you for your order! Your payment of ₹1,250.00 for order KKA-100001-AAAAA is now due.\n\nTo pay, open any UPI app'), sentText(o));
  assert.equal(/start your artwork/.test(sentText(o)), false, 'an original is already made');
});

test('the help line on the workflow page reads naturally for both kinds', () => {
  const flow = read('views/admin/order-flow.ejs');
  const line = flow.split('\n').find((l) => l.includes('Waiting for the customer to pay <%= money(waPay.amountMinor) %>'));
  const draw = (kind) => line.replace(/<%= money\(waPay\.amountMinor\) %>/, '₹1,250.00').replace(/<%= waPay\.kind === 'details' \? '([^']*)' : '([^']*)' %>/, (m, a, b) => (kind === 'details' ? a : b)).replace(/<[^>]+>/g, '').trim();
  assert.equal(draw('details'), 'Waiting for the customer to pay ₹1,250.00. You can send them the payment details on WhatsApp. When they reply with the UTR, type it in under "Payment submissions" below.');
  assert.equal(draw('reminder'), 'Waiting for the customer to pay ₹1,250.00. You can send them a payment reminder on WhatsApp. When they reply with the UTR, type it in under "Payment submissions" below.');
});

test('the same rules decide whether to offer it, whichever kind it is', async () => {
  reset([ADV]);
  assert.equal(await at(askedAgo(HOUR, { phone: '' })), null);
  assert.equal(await at(askedAgo(HOUR, { flow_status: 'Advance Payment Verification' })), null);
  assert.equal(await at(askedAgo(HOUR, { flow_status: 'Order Cancelled' })), null);
  reset([ADV], { paid: [paid('o1', 125000)] });
  assert.equal(await at(askedAgo(HOUR)), null, 'nothing due');
  reset([ADV], { noUpi: true });
  assert.equal(await at(askedAgo(HOUR)), null, 'no UPI');
});

// ---------------------------------------------------------------- the real pages
test('the order workflow page shows it for a customer who owes the advance or the balance, and not otherwise', async () => {
  reset([ADV, BAL, adv({ id: 'o3', order_code: 'KKA-100003-CCCCC', flow_status: 'Advance Payment Verification' }), adv({ id: 'o4', order_code: 'KKA-100004-DDDDD', phone: '' }),
    adv({ id: 'o5', order_code: 'KKA-100005-EEEEE', flow_status: 'Artwork in Production' })], { paid: [paid('o2', 125000)] });
  const flow = (id) => call('GET /admin/orders/:id/flow', { params: { id }, session: ADMIN, locals: { settings: { site_name: 'KKA' } } });
  const a = await flow('o1');
  assert.equal(a.rendered.view, 'admin/order-flow');
  assert.ok(a.rendered.data.waPay.url.startsWith('https://wa.me/919876500002?text='));
  assert.equal(a.rendered.data.waPay.amountMinor, 125000);
  assert.ok(a.rendered.data.waPay.text.endsWith('\n\n- KKA'), 'the shop name from Settings');
  assert.equal((await flow('o2')).rendered.data.waPay.stage, 'balance');
  assert.equal(a.rendered.data.waPay.kind, 'reminder');
  for (const id of ['o3', 'o4', 'o5']) assert.equal((await flow(id)).rendered.data.waPay, null, id + ' shows no button');
});

test('the Orders page gives each waiting customer their own reminder, and the others nothing', async () => {
  reset([ADV, BAL, adv({ id: 'o3', order_code: 'KKA-100003-CCCCC', flow_status: 'Advance Payment Verification' }), adv({ id: 'o4', order_code: 'KKA-100004-DDDDD', phone: '' }),
    adv({ id: 'o5', order_code: 'KKA-100005-EEEEE', flow_status: 'Artwork in Production', name: 'Zed Zee' })], { paid: [paid('o2', 125000)] });
  const r = await call('GET /admin/orders', { session: ADMIN, query: {}, locals: { settings: { site_name: 'KKA' } } });
  assert.equal(r.rendered.view, 'admin/orders');
  const by = {}; r.rendered.data.orders.forEach((o) => { by[o.id] = o; });
  assert.ok(by.o1._waPay && by.o1._waPay.url.startsWith('https://wa.me/919876500002?text='), 'advance due');
  assert.equal(by.o1._waPay.amountMinor, 125000);
  assert.equal(by.o2._waPay.stage, 'balance');
  assert.equal(by.o1._waPay.kind, 'reminder', 'no history on these seeded orders: a reminder');
  assert.ok(sentText(by.o1._waPay).includes('KKA-100001-AAAAA') && !sentText(by.o1._waPay).includes('KKA-100002-BBBBB'), 'each card has its own order');
  assert.ok(sentText(by.o2._waPay).includes('Payment note: KKA-100002-BBBBB') && sentText(by.o1._waPay).includes('Payment note: KKA-100001-AAAAA'), 'and its own Order ID for the payment note');
  assert.equal(ADDRESS.test(sentText(by.o1._waPay)) || ADDRESS.test(sentText(by.o2._waPay)), false, 'no web address on either card');
  for (const id of ['o3', 'o4', 'o5']) assert.equal(by[id]._waPay, null, id + ' has no reminder');
});

test('the Orders page still works when UPI is not set up or the settings cannot be read', async () => {
  reset([ADV], { noUpi: true });
  const a = await call('GET /admin/orders', { session: ADMIN, query: {}, locals: { settings: { site_name: 'KKA' } } });
  assert.equal(a.rendered.view, 'admin/orders');
  assert.equal(a.rendered.data.orders[0]._waPay, null);
  reset([ADV]);
  const pc = require('../services/paymentconfig');
  const real = pc.getConfig;
  pc.getConfig = async () => { throw new Error('unreadable'); };
  try {
    const b = await call('GET /admin/orders', { session: ADMIN, query: {}, locals: { settings: { site_name: 'KKA' } } });
    assert.equal(b.rendered.view, 'admin/orders', 'the list still opens');
    assert.equal(b.rendered.data.orders[0]._waPay, null);
  } finally { pc.getConfig = real; }
});

test('looking at the pages sends nothing and changes nothing', async () => {
  reset([ADV, BAL], { paid: [paid('o2', 125000)] });
  const before = JSON.stringify([mongo.all('orders'), mongo.all('payment_transactions'), mongo.all('payment_config')]);
  await call('GET /admin/orders', { session: ADMIN, query: {}, locals: { settings: { site_name: 'KKA' } } });
  await call('GET /admin/orders/:id/flow', { params: { id: 'o1' }, session: ADMIN });
  await call('GET /admin/orders/:id/flow', { params: { id: 'o2' }, session: ADMIN });
  assert.equal(JSON.stringify([mongo.all('orders'), mongo.all('payment_transactions'), mongo.all('payment_config')]), before);
  assert.equal(mail.length, 0);
});

// ---------------------------------------------------------------- the pages themselves
test('the button opens WhatsApp in a new tab, safely, and has no colours of its own', () => {
  const partial = read('views/admin/partials/payment-whatsapp.ejs');
  assert.deepEqual(ejsProblems(partial), []);
  assert.match(partial, /<% if \(typeof waPay !== 'undefined' && waPay && waPay\.url\) \{ %>/, 'nothing is shown without a message');
  assert.match(partial, /target="_blank" rel="noopener" href="<%= waPay\.url %>"/);
  assert.match(partial, /class="btn btn-ghost"/);
  assert.match(partial, /💬 Send payment <%= waPay\.kind === 'details' \? 'details' : 'reminder' %><\/a>/, 'the label follows the kind of message');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(partial.replace(/<%#.*?%>/s, '')), false, 'the admin look (and its dark mode) decides the colours');
});

test('both pages use the button only where it belongs', () => {
  const flow = read('views/admin/order-flow.ejs'), list = read('views/admin/orders.ejs');
  assert.deepEqual(ejsProblems(flow), []); assert.deepEqual(ejsProblems(list), []);
  assert.equal((flow.match(/payment-whatsapp/g) || []).length, 1, 'once on the workflow page');
  const at = flow.indexOf('payment-whatsapp');
  const guard = flow.slice(flow.lastIndexOf('<% if (', at), at);
  assert.match(guard, /flow === 'Advance Payment Pending' \|\| flow === 'Balance Payment Pending'/, 'only while a payment is being waited for');
  assert.match(guard, /typeof waPay !== 'undefined' && waPay/);
  assert.match(flow.slice(at, at + 500), /Waiting for the customer to pay <%= money\(waPay\.amountMinor\) %>\. You can send them <%= waPay\.kind === 'details' \? 'the payment details' : 'a payment reminder' %> on WhatsApp\./);
  assert.match(list, /<% if \(o\._waPay\) \{ %><a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="<%= o\._waPay\.url %>"[^>]*>💬 Send payment <%= o\._waPay\.kind === 'details' \? 'details' : 'reminder' %><\/a><% \} %>/);
  assert.equal((list.match(/💬 Send payment/g) || []).length, 1, 'one button on the card');
  assert.equal(/<%-\s*(waPay|o\._waPay)/.test(flow + list), false, 'the link is always written as text');
});

test('both routes ask the one helper with the shop name, and no website address is passed any more', () => {
  const orders = read('routes/admin/orders.js'), flow = read('routes/admin/payflow.js');
  assert.match(orders, /paymentShare\.share\(o, \{ siteName: res\.locals\.settings\.site_name, info: payInfo \}\)/);
  assert.equal(/siteBase|baseUrl/.test(orders), false, 'the Orders page has no use for the website address any more');
  assert.match(orders, /upiSvc\.publicPaymentInfo\(await paymentConfig\.getConfig\(\)\)/, 'the shop details are read once for the whole page');
  assert.match(orders, /_waPay: payShares\[i\]/);
  assert.match(flow, /waPay: await paymentShare\.share\(order, \{ siteName: res\.locals\.settings && res\.locals\.settings\.site_name \}\)/);
  const svc = read('services/payment-share.js');
  assert.match(svc, /require\('\.\.\/whatsapp'\)/);
  assert.equal(/fetch\(|sendMail|sendTemplate|sendEvent|notifier|updateOne|insertOne|\$set/.test(svc), false, 'the helper only writes a link; it sends and saves nothing');
  const code = svc.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.deepEqual(code.match(/https?:\/\/[^'"\s]+/g), ['https://wa.me/'], 'the only web address in the helper is WhatsApp\'s own, used to open the chat');
  assert.equal(/qrlink|buildUpiUri|pay\/open|openUrlFor/.test(code), false, 'it no longer builds a payment link');
});
