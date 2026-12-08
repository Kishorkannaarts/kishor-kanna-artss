// Original (one-of-a-kind) artworks: reserve, sell and release them safely.
//
// An original goes through these steps. EVERY step is ONE atomic database update whose result is CHECKED
// (matchedCount), so a step that did not really happen can never be reported as a success.
//
//   1. RESERVED  When the admin confirms an order (BEFORE any payment instruction is sent) the piece is reserved for that
//                one order (artworks.reserved_by_order / reserved_until). Nobody else can reserve, order or pay for it.
//                The customer must pay in time. Once a payment is submitted the hold has no end until the admin decides.
//                A rejected payment starts a fresh time window. Cancelling the order or the time running out releases it.
//   2. SOLD      The first VERIFIED payment claims the piece for good (claimOriginal): one conditional update marks the
//                artwork sold to that order, and orders.original_lock (a unique index) makes the database itself refuse
//                a second order for the same piece, whatever else goes wrong.
//   3. RELISTED  Cancelling and refunding the order that holds the piece puts it back on sale (relistIfHolder).
//
// Commission (made-to-order) artworks never come here: any number of customers can order the same size.
const db = require('../db');

const OID_RE = /^[a-f0-9]{24}$/i;
const DEFAULT_HOLD_HOURS = 48;
const MIN_HOLD_HOURS = 1;
const MAX_HOLD_HOURS = 24 * 30;

const iso = (ms) => new Date(ms).toISOString();
const nowMsOf = (opts) => (opts && opts.nowMs != null ? opts.nowMs : Date.now());
const orderIdOf = (o) => { const v = o && (o.id || o._id); return v ? String(v) : ''; };
const artworkIdOf = (o) => (o && o.artwork_id && OID_RE.test(String(o.artwork_id)) ? String(o.artwork_id) : '');
// An order is "for an original" when it points at an artwork. Commission orders keep artwork_id empty.
const isOriginalOrder = (o) => !!(o && o.artwork_id);

// How many hours an original stays reserved for the customer to pay (Admin > Payment Settings). Never below 1 or above 30 days.
function holdHours(cfg) {
  const n = Number(cfg && cfg.original_hold_hours);
  if (!(n >= MIN_HOLD_HOURS)) return DEFAULT_HOLD_HOURS;
  return Math.min(Math.round(n), MAX_HOLD_HOURS);
}

const clearHold = { reserved_by_order: '', reserved_until: '', reserved_at: '' };

// Is the piece reserved for somebody right now? (A reservation with no end date is held until the admin decides.)
function isHeld(art, nowIso) {
  if (!art || !art.reserved_by_order) return false;
  if (!art.reserved_until) return true;
  return String(art.reserved_until) > (nowIso || new Date().toISOString());
}

// What the shop should show for an artwork: 'available' | 'reserved' | 'sold' | 'missing'.
function statusOf(art, nowIso) {
  if (!art) return 'missing';
  if (art.sold) return 'sold';
  return isHeld(art, nowIso) ? 'reserved' : 'available';
}

const when = (i) => { try { return new Date(i).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; } };

const REASON_TEXT = {
  no_order: 'This order could not be found.',
  bad_artwork: 'This order does not point to a valid original artwork.',
  not_original: 'This order is not for an original artwork.',
  artwork_missing: 'This original artwork was removed from the shop.',
  already_sold: 'This original artwork has already been sold.',
  paid_by_another: 'This original artwork has already been bought by another customer.',
  reserved_by_another: 'This original artwork is reserved for another customer.',
  lock_mismatch: 'This order is already linked to a different artwork.',
  changed: 'The artwork changed at the same moment. Please try again.'
};
const fail = (reason, extra) => Object.assign({ ok: false, reason, message: REASON_TEXT[reason] || reason }, extra || {});

