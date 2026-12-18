// Manual-UPI payment submissions: one record per submission per stage (advance / balance), kept in
// `manual_payments`. Records are never deleted; every change is appended to `history`.
// Verified money is ALSO written to the existing payment ledger (payment_transactions), which stays the single
// source of truth for "how much has been received" (so old Razorpay payments still count).
const crypto = require('crypto');

const UTR_RE = /^[A-Z0-9]{8,22}$/;

function normalizeUtr(v) { return String(v == null ? '' : v).replace(/[\s-]/g, '').toUpperCase(); }
function isValidUtr(v) { return UTR_RE.test(normalizeUtr(v)); }

function getMdb(mdb) { return mdb || require('../db').getDB(); }

// Amount customer must pay for a stage. Advance is frozen on the order when the admin confirms it, so later
// changes to the advance rule never change an order already confirmed. Balance = total - verified receipts.
function amountDueMinor({ stage, totalMinor, verifiedMinor, frozenAdvanceMinor }) {
  const total = Math.max(0, Math.round(totalMinor || 0));
  const verified = Math.max(0, Math.round(verifiedMinor || 0));
  if (stage === 'advance') return Math.max(0, Math.min(total, Math.round(frozenAdvanceMinor || 0)) - verified);
  return Math.max(0, total - verified);
}

// How a verified amount compares with what was asked for.
function classifyAmount(verifiedMinor, dueMinor) {
  if (verifiedMinor === dueMinor) return 'exact';
  return verifiedMinor < dueMinor ? 'partial' : 'overpaid';
}

// A customer's submission always comes with a screenshot. When the artist types in a UTR the customer sent on WhatsApp (p.byAdmin is the
// artist's name), there is no screenshot, and none is needed: the artist still checks the real bank credit before anything is approved, and the
// UTR is locked the same way, so it can never be used twice.
async function createSubmission(p, mdb) {
  const utr = normalizeUtr(p.utr);
  if (!UTR_RE.test(utr)) { const e = new Error('INVALID_UTR'); e.code = 'INVALID_UTR'; throw e; }
  const byAdmin = p.byAdmin ? String(p.byAdmin).trim().slice(0, 60) || 'admin' : '';
  if (!p.screenshotUrl && !byAdmin) { const e = new Error('SCREENSHOT_REQUIRED'); e.code = 'SCREENSHOT_REQUIRED'; throw e; }
  const col = (await getMdb(mdb)).collection('manual_payments');
  const open = await col.findOne({ order_id: p.orderId, stage: p.stage, status: 'awaiting' });
  if (open) { const e = new Error('ALREADY_SUBMITTED'); e.code = 'ALREADY_SUBMITTED'; throw e; }
  const now = new Date().toISOString();
  const row = {
    _id: 'mp_' + crypto.randomBytes(8).toString('hex'),
    order_id: p.orderId, order_code: p.orderCode, stage: p.stage,
    amount_due_minor: p.dueMinor, utr, utr_lock: utr, open_lock: `${p.orderId}:${p.stage}`, screenshot_url: p.screenshotUrl || '',
    submitted_note: String(p.note || '').slice(0, 300),
    status: 'awaiting', created_at: now,
    history: [byAdmin ? { at: now, action: 'recorded', by: byAdmin, note: 'UTR sent by the customer on WhatsApp' } : { at: now, action: 'submitted', by: 'customer' }]
  };
  if (byAdmin) row.recorded_by = byAdmin;
  try { await col.insertOne(row); }
  catch (e) {
    if (e && e.code === 11000) {
      // Two different locks can collide: a second open submission for this order+stage, or a UTR already in use.
      const openCollision = (e.keyPattern && e.keyPattern.open_lock) || /open_lock/.test(String(e.message));
      const d = new Error(openCollision ? 'ALREADY_SUBMITTED' : 'DUPLICATE_UTR'); d.code = d.message; throw d;
    }
    throw e;
  }
  return row;
}

// Admin approves after checking the REAL bank credit. verifiedMinor is typed by the admin, never taken from the screenshot.
async function verifyPayment(p, mdb) {
  const col = (await getMdb(mdb)).collection('manual_payments');
  const rec = await col.findOne({ _id: p.paymentId });
  if (!rec) { const e = new Error('NOT_FOUND'); e.code = 'NOT_FOUND'; throw e; }
  if (rec.status !== 'awaiting') { const e = new Error('ALREADY_DECIDED'); e.code = 'ALREADY_DECIDED'; throw e; }
  const verified = Math.round(p.verifiedMinor || 0);
  if (!(verified > 0)) { const e = new Error('AMOUNT_REQUIRED'); e.code = 'AMOUNT_REQUIRED'; throw e; }
  const now = new Date().toISOString();
  const kind = classifyAmount(verified, rec.amount_due_minor);
  // Only an 'awaiting' record can be decided, so two admins clicking at once cannot both approve it.
  const r = await col.updateOne({ _id: rec._id, status: 'awaiting' }, {
    $set: { status: 'verified', verified_minor: verified, amount_kind: kind, verified_by: p.admin || 'admin', verified_at: now, verify_note: String(p.note || '').slice(0, 500) },
    $unset: { open_lock: '' },   // the UTR stays locked forever; only the "one open submission per stage" lock is released
    $push: { history: { at: now, action: 'verified', by: p.admin || 'admin', verified_minor: verified, kind, note: String(p.note || '').slice(0, 500) } }
  });
  if (!r || r.modifiedCount === 0) { const e = new Error('ALREADY_DECIDED'); e.code = 'ALREADY_DECIDED'; throw e; }
  return Object.assign({}, rec, { status: 'verified', verified_minor: verified, amount_kind: kind });
}

async function rejectPayment(p, mdb) {
  const col = (await getMdb(mdb)).collection('manual_payments');
  const rec = await col.findOne({ _id: p.paymentId });
  if (!rec) { const e = new Error('NOT_FOUND'); e.code = 'NOT_FOUND'; throw e; }
  if (rec.status !== 'awaiting') { const e = new Error('ALREADY_DECIDED'); e.code = 'ALREADY_DECIDED'; throw e; }
  const note = String(p.note || '').trim().slice(0, 500);
  if (!note) { const e = new Error('REASON_REQUIRED'); e.code = 'REASON_REQUIRED'; throw e; }
  const now = new Date().toISOString();
  // Releasing utr_lock lets the customer correct a mistyped UTR; the rejected row itself is kept for the audit trail.
  const r = await col.updateOne({ _id: rec._id, status: 'awaiting' }, {
    $set: { status: 'rejected', rejected_by: p.admin || 'admin', rejected_at: now, reject_note: note },
    $unset: { utr_lock: '', open_lock: '' },
    $push: { history: { at: now, action: 'rejected', by: p.admin || 'admin', note } }
  });
  if (!r || r.modifiedCount === 0) { const e = new Error('ALREADY_DECIDED'); e.code = 'ALREADY_DECIDED'; throw e; }
  return Object.assign({}, rec, { status: 'rejected' });
}

async function listForOrder(orderId, mdb) {
  return (await getMdb(mdb)).collection('manual_payments').find({ order_id: orderId }).toArray();
}

module.exports = { normalizeUtr, isValidUtr, amountDueMinor, classifyAmount, createSubmission, verifyPayment, rejectPayment, listForOrder };
