// End-to-end test of the manual-UPI workflow against an in-memory stand-in for MongoDB.
// It runs the REAL services (orderflow, ledger, manualpay, workflow, upi); only the database is faked.
const test = require('node:test');
const assert = require('node:assert/strict');

class OID { constructor(v) { this.v = String(v); } toString() { return this.v; } }
const same = (a, b) => (a === b) || (a != null && b != null && (a instanceof OID || b instanceof OID) && String(a) === String(b));
const clone = (x) => JSON.parse(JSON.stringify(x));

function matches(doc, f) {
  return Object.keys(f).every(k => {
    if (k === '$or') return f.$or.some(sub => matches(doc, sub));
    const v = f[k];
    if (v && typeof v === 'object' && !(v instanceof OID) && '$exists' in v) return (doc[k] !== undefined) === v.$exists;
    return same(doc[k], v);
  });
}
function makeCol(uniqueFields) {
  const docs = [];
  return {
    docs,
    async insertOne(row) {
      for (const d of docs) {
        if (same(d._id, row._id)) { const e = new Error('dup _id'); e.code = 11000; throw e; }
        for (const u of uniqueFields) if (row[u] !== undefined && d[u] === row[u]) { const e = new Error('dup ' + u); e.code = 11000; throw e; }
      }
      docs.push(Object.assign({}, row));
    },
    async findOne(f) { const d = docs.find(x => matches(x, f)); return d ? clone(d) : null; },
    find(f) { return { toArray: async () => docs.filter(x => matches(x, f || {})).map(clone) }; },
    async updateOne(f, u) {
      const d = docs.find(x => matches(x, f));
      if (!d) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(d, u.$set || {});
      Object.keys(u.$unset || {}).forEach(k => delete d[k]);
      Object.keys(u.$push || {}).forEach(k => { (d[k] = d[k] || []).push(u.$push[k]); });
      return { matchedCount: 1, modifiedCount: 1 };
    }
  };
}
const cols = { orders: makeCol([]), payment_transactions: makeCol([]), manual_payments: makeCol(['open_lock', 'utr_lock']), payment_config: makeCol([]), notification_log: makeCol(['dedupe_key']) };
const fakeDb = {
  ObjectId: OID,
  getDB: async () => ({ collection: (n) => cols[n] }),
  async findById(c, id) { const d = cols[c].docs.find(x => same(x._id, id)); return d ? clone(d) : null; },
  normalize(d) { return d ? Object.assign({}, d, { id: String(d._id) }) : d; }
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const flow = require('../services/orderflow');
const notifier = require('../services/notifier');
let waDown = false;
notifier.setDeps({
  mailer: { isConfigured: () => true, async sendMail() { return { sent: true }; } },
  whatsapp: { isConfigured: () => true, async sendTemplate() { if (waDown) throw new Error('WhatsApp API error (500)'); return { messages: [{ id: 'wamid.x' }] }; } },
  toE164: (p) => '+91' + p
});
const mp = require('../services/manualpay');

const reset = async (cfg) => {
  waDown = false;
  Object.values(cols).forEach(c => { c.docs.length = 0; });
  cols.payment_config.docs.push({ _id: 'upi', value: Object.assign({ notify_events: { advance_instructions: true, payment_submitted: true, payment_verified: true, payment_rejected: true, production_started: true, balance_request: true, final_payment: true, shipped: true, delivered: true }, upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', advance_mode: 'percent', advance_percent: 40 }, cfg || {}) });
  cols.orders.docs.push({ _id: 'o1', order_code: 'KKA-1', name: 'Asha', email: 'asha@example.com', phone: '9999999999', estimated_price: '10000', status: 'Received', flow_status: 'Awaiting Admin Confirmation' });
};
const get = async () => fakeDb.normalize(await fakeDb.findById('orders', 'o1'));

test('full happy path: advance, production, balance, dispatch', async () => {
  await reset();
  // Admin confirms: advance is taken from the admin rule (40% of 10,000) and frozen on the order.
  await flow.confirmOrder(await get(), 'admin');
  let o = await get();
  assert.equal(o.flow_status, 'Advance Payment Pending');
  assert.equal(o.advance_due_minor, 400000);
  assert.equal(o.status, 'Confirmed');

  // Production cannot start before the advance is verified.
  await assert.rejects(flow.startProduction(o, 'admin'), { code: 'BAD_TRANSITION' });

  // Customer submits the advance.
  const sub = await flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 'private/abc' });
  o = await get();
  assert.equal(o.flow_status, 'Advance Payment Verification');
  assert.equal(sub.amount_due_minor, 400000);

  // Admin verifies the amount actually received.
  const v = await flow.verifySubmission(o, sub._id, { verifiedMinor: 400000, note: 'seen in bank', admin: 'admin' });
  o = await get();
  assert.equal(v.to, 'Advance Payment Confirmed');
  assert.equal(o.flow_status, 'Advance Payment Confirmed');
  assert.equal(o.status, 'In Progress');
  assert.equal(await flow.receivedMinor(o), 400000);

  await flow.startProduction(o, 'admin'); o = await get();
  assert.equal(o.flow_status, 'Artwork in Production');
  await flow.markArtworkCompleted(o, 'admin'); o = await get();
  assert.equal(o.flow_status, 'Artwork Completed');

  // Dispatch is blocked while only the advance is paid.
  assert.ok(await flow.dispatchGate(o));
  await assert.rejects(flow.transition(o, 'Packing', { by: 'admin' }), { code: 'BAD_TRANSITION' });

  // Final check: the balance cannot be requested until the customer has seen and approved the finished artwork.
  await assert.rejects(flow.requestBalance(o, 'admin'), { code: 'ART_NOT_SENT' });
  cols.orders.docs[0].final_artwork_image = 'https://x.test/art.jpg'; o = await get();
  await assert.rejects(flow.requestBalance(o, 'admin'), { code: 'ART_NOT_APPROVED' });
  cols.orders.docs[0].customer_confirmed = true; o = await get();

  // Admin requests the balance: server computes it.
  await flow.requestBalance(o, 'admin'); o = await get();
  assert.equal(o.flow_status, 'Balance Payment Pending');
  assert.equal(o.balance_due_minor, 600000);

  const sub2 = await flow.submitPayment(o, 'balance', { utr: '999999999999', screenshotId: 'private/def' });
  o = await get();
  assert.equal(o.flow_status, 'Balance Payment Verification');
  assert.equal(sub2.amount_due_minor, 600000);

  await flow.verifySubmission(o, sub2._id, { verifiedMinor: 600000, admin: 'admin' }); o = await get();
  assert.equal(o.flow_status, 'Fully Paid');
  assert.equal(o.balance_paid, true);
  assert.equal(await flow.dispatchGate(o), null);

  await flow.transition(o, 'Packing', { by: 'admin' }); o = await get();
  await flow.transition(o, 'Shipped', { by: 'admin' }); o = await get();
  await flow.transition(o, 'Delivered', { by: 'admin' }); o = await get();
  assert.equal(o.flow_status, 'Delivered');
  assert.equal(o.status, 'Delivered');
  assert.ok(o.flow_history.length >= 10);
});

test('cannot confirm without a UPI ID, or without a price', async () => {
  await reset({ upi_id: '' });
  await assert.rejects(flow.confirmOrder(await get(), 'admin'), { code: 'PAYMENTS_NOT_READY' });
  await reset();
  cols.orders.docs[0].estimated_price = null;
  await assert.rejects(flow.confirmOrder(await get(), 'admin'), { code: 'NO_PRICE' });
});

test('changing the advance rule later does not change an order already confirmed', async () => {
  await reset();
  await flow.confirmOrder(await get(), 'admin');
  cols.payment_config.docs[0].value.advance_percent = 90;
  const o = await get();
  assert.equal(o.advance_due_minor, 400000);
  assert.equal(await flow.dueFor(o, 'advance'), 400000);
});

test('duplicate UTR across orders is blocked and does not move the second order', async () => {
  await reset();
  cols.orders.docs.push({ _id: 'o2', order_code: 'KKA-2', name: 'B', phone: '8888888888', estimated_price: '5000', status: 'Received', flow_status: 'Awaiting Admin Confirmation' });
  await flow.confirmOrder(await get(), 'admin');
  await flow.confirmOrder(fakeDb.normalize(await fakeDb.findById('orders', 'o2')), 'admin');
  await flow.submitPayment(await get(), 'advance', { utr: '412345678901', screenshotId: 's1' });
  const o2 = fakeDb.normalize(await fakeDb.findById('orders', 'o2'));
  await assert.rejects(flow.submitPayment(o2, 'advance', { utr: '4123 4567 8901', screenshotId: 's2' }), { code: 'DUPLICATE_UTR' });
  assert.equal(fakeDb.normalize(await fakeDb.findById('orders', 'o2')).flow_status, 'Advance Payment Pending');
});

test('rejected payment: order shows Payment Rejected and the customer can resubmit', async () => {
  await reset();
  await flow.confirmOrder(await get(), 'admin');
  let o = await get();
  const sub = await flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 's1' });
  o = await get();
  await flow.rejectSubmission(o, sub._id, { note: 'No credit of this amount found', admin: 'admin' });
  o = await get();
  assert.equal(o.flow_status, 'Payment Rejected');
  assert.equal(o.rejected_stage, 'advance');
  assert.equal(await flow.receivedMinor(o), 0);
  await assert.rejects(flow.startProduction(o, 'admin'), { code: 'BAD_TRANSITION' });
  const again = await flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 's3' }); // corrected submission, same UTR released
  assert.equal(again.status, 'awaiting');
  assert.equal((await get()).flow_status, 'Advance Payment Verification');
});