// One sentence a person can read, for a failed reserve / claim result.
function messageFor(r) {
  if (!r || r.ok) return '';
  if (r.reason === 'reserved_by_another' && r.until) return `This original artwork is reserved for another customer until ${when(r.until)}. Try again after that, or after that order is cancelled.`;
  return r.message || REASON_TEXT[r && r.reason] || 'This original artwork is not available.';
}

// Why an atomic update on the artwork did not match. Reads the artwork and says what is true now.
async function explain(orderId, artworkId, now) {
  const art = db.normalize(await db.findById('artworks', artworkId));
  if (!art) return fail('artwork_missing');
  if (art.sold) return fail(art.sold_to_order && String(art.sold_to_order) !== orderId ? 'paid_by_another' : 'already_sold');
  if (isHeld(art, now) && String(art.reserved_by_order) !== orderId) return fail('reserved_by_another', { until: art.reserved_until || null, heldBy: String(art.reserved_by_order) });
  return fail('changed');
}

function targets(order, opts) {
  const orderId = orderIdOf(order);
  if (!order) return { err: fail('no_order') };
  if (!isOriginalOrder(order)) return { err: fail('not_original') };
  if (!orderId) return { err: fail('no_order') };
  const artworkId = artworkIdOf(order);
  if (!artworkId) return { err: fail('bad_artwork') };
  const nowMs = nowMsOf(opts);
  return { orderId, artworkId, nowMs, now: iso(nowMs) };
}

// Read-only: can this order still have this piece? (free, or already reserved for this very order)
async function availability(order, opts) {
  const t = targets(order, opts);
  if (t.err) return t.err;
  const art = db.normalize(await db.findById('artworks', t.artworkId));
  if (!art) return fail('artwork_missing');
  if (art.sold) {
    // Sold to this very order (it already paid) is not a problem; sold to anybody else is.
    if ((art.sold_to_order && String(art.sold_to_order) === t.orderId) || String(order.original_lock || '') === t.artworkId) return { ok: true, state: 'mine' };
    return fail(art.sold_to_order ? 'paid_by_another' : 'already_sold', { sold: true });
  }
  if (isHeld(art, t.now) && String(art.reserved_by_order) !== t.orderId) return fail('reserved_by_another', { until: art.reserved_until || null, heldBy: String(art.reserved_by_order) });
  return { ok: true, state: String(art.reserved_by_order) === t.orderId ? 'mine' : 'free' };
}

// Read-only, for the customer's payment page: is THIS order the one holding the piece right now, and until when (null = until the admin decides)?
async function holdOf(order, opts) {
  const t = targets(order, opts);
  if (t.err) return { held: false, until: null };
  const art = db.normalize(await db.findById('artworks', t.artworkId));
  if (!art || art.sold || !isHeld(art, t.now) || String(art.reserved_by_order) !== t.orderId) return { held: false, until: null };
  return { held: true, until: art.reserved_until || null };
}

// Reserve the piece for this order. Works only if it is not sold and not reserved for someone else (a lapsed reservation counts as free).
//   { hours }       -> the customer must pay before the time runs out
//   { indefinite }  -> no end date: held until the admin decides (used once a payment has been submitted)
async function reserve(order, opts) {
  const o = opts || {};
  const t = targets(order, o);
  if (t.err) return t.err;
  const set = { reserved_by_order: t.orderId, reserved_at: t.now };
  const update = { $set: set };
  let until = null;
  if (o.indefinite) update.$unset = { reserved_until: '' };
  else { until = iso(t.nowMs + holdHours({ original_hold_hours: o.hours }) * 3600000); set.reserved_until = until; }
  const mdb = await db.getDB();
  const r = await mdb.collection('artworks').updateOne({ _id: new db.ObjectId(t.artworkId), $and: [
    { sold: { $ne: true } },
    { $or: [{ reserved_by_order: { $exists: false } }, { reserved_by_order: t.orderId }, { reserved_until: { $lte: t.now } }] }
  ] }, update);
  if (r && r.matchedCount === 1) return { ok: true, until };
  return explain(t.orderId, t.artworkId, t.now);
}

