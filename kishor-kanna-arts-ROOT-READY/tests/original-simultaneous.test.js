// Several people acting on the SAME ready-made original at the same moment, through the real order workflow and the real
// expiry job. The pretend database (tests/fake-mongo.js) changes one document in one step, like MongoDB does, and a small
// random pause is added between database calls, so the requests overlap in many different orders. The same seeds run every
// time, so a failure can always be repeated.
//
// What must hold, whatever the order of events:
//   - one original, one buyer: only one order is reserved and told how to pay; the other is turned away and told nothing to pay
//   - an order is never both cancelled by the clock and accepted as paid
//   - a cancelled order never keeps (or takes back) the piece
//   - one cancellation email, even if the expiry job runs twice at once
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
const reservations = require('../services/reservations');

// ---- random pauses between database calls (seeded, so every run is the same) ----
let seed = 1;
const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pause = async () => { const n = Math.floor(rnd() * 4); for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const slow = (fn) => async (...a) => { await pause(); const r = await fn(...a); await pause(); return r; };
(function addPauses() {
  const getDB = fake.db.getDB.bind(fake.db);
  fake.db.getDB = async () => {
    const real = await getDB();
    return { collection: (name) => {
      const c = real.collection(name);
      const out = {};
      Object.keys(c).forEach((k) => { out[k] = k === 'find' ? c[k] : slow(c[k]); });   // find() hands back a cursor straight away
      return out;
    } };
  };
  ['findById', 'findOne', 'find', 'count', 'insertOne', 'updateById'].forEach((k) => { fake.db[k] = slow(fake.db[k].bind(fake.db)); });
})();

const ART = 'a1a1a1a1a1a1a1a1a1a1a1a1';
const A = 'b1b1b1b1b1b1b1b1b1b1b1b1', B = 'b2b2b2b2b2b2b2b2b2b2b2b2', C = 'b3b3b3b3b3b3b3b3b3b3b3b3';
const HOUR = 3600000;
const CFG = { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', advance_mode: 'percent', advance_percent: 50, original_hold_hours: 36,
  notify_events: { advance_instructions: true, payment_submitted: true, payment_verified: true, payment_rejected: true, final_payment: true } };

function world(runSeed) {
  seed = runSeed;
  fake.reset(); sent.length = 0;
  fake.unique('orders', 'original_lock');
  fake.unique('notification_log', 'dedupe_key');
  fake.unique('outbox', 'dedupe_key');
  fake.unique('manual_payments', 'utr_lock');     // the real database has these two (db.js): one open payment per order and stage, one use per UTR
  fake.unique('manual_payments', 'open_lock');
  fake.seed('payment_config', [{ _id: 'upi', value: CFG }]);
  fake.seed('artworks', [{ _id: ART, artwork_mode: 'original', title: 'Lion', price: '9000' }]);
  const base = { phone: '9999999999', status: 'Received', flow_status: 'Awaiting Admin Confirmation', order_type: 'original', artwork_id: ART, artwork_title: 'Lion', estimated_price: '9000' };
  fake.seed('orders', [
    Object.assign({ _id: A, order_code: 'KKA-A', name: 'Asha', email: 'asha@example.com' }, base),
    Object.assign({ _id: B, order_code: 'KKA-B', name: 'Bala', email: 'bala@example.com' }, base),
    Object.assign({ _id: C, order_code: 'KKA-C', name: 'Chitra', email: 'chitra@example.com' }, base)
  ]);
}
const order = async (id) => fake.db.normalize(fake.get('orders', id));
const art = () => fake.get('artworks', ART);
const mailTo = (who) => sent.filter((m) => m.to === who);
const lapse = () => { art().reserved_until = new Date(Date.now() - HOUR).toISOString(); };

const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

test('two customers for the same original, confirmed at the same moment: exactly one is reserved and told how to pay', async () => {
  const winners = new Set();
  for (const s of SEEDS) {
    world(s);
    const r = await Promise.allSettled([flow.confirmOrder(await order(A), 'admin'), flow.confirmOrder(await order(B), 'admin')]);
    const ok = r.map((x, i) => (x.status === 'fulfilled' ? [A, B][i] : null)).filter(Boolean);
    assert.equal(ok.length, 1, 'seed ' + s + ': exactly one order is confirmed, got ' + ok.length);
    const loser = ok[0] === A ? B : A;
    const lost = r[ok[0] === A ? 1 : 0];
    assert.equal(lost.reason && lost.reason.code, 'ORIGINAL_UNAVAILABLE', 'seed ' + s + ': the other one is told the piece is not available');
    assert.equal((await order(ok[0])).flow_status, 'Advance Payment Pending');
    assert.equal((await order(loser)).flow_status, 'Awaiting Admin Confirmation', 'seed ' + s + ': the other order did not move');
    assert.equal((await order(loser)).advance_due_minor, undefined, 'seed ' + s + ': nothing to pay was set for the other order');
    assert.equal(art().reserved_by_order, ok[0], 'seed ' + s + ': the piece is held for the confirmed order only');
    assert.ok(art().reserved_until, 'seed ' + s + ': the hold has an end time');
    const winnerMail = ok[0] === A ? 'asha@example.com' : 'bala@example.com', loserMail = ok[0] === A ? 'bala@example.com' : 'asha@example.com';
    assert.equal(mailTo(winnerMail).length, 1, 'seed ' + s + ': the confirmed customer got one payment email');
    assert.equal(mailTo(loserMail).length, 0, 'seed ' + s + ': the other customer got no payment instructions');
    winners.add(ok[0]);
  }
  assert.equal(winners.size, 2, 'the random pauses really changed who gets there first (both customers won at least once)');
});

test('three customers at once: still exactly one winner', async () => {
  for (const s of SEEDS) {
    world(1000 + s);
    const r = await Promise.allSettled([flow.confirmOrder(await order(A), 'admin'), flow.confirmOrder(await order(B), 'admin'), flow.confirmOrder(await order(C), 'admin')]);
    const won = r.filter((x) => x.status === 'fulfilled').length;
    assert.equal(won, 1, 'seed ' + s + ': one winner, got ' + won);
    assert.ok(r.filter((x) => x.status === 'rejected').every((x) => x.reason.code === 'ORIGINAL_UNAVAILABLE'), 'seed ' + s + ': the others are told the piece is not available');
    assert.equal(sent.length, 1, 'seed ' + s + ': one payment email in total');
    const held = [A, B, C].filter((id) => art().reserved_by_order === id);
    assert.equal(held.length, 1);
    assert.equal((await order(held[0])).flow_status, 'Advance Payment Pending');
  }
});

test('the admin double-clicks Confirm on one order: one reservation and one payment email', async () => {
  for (const s of SEEDS) {
    world(2000 + s);
    await Promise.allSettled([flow.confirmOrder(await order(A), 'admin'), flow.confirmOrder(await order(A), 'admin')]);
    assert.equal((await order(A)).flow_status, 'Advance Payment Pending');
    assert.equal(art().reserved_by_order, A);
    assert.equal(mailTo('asha@example.com').length, 1, 'seed ' + s + ': the customer is not sent the instructions twice');
  }
});

test('a customer submits the payment at the very moment the clock runs out: never cancelled AND paid, and a cancelled order never keeps the piece', async () => {
  const ends = new Set();
  for (const s of SEEDS) {
    world(3000 + s);
    await flow.confirmOrder(await order(A), 'admin');
    lapse();
    const o = await order(A);
    const r = await Promise.allSettled([flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 'private/a' }), reservations.expireLapsedHolds()]);
    const a = await order(A);
    const payments = fake.all('manual_payments').filter((p) => p.status === 'awaiting' || p.status === 'verified');
    if (a.flow_status === 'Order Cancelled') {
      ends.add('cancelled');
      assert.equal(payments.length, 0, 'seed ' + s + ': a cancelled order has no payment waiting for the bank check');
      assert.equal(art().reserved_by_order, undefined, 'seed ' + s + ': a cancelled order does not hold the piece (reserved for ' + art().reserved_by_order + ')');
      assert.equal(r[0].status, 'rejected', 'seed ' + s + ': the customer was told the payment was not accepted');
    } else {
      ends.add('paid');
      assert.equal(a.flow_status, 'Advance Payment Verification', 'seed ' + s + ': the payment went through to the admin');
      assert.equal(payments.length, 1);
      assert.equal(art().reserved_by_order, A, 'seed ' + s + ': a payment waiting for the admin keeps the piece held');
      assert.equal(art().reserved_until, undefined, 'seed ' + s + ': with no end time until the admin decides');
    }
    assert.ok(mailTo('asha@example.com').length <= 2, 'seed ' + s + ': at most the instructions and one more notice');
  }
  assert.ok(ends.size >= 1);
});

