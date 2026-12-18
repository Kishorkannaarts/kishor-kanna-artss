// Applies the manual-UPI order workflow to real orders. All status changes go through transition(), which checks
// workflow.canTransition against the money actually received (the payment ledger), writes an audit trail on the
// order, keeps the legacy `status` field in step, and refuses to act if the order moved on in the meantime.
const db = require('../db');
const ledger = require('./ledger');
const wf = require('./workflow');
const upi = require('./upi');
const manualpay = require('./manualpay');
const paymentConfig = require('./paymentconfig');
const originals = require('./originals');
const trackLink = require('./track-link');

const notifier = require('./notifier');

// Sends a customer notification AFTER the order/payment change has been saved. It can never throw or roll anything back,
// and the caller waits at most a few seconds, so a slow email/WhatsApp provider cannot hold up the admin's action.
function notifyUrls(order, ctx) {
  const base = String((ctx && ctx.siteUrl) || process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
  const code = encodeURIComponent(order.order_code);
  return { baseUrl: base, payUrl: `${base}/pay?order_code=${code}`, trackUrl: trackLink.urlFor(order, base) };
}
async function notify(order, event, extra, key, ctx) {
  const p = notifier.sendEvent(order, event, Object.assign({}, notifyUrls(order, ctx), extra || {}), { key }).catch(() => ({}));
  let timer;
  await Promise.race([p, new Promise(r => { timer = setTimeout(r, 8000); })]);
  clearTimeout(timer);   // do not leave a waiting timer behind once the message was handled
}

const fail = (code, message) => { const e = new Error(code); e.code = code; e.userMessage = message || code; return e; };

const totalMinorOf = (order) => ledger.toMinor(order.estimated_price) || 0;

async function receivedMinor(order) {
  const t = await ledger.totalsForOrder(order.id);
  return Math.max(0, t.paid - t.refunded);
}

// An original that was sold to another customer can only be cancelled and refunded, never moved forward.
const AFTER_CONFLICT_OK = ['Order Cancelled', 'Refund Initiated', 'Refund Completed'];
const CONFLICT_TEXT = 'This original artwork was sold to another customer, so this order cannot go forward. Cancel it to refund the customer.';

async function transition(order, to, opts) {
  const o = opts || {};
  const from = wf.deriveFlowStatus(order);
  const totalMinor = totalMinorOf(order);
  const verifiedMinor = o.verifiedMinor != null ? o.verifiedMinor : await receivedMinor(order);
  const check = wf.canTransition(from, to, { totalMinor, verifiedMinor, advanceDueMinor: order.advance_due_minor });
  if (!check.ok) throw fail('BAD_TRANSITION', check.reason);
  const blockedByConflict = !AFTER_CONFLICT_OK.includes(to);
  if (blockedByConflict && order.original_conflict) throw fail('ORIGINAL_CONFLICT', CONFLICT_TEXT);
  const mdb = await db.getDB();
  const now = new Date().toISOString();
  const guard = from === 'Awaiting Admin Confirmation'
    ? { $or: [{ flow_status: from }, { flow_status: { $exists: false } }] } : { flow_status: from };
  // The database refuses the move too if the order was flagged as sold-to-someone-else a moment ago.
  if (blockedByConflict) guard.original_conflict = { $exists: false };   // the flag is only ever set to true, never to false
  const set = Object.assign({}, o.set || {}, { flow_status: to, flow_status_at: now, status: wf.legacyStatusFor(to, order.status) });
  const r = await mdb.collection('orders').updateOne(Object.assign({ _id: new db.ObjectId(order.id) }, guard),
    { $set: set, $push: { flow_history: { from, to, at: now, by: o.by || 'admin', note: o.note || '' } } });
  if (!r || r.matchedCount === 0) {
    if (blockedByConflict) { const fresh = await reload(order); if (fresh && fresh.original_conflict) throw fail('ORIGINAL_CONFLICT', CONFLICT_TEXT); }
    throw fail('STATE_CHANGED', 'This order was just updated by someone else. Please reload and try again.');
  }
  return { from, to };
}

async function reload(order) { return db.normalize(await db.findById('orders', order.id)); }

// Orders in these states are not waiting for, and have not received, the customer's payment, so they may not hold an original.
const NOT_CONFIRMED = ['Order Placed', 'Awaiting Admin Confirmation', 'Order Cancelled', 'Refund Initiated', 'Refund Completed'];

// A confirm that failed must not leave the piece reserved for an order that did not move on. The one exception: the failure is only
// a SECOND click (a double-click, or two admins) that lost the race while the first click already confirmed the order. The
// reservation then belongs to that first click and must stay, or the customer is told "reserved for you" about a piece nobody holds.
async function releaseUnlessConfirmed(order) {
  let fresh = null;
  try { fresh = await reload(order); } catch (e) { fresh = null; }
  if (fresh && !NOT_CONFIRMED.includes(wf.deriveFlowStatus(fresh))) return;
  await originals.release(order).catch(() => {});
}

// A payment submission that did not go through must leave the piece the way the order's REAL state needs it. The order may have
// changed at that very moment: another submission won (it owns the open-ended hold), or the time ran out and the order was cancelled
// (it must not keep, or take back, the piece).
async function settleHoldAfterFailedSubmit(order) {
  const fresh = await reload(order).catch(() => null);
  const s = fresh ? wf.deriveFlowStatus(fresh) : '';
  if (s === 'Advance Payment Pending' || s === 'Payment Rejected') {
    // Still waiting for the customer: a normal time window again instead of an open-ended hold.
    await originals.extend(order, { hours: originals.holdHours(await paymentConfig.getConfig()) });
  } else if (!fresh || NOT_CONFIRMED.includes(s)) {
    await originals.release(order);
  }
}

// Admin accepts the order: freezes the advance amount from the CURRENT admin rule and asks for the advance.
// A ready-made ORIGINAL is reserved for this order FIRST (before anything is sent), and is paid in full: it is a finished,
// one-of-a-kind piece, so there is no production to wait for and no advance to split.
async function confirmOrder(order, by, ctx) {
  const cfg = await paymentConfig.getConfig();
  if (!upi.isReady(cfg)) throw fail('PAYMENTS_NOT_READY', 'Enter your UPI ID in Payment Settings (UPI) before confirming orders.');
  const total = totalMinorOf(order);
  if (!(total > 0)) throw fail('NO_PRICE', 'This order has no price yet. Set the price first, then confirm.');
  const from = wf.deriveFlowStatus(order);
  if (from !== 'Order Placed' && from !== 'Awaiting Admin Confirmation') throw fail('BAD_TRANSITION', `An order cannot move from "${from}" to "Advance Payment Pending".`);
  const original = originals.isOriginalOrder(order);
  let held = null;
  if (original) {
    if (order.original_conflict) throw fail('ORIGINAL_CONFLICT', CONFLICT_TEXT);
    held = await originals.reserve(order, { hours: originals.holdHours(cfg) });
    if (!held.ok) throw fail('ORIGINAL_UNAVAILABLE', originals.messageFor(held));
  }
  const advance = original ? total : upi.computeAdvanceMinor(total, cfg);
  const rule = original ? { mode: 'full_original', percent: 100, fixed_minor: 0 } : { mode: cfg.advance_mode, percent: cfg.advance_percent, fixed_minor: cfg.advance_fixed_minor };
  let result;
  try {
    let cur = order;
    if (from === 'Order Placed') { await transition(order, 'Awaiting Admin Confirmation', { by }); cur = await reload(order); }
    result = await transition(cur, 'Advance Payment Pending', { by, set: { advance_due_minor: advance, advance_rule: rule } });
  } catch (e) {
    // The order did not move on, so the piece must not stay reserved for it (unless a first click already confirmed it).
    if (held) await releaseUnlessConfirmed(order);
    throw e;
  }
  await notify(order, 'advance_instructions', { stage: 'advance', amountMinor: advance, totalMinor: total, original, holdUntil: held && held.until, artworkTitle: order.artwork_title }, `${order.id}:advance_instructions`, ctx);
  return result;
}

// What the customer owes right now for a stage.
async function dueFor(order, stage) {
  return manualpay.amountDueMinor({ stage, totalMinor: totalMinorOf(order), verifiedMinor: await receivedMinor(order), frozenAdvanceMinor: order.advance_due_minor });
}

// Customer submits UTR + (already uploaded) private screenshot id.
// byAdmin (the artist's name) is for a UTR the customer sent on WhatsApp and the artist types in: it is saved and checked exactly like a UTR the
// customer typed on the website (same rules, same bank check), only without a screenshot and without a "we received your details" message,
// because the customer has just been talking to the artist.
async function submitPayment(order, stage, { utr, screenshotId, note, byAdmin }, ctx) {
  const by = byAdmin ? (String(byAdmin).trim().slice(0, 60) || 'admin') : '';
  const flow = wf.deriveFlowStatus(order);
  if (!wf.canSubmitPayment(flow, stage, order.rejected_stage)) throw fail('NOT_ACCEPTING', 'This order is not waiting for that payment right now.');
  const due = await dueFor(order, stage);
  if (!(due > 0)) throw fail('NOTHING_DUE', 'There is nothing to pay for this stage.');
  const original = originals.isOriginalOrder(order);
  if (original) {
    // Never take a payment for a piece that is no longer this customer's. (Read-only check: the reservation time is not changed yet.)
    if (order.original_conflict) throw fail('ORIGINAL_UNAVAILABLE', 'Sorry, this original artwork was sold to another customer, so we cannot accept this payment. We will contact you about a refund.');
    const a = await originals.availability(order);
    if (!a.ok) throw fail('ORIGINAL_UNAVAILABLE', `${originals.messageFor(a)} Please do not pay for this order. Contact us if you have already paid.`);
  }
  const rec = await manualpay.createSubmission({ orderId: order.id, orderCode: order.order_code, stage, utr, screenshotUrl: screenshotId, dueMinor: due, note, byAdmin: by });
  try {
    // Once a payment is waiting for the admin's bank check, the piece stays reserved until the admin decides (no end time).
    if (original) {
      const h = await originals.reserve(order, { indefinite: true });
      if (!h.ok) throw fail('ORIGINAL_UNAVAILABLE', `${originals.messageFor(h)} Please do not pay for this order. Contact us if you have already paid.`);
    }
    await transition(order, stage === 'advance' ? 'Advance Payment Verification' : 'Balance Payment Verification',
      by ? { by, note: 'UTR typed in by the artist (the customer sent it on WhatsApp)' } : { by: 'customer', note: 'UTR submitted' });
  } catch (e) {
    await manualpay.rejectPayment({ paymentId: rec._id, note: 'System: order state changed before this submission was recorded', admin: 'system' }).catch(() => {});
    // The order did not move on: put the hold back the way the order's real state needs it (see settleHoldAfterFailedSubmit).
    if (original) await settleHoldAfterFailedSubmit(order).catch(() => {});
    throw e;
  }
  if (!by) await notify(order, 'payment_submitted', { stage, amountMinor: due }, `pay_sub:${rec._id}`, ctx);
  return rec;
}

// Admin verified the real bank credit for a submission.
// Safe to run again after a crash half-way: every step either has a fixed id (the ledger) or checks where the order is.
async function verifySubmission(order, paymentId, { verifiedMinor, note, admin }, ctx) {
  // The payment must belong to THIS order before anything is changed.
  const mine = (await manualpay.listForOrder(order.id)).find(r => String(r._id) === String(paymentId));
  if (!mine) throw fail('MISMATCH', 'That payment does not belong to this order.');
  let rec, amount = verifiedMinor;
  try {
    rec = await manualpay.verifyPayment({ paymentId, verifiedMinor, note, admin });
  } catch (e) {
    // A crash after the bank amount was saved but before the order moved on: carry on from where it stopped.
    if (!e || e.code !== 'ALREADY_DECIDED' || mine.status !== 'verified') throw e;
    const now0 = await reload(order);
    if (!now0 || !['Advance Payment Verification', 'Balance Payment Verification'].includes(wf.deriveFlowStatus(now0))) throw e;
    rec = Object.assign({}, mine); amount = mine.verified_minor; order = now0;
  }
  // The ledger is written with a fixed event id, so a retry after a crash can never double count.
  await ledger.recordPayment({ order, stage: rec.stage, amountMinor: amount, provider: 'upi_manual',
    providerEventId: 'upi_' + paymentId, providerRef: rec.utr, expectedMinor: rec.amount_due_minor });
  const received = await receivedMinor(order);
  const total = totalMinorOf(order);
  const to = wf.decideAfterVerification({ stage: rec.stage, totalMinor: total, verifiedMinor: received, advanceDueMinor: order.advance_due_minor });
  const original = originals.isOriginalOrder(order);
  const paymentComplete = to !== 'Advance Payment Pending' && to !== 'Balance Payment Pending';
  if (original && paymentComplete) {
    // The piece is SOLD when its payment is complete. A claim that did not succeed is never treated as success: the money stays
    // on record (ledger), the order is flagged for a refund, and it cannot move forward.
    const claim = await originals.claimOriginal(order);
    if (!claim.ok) {
      await originals.flagConflict(order);
      return { record: rec, to: null, conflict: true, reason: claim.reason, overpaidMinor: 0,
        message: `Payment of ${require('./messages').inr(amount)} is recorded, BUT ${originals.messageFor(claim)} Cancel this order to refund the customer.` };
    }
  }
  const set = { payment_status: to === 'Fully Paid' ? 'paid' : (rec.stage === 'advance' && to === 'Advance Payment Confirmed' ? 'advance_paid' : 'partial') };
  if (rec.stage === 'advance' && to !== 'Advance Payment Pending') { set.advance_paid = true; set.advance_paid_at = new Date().toISOString(); }
  if (to === 'Fully Paid') { set.balance_paid = true; set.fully_paid_at = new Date().toISOString(); }
  const over = wf.overpaidMinor(total, received);
  if (over > 0) { set.overpaid_minor = over; set.payment_review = true; }
  const historyNote = `Verified ₹${(amount / 100).toFixed(2)} (${rec.amount_kind})`;
  let cur = order;
  // An advance that already covers the whole order goes Verification -> Advance Confirmed -> Fully Paid, so the history stays honest.
  if (rec.stage === 'advance' && to === 'Fully Paid') {
    await transition(cur, 'Advance Payment Confirmed', { by: admin, note: historyNote, verifiedMinor: received });
    cur = await reload(order);
  }
  const tr = await transition(cur, to, { by: admin, note: historyNote, verifiedMinor: received, set });
  // Only part of the price arrived for a reserved original: give the customer a fresh time window to pay the rest.
  if (original && !paymentComplete) await originals.extend(order, { hours: originals.holdHours(await paymentConfig.getConfig()) }).catch(() => {});
  if (tr.to === 'Fully Paid') {
    await notify(order, 'final_payment', { totalMinor: total }, `${order.id}:final_payment`, ctx);
  } else {
    let statusText = 'Thank you!';
    if (tr.to === 'Advance Payment Confirmed') statusText = 'Your advance is confirmed and your place is reserved. We have started creating your artwork by hand, with full care. We will send it to you for approval when it is ready.';
    else if (tr.to === 'Advance Payment Pending' || tr.to === 'Balance Payment Pending') {
      const left = await dueFor(order, rec.stage);
      statusText = `This was less than the amount due. ${require('./messages').inr(left)} is still to be paid.`;
    }
    await notify(order, 'payment_verified', { stage: rec.stage, amountMinor: amount, statusText }, `payment_verified:${paymentId}`, ctx);
  }
  return { record: rec, to: tr.to, overpaidMinor: over };
}

async function rejectSubmission(order, paymentId, { note, admin }, ctx) {
  const rec = await manualpay.rejectPayment({ paymentId, note, admin });
  if (rec.order_id !== order.id) throw fail('MISMATCH', 'That payment belongs to a different order.');
  await transition(order, 'Payment Rejected', { by: admin, note, set: { rejected_stage: rec.stage, last_reject_note: String(note).slice(0, 500) } });
  // A reserved original: the customer gets a fresh time window to correct the payment and submit it again.
  if (originals.isOriginalOrder(order)) await originals.extend(order, { hours: originals.holdHours(await paymentConfig.getConfig()) }).catch(() => {});
  await notify(order, 'payment_rejected', { stage: rec.stage, amountMinor: rec.amount_due_minor, reason: note }, `payment_rejected:${paymentId}`, ctx);
  return rec;
}

async function startProduction(order, by, ctx) {
  const r = await transition(order, 'Artwork in Production', { by });
  await notify(order, 'production_started', {}, `${order.id}:production_started`, ctx);
  return r;
}
const markArtworkCompleted = (order, by) => transition(order, 'Artwork Completed', { by });

// Admin asks for the remaining balance (amount is calculated by the server, never typed).
async function requestBalance(order, by, ctx) {
  // The customer must see and approve the finished artwork before the final payment is requested.
  if (!order.final_artwork_image) throw fail('ART_NOT_SENT', 'Send the finished artwork photo to the customer first. The balance can be requested after they approve it.');
  if (!order.customer_confirmed) throw fail('ART_NOT_APPROVED', 'The customer has not approved the finished artwork yet. Ask for the balance after they approve it.');
  const received = await receivedMinor(order);
  const balance = Math.max(0, totalMinorOf(order) - received);
  if (!(balance > 0)) throw fail('NOTHING_DUE', 'The full amount has already been received.');
  const r = await transition(order, 'Balance Payment Pending', { by, verifiedMinor: received, set: { balance_due_minor: balance } });
  await notify(order, 'balance_request', { stage: 'balance', amountMinor: balance, totalMinor: totalMinorOf(order), receivedMinor: received }, `${order.id}:balance_request:${Date.now()}`, ctx);
  return r;
}

// Dispatch needs the FULL payment on record. Orders on the UPI workflow are checked against the payment ledger.
// Orders placed before that workflow existed have no workflow status, so they are checked here: by the ledger, or by the
// "paid" marks the old flow used (the Razorpay webhook, or the admin's "Mark balance paid" button), so an old order that
// WAS paid the old way still ships, and one that was never paid is stopped. Returns the reason, or null when it may go.
async function dispatchGate(order) {
  if (order && order.original_conflict) return CONFLICT_TEXT;   // applies to every order, old or new
  if (!order) return null;
  const total = totalMinorOf(order);
  const received = await receivedMinor(order);
  if (order.flow_status) {
    const check = wf.canTransition('Fully Paid', 'Packing', { totalMinor: total, verifiedMinor: received });
    return check.ok ? null : check.reason;
  }
  if (total > 0 && received >= total) return null;                                              // the ledger shows all of it
  if (order.balance_paid === true) return null;                                                 // old flow: balance marked paid
  if (order.advance_paid === true && total > 0 && (ledger.toMinor(order.advance_amount) || 0) >= total) return null;   // old flow: whole price paid up front
  return 'The full payment has not been received yet. Request the balance, and mark it paid once you have checked it in the bank';
}

// Shipped / delivered messages for orders on the new workflow (logged, retryable, both channels).
const notifyEvent = (order, event, extra, key, ctx) => notify(order, event, extra, key, ctx);

module.exports = { notifyEvent, transition, confirmOrder, dueFor, submitPayment, verifySubmission, rejectSubmission, startProduction, markArtworkCompleted, requestBalance, dispatchGate, totalMinorOf, receivedMinor };
