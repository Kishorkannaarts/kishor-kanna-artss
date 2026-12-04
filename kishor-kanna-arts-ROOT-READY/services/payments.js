// Manual UPI payments: requests, customer submissions, admin verification and order syncing.
// Each submission is its own record in `manual_payments` (advance and balance never share a row).
// Screenshots are stored privately in `payment_screenshots` and only ever served to a logged-in admin.
const crypto = require('crypto');
const { Binary } = require('mongodb');
const db = require('../db');
const audit = require('./audit');
const ledger = require('./ledger');
const originals = require('./originals');
const notify = require('../notify');
const paymentConfig = require('./paymentconfig');
const upi = require('./upi');
const M = require('./manualpay');

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rupees = (minor) => '\u20B9' + (minor / 100).toLocaleString('en-IN', { minimumFractionDigits: minor % 100 ? 2 : 0 });
const isId = (id) => /^[a-f0-9]{24}$/i.test(String(id || ''));
const now = () => new Date().toISOString();
const adminName = () => process.env.ADMIN_USERNAME || 'admin';

async function col(name) { return (await db.getDB()).collection(name); }

async function listForOrder(orderId) {
  return (await (await col('manual_payments')).find({ order_id: String(orderId) }).sort({ submitted_at: 1 }).toArray())
    .map((p) => Object.assign({}, p, { id: String(p._id) }));
}

// Net verified money received for an order (ledger: payments minus refunds).
async function netPaidMinor(orderId) {
  const t = await ledger.totalsForOrder(String(orderId));
  return t.paid - t.refunded;
}

function payUrl(siteUrl, order) {
  return `${siteUrl}/pay/${encodeURIComponent(order.order_code)}?t=${order.pay_token}`;
}

// ---------------------------------------------------------------- requests (admin)

// Admin asks for a stage. Advance: amount comes from the admin-configured rule (or an explicit amount).
// Balance: always the outstanding amount, calculated here, never typed in.
async function requestStage(order, stage, { amountMinor, totalMinor, by }) {
  const mdb = await db.getDB();
  const pays = await listForOrder(order.id);
  const set = { pay_flow: 'manual_upi' };
  if (!order.pay_token) set.pay_token = crypto.randomBytes(24).toString('hex');
  if (totalMinor > 0) set.order_total_minor = Math.round(totalMinor);
  const total = totalMinor > 0 ? Math.round(totalMinor) : M.orderTotalMinor(order);
  if (!total) return { error: 'The order total is not set. Enter the order total first.' };

  if (stage === 'advance') {
    if (order.advance_paid) return { error: 'The advance for this order is already fully verified.' };
    if (M.verifiedPaidMinor(pays, 'advance') > 0) return { error: 'An advance payment was already partly verified. The customer can pay the remaining shortfall on their payment page.' };
    if (!(amountMinor > 0) || amountMinor > total) return { error: 'The advance must be more than 0 and not more than the order total.' };
    Object.assign(set, { advance_due_minor: amountMinor, advance_amount: String(amountMinor / 100), advance_paid: false, payment_status: 'pending' });
    if (!order.status || order.status === 'Received') set.status = 'Confirmed';
  } else {
    if (!order.advance_paid) return { error: 'The advance must be fully verified before the balance can be requested.' };
    if (order.balance_paid) return { error: 'The balance for this order is already fully verified.' };
    const outstanding = M.orderTotalMinor(Object.assign({}, order, set)) - await netPaidMinor(order.id);
    if (outstanding <= 0) return { error: 'Nothing is outstanding on this order.' };
    amountMinor = outstanding;
    Object.assign(set, { balance_due_minor: amountMinor, balance_amount: String(amountMinor / 100), balance_paid: false });
    if (order.status === 'In Progress') set.status = 'Completed';
  }
  await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id) }, { $set: set });
  return { ok: true, amountMinor, token: set.pay_token || order.pay_token };
}

// ---------------------------------------------------------------- submission (customer)

