// Automatic reminders, so the owner chases less. Three emails, each sent AT MOST ONCE per order (or per quote):
//
//   1. Payment reminder: the customer was asked for the advance (or the balance) and, a day later, nothing has been paid or
//      submitted. A friendly email with the pay button and the payment page.
//   2. Review request: a week after the order was delivered, the owner's own "review request" email (Admin > Email Templates).
//   3. Quote reminder: the owner sent a custom price, and 2 days later the customer has neither accepted nor declined it and it is still
//      valid. The email carries the same private quote link as the first one (see services/quote-link.js).
//
// Safety rules (all tested in tests/reminders.test.js):
//   - Email only. WhatsApp would need a template approved by Meta, and customers get few messages.
//   - NEVER for old orders. The first time this runs it only writes down "reminders start now"; only orders that reach the
//     "payment asked" or "delivered" step AFTER that moment are ever touched. Switching this on can never email past customers.
//   - Each order is claimed in the database BEFORE its email is sent, so two servers, a restart or a double run can never send twice.
//   - Three switches in Admin > Settings (Automatic reminders) turn each kind off. Off means nothing is sent and nothing is claimed.
//   - Review requests and quote reminders also respect a customer's email opt-out, and are skipped when the owner already pressed "ask for a review".
//   - At most 20 emails per run, and one failing order never stops the others.
const db = require('../db');
const orderflow = require('./orderflow');
const trackLink = require('./track-link');
const notifier = require('./notifier');
const quoteLink = require('./quote-link');
const reviewLink = require('./review-link');
const { renderTemplate } = require('./helpers');
const { renderEmailTemplate } = require('./email-links');

