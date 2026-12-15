// Customer notifications for the payment workflow. Every email and every WhatsApp message is its OWN row in
// `notification_log`, so one channel failing never affects the other, and nothing is ever shown as "sent" unless
// the provider confirmed it accepted the message:
//   email    -> sent only when the mail service returned success (HTTP 2xx / SMTP accepted)
//   whatsapp -> sent only when the API response contains a message id
//   not_configured / no_recipient are shown honestly, never as sent.
// sendEvent() NEVER throws, so a notification problem can never roll back or block an order/payment change.
const crypto = require('crypto');
const messages = require('./messages');

const MAX_ATTEMPTS = 5;
const deps = { mailer: null, whatsapp: null, toE164: null };
const getMailer = () => deps.mailer || (deps.mailer = require('../mailer'));
const getWhatsapp = () => deps.whatsapp || (deps.whatsapp = require('../whatsapp'));
const getToE164 = () => deps.toE164 || (deps.toE164 = require('../notify').toE164);
const getDb = () => require('../db');
const setDeps = (d) => Object.assign(deps, d);

// The address of the QR picture for one payment email. '' (the email then shows the admin's own QR image, if there is one) when the admin
// chose their own image, when there is no amount, or when the website's web address is not known.
function qrUrlFor(full) {
  try {
    const text = require('./upi').paymentQrText(full.pay, full.amountMinor, full.orderCode);
    return text ? require('./qrlink').urlFor(text, full.baseUrl) : '';
  } catch (e) { return ''; }
}

// The address of the "Pay with UPI App" page for one payment email: one tap opens the customer's UPI app (Google Pay, PhonePe, Paytm and
// so on) with the amount and the order ID already filled in. Unlike the QR picture it does not depend on the QR style the admin chose: even
// with the admin's own QR image the button still carries the exact amount. '' when there is no UPI ID or amount, or no web address.
function appUrlFor(full) {
  try {
    const p = full.pay || {};
    if (!p.upi_id || !(full.amountMinor > 0)) return '';
    const text = require('./upi').buildUpiUri({ upiId: p.upi_id, payeeName: p.payee_name, amountMinor: full.amountMinor, orderCode: full.orderCode });
    return require('./qrlink').openUrlFor(text, full.baseUrl);
  } catch (e) { return ''; }
}

const maskTo = (channel, to) => !to ? '' : (channel === 'email' ? String(to).replace(/^(.{2}).*(@.*)$/, '$1***$2') : String(to).replace(/.(?=.{3})/g, '*'));

// Attempts one delivery for a log row and returns the fields to store. Never throws.
async function deliver(row) {
  try {
    if (row.channel === 'email') {
      const mailer = getMailer();
      if (!mailer.isConfigured()) return { status: 'not_configured', last_error: 'Email service is not configured.' };
      const r = await mailer.sendMail({ to: row.to, subject: row.payload.subject, html: row.payload.html });
      if (r && r.sent) return { status: 'sent', sent_at: new Date().toISOString(), last_error: null };
      if (r && r.skipped) return { status: 'not_configured', last_error: 'Email service is not configured.' };
      return { status: 'failed', last_error: String((r && r.error) || 'Email service did not confirm the message.').slice(0, 500) };
    }
    if (row.channel === 'whatsapp') {
      const wa = getWhatsapp();
      if (!wa.isConfigured()) return { status: 'not_configured', last_error: 'WhatsApp Business API is not configured.' };
      const res = await wa.sendTemplate({ to: row.to, template: row.payload.template, params: row.payload.params });
      if (res && res.skipped) return { status: 'not_configured', last_error: 'WhatsApp Business API is not configured.' };
      const id = res && Array.isArray(res.messages) && res.messages[0] && res.messages[0].id;
      if (id) return { status: 'sent', sent_at: new Date().toISOString(), provider_id: id, last_error: null };
      return { status: 'failed', last_error: 'WhatsApp did not return a message id.' };
    }
    return { status: 'failed', last_error: 'Unknown channel.' };
  } catch (e) {
    return { status: 'failed', last_error: String(e && e.message || e).slice(0, 500) };
  }
}

async function attempt(col, row) {
  const attempts = (row.attempts || 0) + 1;
  const out = await deliver(row);
  const set = Object.assign({}, out, { attempts, last_attempt_at: new Date().toISOString() });
  if (out.status === 'failed') {
    set.next_attempt_at = attempts >= MAX_ATTEMPTS ? null : new Date(Date.now() + Math.min(60, Math.pow(2, attempts)) * 60000).toISOString();
  } else set.next_attempt_at = null;
  await col.updateOne({ _id: row._id }, { $set: set });
  return Object.assign({}, row, set);
}

