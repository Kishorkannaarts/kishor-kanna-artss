// Original (one-of-a-kind) artworks: claiming, reserving, expiring and releasing.
// The REAL services/originals.js runs against a pretend MongoDB (tests/fake-mongo.js) that behaves like the real database where
// it matters here: every update changes one document in one step, matchedCount is honest, and the unique index on
// orders.original_lock refuses a second order for the same piece (error 11000).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMongo } = require('./fake-mongo');

const fake = createFakeMongo();
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fake.db };
const originals = require('../services/originals');
const { claimOriginal, flagConflict, relistIfHolder } = originals;

const ART1 = 'a1a1a1a1a1a1a1a1a1a1a1a1';
const ART2 = 'a2a2a2a2a2a2a2a2a2a2a2a2';
const HOUR = 3600000;
const T0 = Date.parse('2026-12-08T10:00:00.000Z');

function world(artworks) {
  fake.reset();
  fake.unique('orders', 'original_lock');
  fake.seed('artworks', artworks || [{ _id: ART1, artwork_mode: 'original', title: 'Lion', price: '9000' }]);
  fake.seed('orders', []);
  const add = (id, extra) => {
    const doc = Object.assign({ _id: id, order_code: 'KKA-' + id, order_type: 'original', artwork_id: ART1 }, extra || {});
    fake.all('orders').push(JSON.parse(JSON.stringify(doc)));
    return Object.assign({}, doc, { id });
  };
  return { add, art: (id) => fake.get('artworks', id || ART1), order: (id) => fake.get('orders', id) };
}

// ---------- claiming (the first VERIFIED payment wins) ----------

test('first payer wins an original; second payer loses', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  const first = await claimOriginal(a);
  assert.equal(first.ok, true);
  const r = await claimOriginal(b);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'paid_by_another');
  assert.equal(w.art().sold, true);
  assert.equal(w.art().sold_to_order, 'oA');
  assert.equal(w.order('oA').original_lock, ART1);
  assert.equal(w.order('oB').original_lock, undefined, 'the loser never holds the lock');
});

test('two simultaneous payers: exactly one wins', async () => {
  const w = world();
  const orders = ['o1', 'o2', 'o3'].map((id) => w.add(id));
  const results = await Promise.all(orders.map((o) => claimOriginal(o)));
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(fake.all('orders').filter((o) => o.original_lock === ART1).length, 1);
  const winner = fake.all('orders').find((o) => o.original_lock === ART1)._id;
  assert.equal(w.art().sold_to_order, winner);
  results.filter((r) => !r.ok).forEach((r) => assert.ok(['paid_by_another', 'already_sold'].includes(r.reason), r.reason));
});

test('a replayed claim for the winner is still OK (idempotent), even with an out-of-date copy of the order', async () => {
  const w = world();
  const a = w.add('oA');
  assert.equal((await claimOriginal(a)).ok, true);
  assert.equal((await claimOriginal(a)).ok, true, 'the copy has no lock but the database does');
  assert.equal((await claimOriginal(Object.assign({}, a, { original_lock: ART1 }))).ok, true);
  assert.equal(w.art().sold_to_order, 'oA');
});

test('a replay repairs a piece that lost its "sold" mark in a crash', async () => {
  const w = world();
  const a = w.add('oA', { original_lock: ART1 });   // the lock was saved, the artwork update never happened
  assert.equal(w.art().sold, undefined);
  const r = await claimOriginal(a);
  assert.equal(r.ok, true);
  assert.equal(w.art().sold, true);
  assert.equal(w.art().sold_to_order, 'oA');
});

test('an artwork already marked sold cannot be claimed, and the order is left untouched', async () => {
  const w = world([{ _id: ART2, artwork_mode: 'original', sold: true }]);
  const a = w.add('oA', { artwork_id: ART2 });
  const r = await claimOriginal(a);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'already_sold');
  assert.equal(w.order('oA').original_lock, undefined);
});

test('different artworks do not interfere', async () => {
  const w = world([{ _id: ART1, artwork_mode: 'original' }, { _id: ART2, artwork_mode: 'original' }]);
  const a = w.add('oA'), b = w.add('oB', { artwork_id: ART2 });
  assert.equal((await claimOriginal(a)).ok, true);
  assert.equal((await claimOriginal(b)).ok, true);
});

// ---------- an unsuccessful claim NEVER returns success ----------

test('claiming an artwork that does not exist fails and changes nothing', async () => {
  const w = world([]);
  const a = w.add('oA');
  const r = await claimOriginal(a);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'artwork_missing');
  assert.equal(w.order('oA').original_lock, undefined);
});