const HOUR = 3600 * 1000;
const PAYMENT_AFTER_MS = 24 * HOUR;          // wait a day after the customer was asked to pay
const REVIEW_AFTER_MS = 7 * 24 * HOUR;       // ask for a review a week after delivery
const QUOTE_AFTER_MS = 2 * 24 * HOUR;        // nudge a customer who has not answered their quote after 2 days
const REVIEW_TOO_LATE_MS = 60 * 24 * HOUR;   // ...but not months later (for example after the website was switched off for a while)
const MAX_PER_RUN = 20;
const STAGE_OF = { 'Advance Payment Pending': 'advance', 'Balance Payment Pending': 'balance' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ms = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : NaN; };
const siteBase = () => String(process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
const goodEmail = (o) => EMAIL_RE.test(String(o && o.email || '').trim());

// When did the order reach this step? The newest matching line of its history, else the time of its last status change.
function enteredAt(order, status) {
  const hist = Array.isArray(order.flow_history) ? order.flow_history : [];
  for (let i = hist.length - 1; i >= 0; i -= 1) {
    if (hist[i] && hist[i].to === status && Number.isFinite(ms(hist[i].at))) return ms(hist[i].at);
  }
  return order.flow_status === status ? ms(order.flow_status_at) : NaN;
}
function deliveredAt(order) {
  const direct = ms(order.delivered_at);
  return Number.isFinite(direct) ? direct : enteredAt(order, 'Delivered');
}

// "Reminders start now" is written down the first time this runs. Returns that moment, or null on that very first run.
async function startedAt(now) {
  const t = ms(await db.getSetting('auto_reminders_since'));
  if (Number.isFinite(t)) return t;
  await db.setSetting('auto_reminders_since', new Date(now).toISOString());
  return null;
}

async function sendPaymentReminders(now, settings, since) {
  const mdb = await db.getDB();
  const rows = await mdb.collection('orders').find({ flow_status: { $in: Object.keys(STAGE_OF) } }).toArray();
  const base = siteBase();
  let sent = 0;
  for (const raw of rows) {
    if (sent >= MAX_PER_RUN) break;
    try {
      const order = db.normalize(raw);
      const stage = STAGE_OF[order.flow_status];
      if (!stage || order.order_type === 'original' || !goodEmail(order)) continue;
      const field = `auto_reminder_${stage}_at`;
      if (order[field]) continue;
      const at = enteredAt(order, order.flow_status);
      if (!Number.isFinite(at) || at <= since || now - at < PAYMENT_AFTER_MS) continue;
      const due = await orderflow.dueFor(order, stage);
      if (!(due > 0)) continue;
      const claim = await mdb.collection('orders').updateOne({ _id: raw._id, [field]: { $exists: false } }, { $set: { [field]: new Date(now).toISOString() } });
      if (!claim || claim.modifiedCount !== 1) continue;
      const code = encodeURIComponent(order.order_code);
      await notifier.sendEvent(order, 'payment_reminder', {
        siteName: settings.site_name, baseUrl: base, payUrl: `${base}/pay?order_code=${code}`, trackUrl: trackLink.urlFor(order, base),
        stage, amountMinor: due, totalMinor: orderflow.totalMinorOf(order)
      }, { key: `${order.id}:payment_reminder:${stage}`, force: true });
      sent += 1;
    } catch (e) { console.error('[reminders] payment reminder failed for one order:', e && e.message); }
  }
  return sent;
}

async function sendReviewInvites(now, settings, since) {
  const mdb = await db.getDB();
  const sinceIso = new Date(since).toISOString();
  const rows = await mdb.collection('orders').find({
    status: 'Delivered', review_requested: { $ne: true }, auto_review_invite_at: { $exists: false },
    $or: [{ delivered_at: { $gte: sinceIso } }, { flow_status_at: { $gte: sinceIso } }]
  }).toArray();
  if (!rows.length) return 0;
  const optouts = new Set((await mdb.collection('email_optouts').find({}).toArray()).map((o) => String(o.email || '').toLowerCase()));
  const base = siteBase();
  let sent = 0;
  for (const raw of rows) {
    if (sent >= MAX_PER_RUN) break;
    try {
      const order = db.normalize(raw);
      if (!goodEmail(order) || optouts.has(String(order.email).trim().toLowerCase())) continue;
      const at = deliveredAt(order);
      if (!Number.isFinite(at) || at <= since || now - at < REVIEW_AFTER_MS || now - at > REVIEW_TOO_LATE_MS) continue;
      const claim = await mdb.collection('orders').updateOne({ _id: raw._id, review_requested: { $ne: true }, auto_review_invite_at: { $exists: false } },
        { $set: { review_requested: true, auto_review_invite_at: new Date(now).toISOString() } });
      if (!claim || claim.modifiedCount !== 1) continue;
      const reviewUrl = reviewLink.urlFor(order, base);   // signed for this order: the review comes back with the Verified tag
      const data = { name: order.name, order_code: order.order_code, art_type: order.art_type, review_url: reviewUrl, site_name: settings.site_name };
      await notifier.sendEvent(order, 'review_invite', {
        siteName: settings.site_name, reviewUrl,
        subject: renderTemplate(settings.tmpl_review_request_subject, data),
        // The email adds its own "Leave a review" button after the words, so the owner's {{review_url}} must not add a second one.
        bodyHtml: renderEmailTemplate(settings.tmpl_review_request_body, data, { skip: ['review_url'] }).replace(/\n/g, '<br>')
      }, { key: `${order.id}:review_invite`, force: true });
      sent += 1;
    } catch (e) { console.error('[reminders] review request failed for one order:', e && e.message); }
  }
  return sent;
}

async function sendQuoteReminders(now, settings, since) {
  const mdb = await db.getDB();
  const rows = await mdb.collection('orders').find({ quote_status: 'quote_sent', 'quote.reminded_at': { $exists: false } }).toArray();
  if (!rows.length) return 0;
  const optouts = new Set((await mdb.collection('email_optouts').find({}).toArray()).map((o) => String(o.email || '').toLowerCase()));
  const base = siteBase();
  let sent = 0;
  for (const raw of rows) {
    if (sent >= MAX_PER_RUN) break;
    try {
      const order = db.normalize(raw);
      const q = order.quote || {};
      if (!goodEmail(order) || optouts.has(String(order.email).trim().toLowerCase())) continue;
      const sentAt = ms(q.sent_at);
      const expiresAt = ms(q.expires_at);
      if (!Number.isFinite(sentAt) || sentAt <= since || now - sentAt < QUOTE_AFTER_MS) continue;
      if (!Number.isFinite(expiresAt) || expiresAt <= now) continue;          // a quote that has run out is not worth chasing
      const token = quoteLink.tokenForQuote(order);
      if (!token) continue;                                                    // sent before reminders existed: no link to repeat
      const claim = await mdb.collection('orders').updateOne({ _id: raw._id, quote_status: 'quote_sent', 'quote.reminded_at': { $exists: false } },
        { $set: { 'quote.reminded_at': new Date(now).toISOString() } });
      if (!claim || claim.modifiedCount !== 1) continue;
      await notifier.sendEvent(order, 'quote_reminder', {
        siteName: settings.site_name, quoteUrl: `${base}/quote/${token}`, amountMinor: q.amount_minor, scope: q.scope,
        expiresText: new Date(expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
      }, { key: `${order.id}:quote_reminder:${String(q.token_hash).slice(0, 12)}`, force: true });
      sent += 1;
    } catch (e) { console.error('[reminders] quote reminder failed for one order:', e && e.message); }
  }
  return sent;
}

// One run of the job (the website calls this every 30 minutes). Never throws.
async function run(nowMs) {
  const out = { payment: 0, review: 0, quote: 0, started: false };
  try {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const settings = await db.getAllSettings();
    const since = await startedAt(now);
    if (since === null) { out.started = true; return out; }
    if (settings.auto_remind_payment !== 'off') out.payment = await sendPaymentReminders(now, settings, since);
    if (settings.auto_remind_review !== 'off') out.review = await sendReviewInvites(now, settings, since);
    if (settings.auto_remind_quote !== 'off') out.quote = await sendQuoteReminders(now, settings, since);
  } catch (e) { console.error('[reminders] run failed:', e && e.message); }
  return out;
}

module.exports = { run, enteredAt, deliveredAt, PAYMENT_AFTER_MS, REVIEW_AFTER_MS, QUOTE_AFTER_MS, MAX_PER_RUN };