// order: normalized order (id, order_code, name, email, phone). ctx: extra fields for messages.buildMessage.
// opts.key makes the call idempotent: the same key can never create (or send) the same message twice.
async function sendEvent(order, event, ctx, opts) {
  const results = {};
  try {
    const o = opts || {};
    const db = getDb();
    const mdb = await db.getDB();
    const col = mdb.collection('notification_log');
    const full = Object.assign({ orderCode: order.order_code, name: order.name }, ctx || {});
    if ((messages.PAY_EVENTS.indexOf(event) !== -1 || event === 'payment_reminder') && !full.pay) {
      const info = require('./upi').publicPaymentInfo(await require('./paymentconfig').getConfig());
      full.pay = info || {};
    }
    // The payment emails carry a QR picture that already holds the amount and the order ID (signed link, see services/qrlink.js).
    if ((event === 'advance_instructions' || event === 'balance_request') && !full.qrUrl) full.qrUrl = qrUrlFor(full);
    // ... and a "Pay with UPI App" button that opens the customer's UPI app on a phone.
    if ((event === 'advance_instructions' || event === 'balance_request' || event === 'payment_reminder') && !full.appUrl) full.appUrl = appUrlFor(full);
    // Admin can switch individual messages off so customers only get the important ones.
    let notifyCfg = {};
    try { notifyCfg = await require('./paymentconfig').getConfig(); } catch (e) { /* unreadable settings: fall back to the built-in defaults */ }
    // opts.force = the artist pressed a button for this message (for example "Email invoice"), so the automatic on/off switches do not apply.
    if (!o.force && !messages.eventEnabled(notifyCfg, event)) return results;
    const built = messages.buildMessage(event, full);
    if (!built) return results;
    const key = o.key || `${order.id}:${event}:${crypto.randomBytes(4).toString('hex')}`;
    const to = { email: order.email || '', whatsapp: order.phone ? (getToE164()(order.phone) || '') : '' };
    const payloads = { email: built.email, whatsapp: built.whatsapp };

    // Each channel is independent: a throw or failure in one cannot stop the other. A message that has no version for a
    // channel (the invoice is email only) simply skips it, with no log row and no "failed".
    await Promise.allSettled(['email', 'whatsapp'].filter((channel) => payloads[channel]).map(async (channel) => {
      const row = { _id: 'nl_' + crypto.randomBytes(8).toString('hex'), order_id: order.id, order_code: order.order_code, event, channel,
        to: to[channel], to_masked: maskTo(channel, to[channel]), payload: payloads[channel], status: 'pending', attempts: 0,
        dedupe_key: `${key}:${channel}`, created_at: new Date().toISOString() };
      if (!row.to) {
        row.status = 'no_recipient'; row.last_error = channel === 'email' ? 'No email address on this order.' : 'No phone number on this order.';
        try { await col.insertOne(row); } catch (e) { if (!(e && e.code === 11000)) throw e; }
        results[channel] = 'no_recipient'; return;
      }
      try { await col.insertOne(row); }
      catch (e) { if (e && e.code === 11000) { results[channel] = 'duplicate'; return; } throw e; }
      const done = await attempt(col, row);
      results[channel] = done.status;
    }));
  } catch (e) {
    console.error('[notifier] sendEvent failed (order and payment state are unaffected):', e && e.message);
  }
  return results;
}

// Admin retry of one failed / not-configured message.
async function retry(logId) {
  const mdb = await getDb().getDB();
  const col = mdb.collection('notification_log');
  const row = await col.findOne({ _id: logId });
  if (!row) return { error: 'Message not found.' };
  if (row.status === 'sent') return { error: 'That message was already sent.' };
  if (row.status === 'no_recipient') return { error: 'There is no address to send to.' };
  const claimed = await col.updateOne({ _id: logId, status: row.status }, { $set: { status: 'sending' } });
  if (!claimed || claimed.modifiedCount === 0) return { error: 'That message is already being sent.' };
  const done = await attempt(col, Object.assign({}, row, { attempts: 0 })); // a manual retry gets a fresh set of attempts
  return { status: done.status, error: done.status === 'sent' ? null : done.last_error };
}

// Automatic retry of failed messages with back-off (called from the existing 60s job timer).
async function processDue(limit) {
  const mdb = await getDb().getDB();
  const col = mdb.collection('notification_log');
  const due = await col.find({ status: 'failed', next_attempt_at: { $lte: new Date().toISOString() } }).toArray();
  let n = 0;
  for (const row of due.slice(0, limit || 20)) {
    const claimed = await col.updateOne({ _id: row._id, status: 'failed' }, { $set: { status: 'sending' } });
    if (!claimed || claimed.modifiedCount === 0) continue;
    await attempt(col, row); n++;
  }
  // Release rows stuck in 'sending' after a crash.
  await col.updateMany({ status: 'sending', last_attempt_at: { $lt: new Date(Date.now() - 600000).toISOString() } }, { $set: { status: 'failed', next_attempt_at: new Date().toISOString() } });
  return n;
}

async function listForOrder(orderId) {
  const mdb = await getDb().getDB();
  return (await mdb.collection('notification_log').find({ order_id: orderId }).toArray()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

// Delivery receipt from Meta (sent -> delivered -> read, or failed). Receipts can arrive out of order, so they only
// ever move forward; a failed receipt always wins. Matches the row by the WhatsApp message id we stored.
const RANK = { sent: 1, delivered: 2, read: 3 };
async function applyReceipt(providerId, status, errorText, at) {
  if (!providerId || !status) return { ignored: true };
  const col = (await getDb().getDB()).collection('notification_log');
  const row = await col.findOne({ channel: 'whatsapp', provider_id: String(providerId) });
  if (!row) return { ignored: true };
  const when = at || new Date().toISOString();
  if (status === 'failed') {
    await col.updateOne({ _id: row._id }, { $set: { status: 'failed', delivery: 'failed', last_error: String(errorText || 'WhatsApp could not deliver the message.').slice(0, 500), failed_at: when, next_attempt_at: null } });
    return { status: 'failed' };
  }
  if (!RANK[status] || row.status === 'failed') return { ignored: true };
  if ((RANK[row.delivery] || 1) >= RANK[status]) return { ignored: true };
  const set = { delivery: status }; set[status + '_at'] = when;
  if (status === 'read' && !row.delivered_at) set.delivered_at = when;
  await col.updateOne({ _id: row._id }, { $set: set });
  return { status };
}

module.exports = { sendEvent, retry, processDue, listForOrder, deliver, applyReceipt, setDeps, MAX_ATTEMPTS };
