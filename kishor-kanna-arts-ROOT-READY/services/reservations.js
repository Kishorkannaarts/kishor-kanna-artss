// What happens to a reserved original when its order is cancelled or the reservation time runs out.
//
// Correctness never depends on this file running on time: services/originals.js already treats a reservation whose time has
// passed as free, so a second customer can reserve it and the first VERIFIED payment still wins. This file tidies up after that:
// it cancels the order whose time ran out (nothing was paid), tells the customer, and gives their wallet credit back.
const db = require('../db');
const originals = require('./originals');
const orderflow = require('./orderflow');
const wf = require('./workflow');
const ledger = require('./ledger');

// Called whenever an order is cancelled. A cancelled order can never pay for the piece, so its reservation is ALWAYS given
// back at once. The piece itself goes back on sale only when that is safe: no money is being held for the order, or every refund
// due has been paid out. Returns true when nothing is being held back, false when the piece stays put until the refund is paid.
async function releaseOnCancel(order) {
  if (!originals.isOriginalOrder(order)) return true;
  try { await originals.release(order); } catch (e) { console.error('[originals] could not release the reservation of', order.order_code + ':', e.message); }
  // This buyer lost the race: the artwork belongs to the first payer and was never this order's, so there is nothing to give back
  // (and it must never be put back on sale). Their money is refunded through the normal refund steps.
  if (order.original_conflict) return true;
  const mdb = await db.getDB();
  const { paid, refunded } = await ledger.totalsForOrder(order.id);
  const pending = await mdb.collection('refund_requests').countDocuments({ order_id: order.id, status: { $in: ['requested', 'approved'] } });
  if (pending > 0) return false;
  if (paid > 0 && refunded === 0) return false;   // money held and no refund recorded: the piece stays with this order
  await originals.relistIfHolder(order);
  return true;
}

// Cancels an order that never paid anything because its reservation ran out. Returns true if it was cancelled.
async function cancelExpiredOrder(order, now) {
  const reason = 'Reservation expired: the payment did not arrive in time.';
  try {
    await orderflow.transition(order, 'Order Cancelled', { by: 'system', note: reason });
  } catch (e) {
    // The customer submitted a payment (or the admin acted) at the same moment: leave the order alone.
    if (e && (e.code === 'STATE_CHANGED' || e.code === 'BAD_TRANSITION')) return false;
    throw e;
  }
  const mdb = await db.getDB();
  await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id) }, { $set: { cancelled_at: now, cancel_reason: reason, cancel_kind: 'reservation_expired' } });
  await releaseOnCancel(order);
  // The wallet credit and the coupon use the order had taken go back to the customer.
  try { await require('../referral').releaseOrderCredits(db.normalize(await db.findById('orders', order.id))); }
  catch (e) { console.error('[originals] could not give back wallet/coupon for', order.order_code + ':', e.message); }
  if (order.email) {
    try {
      const base = String(process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
      const msg = require('./messages').buildMessage('reservation_expired', {
        name: order.name, orderCode: order.order_code, artworkTitle: order.artwork_title, siteName: 'Kishor Kanna Arts',
        artworkUrl: order.artwork_id && base ? `${base}/portfolio/${order.artwork_id}` : ''
      });
      await require('./outbox').enqueueMail({ to: order.email, kind: 'reservation_expired', dedupeKey: `reservation_expired:${order.id}`, subject: msg.email.subject, html: msg.email.html });
    } catch (e) { console.error('[originals] could not queue the expiry email for', order.order_code + ':', e.message); }
  }
  return true;
}

// Runs every few minutes. Looks only at reservations whose time has run out.
//   - order still waiting for the customer's payment, nothing received -> cancelled, piece back on sale, customer told
//   - order has money received, or a payment waiting for the admin      -> never released by the clock: the admin decides
//   - order not waiting for payment any more (not confirmed, cancelled) -> the stray reservation is simply released
async function expireLapsedHolds(opts) {
  const o = opts || {};
  const now = new Date(o.nowMs != null ? o.nowMs : Date.now()).toISOString();
  const out = { checked: 0, cancelled: 0, released: 0, kept: 0 };
  const lapsed = await originals.findLapsedHolds({ nowMs: o.nowMs, limit: o.limit || 50 });
  for (const h of lapsed) {
    out.checked += 1;
    try {
      const order = /^[a-f0-9]{24}$/i.test(h.orderId) ? db.normalize(await db.findById('orders', h.orderId)) : null;
      if (!order || String(order.artwork_id || '') !== h.artworkId) { if (await originals.releaseHold(h.artworkId, h.orderId)) out.released += 1; continue; }
      const flow = wf.deriveFlowStatus(order);
      if (flow === 'Advance Payment Pending' || flow === 'Payment Rejected') {
        const received = await orderflow.receivedMinor(order);
        if (received > 0 || order.original_conflict) { await originals.keepHoldUntilDecided(h.artworkId, h.orderId); out.kept += 1; continue; }
        if (await cancelExpiredOrder(order, now)) out.cancelled += 1; else out.kept += 1;
      } else if (['Order Placed', 'Awaiting Admin Confirmation', 'Order Cancelled', 'Refund Initiated', 'Refund Completed'].includes(flow)) {
        if (await originals.releaseHold(h.artworkId, h.orderId)) out.released += 1;
      } else {
        await originals.keepHoldUntilDecided(h.artworkId, h.orderId); out.kept += 1;
      }
    } catch (e) {
      console.error('[originals] expiry failed for artwork', h.artworkId + ':', e.message);
    }
  }
  return out;
}

module.exports = { releaseOnCancel, cancelExpiredOrder, expireLapsedHolds };