test('a bad artwork id, a missing order and no order at all all fail', async () => {
  const w = world();
  assert.equal((await claimOriginal(w.add('oA', { artwork_id: 'not-a-real-id' }))).reason, 'bad_artwork');
  assert.equal((await claimOriginal(null)).ok, false);
  const ghost = { id: 'ghost', order_code: 'KKA-GHOST', artwork_id: ART1 };   // never saved in the database
  const r = await claimOriginal(ghost);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_order');
  assert.equal(w.art().sold, undefined, 'a failed claim gives the piece back');
  assert.equal(w.art().sold_to_order, undefined);
});

test('when the order cannot take the lock (matchedCount 0), the artwork is given back and the claim fails', async () => {
  const w = world();
  const a = w.add('oA');
  // the order is deleted in the moment between the artwork update and the lock update
  fake.hooks.afterFindById = (name) => { if (name === 'orders') { fake.all('orders').length = 0; fake.hooks.afterFindById = null; } };
  const r = await claimOriginal(a);
  assert.equal(r.ok, false);
  assert.equal(w.art().sold, false);
  assert.equal(w.art().sold_to_order, undefined);
});

test('a database error while taking the lock gives the piece back and is not swallowed', async () => {
  const w = world();
  const a = w.add('oA');
  fake.failNext('orders', 'updateOne');
  await assert.rejects(claimOriginal(a), /pretend database failure/);
  assert.notEqual(w.art().sold, true);
  assert.equal(w.art().sold_to_order, undefined);
  assert.equal((await claimOriginal(a)).ok, true, 'a retry then works');
});

test('the unique index is the last line of defence: another order already holds the lock', async () => {
  const w = world();
  w.add('oOLD', { original_lock: ART1 });   // an old order still holds the lock although the piece shows as unsold
  const b = w.add('oB');
  const r = await claimOriginal(b);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'paid_by_another');
  assert.notEqual(w.art().sold, true, 'the piece is given back');
  assert.equal(w.order('oB').original_lock, undefined);
});

test('commission orders are never locked: claiming is a no-op that touches nothing', async () => {
  const w = world();
  const c = w.add('oC', { order_type: 'commission', artwork_id: null, source_artwork_id: ART1 });
  const r = await claimOriginal(c);
  assert.equal(r.ok, true);
  assert.equal(r.applicable, false);
  assert.equal(w.art().sold, undefined);
  assert.equal(w.order('oC').original_lock, undefined);
  assert.equal((await originals.reserve(c)).reason, 'not_original');
});

// ---------- conflicts and relisting ----------

test('flagConflict marks the loser for refund, once', async () => {
  const w = world();
  const loser = w.add('oL');
  assert.equal(await flagConflict(loser), true);
  assert.equal(await flagConflict(loser), false);
  const doc = w.order('oL');
  assert.equal(doc.payment_status, 'refund_needed');
  assert.equal(doc.original_conflict, true);
  assert.equal(doc.payment_review, true, 'shows up in the Finance review list');
  assert.equal(doc.original_lock, undefined);
});

test('cancelling an UNPAID order never relists an original someone else bought', async () => {
  const w = world();
  const winner = w.add('oW'), unpaid = w.add('oU');
  await claimOriginal(winner);
  assert.equal(await relistIfHolder(unpaid), false);
  assert.equal(w.art().sold, true);
  assert.equal(w.order('oW').original_lock, ART1);
});

test('cancelling the order that holds the original does relist it', async () => {
  const w = world();
  const winner = w.add('oW');
  await claimOriginal(winner);
  assert.equal(await relistIfHolder(winner), true);
  assert.equal(w.art().sold, false);
  assert.equal(w.art().sold_to_order, undefined);
  assert.equal(w.order('oW').original_lock, undefined);
  assert.equal(await relistIfHolder(winner), false, 'a second release does nothing');
});

test('a relisted original can be sold to the next customer', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  await claimOriginal(a);
  await originals.releaseAll(a);
  assert.equal((await claimOriginal(b)).ok, true);
  assert.equal(w.art().sold_to_order, 'oB');
});

// ---------- reserving ----------

test('reserve: the piece is held for one order, with an expiry', async () => {
  const w = world();
  const a = w.add('oA');
  const r = await originals.reserve(a, { hours: 48, nowMs: T0 });
  assert.equal(r.ok, true);
  assert.equal(r.until, new Date(T0 + 48 * HOUR).toISOString());
  assert.equal(w.art().reserved_by_order, 'oA');
  assert.equal(w.art().reserved_until, r.until);
  assert.notEqual(w.art().sold, true, 'reserved is not sold');
});