async function submit({ order, stage, utrRaw, file, payerNote }) {
  if (M.openStage(order) !== stage) return { error: 'That payment is not open for this order.' };
  const utr = M.normalizeUtr(utrRaw);
  if (!utr) return { error: 'Please enter a valid UTR / reference number (8 to 22 letters or digits, as shown in your UPI app).' };
  const fileErr = M.validateScreenshot(file);
  if (fileErr) return { error: fileErr };

  const pays = await listForOrder(order.id);
  const st = M.stageStatus(pays, stage, stage === 'advance' ? order.advance_due_minor : order.balance_due_minor);
  if (st.awaitingVerification) return { error: 'A payment for this step is already waiting for verification. Please wait for it to be checked.' };

  const mdb = await db.getDB();
  const doc = {
    order_id: order.id, order_code: order.order_code, customer_name: order.name, stage,
    expected_minor: st.outstandingMinor, utr, utr_lock: utr,           // utr_lock is unique among non-rejected payments
    status: 'awaiting_verification', payer_note: String(payerNote || '').slice(0, 300),
    submitted_at: now(), verified_minor: 0, history: [{ at: now(), by: 'customer', action: 'submitted', utr }]
  };
  let res;
  try { res = await mdb.collection('manual_payments').insertOne(doc); }
  catch (e) {
    if (e && e.code === 11000) return { error: 'This UTR / reference number has already been submitted. If you believe this is a mistake, please contact us.' };
    throw e;
  }
  try {
    await mdb.collection('payment_screenshots').insertOne({ _id: res.insertedId, order_id: order.id, mime: M.sniffImageType(file.buffer), data: new Binary(file.buffer), at: now() });
  } catch (e) {
    await mdb.collection('manual_payments').deleteOne({ _id: res.insertedId });    // no screenshot, no submission
    throw e;
  }
  await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id) }, { $set: { payment_status: stage === 'advance' ? 'advance_verification' : 'balance_verification' } });
  return { ok: true, id: String(res.insertedId), utr };
}

// ---------------------------------------------------------------- verification (admin)

async function getPayment(id) {
  if (!isId(id)) return null;
  const p = await (await col('manual_payments')).findOne({ _id: new db.ObjectId(id) });
  return p ? Object.assign({}, p, { id: String(p._id) }) : null;
}

async function getScreenshot(id) {
  if (!isId(id)) return null;
  const s = await (await col('payment_screenshots')).findOne({ _id: new db.ObjectId(id) });
  return s ? { mime: s.mime, buffer: s.data.buffer ? Buffer.from(s.data.buffer) : Buffer.from(s.data) } : null;
}

async function approve({ id, verifiedMinor, note }) {
  const p = await getPayment(id);
  if (!p) return { error: 'Payment not found.' };
  if (!(verifiedMinor > 0)) return { error: 'Enter the amount you actually saw credited in your bank account.' };
  const by = adminName();
  const mdb = await db.getDB();
  // Atomic claim: only one admin click can ever move a payment out of "awaiting".
  const r = await mdb.collection('manual_payments').updateOne({ _id: p._id, status: 'awaiting_verification' }, {
    $set: { status: 'approved', verified_minor: verifiedMinor, verify_note: String(note || '').slice(0, 500), verified_at: now(), verified_by: by, sync_pending: true },
    $push: { history: { at: now(), by, action: 'approved', verified_minor: verifiedMinor, expected_minor: p.expected_minor, note: String(note || '').slice(0, 500) } }
  });
  if (!r.matchedCount) return { error: 'This payment was already processed.' };
  const synced = await resync(id);
  return Object.assign({ ok: true, outcome: M.classifyAmount(verifiedMinor, p.expected_minor), synced: synced.ok }, synced.ok ? {} : { syncError: synced.error });
}

async function reject({ id, note }) {
  const p = await getPayment(id);
  if (!p) return { error: 'Payment not found.' };
  if (!String(note || '').trim()) return { error: 'Please write the reason. The customer will see it.' };
  const by = adminName();
  const mdb = await db.getDB();
  const r = await mdb.collection('manual_payments').updateOne({ _id: p._id, status: 'awaiting_verification' }, {
    $set: { status: 'rejected', verify_note: String(note).slice(0, 500), verified_at: now(), verified_by: by },
    $unset: { utr_lock: '' },    // frees the UTR so a corrected submission is possible; the rejected record stays for audit
    $push: { history: { at: now(), by, action: 'rejected', note: String(note).slice(0, 500) } }
  });
  if (!r.matchedCount) return { error: 'This payment was already processed.' };
  const order = db.normalize(await db.findById('orders', p.order_id));
  if (order) {
    const open = M.openStage(order);
    await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id) }, { $set: { payment_status: 'payment_rejected' } });
    return { ok: true, order, stage: p.stage, openStage: open };
  }
  return { ok: true };
}

// Idempotent: writes the ledger row (keyed by the payment id) and recomputes the order's payment fields
// from approved payments. Safe to run again if anything failed halfway.
async function resync(id) {
  try {
    const p = await getPayment(id);
    if (!p || p.status !== 'approved') return { error: 'Payment is not approved.' };
    const order = db.normalize(await db.findById('orders', p.order_id));
    if (!order) return { error: 'Order not found.' };
    await ledger.recordPayment({ order, stage: p.stage, amountMinor: p.verified_minor, provider: 'manual_upi',
      providerEventId: 'upi_' + p.id, providerRef: p.utr, expectedMinor: null });
    await syncOrder(order.id);
    await (await col('manual_payments')).updateOne({ _id: p._id }, { $unset: { sync_pending: '' } });
    return { ok: true };
  } catch (e) {
    console.error('[payments] resync failed:', e.message);
    return { error: e.message };
  }
}

