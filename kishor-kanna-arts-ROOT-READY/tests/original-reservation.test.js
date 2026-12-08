// A ready-made ORIGINAL artwork through the whole payment workflow, with the real services and a pretend MongoDB:
//   confirm (reserve BEFORE any payment instruction) -> customer pays -> admin verifies (the piece is sold) -> cancel / expire / refund.
// Also: a verified payment for a piece somebody else owns is never reported as success.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMongo } = require('./fake-mongo');

process.env.SITE_URL = 'https://shop.test';
const fake = createFakeMongo();
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fake.db };

const sent = [];
const notifier = require('../services/notifier');
notifier.setDeps({
  mailer: { isConfigured: () => true, async sendMail(m) { sent.push(m); return { sent: true }; } },
  whatsapp: { isConfigured: () => false, async sendTemplate() { return { skipped: true }; } },
  toE164: (p) => '+91' + p
});
const flow = require('../services/orderflow');
const originals = require('../services/originals');
const reservations = require('../services/reservations');
const ledger = require('../services/ledger');
const manualpay = require('../services/manualpay');

const ART = 'a1a1a1a1a1a1a1a1a1a1a1a1';
const ART_B = 'a2a2a2a2a2a2a2a2a2a2a2a2';
const A = 'b1b1b1b1b1b1b1b1b1b1b1b1', B = 'b2b2b2b2b2b2b2b2b2b2b2b2', C = 'b3b3b3b3b3b3b3b3b3b3b3b3';
const HOUR = 3600000;
const CFG = { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', advance_mode: 'percent', advance_percent: 50, original_hold_hours: 36,
  notify_events: { advance_instructions: true, payment_submitted: true, payment_verified: true, payment_rejected: true, final_payment: true } };

function world() {
  fake.reset(); sent.length = 0;
  fake.unique('orders', 'original_lock');
  fake.unique('notification_log', 'dedupe_key');
  fake.unique('outbox', 'dedupe_key');
  fake.seed('payment_config', [{ _id: 'upi', value: CFG }]);
  fake.seed('artworks', [{ _id: ART, artwork_mode: 'original', title: 'Lion', price: '9000' }, { _id: ART_B, artwork_mode: 'original', title: 'Tiger', price: '5000' }]);
  const base = { name: 'Asha', email: 'asha@example.com', phone: '9999999999', status: 'Received', flow_status: 'Awaiting Admin Confirmation', order_type: 'original', artwork_id: ART, artwork_title: 'Lion', estimated_price: '9000' };
  fake.seed('orders', [
    Object.assign({ _id: A, order_code: 'KKA-A' }, base),
    Object.assign({ _id: B, order_code: 'KKA-B', name: 'Bala', email: 'bala@example.com' }, base),
    Object.assign({ _id: C, order_code: 'KKA-C', order_type: 'commission', artwork_id: null, source_artwork_id: ART, estimated_price: '4000' }, { name: 'Chitra', email: 'c@example.com', phone: '9888888888', status: 'Received', flow_status: 'Awaiting Admin Confirmation' })
  ]);
}
const order = async (id) => fake.db.normalize(await fake.db.findById('orders', id));
const art = (id) => fake.get('artworks', id || ART);
const pay = async (id, utr, stage) => flow.submitPayment(await order(id), stage || 'advance', { utr: utr || '412345678901', screenshotId: 'private/abc' });
const verify = async (id, rec, minor) => flow.verifySubmission(await order(id), rec._id, { verifiedMinor: minor, note: 'seen in bank', admin: 'admin' });

test('confirming an original reserves it BEFORE payment instructions go out, and asks for the full price', async () => {
  world();
  const before = Date.now();
  await flow.confirmOrder(await order(A), 'admin');
  const o = await order(A);
  assert.equal(o.flow_status, 'Advance Payment Pending');
  assert.equal(o.advance_due_minor, 900000, 'a finished original is paid in full, not 50%');
  assert.equal(art().reserved_by_order, A);
  const hours = (Date.parse(art().reserved_until) - before) / HOUR;
  assert.ok(hours > 35.9 && hours < 36.1, 'held for the admin-chosen 36 hours, got ' + hours);
  assert.notEqual(art().sold, true, 'reserved is not sold yet');
  const mail = sent.find((m) => /asha@example.com/.test(m.to));
  assert.ok(mail, 'the payment instructions were sent');
  assert.match(mail.html, /9,000\.00/);
});

test('a second order for a reserved piece cannot be confirmed, and gets NO payment instructions', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  sent.length = 0;
  await assert.rejects(flow.confirmOrder(await order(B), 'admin'), (e) => e.code === 'ORIGINAL_UNAVAILABLE' && /reserved for another customer until/.test(e.userMessage));
  const b = await order(B);
  assert.equal(b.flow_status, 'Awaiting Admin Confirmation');
  assert.equal(b.advance_due_minor, undefined);
  assert.equal(sent.length, 0, 'no email or payment instruction for the second customer');
  assert.equal(art().reserved_by_order, A, 'the first reservation is untouched');
});