// Change the time limit of a reservation THIS order already holds (never takes a piece that is free or someone else's).
async function extend(order, opts) {
  const o = opts || {};
  const t = targets(order, o);
  if (t.err) return t.err;
  const update = o.indefinite ? { $unset: { reserved_until: '' } } : { $set: { reserved_until: iso(t.nowMs + holdHours({ original_hold_hours: o.hours }) * 3600000) } };
  const mdb = await db.getDB();
  const r = await mdb.collection('artworks').updateOne({ _id: new db.ObjectId(t.artworkId), reserved_by_order: t.orderId, sold: { $ne: true } }, update);
  if (r && r.matchedCount === 1) return { ok: true, until: o.indefinite ? null : update.$set.reserved_until };
  return explain(t.orderId, t.artworkId, t.now);
}

// Give the reservation back (only if THIS order holds it). True when something was released.
async function release(order) {
  const orderId = orderIdOf(order), artworkId = artworkIdOf(order);
  if (!orderId || !artworkId) return false;
  const mdb = await db.getDB();
  const r = await mdb.collection('artworks').updateOne({ _id: new db.ObjectId(artworkId), reserved_by_order: orderId }, { $unset: clearHold });
  return !!(r && r.matchedCount === 1);
}

// The first VERIFIED payment claims the original. Returns { ok: true } only when the piece really is this order's now.
// Anything else is { ok: false, reason, message } and changes nothing.
async function claimOriginal(order, opts) {
  const t0 = targets(order, opts);
  if (!order) return t0.err;
  if (!isOriginalOrder(order)) return { ok: true, applicable: false };   // a commission never claims anything
  if (t0.err) return t0.err;
  const { orderId, artworkId, now } = t0;
  const mdb = await db.getDB();
  const arts = mdb.collection('artworks');
  const orders = mdb.collection('orders');
  const artOid = new db.ObjectId(artworkId);
  const orderOid = new db.ObjectId(orderId);
  const soldFields = { sold: true, sold_to_order: orderId, sold_at: now };

  // Replay of our own earlier win (a retried request): the order already holds the lock. The copy we were given may be old, so ask the database.
  const holdsLock = (x) => !!x && String(x.original_lock || '') === artworkId;
  let mine = holdsLock(order);
  if (!mine) {
    const fresh = db.normalize(await db.findById('orders', orderId));
    if (!fresh) return fail('no_order');
    mine = holdsLock(fresh);
  }
  if (mine) {
    const heal = await arts.updateOne({ _id: artOid, $or: [{ sold_to_order: orderId }, { sold_to_order: { $exists: false } }] }, { $set: soldFields, $unset: clearHold });
    if (heal && heal.matchedCount === 1) return { ok: true, reason: 'replay' };
    return explain(orderId, artworkId, now);
  }

  // 1. The artwork: ONE conditional update decides who gets the piece. It matches only if the piece is not sold to somebody else
  //    and is free, reserved for this order, or its reservation has run out.
  const won = await arts.updateOne({ _id: artOid, $and: [
    { $or: [{ sold: { $ne: true } }, { sold_to_order: orderId }] },
    { $or: [{ reserved_by_order: { $exists: false } }, { reserved_by_order: orderId }, { reserved_until: { $lte: now } }] }
  ] }, { $set: soldFields, $unset: clearHold });
  if (!won || won.matchedCount !== 1) return explain(orderId, artworkId, now);

  // 2. The order takes the unique lock. If anything goes wrong here the artwork is given back, so a failure never leaves a half-sold piece.
  const undo = () => arts.updateOne({ _id: artOid, sold_to_order: orderId }, { $set: { sold: false }, $unset: { sold_to_order: '', sold_at: '' } }).catch(() => {});
  try {
    const locked = await orders.updateOne({ _id: orderOid, original_lock: { $exists: false } }, { $set: { original_lock: artworkId } });
    if (locked && locked.matchedCount === 1) return { ok: true, reason: 'claimed' };
    const fresh2 = db.normalize(await db.findById('orders', orderId));
    if (holdsLock(fresh2)) return { ok: true, reason: 'replay' };
    await undo();
    return fail(fresh2 ? 'lock_mismatch' : 'no_order');
  } catch (e) {
    await undo();
    if (e && e.code === 11000) return fail('paid_by_another');
    throw e;
  }
}

