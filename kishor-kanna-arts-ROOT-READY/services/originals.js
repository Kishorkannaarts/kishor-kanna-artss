// [P0] Original artworks are locked only when PAYMENT completes (first verified payment wins).
// The unique sparse index on orders.original_lock makes the claim atomic: if two customers
// pay for the same one-of-a-kind piece, exactly one claim succeeds.
const db = require('../db');

async function claimOriginal(order) {
  if (!order || !order.artwork_id) return { ok: true };
  if (order.original_lock && String(order.original_lock) === String(order.artwork_id)) return { ok: true }; // replay of our own win
  const art = db.normalize(await db.findById('artworks', order.artwork_id));
  if (art && art.sold) return { ok: false, reason: 'already_sold' };
  const mdb = await db.getDB();
  try {
    await mdb.collection('orders').updateOne(
      { _id: new db.ObjectId(order.id), original_lock: { $exists: false } },
      { $set: { original_lock: String(order.artwork_id) } });
    return { ok: true };
  } catch (e) {
    if (e && e.code === 11000) return { ok: false, reason: 'paid_by_another' };
    throw e;
  }
}

// Money arrived for an original that someone else already owns: keep the payment on record,
// flag the order for a refund, and never put the artwork back on sale because of this order.
async function flagConflict(order) {
  const mdb = await db.getDB();
  await mdb.collection('orders').updateOne(
    { _id: new db.ObjectId(order.id), original_conflict: { $ne: true } },
    { $set: { advance_paid: true, payment_status: 'refund_needed', original_conflict: true, original_conflict_at: new Date().toISOString() } });
}

// Put an original back on sale ONLY if this very order is the one holding it.
// (Unpaid or losing orders never held it, so cancelling them must not relist a piece someone else bought.)
async function relistIfHolder(order) {
  if (!order || !order.original_lock || !order.artwork_id) return false;
  const mdb = await db.getDB();
  await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id) }, { $unset: { original_lock: '' } });
  await db.updateById('artworks', order.artwork_id, { sold: false });
  return true;
}

module.exports = { claimOriginal, flagConflict, relistIfHolder };
