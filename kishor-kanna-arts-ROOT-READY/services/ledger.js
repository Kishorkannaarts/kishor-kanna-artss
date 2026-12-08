// [P0/P1] Payment ledger. Every payment, manual receipt and refund is an immutable row in
// payment_transactions. Money is stored in MINOR units (paise) as integers - never floats.
const crypto = require('crypto');
const db = require('../db');

const { toMinor } = require('./pure');

async function recordPayment({ order, stage, amountMinor, currency, provider, providerEventId, providerRef, paymentId, expectedMinor }) {
  const mdb = await db.getDB();
  const mismatch = expectedMinor != null && amountMinor !== expectedMinor;
  const row = {
    _id: providerEventId || ('txn_' + crypto.randomBytes(8).toString('hex')),
    type: 'payment', provider: provider || 'razorpay', stage,
    order_id: order.id, order_code: order.order_code,
    amount_minor: amountMinor, currency: currency || 'INR',
    expected_minor: expectedMinor == null ? null : expectedMinor,
    amount_mismatch: !!mismatch,
    provider_ref: providerRef || null, payment_id: paymentId || null,
    created_at: new Date().toISOString()
  };
  try { await mdb.collection('payment_transactions').insertOne(row); }
  catch (e) { if (e && e.code === 11000) return { duplicate: true, mismatch }; throw e; }
  if (mismatch) await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id) }, { $set: { payment_review: true } });
  return { duplicate: false, mismatch };
}

async function totalsForOrder(orderId) {
  const mdb = await db.getDB();
  const rows = await mdb.collection('payment_transactions').find({ order_id: orderId }).toArray();
  let paid = 0, refunded = 0;
  rows.forEach(r => { if (r.type === 'payment') paid += r.amount_minor || 0; else if (r.type === 'refund') refunded += r.amount_minor || 0; });
  return { paid, refunded };
}

async function recordRefund({ order, amountMinor, reason, method, by }) {
  const { paid, refunded } = await totalsForOrder(order.id);
  if (amountMinor <= 0) throw new Error('Refund amount must be greater than zero.');
  if (amountMinor > paid - refunded) throw new Error('Refund is more than the amount received for this order.');
  const mdb = await db.getDB();
  await mdb.collection('payment_transactions').insertOne({
    _id: 'refund_' + crypto.randomBytes(8).toString('hex'),
    type: 'refund', provider: method || 'manual', order_id: order.id, order_code: order.order_code,
    amount_minor: amountMinor, currency: 'INR', reason: String(reason || '').slice(0, 300),
    created_by: by || 'admin', created_at: new Date().toISOString()
  });
  const fully = (refunded + amountMinor) >= paid;
  await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id) },
    { $set: { payment_status: fully ? 'refunded' : 'partially_refunded', refunded_amount_minor: refunded + amountMinor } });
  return { fully };
}

// Every ledger row of one order, oldest first (for the payment history on the admin order page).
async function listForOrder(orderId) {
  const mdb = await db.getDB();
  const rows = await mdb.collection('payment_transactions').find({ order_id: orderId }).toArray();
  return rows.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}

const PROVIDER_LABEL = {
  upi_manual: 'UPI (checked in the bank)',
  razorpay: 'Razorpay (older online payment)',
  manual: 'Recorded by admin'
};

// Pure: turns ledger rows into the lines of a payment history, with the amount received so far after each line and
// the totals. Money stays in minor units (paise); the page formats it.
function historyOf(rows) {
  const sorted = (Array.isArray(rows) ? rows : []).filter(r => r && (r.type === 'payment' || r.type === 'refund'))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  let running = 0, paid = 0, refunded = 0;
  const lines = sorted.map(r => {
    const refund = r.type === 'refund';
    const amount = Math.max(0, Math.round(Number(r.amount_minor) || 0));
    if (refund) { refunded += amount; running -= amount; } else { paid += amount; running += amount; }
    return {
      id: String(r._id), at: r.created_at || '', kind: refund ? 'refund' : 'payment',
      stage: r.stage || '', amountMinor: amount, runningMinor: running,
      provider: r.provider || '', providerLabel: PROVIDER_LABEL[r.provider] || (r.provider || ''),
      ref: r.provider_ref || '', reason: r.reason || '', by: r.created_by || '',
      mismatch: !!r.amount_mismatch, expectedMinor: r.expected_minor == null ? null : r.expected_minor
    };
  });
  return { lines, paidMinor: paid, refundedMinor: refunded, netMinor: paid - refunded };
}

module.exports = { toMinor, recordPayment, recordRefund, totalsForOrder, listForOrder, historyOf, PROVIDER_LABEL };