test('if the order cannot move on after the piece was reserved, the reservation is given back', async () => {
  world();
  fake.failNext('orders', 'updateOne');          // the status change fails
  await assert.rejects(flow.confirmOrder(await order(A), 'admin'), /pretend database failure/);
  assert.equal(art().reserved_by_order, undefined);
  assert.equal((await order(A)).flow_status, 'Awaiting Admin Confirmation');
  await flow.confirmOrder(await order(B), 'admin');   // so the piece is free for the next order
  assert.equal(art().reserved_by_order, B);
});

test('confirming twice does not disturb the reservation', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  await assert.rejects(flow.confirmOrder(await order(A), 'admin'), { code: 'BAD_TRANSITION' });
  assert.equal(art().reserved_by_order, A);
});

test('commission orders never touch an artwork: no reservation, no lock, the normal advance rule', async () => {
  world();
  await flow.confirmOrder(await order(C), 'admin');
  const c = await order(C);
  assert.equal(c.advance_due_minor, 200000, '50% of 4,000');
  assert.equal(art().reserved_by_order, undefined);
  const rec = await pay(C, '777788889999');
  await verify(C, rec, 200000);
  assert.equal(art().sold, undefined);
  assert.equal((await order(C)).original_lock, undefined);
  assert.deepEqual(fake.calls.filter((x) => x.col === 'artworks'), [], 'an artwork was never written for a commission order');
});

test('a submitted payment keeps the piece reserved with no end date until the admin decides', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  assert.ok(art().reserved_until);
  await pay(A);
  assert.equal((await order(A)).flow_status, 'Advance Payment Verification');
  assert.equal(art().reserved_by_order, A);
  assert.equal(art().reserved_until, undefined, 'open-ended while the payment waits for the bank check');
  assert.equal((await originals.findLapsedHolds({ nowMs: Date.now() + 1000 * HOUR })).length, 0, 'the clock never releases it');
});

test('verified full payment SELLS the original: sold to this order, locked, reservation gone, order Fully Paid', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  const rec = await pay(A);
  const v = await verify(A, rec, 900000);
  assert.equal(v.conflict, undefined);
  assert.equal(v.to, 'Fully Paid');
  assert.equal(art().sold, true);
  assert.equal(art().sold_to_order, A);
  assert.equal(art().reserved_by_order, undefined);
  const o = await order(A);
  assert.equal(o.original_lock, ART);
  assert.equal(o.payment_status, 'paid');
  assert.deepEqual(await ledger.totalsForOrder(A), { paid: 900000, refunded: 0 });
  // nobody can order or reserve it any more
  await assert.rejects(flow.confirmOrder(await order(B), 'admin'), (e) => e.code === 'ORIGINAL_UNAVAILABLE');
});

test('a part payment on an original does NOT sell it: it stays reserved with a fresh time window', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  const rec = await pay(A);
  const v = await verify(A, rec, 300000);
  assert.equal(v.to, 'Advance Payment Pending');
  assert.notEqual(art().sold, true);
  assert.equal(art().reserved_by_order, A);
  assert.ok(art().reserved_until, 'a new time window to pay the rest');
  assert.equal((await order(A)).original_lock, undefined);
  // the customer pays the rest and then it is sold
  const rec2 = await pay(A, '555566667777');
  assert.equal((await verify(A, rec2, 600000)).to, 'Fully Paid');
  assert.equal(art().sold, true);
});

test('rejecting a payment gives the customer a fresh time window; they can submit again', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  const rec = await pay(A);
  await flow.rejectSubmission(await order(A), rec._id, { note: 'No credit found', admin: 'admin' });
  assert.equal((await order(A)).flow_status, 'Payment Rejected');
  assert.equal(art().reserved_by_order, A);
  assert.ok(art().reserved_until, 'a normal time window again');
  const rec2 = await pay(A, '888899990000');
  assert.equal((await verify(A, rec2, 900000)).to, 'Fully Paid');
});

test('a customer cannot submit a payment for a piece reserved for somebody else, and the failed attempt changes nothing', async () => {
  world();
  // B was confirmed before reservations existed (no reservation), then A is confirmed and reserves it
  fake.get('orders', B).flow_status = 'Advance Payment Pending'; fake.get('orders', B).advance_due_minor = 900000;
  await flow.confirmOrder(await order(A), 'admin');
  await assert.rejects(pay(B), (e) => e.code === 'ORIGINAL_UNAVAILABLE' && /do not pay/i.test(e.userMessage));
  assert.equal((await order(B)).flow_status, 'Advance Payment Pending');
  assert.equal(fake.all('manual_payments').length, 0, 'no submission was recorded');
  assert.equal(art().reserved_by_order, A);
});