test('reserve: a second order cannot reserve a piece that is held, and is told until when', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  await originals.reserve(a, { hours: 48, nowMs: T0 });
  const r = await originals.reserve(b, { hours: 48, nowMs: T0 + HOUR });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'reserved_by_another');
  assert.equal(r.until, new Date(T0 + 48 * HOUR).toISOString());
  assert.match(originals.messageFor(r), /reserved for another customer until/);
  assert.equal(w.art().reserved_by_order, 'oA', 'the first reservation is untouched');
});

test('reserve: asking again for the same order is fine and refreshes the time', async () => {
  const w = world();
  const a = w.add('oA');
  await originals.reserve(a, { hours: 24, nowMs: T0 });
  const again = await originals.reserve(a, { hours: 24, nowMs: T0 + 5 * HOUR });
  assert.equal(again.ok, true);
  assert.equal(w.art().reserved_until, new Date(T0 + 29 * HOUR).toISOString());
});

test('reserve: two orders at the same moment, exactly one gets it', async () => {
  const w = world();
  const orders = ['o1', 'o2', 'o3', 'o4'].map((id) => w.add(id));
  const rs = await Promise.all(orders.map((o) => originals.reserve(o, { hours: 48, nowMs: T0 })));
  assert.equal(rs.filter((r) => r.ok).length, 1);
  assert.equal(rs.filter((r) => !r.ok && r.reason === 'reserved_by_another').length, 3);
});

test('reserve: sold, missing and invalid pieces are refused', async () => {
  const w = world([{ _id: ART1, artwork_mode: 'original', sold: true, sold_to_order: 'oX' }]);
  const a = w.add('oA');
  assert.equal((await originals.reserve(a, { hours: 48 })).reason, 'paid_by_another');
  assert.equal((await originals.reserve(w.add('oB', { artwork_id: ART2 }), { hours: 48 })).reason, 'artwork_missing');
  assert.equal((await originals.reserve(w.add('oC', { artwork_id: 'zzz' }), { hours: 48 })).reason, 'bad_artwork');
});

test('reserve: a reservation whose time has run out is free for the next order', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  await originals.reserve(a, { hours: 48, nowMs: T0 });
  assert.equal((await originals.reserve(b, { hours: 48, nowMs: T0 + 47 * HOUR })).ok, false);
  const r = await originals.reserve(b, { hours: 48, nowMs: T0 + 49 * HOUR });
  assert.equal(r.ok, true);
  assert.equal(w.art().reserved_by_order, 'oB');
});

test('extend: only the holder can change the time; "indefinite" keeps it until the admin decides', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  await originals.reserve(a, { hours: 48, nowMs: T0 });
  assert.equal((await originals.extend(b, { hours: 48, nowMs: T0 })).ok, false);
  assert.equal(w.art().reserved_until, new Date(T0 + 48 * HOUR).toISOString(), 'a stranger changed nothing');
  const open = await originals.extend(a, { indefinite: true });
  assert.equal(open.ok, true);
  assert.equal(w.art().reserved_until, undefined);
  assert.equal(w.art().reserved_by_order, 'oA');
  // an open-ended hold never lapses
  assert.equal((await originals.reserve(b, { hours: 48, nowMs: T0 + 1000 * HOUR })).reason, 'reserved_by_another');
  const timed = await originals.extend(a, { hours: 24, nowMs: T0 + 100 * HOUR });
  assert.equal(timed.ok, true);
  assert.equal(w.art().reserved_until, new Date(T0 + 124 * HOUR).toISOString());
});

test('extend never takes a piece that is free', async () => {
  const w = world();
  const a = w.add('oA');
  const r = await originals.extend(a, { hours: 48 });
  assert.equal(r.ok, false);
  assert.equal(w.art().reserved_by_order, undefined);
});

test('release: only the holder gives the reservation back', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  await originals.reserve(a, { hours: 48, nowMs: T0 });
  assert.equal(await originals.release(b), false);
  assert.equal(w.art().reserved_by_order, 'oA');
  assert.equal(await originals.release(a), true);
  assert.equal(w.art().reserved_by_order, undefined);
  assert.equal(w.art().reserved_until, undefined);
  assert.equal((await originals.reserve(b, { hours: 48 })).ok, true);
});

// ---------- claiming respects the reservation ----------