test('the expiry job running twice at once (two servers during a deploy): one cancellation, one email', async () => {
  for (const s of SEEDS) {
    world(4000 + s);
    await flow.confirmOrder(await order(A), 'admin');
    lapse();
    await Promise.all([reservations.expireLapsedHolds(), reservations.expireLapsedHolds()]);
    const a = await order(A);
    assert.equal(a.flow_status, 'Order Cancelled');
    assert.equal(a.cancel_kind, 'reservation_expired');
    assert.equal(art().reserved_by_order, undefined);
    assert.equal(fake.all('outbox').filter((m) => m.to === 'asha@example.com').length, 1, 'seed ' + s + ': one "reservation ended" email');
    assert.equal(a.flow_history.filter((h) => h.to === 'Order Cancelled').length, 1, 'seed ' + s + ': cancelled once');
  }
});

test('the next customer is confirmed while the old reservation is being cleaned up: the new customer keeps the piece', async () => {
  for (const s of SEEDS) {
    world(5000 + s);
    await flow.confirmOrder(await order(A), 'admin');
    lapse();
    const r = await Promise.allSettled([reservations.expireLapsedHolds(), flow.confirmOrder(await order(B), 'admin')]);
    assert.equal(r[1].status, 'fulfilled', 'seed ' + s + ': a lapsed reservation never blocks the next customer');
    assert.equal(art().reserved_by_order, B, 'seed ' + s + ': the new customer keeps the piece (the old order\'s cleanup does not take it away)');
    assert.equal((await order(B)).flow_status, 'Advance Payment Pending');
    assert.equal((await order(A)).flow_status, 'Order Cancelled');
    assert.equal(mailTo('bala@example.com').length, 1);
  }
});