test('partial advance sends the order back to Pending for the shortfall; production stays blocked', async () => {
  await reset();
  await flow.confirmOrder(await get(), 'admin');
  let o = await get();
  const sub = await flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 's1' });
  o = await get();
  const r = await flow.verifySubmission(o, sub._id, { verifiedMinor: 150000, admin: 'admin' });
  o = await get();
  assert.equal(r.to, 'Advance Payment Pending');
  assert.equal(await flow.dueFor(o, 'advance'), 250000);   // 4,000 asked - 1,500 received
  await assert.rejects(flow.transition(o, 'Artwork in Production', { by: 'admin' }), { code: 'BAD_TRANSITION' });
  const sub2 = await flow.submitPayment(o, 'advance', { utr: '777777777777', screenshotId: 's2' });
  assert.equal(sub2.amount_due_minor, 250000);
});

test('overpayment is flagged for refund and still counts as fully paid', async () => {
  await reset({ advance_percent: 100 });
  await flow.confirmOrder(await get(), 'admin');
  let o = await get();
  const sub = await flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 's1' });
  o = await get();
  const r = await flow.verifySubmission(o, sub._id, { verifiedMinor: 1200000, admin: 'admin' });
  o = await get();
  assert.equal(r.to, 'Fully Paid');
  assert.equal(o.overpaid_minor, 200000);
  assert.equal(o.payment_review, true);
});