test('claim: a customer who is not the reservation holder cannot take a reserved piece', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  await originals.reserve(a, { hours: 48, nowMs: T0 });
  const r = await claimOriginal(b, { nowMs: T0 + HOUR });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'reserved_by_another');
  assert.notEqual(w.art().sold, true);
  assert.equal(w.order('oB').original_lock, undefined);
  assert.equal((await claimOriginal(a, { nowMs: T0 + 2 * HOUR })).ok, true, 'the holder can');
  assert.equal(w.art().reserved_by_order, undefined, 'a sold piece is no longer "reserved"');
  assert.equal(w.art().sold_to_order, 'oA');
});

test('claim: once the reservation has run out the first verified payment wins, even a late holder', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  await originals.reserve(a, { hours: 48, nowMs: T0 });
  assert.equal((await claimOriginal(b, { nowMs: T0 + 60 * HOUR })).ok, true);
  const late = await claimOriginal(a, { nowMs: T0 + 61 * HOUR });
  assert.equal(late.ok, false);
  assert.equal(late.reason, 'paid_by_another');
});

test('claim: a late payer whose reservation lapsed (nobody else took it) still gets the piece', async () => {
  const w = world();
  const a = w.add('oA');
  await originals.reserve(a, { hours: 48, nowMs: T0 });
  assert.equal((await claimOriginal(a, { nowMs: T0 + 90 * HOUR })).ok, true);
});

// ---------- availability, expiry helpers, status ----------

test('availability: free, mine, someone else, sold', async () => {
  const w = world();
  const a = w.add('oA'), b = w.add('oB');
  assert.deepEqual(await originals.availability(a), { ok: true, state: 'free' });
  await originals.reserve(a, { hours: 48, nowMs: Date.now() });
  assert.deepEqual(await originals.availability(a), { ok: true, state: 'mine' });
  const other = await originals.availability(b);
  assert.equal(other.ok, false);
  assert.equal(other.reason, 'reserved_by_another');
  await claimOriginal(a);
  assert.equal((await originals.availability(a)).ok, true);
  assert.equal((await originals.availability(b)).reason, 'paid_by_another');
});

test('lapsed holds are found, and only those', async () => {
  const w = world([{ _id: ART1, artwork_mode: 'original' }, { _id: ART2, artwork_mode: 'original' }, { _id: 'a3a3a3a3a3a3a3a3a3a3a3a3', artwork_mode: 'original' }]);
  const a = w.add('oA'), b = w.add('oB', { artwork_id: ART2 }), c = w.add('oC', { artwork_id: 'a3a3a3a3a3a3a3a3a3a3a3a3' });
  await originals.reserve(a, { hours: 10, nowMs: T0 });
  await originals.reserve(b, { hours: 100, nowMs: T0 });
  await originals.reserve(c, { indefinite: true, nowMs: T0 });
  const lapsed = await originals.findLapsedHolds({ nowMs: T0 + 20 * HOUR });
  assert.deepEqual(lapsed.map((x) => x.orderId), ['oA']);
  assert.equal(await originals.releaseHold(ART1, 'oA'), true);
  assert.deepEqual(await originals.findLapsedHolds({ nowMs: T0 + 20 * HOUR }), []);
  assert.equal(await originals.releaseHold(ART2, 'someone-else'), false);
});

test('statusOf tells the shop what to show', () => {
  const now = new Date(T0).toISOString();
  assert.equal(originals.statusOf(null, now), 'missing');
  assert.equal(originals.statusOf({ sold: true }, now), 'sold');
  assert.equal(originals.statusOf({}, now), 'available');
  assert.equal(originals.statusOf({ reserved_by_order: 'o', reserved_until: new Date(T0 + HOUR).toISOString() }, now), 'reserved');
  assert.equal(originals.statusOf({ reserved_by_order: 'o' }, now), 'reserved', 'no end date: held until the admin decides');
  assert.equal(originals.statusOf({ reserved_by_order: 'o', reserved_until: new Date(T0 - HOUR).toISOString() }, now), 'available');
});

test('holdHours: default 48, never below 1 hour or above 30 days', () => {
  assert.equal(originals.holdHours({}), 48);
  assert.equal(originals.holdHours(null), 48);
  assert.equal(originals.holdHours({ original_hold_hours: 'abc' }), 48);
  assert.equal(originals.holdHours({ original_hold_hours: 0 }), 48);
  assert.equal(originals.holdHours({ original_hold_hours: 6 }), 6);
  assert.equal(originals.holdHours({ original_hold_hours: 100000 }), 720);
});