// Money arrived for an original that someone else already owns: keep the payment on record, flag the order for a refund,
// and never put the artwork back on sale because of this order. True the first time the order is flagged.
async function flagConflict(order) {
  const mdb = await db.getDB();
  const r = await mdb.collection('orders').updateOne(
    { _id: new db.ObjectId(orderIdOf(order)), original_conflict: { $ne: true } },
    { $set: { advance_paid: true, payment_status: 'refund_needed', payment_review: true, original_conflict: true, original_conflict_at: new Date().toISOString() } });
  return !!(r && r.matchedCount === 1);
}

// Put an original back on sale ONLY if this very order is the one holding it.
// (Unpaid or losing orders never held it, so cancelling them must not relist a piece someone else bought.)
async function relistIfHolder(order) {
  const orderId = orderIdOf(order), artworkId = artworkIdOf(order);
  if (!orderId || !artworkId) return false;
  const mdb = await db.getDB();
  // The database decides who holds the piece, not a copy of the order that may be out of date.
  const unlocked = await mdb.collection('orders').updateOne({ _id: new db.ObjectId(orderId), original_lock: artworkId }, { $unset: { original_lock: '' } });
  if (!unlocked || unlocked.matchedCount !== 1) return false;
  await mdb.collection('artworks').updateOne(
    { _id: new db.ObjectId(artworkId), $or: [{ sold_to_order: orderId }, { sold_to_order: { $exists: false } }] },
    { $set: { sold: false }, $unset: { sold_to_order: '', sold_at: '' } });
  return true;
}

// Everything a cancelled order gives back: its reservation, and the piece itself if it had been sold to this order.
async function releaseAll(order) {
  const released = await release(order);
  const relisted = await relistIfHolder(order);
  return { released, relisted };
}

// ----- Used by the expiry job (services/reservations.js) -----

// Reservations whose time has run out.
async function findLapsedHolds(opts) {
  const o = opts || {};
  const mdb = await db.getDB();
  const rows = await mdb.collection('artworks').find({ reserved_by_order: { $exists: true }, reserved_until: { $lte: iso(nowMsOf(o)) } }).limit(o.limit || 50).toArray();
  return rows.map((a) => ({ artworkId: String(a._id), orderId: String(a.reserved_by_order), until: a.reserved_until }));
}
async function releaseHold(artworkId, orderId) {
  if (!OID_RE.test(String(artworkId || '')) || !orderId) return false;
  const mdb = await db.getDB();
  const r = await mdb.collection('artworks').updateOne({ _id: new db.ObjectId(String(artworkId)), reserved_by_order: String(orderId) }, { $unset: clearHold });
  return !!(r && r.matchedCount === 1);
}
async function keepHoldUntilDecided(artworkId, orderId) {
  if (!OID_RE.test(String(artworkId || '')) || !orderId) return false;
  const mdb = await db.getDB();
  const r = await mdb.collection('artworks').updateOne({ _id: new db.ObjectId(String(artworkId)), reserved_by_order: String(orderId) }, { $unset: { reserved_until: '' } });
  return !!(r && r.matchedCount === 1);
}

module.exports = {
  DEFAULT_HOLD_HOURS, holdHours, isOriginalOrder, isHeld, statusOf, messageFor,
  availability, holdOf, reserve, extend, release, claimOriginal, claim: claimOriginal, flagConflict, relistIfHolder, releaseAll,
  findLapsedHolds, releaseHold, keepHoldUntilDecided
};