test('when the clock runs out, the wallet credit and coupon use of the cancelled order go back to the customer', async () => {
  world(6000);
  fake.seed('customers', [{ _id: 'c0c0c0c0c0c0c0c0c0c0c0c0', email: 'asha@example.com', wallet_balance: 100 }]);
  fake.seed('coupons', [{ _id: 'd0d0d0d0d0d0d0d0d0d0d0d0', code: 'WELCOME', active: true, used_count: 1, max_uses: 5 }]);
  Object.assign(fake.get('orders', A), { customer_id: 'c0c0c0c0c0c0c0c0c0c0c0c0', wallet_used: 300, coupon_code: 'WELCOME', coupon_claimed: true });
  await flow.confirmOrder(await order(A), 'admin');
  lapse();
  await reservations.expireLapsedHolds();
  assert.equal((await order(A)).flow_status, 'Order Cancelled');
  assert.equal(fake.get('customers', 'c0c0c0c0c0c0c0c0c0c0c0c0').wallet_balance, 400, 'the 300 taken from the wallet is back');
  assert.equal(fake.get('coupons', 'd0d0d0d0d0d0d0d0d0d0d0d0').used_count, 0, 'the coupon can be used again');
});

test('the customer taps "I have paid" twice at the same moment: one payment is recorded and the piece stays held with no end time', async () => {
  for (const s of SEEDS) {
    world(7000 + s);
    await flow.confirmOrder(await order(A), 'admin');
    const o = await order(A);
    const utr2 = s % 2 ? '412345678901' : '512345678902';   // the same number twice, or two different numbers
    const r = await Promise.allSettled([
      flow.submitPayment(o, 'advance', { utr: '412345678901', screenshotId: 'private/a' }),
      flow.submitPayment(o, 'advance', { utr: utr2, screenshotId: 'private/a2' })
    ]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1, 'seed ' + s + ': exactly one tap is accepted');
    assert.equal((await order(A)).flow_status, 'Advance Payment Verification');
    assert.equal(fake.all('manual_payments').filter((p) => p.status === 'awaiting').length, 1, 'seed ' + s + ': one payment waits for the admin');
    assert.equal(art().reserved_by_order, A);
    assert.equal(art().reserved_until, undefined, 'seed ' + s + ': a payment waiting for the admin keeps the piece with no end time (the second tap did not give it one)');
  }
});

test('the first customer pays late at the very moment the second customer is confirmed: exactly one of them holds the piece, the other is turned away cleanly', async () => {
  const outcomes = new Set();
  for (const s of SEEDS) {
    world(8000 + s);
    await flow.confirmOrder(await order(A), 'admin');
    lapse();   // Asha's time ran out and the clean-up has not run yet
    const r = await Promise.allSettled([
      flow.submitPayment(await order(A), 'advance', { utr: '412345678901', screenshotId: 'private/a' }),
      flow.confirmOrder(await order(B), 'admin')
    ]);
    const aPaid = r[0].status === 'fulfilled', bConfirmed = r[1].status === 'fulfilled';
    assert.notEqual(aPaid, bConfirmed, 'seed ' + s + ': exactly one of them got the piece (Asha paid: ' + aPaid + ', Bala confirmed: ' + bConfirmed + ')');
    const waiting = fake.all('manual_payments').filter((p) => p.status === 'awaiting');
    if (aPaid) {
      outcomes.add('asha');
      assert.equal(art().reserved_by_order, A);
      assert.equal(art().reserved_until, undefined, 'seed ' + s + ': Asha\'s payment waits for the admin, so the piece has no end time');
      assert.equal((await order(A)).flow_status, 'Advance Payment Verification');
      assert.equal((await order(B)).flow_status, 'Awaiting Admin Confirmation', 'seed ' + s + ': Bala\'s order did not move');
      assert.equal(r[1].reason.code, 'ORIGINAL_UNAVAILABLE');
      assert.equal(mailTo('bala@example.com').length, 0, 'seed ' + s + ': Bala was told nothing to pay');
      assert.equal(waiting.length, 1);
    } else {
      outcomes.add('bala');
      assert.equal(art().reserved_by_order, B);
      assert.ok(art().reserved_until, 'seed ' + s + ': Bala has a normal time window');
      assert.equal((await order(B)).flow_status, 'Advance Payment Pending');
      assert.equal(r[0].reason.code, 'ORIGINAL_UNAVAILABLE', 'seed ' + s + ': Asha is told not to pay');
      assert.equal((await order(A)).flow_status, 'Advance Payment Pending', 'seed ' + s + ': Asha\'s order did not move');
      assert.equal(waiting.length, 0, 'seed ' + s + ': no payment is left waiting for the bank check');
      assert.equal(mailTo('bala@example.com').length, 1);
    }
  }
  assert.equal(outcomes.size, 2, 'the random pauses really changed who gets there first (each customer won at least once)');
});

