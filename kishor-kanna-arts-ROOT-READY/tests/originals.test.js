const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { claimOriginal, flagConflict, relistIfHolder } = require('../services/originals');

// In-memory stand-in for MongoDB that enforces the same unique-sparse rule on orders.original_lock.
function fakeDb(artworks) {
  const orders = new Map(); // id -> doc
  const col = {
    async updateOne(filter, update) {
      const doc = orders.get(String(filter._id));
      if (!doc) return { matchedCount: 0, modifiedCount: 0 };
      if (filter.original_lock && filter.original_lock.$exists === false && doc.original_lock !== undefined) return { matchedCount: 0, modifiedCount: 0 };
      if (filter.original_conflict && filter.original_conflict.$ne === true && doc.original_conflict === true) return { matchedCount: 0, modifiedCount: 0 };
      const set = update.$set || {};
      if (set.original_lock !== undefined) {
        for (const o of orders.values()) if (o !== doc && o.original_lock === set.original_lock) { const e = new Error('E11000 duplicate key'); e.code = 11000; throw e; }
      }
      Object.assign(doc, set);
      for (const k of Object.keys(update.$unset || {})) delete doc[k];
      return { matchedCount: 1, modifiedCount: 1 };
    }
  };
  db.getDB = async () => ({ collection: () => col });
  db.findById = async (c, id) => artworks[id] || null;
  db.updateById = async (c, id, patch) => { Object.assign(artworks[id], patch); };
  return { orders, add(o) { orders.set(o._id.toString(), o); return { ...o, id: o._id.toString() }; } };
}

const oid = () => new db.ObjectId();

test('first payer wins an original; second payer loses', async () => {
  const f = fakeDb({ ART1: { _id: 'ART1', sold: false } });
  const a = f.add({ _id: oid(), artwork_id: 'ART1' });
  const b = f.add({ _id: oid(), artwork_id: 'ART1' });
  assert.equal((await claimOriginal(a)).ok, true);
  const r = await claimOriginal(b);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'paid_by_another');
});

test('two simultaneous payers: exactly one wins', async () => {
  const f = fakeDb({ ART1: { _id: 'ART1', sold: false } });
  const orders = [f.add({ _id: oid(), artwork_id: 'ART1' }), f.add({ _id: oid(), artwork_id: 'ART1' }), f.add({ _id: oid(), artwork_id: 'ART1' })];
  const results = await Promise.all(orders.map(claimOriginal));
  assert.equal(results.filter(r => r.ok).length, 1);
});

test('a replayed webhook for the winner is still OK (idempotent)', async () => {
  const f = fakeDb({ ART1: { _id: 'ART1', sold: false } });
  const a = f.add({ _id: oid(), artwork_id: 'ART1' });
  assert.equal((await claimOriginal(a)).ok, true);
  const again = { ...a, original_lock: 'ART1' };
  assert.equal((await claimOriginal(again)).ok, true);
});

test('an artwork already marked sold cannot be claimed', async () => {
  const f = fakeDb({ ART2: { _id: 'ART2', sold: true } });
  const a = f.add({ _id: oid(), artwork_id: 'ART2' });
  const r = await claimOriginal(a);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'already_sold');
});

test('unpaid orders never block: different artworks do not interfere', async () => {
  const f = fakeDb({ A: { _id: 'A' }, B: { _id: 'B' } });
  const a = f.add({ _id: oid(), artwork_id: 'A' });
  const b = f.add({ _id: oid(), artwork_id: 'B' });
  assert.equal((await claimOriginal(a)).ok, true);
  assert.equal((await claimOriginal(b)).ok, true);
});

test('flagConflict marks the loser for refund, once', async () => {
  const f = fakeDb({ ART1: { _id: 'ART1' } });
  const loser = f.add({ _id: oid(), artwork_id: 'ART1' });
  await flagConflict(loser);
  const doc = f.orders.get(loser.id);
  assert.equal(doc.payment_status, 'refund_needed');
  assert.equal(doc.original_conflict, true);
  assert.equal(doc.original_lock, undefined); // loser never holds the lock
});

test('cancelling an UNPAID order never relists an original someone else bought', async () => {
  const art = { ART1: { _id: 'ART1', sold: true } };
  const f = fakeDb(art);
  const winner = f.add({ _id: oid(), artwork_id: 'ART1' });
  const unpaid = f.add({ _id: oid(), artwork_id: 'ART1' });
  await claimOriginal(winner);
  assert.equal(await relistIfHolder(unpaid), false);
  assert.equal(art.ART1.sold, true);
});

test('cancelling the order that holds the original does relist it', async () => {
  const art = { ART1: { _id: 'ART1', sold: true } };
  const f = fakeDb(art);
  const winner = f.add({ _id: oid(), artwork_id: 'ART1' });
  await claimOriginal(winner);
  assert.equal(await relistIfHolder({ ...winner, original_lock: 'ART1' }), true);
  assert.equal(art.ART1.sold, false);
  assert.equal(f.orders.get(winner.id).original_lock, undefined);
});