test('submitting a payment when none is expected is refused', async () => {
  await reset();
  await assert.rejects(flow.submitPayment(await get(), 'advance', { utr: '412345678901', screenshotId: 's' }), { code: 'NOT_ACCEPTING' });
  await assert.rejects(flow.submitPayment(await get(), 'balance', { utr: '412345678901', screenshotId: 's' }), { code: 'NOT_ACCEPTING' });
});

test('a verification cannot be applied twice (no double counting in the ledger)', async () => {
  await reset();
  await flow.confirmOrder(await get(), 'admin');
  let o = await get();
  const sub = await flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 's1' });
  o = await get();
  await flow.verifySubmission(o, sub._id, { verifiedMinor: 400000, admin: 'admin' });
  await assert.rejects(flow.verifySubmission(await get(), sub._id, { verifiedMinor: 400000, admin: 'admin' }), { code: 'ALREADY_DECIDED' });
  assert.equal(await flow.receivedMinor(await get()), 400000);
  assert.equal(cols.payment_transactions.docs.length, 1);
});

test('a stale second admin tab cannot move an order that has already moved on', async () => {
  await reset();
  await flow.confirmOrder(await get(), 'admin');
  const stale = await get();
  await flow.submitPayment(stale, 'advance', { utr: '412345678901', screenshotId: 's1' });
  await assert.rejects(flow.transition(stale, 'Order Cancelled', { by: 'admin' }), { code: 'STATE_CHANGED' });
});

test('old orders without flow_status: shipping needs the full payment on record, in whichever way the old flow recorded it', async () => {
  await reset();
  const old = { id: 'x', order_code: 'KKA-X', status: 'Packing', estimated_price: '1000' };
  assert.match(await flow.dispatchGate(old), /full payment has not been received/, 'never paid');
  assert.match(await flow.dispatchGate(Object.assign({}, old, { advance_paid: true, advance_amount: '500' })), /full payment has not been received/, 'only the advance');
  assert.equal(await flow.dispatchGate(Object.assign({}, old, { balance_paid: true })), null, 'the balance was marked paid');
  assert.equal(await flow.dispatchGate(Object.assign({}, old, { advance_paid: true, advance_amount: '1000' })), null, 'the whole price was paid up front');
  cols.payment_transactions.docs.push({ _id: 'p1', type: 'payment', order_id: 'x', amount_minor: 50000 });
  assert.match(await flow.dispatchGate(old), /full payment has not been received/, 'half of it in the ledger');
  cols.payment_transactions.docs.push({ _id: 'p2', type: 'payment', order_id: 'x', amount_minor: 50000 });
  assert.equal(await flow.dispatchGate(old), null, 'all of it in the ledger');
  cols.payment_transactions.docs.push({ _id: 'r1', type: 'refund', order_id: 'x', amount_minor: 20000 });
  assert.match(await flow.dispatchGate(old), /full payment has not been received/, 'part of it was refunded again');
});

