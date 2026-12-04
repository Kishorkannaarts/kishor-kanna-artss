// Applies the manual-UPI order workflow to real orders. All status changes go through transition(), which checks
// workflow.canTransition against the money actually received (the payment ledger), writes an audit trail on the
// order, keeps the legacy `status` field in step, and refuses to act if the order moved on in the meantime.
const db = require('../db');
const ledger = require('./ledger');
const wf = require('./workflow');
const upi = require('./upi');
const manualpay = require('./manualpay');
const paymentConfig = require('./paymentconfig');

const notifier = require('./notifier');

// Sends a customer notification AFTER the order/payment change has been saved. It can never throw or roll anything back,
// and the caller waits at most a few seconds, so a slow email/WhatsApp provider cannot hold up the admin's action.
function notifyUrls(order, ctx) {
  const base = String((ctx && ctx.siteUrl) || process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
  const code = encodeURIComponent(order.order_code);
  return { payUrl: `${base}/pay?order_code=${code}`, trackUrl: `${base}/track-order?order_code=${code}` };
}
async function notify(order, event, extra, key, ctx) {
  const p = notifier.sendEvent(order, event, Object.assign({}, notifyUrls(order, ctx), extra || {}), { key }).catch(() => ({}));
  await Promise.race([p, new Promise(r => setTimeout(r, 8000))]);
}

const fail = (code, message) => { const e = new Error(code); e.code = code; e.userMessage = message || code; return e; };

const totalMinorOf = (order) => ledger.toMinor(order.estimated_price) || 0;

async function receivedMinor(order) {
  const t = await ledger.totalsForOrder(order.id);
  return Math.max(0, t.paid - t.refunded);
}

async function transition(order, to, opts) {
  const o = opts || {};
  const from = wf.deriveFlowStatus(order);
  const totalMinor = totalMinorOf(order);
  const verifiedMinor = o.verifiedMinor != null ? o.verifiedMinor : await receivedMinor(order);
  const check = wf.canTransition(from, to, { totalMinor, verifiedMinor });
  if (!check.ok) throw fail('BAD_TRANSITION', check.reason);
  const mdb = await db.getDB();
  const now = new Date().toISOString();
  const guard = from === 'Awaiting Admin Confirmation'
    ? { $or: [{ flow_status: from }, { flow_status: { $exists: false } }] } : { flow_status: from };
  const set = Object.assign({}, o.set || {}, { flow_status: to, flow_status_at: now, status: wf.legacyStatusFor(to, order.status) });
  const r = await mdb.collection('orders').updateOne(Object.assign({ _id: new db.ObjectId(order.id) }, guard),
    { $set: set, $push: { flow_history: { from, to, at: now, by: o.by || 'admin', note: o.note || '' } } });
  if (!r || r.matchedCount === 0) throw fail('STATE_CHANGED', 'This order was just updated by someone else. Please reload and try again.');
  return { from, to };
}

async function reload(order) { return db.normalize(await db.findById('orders', order.id)); }

// Admin accepts the order: freezes the advance amount from the CURRENT admin rule and asks for the advance.
async function confirmOrder(order, by, ctx) {
  const cfg = await paymentConfig.getConfig();
  if (!upi.isReady(cfg)) throw fail('PAYMENTS_NOT_READY', 'Enter your UPI ID in Payment Settings (UPI) before confirming orders.');
  const total = totalMinorOf(order);
  if (!(total > 0)) throw fail('NO_PRICE', 'This order has no price yet. Set the price first, then confirm.');
  let cur = order;
  if (wf.deriveFlowStatus(order) === 'Order Placed') { await transition(order, 'Awaiting Admin Confirmation', { by }); cur = await reload(order); }
  const advance = upi.computeAdvanceMinor(total, cfg);
  const result = await transition(cur, 'Advance Payment Pending', { by, set: { advance_due_minor: advance, advance_rule: { mode: cfg.advance_mode, percent: cfg.advance_percent, fixed_minor: cfg.advance_fixed_minor } } });
  await notify(order, 'advance_instructions', { stage: 'advance', amountMinor: advance }, `${order.id}:advance_instructions`, ctx);
  return result;
}

// What the customer owes right now for a stage.
async function dueFor(order, stage) {
  return manualpay.amountDueMinor({ stage, totalMinor: totalMinorOf(order), verifiedMinor: await receivedMinor(order), frozenAdvanceMinor: order.advance_due_minor });
}

// Customer submits UTR + (already uploaded) private screenshot id.
async function submitPayment(order, stage, { utr, screenshotId, note }, ctx) {
  const flow = wf.deriveFlowStatus(order);
  if (!wf.canSubmitPayment(flow, stage, order.rejected_stage)) throw fail('NOT_ACCEPTING', 'This order is not waiting for that payment right now.');
  const due = await dueFor(order, stage);
  if (!(due > 0)) throw fail('NOTHING_DUE', 'There is nothing to pay for this stage.');
  const rec = await manualpay.createSubmission({ orderId: order.id, orderCode: order.order_code, stage, utr, screenshotUrl: screenshotId, dueMinor: due, note });
  try {
    await transition(order, stage === 'advance' ? 'Advance Payment Verification' : 'Balance Payment Verification', { by: 'customer', note: 'UTR submitted' });
  } catch (e) {
    await manualpay.rejectPayment({ paymentId: rec._id, note: 'System: order state changed before this submission was recorded', admin: 'system' }).catch(() => {});
    throw e;
  }
  await notify(order, 'payment_submitted', { stage, amountMinor: due }, `pay_sub:${rec._id}`, ctx);
  return rec;
}

// Admin verified the real bank credit for a submission.
async function verifySubmission(order, paymentId, { verifiedMinor, note, admin }, ctx) {
  const rec = await manualpay.verifyPayment({ paymentId, verifiedMinor, note, admin });
  if (rec.order_id !== order.id) throw fail('MISMATCH', 'That payment belongs to a different order.');
  // The ledger is written with a fixed event id, so a retry after a crash can never double count.
  await ledger.recordPayment({ order, stage: rec.stage, amountMinor: verifiedMinor, provider: 'upi_manual',
    providerEventId: 'upi_' + paymentId, providerRef: rec.utr, expectedMinor: rec.amount_due_minor });
  const received = await receivedMinor(order);
  const total = totalMinorOf(order);
  const to = wf.decideAfterVerification({ stage: rec.stage, totalMinor: total, verifiedMinor: received, advanceDueMinor: order.advance_due_minor });
  const set = { payment_status: to === 'Fully Paid' ? 'paid' : (rec.stage === 'advance' && to === 'Advance Payment Confirmed' ? 'advance_paid' : 'partial') };
  if (rec.stage === 'advance' && to !== 'Advance Payment Pending') { set.advance_paid = true; set.advance_paid_at = new Date().toISOString(); }
  if (to === 'Fully Paid') { set.balance_paid = true; set.fully_paid_at = new Date().toISOString(); }
  const over = wf.overpaidMinor(total, received);
  if (over > 0) { set.overpaid_minor = over; set.payment_review = true; }
  const historyNote = `Verified ₹${(verifiedMinor / 100).toFixed(2)} (${rec.amount_kind})`;
  let cur = order;
  // An advance that already covers the whole order goes Verification -> Advance Confirmed -> Fully Paid, so the history stays honest.
  if (rec.stage === 'advance' && to === 'Fully Paid') {
    await transition(cur, 'Advance Payment Confirmed', { by: admin, note: historyNote, verifiedMinor: received });
    cur = await reload(order);
  }
  const tr = await transition(cur, to, { by: admin, note: historyNote, verifiedMinor: received, set });
  if (tr.to === 'Fully Paid') {
    await notify(order, 'final_payment', { totalMinor: total }, `${order.id}:final_payment`, ctx);
  } else {
    let statusText = 'Thank you!';
    if (tr.to === 'Advance Payment Confirmed') statusText = 'Your advance is confirmed and your place is reserved. We have started creating your artwork by hand, with full care. We will send it to you for approval when it is ready.';
    else if (tr.to === 'Advance Payment Pending' || tr.to === 'Balance Payment Pending') {
      const left = await dueFor(order, rec.stage);
      statusText = `This was less than the amount due. ${require('./messages').inr(left)} is still to be paid.`;
    }
    await notify(order, 'payment_verified', { stage: rec.stage, amountMinor: verifiedMinor, statusText }, `payment_verified:${paymentId}`, ctx);
  }
  return { record: rec, to: tr.to, overpaidMinor: over };
}

async function rejectSubmission(order, paymentId, { note, admin }, ctx) {
  const rec = await manualpay.rejectPayment({ paymentId, note, admin });
  if (rec.order_id !== order.id) throw fail('MISMATCH', 'That payment belongs to a different order.');
  await transition(order, 'Payment Rejected', { by: admin, note, set: { rejected_stage: rec.stage, last_reject_note: String(note).slice(0, 500) } });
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
  await notify(order, 'balance_request', { stage: 'balance', amountMinor: balance }, `${order.id}:balance_request:${Date.now()}`, ctx);
  return r;
}

// Used by the existing dispatch routes. Orders on the new workflow may only pack/ship once fully paid.
async function dispatchGate(order) {
  if (!order || !order.flow_status) return null;           // orders created before this workflow keep the old rules
  const check = wf.canTransition('Fully Paid', 'Packing', { totalMinor: totalMinorOf(order), verifiedMinor: await receivedMinor(order) });
  return check.ok ? null : check.reason;
}

// Shipped / delivered messages for orders on the new workflow (logged, retryable, both channels).
const notifyEvent = (order, event, extra, key, ctx) => notify(order, event, extra, key, ctx);

module.exports = { notifyEvent, transition, confirmOrder, dueFor, submitPayment, verifySubmission, rejectSubmission, startProduction, markArtworkCompleted, requestBalance, dispatchGate, totalMinorOf, receivedMinor };