async function syncOrder(orderId) {
  const mdb = await db.getDB();
  const order = db.normalize(await db.findById('orders', orderId));
  if (!order || order.pay_flow !== 'manual_upi') return;
  const pays = await listForOrder(orderId);
  const adv = M.stageStatus(pays, 'advance', order.advance_due_minor);
  const bal = M.stageStatus(pays, 'balance', order.balance_due_minor);
  const set = { advance_paid: adv.complete, balance_paid: bal.complete };
  const over = adv.overpaidMinor + bal.overpaidMinor;
  set.overpaid_minor = over;
  if (over > 0) set.payment_review = true;

  const anyApproved = M.verifiedPaidMinor(pays) > 0;
  set.payment_status = bal.complete ? 'paid' : adv.complete ? 'advance_paid' : anyApproved ? 'partially_paid' : (order.payment_status || 'pending');

  // The first time the advance is fully verified: lock a one-of-a-kind original, then release the order to production.
  if (adv.complete && !order.advance_paid) {
    if (order.order_type === 'original' && order.artwork_id) {
      const claim = await originals.claimOriginal(order);
      if (!claim.ok) { await originals.flagConflict(order); return; }
      await db.updateById('artworks', order.artwork_id, { sold: true });
    }
    if (!order.status || order.status === 'Received' || order.status === 'Confirmed') set.status = 'In Progress';
  }
  await mdb.collection('orders').updateOne({ _id: new db.ObjectId(orderId) }, { $set: set });
}

async function pendingCount() {
  return (await col('manual_payments')).countDocuments({ status: 'awaiting_verification' });
}

// ---------------------------------------------------------------- emails (queued with retry)

function instructionsHtml({ order, stage, amountMinor, cfg, url, siteName }) {
  const label = stage === 'advance' ? 'Advance payment' : 'Remaining balance';
  return `<p>Hi ${esc(order.name)},</p>
<p>${stage === 'advance' ? 'Your order is confirmed. To start your artwork, please pay the advance.' : 'Your artwork is complete. Please pay the remaining balance so we can dispatch it.'}</p>
<table cellpadding="6" style="border-collapse:collapse">
<tr><td><b>Order ID</b></td><td>${esc(order.order_code)}</td></tr>
<tr><td><b>Customer</b></td><td>${esc(order.name)}</td></tr>
<tr><td><b>Payment stage</b></td><td>${label}</td></tr>
<tr><td><b>Exact amount due</b></td><td><b>${rupees(amountMinor)}</b></td></tr>
<tr><td><b>Pay to (UPI ID)</b></td><td>${esc(cfg.upi_id)}</td></tr>
<tr><td><b>Payee name</b></td><td>${esc(cfg.payee_name)}</td></tr>
</table>
${cfg.qr_url ? `<p><img src="${esc(cfg.qr_url)}" alt="UPI QR code" width="200" height="200"><br><small>If you scan this QR code, type the exact amount above yourself.</small></p>` : ''}
<p>Use <b>${esc(order.order_code)}</b> as the payment note. After paying, open your payment page and enter the <b>UTR / reference number</b> with a screenshot:</p>
<p><a href="${esc(url)}">${esc(url)}</a></p>
<p>We check our bank before confirming, so confirmation can take a little time.</p><p>${esc(siteName || '')}</p>`;
}

async function queueInstructions({ order, stage, amountMinor, siteUrl, siteName }) {
  const cfg = await paymentConfig.getConfig();
  if (!upi.isReady(cfg)) return { queued: false };
  const url = payUrl(siteUrl, order);
  const stageLabel = stage === 'advance' ? 'Advance payment' : 'Remaining balance';
  const subject = `${stageLabel} for order ${order.order_code} - ${rupees(amountMinor)}`;
  const data = { name: order.name, order_code: order.order_code, stage_label: stageLabel, amount_text: rupees(amountMinor), upi_id: cfg.upi_id, payee: cfg.payee_name, pay_url: url };
  const r = await notify.send({ order, event: 'pay_request', data, dedupeKey: `pay_${stage}_request:${order.id}:${amountMinor}`,
    email: { subject, html: instructionsHtml({ order, stage, amountMinor, cfg, url, siteName }) } });
  return { queued: r.queued.length > 0, channels: r.queued, url };
}

// Email always; WhatsApp too when `wa` ({ event, data }) is given. Each channel is queued and tracked on its own.
async function queueSimple({ order, kind, subject, body, dedupeKey, siteName, wa }) {
  if (!order) return { queued: [] };
  return notify.send({ order, event: wa ? wa.event : kind, data: wa ? wa.data : undefined, dedupeKey,
    email: order.email ? { subject, html: `<p>Hi ${esc(order.name)},</p>${body}<p>Order ID: <b>${esc(order.order_code)}</b></p><p>${esc(siteName || '')}</p>` } : undefined });
}

module.exports = { listForOrder, netPaidMinor, payUrl, requestStage, submit, getPayment, getScreenshot, approve, reject, resync, syncOrder,
  pendingCount, queueInstructions, queueSimple, rupees, esc, isId };