test('orders on the new workflow are gated by the ledger, and a sold-to-someone-else original is refused for every order', async () => {
  await reset();
  const o = { id: 'y', order_code: 'KKA-Y', flow_status: 'Artwork Completed', estimated_price: '1000' };
  assert.match(await flow.dispatchGate(o), /full payment/i);
  cols.payment_transactions.docs.push({ _id: 'p9', type: 'payment', order_id: 'y', amount_minor: 100000 });
  assert.equal(await flow.dispatchGate(o), null);
  assert.match(await flow.dispatchGate(Object.assign({}, o, { original_conflict: true })), /sold to another customer/);
  assert.match(await flow.dispatchGate({ id: 'z', status: 'Packing', estimated_price: '1', balance_paid: true, original_conflict: true }), /sold to another customer/);
});

test('every required notification is sent on BOTH channels across the whole journey', async () => {
  await reset();
  const ctx = { siteUrl: 'https://shop.test' };
  await flow.confirmOrder(await get(), 'admin', ctx);
  let o = await get();
  const sub = await flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 's1' }, ctx); o = await get();
  await flow.verifySubmission(o, sub._id, { verifiedMinor: 400000, admin: 'admin' }, ctx); o = await get();
  await flow.startProduction(o, 'admin', ctx); o = await get();
  await flow.markArtworkCompleted(o, 'admin', ctx); o = await get();
  cols.orders.docs[0].final_artwork_image = 'https://x.test/art.jpg'; cols.orders.docs[0].customer_confirmed = true; o = await get();
  await flow.requestBalance(o, 'admin', ctx); o = await get();
  const sub2 = await flow.submitPayment(o, 'balance', { utr: '999999999999', screenshotId: 's2' }, ctx); o = await get();
  await flow.verifySubmission(o, sub2._id, { verifiedMinor: 600000, admin: 'admin' }, ctx);

  const log = cols.notification_log.docs;
  const events = (ch) => log.filter(d => d.channel === ch).map(d => d.event);
  const expected = ['advance_instructions', 'payment_submitted', 'payment_verified', 'production_started', 'balance_request', 'payment_submitted', 'final_payment'];
  assert.deepEqual(events('email'), expected);
  assert.deepEqual(events('whatsapp'), expected);
  assert.ok(log.every(d => d.status === 'sent'));
  const adv = log.find(d => d.event === 'advance_instructions' && d.channel === 'email');
  ['KKA-1', 'Asha', '₹4,000.00', 'kishor@okhdfcbank', 'Kishor Kanna Arts', 'https://shop.test/pay?order_code=KKA-1', 'UTR'].forEach(t => assert.ok(adv.payload.html.includes(t), t));
  const bal = log.find(d => d.event === 'balance_request' && d.channel === 'whatsapp');
  assert.equal(bal.payload.params[3], '₹6,000.00');
});

test('WhatsApp outage: the order still advances and email still goes out; the failure is logged for retry', async () => {
  await reset(); waDown = true;
  await flow.confirmOrder(await get(), 'admin', { siteUrl: 'https://shop.test' });
  assert.equal((await get()).flow_status, 'Advance Payment Pending');
  const log = cols.notification_log.docs;
  assert.equal(log.find(d => d.channel === 'email').status, 'sent');
  const w = log.find(d => d.channel === 'whatsapp');
  assert.equal(w.status, 'failed');
  waDown = false;
  assert.equal((await notifier.retry(w._id)).status, 'sent');
});

test('rejection and partial verification notify the customer with the reason / remaining amount', async () => {
  await reset();
  await flow.confirmOrder(await get(), 'admin');
  let o = await get();
  const sub = await flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 's1' }); o = await get();
  await flow.rejectSubmission(o, sub._id, { note: 'No credit found', admin: 'admin' }); o = await get();
  const rej = cols.notification_log.docs.find(d => d.event === 'payment_rejected' && d.channel === 'email');
  assert.ok(rej.payload.html.includes('No credit found'));
  const sub2 = await flow.submitPayment(o, 'advance', { utr: '777777777777', screenshotId: 's2' }); o = await get();
  await flow.verifySubmission(o, sub2._id, { verifiedMinor: 150000, admin: 'admin' });
  const part = cols.notification_log.docs.find(d => d.event === 'payment_verified' && d.channel === 'whatsapp');
  assert.ok(part.payload.params[4].includes('₹2,500.00'));
});
