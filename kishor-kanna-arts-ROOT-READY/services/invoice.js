// Invoices: the private link a customer opens (no login needed), the money figures shown on an invoice, and the
// helpers that send it (email text, WhatsApp chat link). Everything here is a plain function with no database,
// so it is easy to test. The routes do the reading and saving.
'use strict';

const crypto = require('crypto');
const dashboard = require('./dashboard');
const { toE164 } = require('../whatsapp');

// ------------------------------------------------------------------ the private link
// The link carries a signature that only this website can make: /invoice/<order code>/<signature>. Nothing is saved in
// the database for it, it works for customers without an account, and a wrong or guessed link finds nothing.
// SESSION_SECRET is required in production (server.js refuses to start without it), so links keep working after a restart.
const secret = () => String(process.env.SESSION_SECRET || 'dev-only-invoice-secret');

function tokenFor(order) {
  if (!order || !order.id || !order.order_code) return '';
  return crypto.createHmac('sha256', secret()).update('invoice-link:v1:' + String(order.id) + ':' + String(order.order_code)).digest('hex').slice(0, 32);
}

function isValidToken(order, given) {
  const want = Buffer.from(tokenFor(order));
  const got = Buffer.from(String(given == null ? '' : given));
  return want.length > 0 && want.length === got.length && crypto.timingSafeEqual(want, got);
}

const publicPath = (order) => '/invoice/' + encodeURIComponent(order.order_code) + '/' + tokenFor(order);
const publicUrl = (order, siteUrl) => String(siteUrl || '').replace(/\/+$/, '') + publicPath(order);

// ------------------------------------------------------------------ the money
// Uses the same rule as the Orders page and the Dashboard (services/dashboard.js moneyOf), so the invoice never
// disagrees with them. `led` is the order's payment ledger { paid, refunded } in paise, or null.
function money(order, led) {
  const m = dashboard.moneyOf(order || {}, led || null);
  return { total: m.price, received: m.received, due: m.toCollect, cancelled: !!(order && order.status === 'Cancelled') };
}
const toMinor = (rupees) => Math.round((Number(rupees) || 0) * 100);

// ------------------------------------------------------------------ sending
// What the invoice email needs (see the 'invoice' case in services/messages.js).
function emailContext(order, opts) {
  const o = opts || {};
  const m = o.money || money(order, null);
  return {
    orderCode: order.order_code, name: order.name, siteName: o.siteName, invoiceUrl: o.url,
    orderDate: dashboard.longDay(dashboard.istDay(order.created_at)),
    item: [order.art_type, order.size].filter(Boolean).join(' · '),
    totalMinor: toMinor(m.total), receivedMinor: toMinor(m.received), dueMinor: toMinor(m.due), cancelled: !!m.cancelled,
    contact: [o.contactPhone, o.contactEmail].filter(Boolean).join(' · ')
  };
}

// A link that opens WhatsApp with a ready-written message to the customer. The artist presses Send from their own
// WhatsApp, so no WhatsApp Business template is needed. '' when the order has no usable phone number.
function whatsappLink(order, url, siteName) {
  const e164 = toE164(order && order.phone);
  if (!e164) return '';
  const first = String(order.name || '').trim().split(/\s+/)[0] || 'there';
  const text = 'Hi ' + first + ', here is your invoice for order ' + order.order_code + ' from ' + (siteName || 'Kishor Kanna Arts') + ': ' + url;
  return 'https://wa.me/' + e164.replace(/\D/g, '') + '?text=' + encodeURIComponent(text);
}

// The last few invoice emails for an order, from the message log, ready to show on the page.
const STATUS_TEXT = { sent: 'Sent', failed: 'Failed', not_configured: 'Not sent: email is not set up', no_recipient: 'Not sent: no email address', pending: 'Waiting to send', sending: 'Sending' };
function historyOf(rows) {
  return (rows || [])
    .filter((r) => r && r.event === 'invoice' && r.channel === 'email')
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 5)
    .map((r) => ({ when: dashboard.istStamp(r.created_at), to: r.to || r.to_masked || '', status: r.status, label: STATUS_TEXT[r.status] || r.status, error: r.status === 'sent' ? '' : String(r.last_error || '') }));
}

// The sentence the admin sees after pressing "Email invoice", for each thing that can happen.
function emailOutcome(result, email) {
  switch (result) {
    case 'sent': return { ok: true, text: 'Invoice emailed to ' + email + '.' };
    case 'duplicate': return { ok: true, text: 'This invoice was just emailed to ' + email + ' a moment ago, so it was not sent twice.' };
    case 'not_configured': return { ok: false, text: 'Nothing was sent: email is not set up on your website yet. Send it on WhatsApp or copy the link instead, or add your email key in Render (see Message Delivery).' };
    case 'no_recipient': return { ok: false, text: 'This order has no email address. Send it on WhatsApp or copy the link instead.' };
    case 'failed': return { ok: false, text: 'The email service did not accept the message, so the customer has not received it. See the reason under "Sent so far" below, then try again.' };
    default: return { ok: false, text: 'The invoice could not be emailed. Please try again in a minute.' };
  }
}

module.exports = { tokenFor, isValidToken, publicPath, publicUrl, money, toMinor, emailContext, whatsappLink, historyOf, emailOutcome, STATUS_TEXT };