test('a verified payment for a piece somebody else already owns is NEVER a success: recorded, flagged, blocked', async () => {
  world();
  // Both customers paid BEFORE reservations existed (two old submissions are waiting for the admin), so nothing held the piece.
  // They are written straight into the database, because the new customer page would refuse the second one.
  const old = {};
  for (const [id, utr] of [[A, '111122223333'], [B, '444455556666']]) {
    const o = fake.get('orders', id);
    o.flow_status = 'Advance Payment Verification'; o.advance_due_minor = 900000;
    old[id] = await manualpay.createSubmission({ orderId: id, orderCode: o.order_code, stage: 'advance', utr, screenshotUrl: 'private/x', dueMinor: 900000 });
  }
  const recA = old[A], recB = old[B];
  assert.equal((await verify(A, recA, 900000)).to, 'Fully Paid');
  const r = await verify(B, recB, 900000);
  assert.equal(r.conflict, true);
  assert.equal(r.to, null);
  assert.match(r.message, /already been bought by another customer|already been sold/);
  const b = await order(B);
  assert.equal(b.original_conflict, true);
  assert.equal(b.payment_status, 'refund_needed');
  assert.equal(b.payment_review, true);
  assert.equal(b.flow_status, 'Advance Payment Verification', 'the order does not move forward');
  assert.equal(b.original_lock, undefined);
  assert.equal(art().sold_to_order, A, 'the first payer keeps the piece');
  assert.deepEqual(await ledger.totalsForOrder(B), { paid: 900000, refunded: 0 }, 'the money is on record so a refund can be worked out');
  // it can never be produced or dispatched, only cancelled
  await assert.rejects(flow.startProduction(b, 'admin'), { code: 'BAD_TRANSITION' }, 'not even allowed from where it is');
  // ...and even if it somehow sat in a state that normally allows the move, the sold-elsewhere flag still stops it
  fake.get('orders', B).flow_status = 'Advance Payment Confirmed';
  const b2 = await order(B);
  await assert.rejects(flow.startProduction(b2, 'admin'), { code: 'ORIGINAL_CONFLICT' });
  await assert.rejects(flow.transition(b2, 'Fully Paid', { by: 'admin' }), { code: 'ORIGINAL_CONFLICT' });
  assert.match(await flow.dispatchGate(b2), /sold to another customer/);
  assert.equal((await order(B)).flow_status, 'Advance Payment Confirmed', 'nothing moved');
  await flow.transition(b2, 'Order Cancelled', { by: 'admin' });
  assert.equal((await order(B)).flow_status, 'Order Cancelled');
  // the loser's cancel never relists the winner's piece
  assert.equal(await reservations.releaseOnCancel(await order(B)), true);
  assert.equal(art().sold, true);
});

test('verifying twice, or a crash half-way, never double counts and the retry finishes the job', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  const rec = await pay(A);
  fake.failNext('payment_transactions', 'insertOne');   // crash right after the bank amount was saved
  await assert.rejects(verify(A, rec, 900000), /pretend database failure/);
  assert.equal((await order(A)).flow_status, 'Advance Payment Verification');
  assert.equal(fake.all('payment_transactions').length, 0);
  const again = await verify(A, rec, 900000);              // the admin simply presses Approve again
  assert.equal(again.to, 'Fully Paid');
  assert.equal(fake.all('payment_transactions').length, 1, 'counted exactly once');
  assert.equal(art().sold_to_order, A);
  await assert.rejects(verify(A, rec, 900000), { code: 'ALREADY_DECIDED' });   // a third click after it is all done
  assert.equal(fake.all('payment_transactions').length, 1);
});

test('a payment id that belongs to another order is refused before anything changes', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  const rec = await pay(A);
  await assert.rejects(flow.verifySubmission(await order(C), rec._id, { verifiedMinor: 900000, admin: 'admin' }), { code: 'MISMATCH' });
  assert.equal(fake.all('manual_payments')[0].status, 'awaiting', 'the submission was not touched');
});

// ---------- cancelling ----------

test('cancelling an unpaid reserved order gives the piece back at once', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  await flow.transition(await order(A), 'Order Cancelled', { by: 'admin' });
  assert.equal(await reservations.releaseOnCancel(await order(A)), true);
  assert.equal(art().reserved_by_order, undefined);
  await flow.confirmOrder(await order(B), 'admin');
  assert.equal(art().reserved_by_order, B);
});

test('cancelling a PAID original gives back the reservation but keeps the piece sold until the refund is paid', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  const rec = await pay(A);
  await verify(A, rec, 900000);
  await flow.transition(await order(A), 'Order Cancelled', { by: 'admin' }).catch(() => {});   // Fully Paid cannot be cancelled by the workflow; the admin form is used
  assert.equal(await reservations.releaseOnCancel(await order(A)), false, 'money is held: the piece stays with this order');
  assert.equal(art().sold, true);
  // the refund is paid out, then the piece comes back
  await ledger.recordRefund({ order: await order(A), amountMinor: 900000, reason: 'cancelled', method: 'upi_manual', by: 'admin' });
  assert.equal(await reservations.releaseOnCancel(await order(A)), true);
  assert.equal(art().sold, false);
  assert.equal((await order(A)).original_lock, undefined);
});

// ---------- expiry ----------

test('expiry: an unpaid order whose reservation ran out is cancelled, the piece is back on sale and the customer is told once', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  const later = Date.now() + 37 * HOUR;
  const out = await reservations.expireLapsedHolds({ nowMs: later });
  assert.deepEqual(out, { checked: 1, cancelled: 1, released: 0, kept: 0 });
  const o = await order(A);
  assert.equal(o.flow_status, 'Order Cancelled');
  assert.equal(o.status, 'Cancelled');
  assert.equal(o.cancel_kind, 'reservation_expired');
  assert.equal(art().reserved_by_order, undefined);
  const mail = fake.all('outbox');
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, 'asha@example.com');
  assert.match(mail[0].subject, /reservation/i);
  assert.match(mail[0].html, /Nothing was charged/);
  assert.deepEqual(await reservations.expireLapsedHolds({ nowMs: later }), { checked: 0, cancelled: 0, released: 0, kept: 0 }, 'a second run does nothing');
  assert.equal(fake.all('outbox').length, 1, 'one email only');
  // and the next customer can now be confirmed
  await flow.confirmOrder(await order(B), 'admin');
  assert.equal(art().reserved_by_order, B);
});

test('expiry: nothing happens before the time is up', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  assert.deepEqual(await reservations.expireLapsedHolds({ nowMs: Date.now() + 35 * HOUR }), { checked: 0, cancelled: 0, released: 0, kept: 0 });
  assert.equal((await order(A)).flow_status, 'Advance Payment Pending');
});

test('expiry: an order with money received is never cancelled by the clock; the admin decides', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  const rec = await pay(A);
  await verify(A, rec, 300000);                          // part payment: back to Pending with a new window
  const out = await reservations.expireLapsedHolds({ nowMs: Date.now() + 100 * HOUR });
  assert.equal(out.cancelled, 0);
  assert.equal(out.kept, 1);
  assert.equal((await order(A)).flow_status, 'Advance Payment Pending');
  assert.equal(art().reserved_by_order, A);
  assert.equal(art().reserved_until, undefined, 'now open-ended until the admin decides');
});

test('expiry: a stray reservation for an order that does not exist or was never confirmed is released', async () => {
  world();
  fake.get('artworks', ART).reserved_by_order = 'ffffffffffffffffffffffff';
  fake.get('artworks', ART).reserved_until = new Date(Date.now() - HOUR).toISOString();
  fake.get('artworks', ART_B).reserved_by_order = B;
  fake.get('artworks', ART_B).reserved_until = new Date(Date.now() - HOUR).toISOString();
  fake.get('orders', B).artwork_id = ART_B;
  const out = await reservations.expireLapsedHolds();
  assert.equal(out.released, 2);
  assert.equal(art(ART).reserved_by_order, undefined);
  assert.equal(art(ART_B).reserved_by_order, undefined);
});

test('expiry never blocks the sale: a lapsed reservation is already free for the next confirmation, even before the job runs', async () => {
  world();
  await flow.confirmOrder(await order(A), 'admin');
  fake.get('artworks', ART).reserved_until = new Date(Date.now() - HOUR).toISOString();    // time ran out, job has not run
  await flow.confirmOrder(await order(B), 'admin');
  assert.equal(art().reserved_by_order, B);
  // A's customer now tries to pay: refused, because the piece moved on
  await assert.rejects(pay(A), (e) => e.code === 'ORIGINAL_UNAVAILABLE');
  // and the job later cleans up A's order without touching B's reservation
  fake.get('artworks', ART).reserved_until = new Date(Date.now() + HOUR).toISOString();
  assert.equal((await reservations.expireLapsedHolds({ nowMs: Date.now() + 2 * HOUR })).cancelled, 1, 'B is the one past its time here');
});

test('the shop shows what the piece is: available, reserved or sold', async () => {
  world();
  assert.equal(originals.statusOf(art()), 'available');
  await flow.confirmOrder(await order(A), 'admin');
  assert.equal(originals.statusOf(art()), 'reserved');
  const rec = await pay(A);
  await verify(A, rec, 900000);
  assert.equal(originals.statusOf(art()), 'sold');
});
