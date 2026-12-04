// notify.js
// Sends short WhatsApp updates alongside the existing email notifications
// in server.js. WhatsApp is best-effort and silently skipped if not
// configured (same pattern as mailer.js) — the site works fine on email
// alone until WhatsApp keys are added.
//
// Email keeps its own templates (editable in Admin > Email Templates)
// because it's the original, always-on channel. WhatsApp copy lives here
// as plain params since it requires pre-approved templates, which isn't a
// good fit for the same free-text editor.

const db = require('./db');
const outbox = require('./services/outbox');

// Converts a customer-entered phone number into E.164 format, defaulting to
// India (+91) since that's this business's customer base. Numbers already
// given with a country code (+ prefix) are left as-is. Override the default
// country with DEFAULT_COUNTRY_CODE in .env if needed.
function toE164(raw) {
  if (!raw) return null;
  let digits = String(raw).replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) return digits;
  digits = digits.replace(/^0+/, '');
  const cc = process.env.DEFAULT_COUNTRY_CODE || '91';
  return digits.length ? `+${cc}${digits}` : null;
}

// One entry per order event. `template` must match an approved WhatsApp
// template name exactly (see whatsapp.js setup notes); `params` supplies its
// {{1}}, {{2}}... values in order.
const EVENTS = {
  order_received: {
    template: 'kka_order_received',
    params: d => [d.name, d.order_code],
    inapp: d => `Your order ${d.order_code} has been received.`
  },
  advance_requested: {
    template: 'kka_advance_requested',
    params: d => [d.name, d.order_code, d.amount, d.payment_link],
    inapp: d => `Order ${d.order_code} confirmed — advance payment of ₹${d.amount} requested.`
  },
  advance_paid: {
    template: 'kka_payment_confirmed',
    params: d => [d.name, d.order_code, d.amount],
    inapp: d => `Advance payment received for order ${d.order_code} — work has started!`
  },
  balance_requested: {
    template: 'kka_balance_requested',
    params: d => [d.name, d.order_code, d.amount, d.payment_link],
    inapp: d => `Your artwork for order ${d.order_code} is ready — balance payment of ₹${d.amount} requested.`
  },
  balance_paid: {
    template: 'kka_payment_confirmed',
    params: d => [d.name, d.order_code, d.amount],
    inapp: d => `Final payment received for order ${d.order_code}. Thank you!`
  },
  status_update: {
    template: 'kka_status_update',
    params: d => [d.name, d.order_code, d.status],
    inapp: d => `Order ${d.order_code} status updated: ${d.status}.`
  },
  rejected: {
    template: 'kka_date_rejected',
    params: d => [d.name, d.order_code, d.reason],
    inapp: d => `Order ${d.order_code}: ${d.reason}. Please get in touch with a new preferred date.`
  },
  artwork_ready: {
    template: 'kka_artwork_ready',
    params: d => [d.name, d.order_code],
    inapp: d => `Your artwork for order ${d.order_code} is ready for your review!`
  },
  shipped: {
    template: 'kka_shipped',
    params: d => [d.name, d.order_code],
    inapp: d => `Order ${d.order_code} has been shipped! We hope you love it.`
  },
  progress_update: {
    template: 'kka_progress_update',
    params: d => [d.name, d.order_code],
    inapp: d => `A progress update was shared for order ${d.order_code}.`
  },
  making_video: {
    template: 'kka_making_video',
    params: d => [d.name, d.order_code, d.video_url],
    inapp: d => `A making-of video was shared for order ${d.order_code}.`
  },
  packing: {
    template: 'kka_packing',
    params: d => [d.name, d.order_code],
    inapp: d => `Order ${d.order_code} is being packed.`
  },
  tracking: {
    template: 'kka_tracking',
    params: d => [d.name, d.order_code, d.courier_name, d.tracking_number],
    inapp: d => `Order ${d.order_code} shipped${d.courier_name ? ' via ' + d.courier_name : ''}. Tracking: ${d.tracking_number || d.tracking_url || '—'}`
  },
  delivered: {
    template: 'kka_delivered',
    params: d => [d.name, d.order_code],
    inapp: d => `Order ${d.order_code} has been delivered. We hope you love it!`
  },
  // ---- Manual UPI payment messages (every one carries order ID, customer, stage, exact amount, UPI ID, payee, link) ----
  pay_request: {
    template: 'kka_payment_request',
    params: d => [d.name, d.order_code, d.stage_label, d.amount_text, d.upi_id, d.payee, d.pay_url],
    inapp: d => `Order ${d.order_code}: ${d.stage_label} of ${d.amount_text} requested.`
  },
  pay_received: {
    template: 'kka_payment_received',
    params: d => [d.name, d.order_code, d.stage_label, d.utr],
    inapp: d => `We received your ${String(d.stage_label || '').toLowerCase()} payment details for order ${d.order_code}. Verification is in progress.`
  },
  pay_rejected: {
    template: 'kka_payment_rejected',
    params: d => [d.name, d.order_code, d.stage_label, d.reason, d.pay_url],
    inapp: d => `Order ${d.order_code}: we could not verify your payment. ${d.reason}`
  },
  pay_partial: {
    template: 'kka_payment_partial',
    params: d => [d.name, d.order_code, d.amount_text, d.left_text, d.pay_url],
    inapp: d => `Order ${d.order_code}: ${d.amount_text} verified. ${d.left_text} still to pay.`
  },
  review_request: {
    template: 'kka_review_request',
    params: d => [d.name, d.review_url],
    inapp: d => `We'd love to hear what you think — leave a review!`
  }
};

// Suggested WhatsApp template texts (category: Utility). Meta only lets a business start a conversation with an
// APPROVED template, and its body must have exactly the same {{n}} placeholders, in this order, as `params` above.
const TEMPLATE_BODIES = {
  kka_order_received: 'Hi {{1}}, we received your order {{2}}. We will confirm it shortly.',
  kka_payment_request: 'Hi {{1}}, order {{2}}: your {{3}} of {{4}} is due. Pay to UPI ID {{5}} (payee: {{6}}) using your Order ID as the note. Then submit your UTR / reference number and screenshot here: {{7}}',
  kka_payment_received: 'Hi {{1}}, we received your {{3}} payment details (UTR {{4}}) for order {{2}}. We will confirm once we verify our bank account.',
  kka_payment_confirmed: 'Hi {{1}}, your payment of Rs {{3}} for order {{2}} is verified. Thank you!',
  kka_payment_rejected: 'Hi {{1}}, we could not verify your {{3}} payment for order {{2}}. Reason: {{4}}. Please check and submit again: {{5}}',
  kka_payment_partial: 'Hi {{1}}, for order {{2}} we verified {{3}}. Please pay the remaining {{4}} and submit the new UTR here: {{5}}',
  kka_status_update: 'Hi {{1}}, your order {{2}} is now: {{3}}.',
  kka_date_rejected: 'Hi {{1}}, about order {{2}}: {{3}}. Please reply with a new preferred date.',
  kka_artwork_ready: 'Hi {{1}}, your artwork for order {{2}} is ready for your review. Please check your tracking page.',
  kka_progress_update: 'Hi {{1}}, we shared a progress update for order {{2}}. See it on your tracking page.',
  kka_making_video: 'Hi {{1}}, here is the making-of video for order {{2}}: {{3}}',
  kka_packing: 'Hi {{1}}, your order {{2}} is being packed.',
  kka_shipped: 'Hi {{1}}, your order {{2}} has been shipped.',
  kka_tracking: 'Hi {{1}}, order {{2}} is on its way via {{3}}. Tracking number: {{4}}',
  kka_delivered: 'Hi {{1}}, your order {{2}} has been delivered. We hope you love it!',
  kka_review_request: 'Hi {{1}}, we would love your feedback: {{2}}'
};
// Old payment-link templates are no longer used by the manual UPI flow.
const LEGACY_EVENTS = ['advance_requested', 'balance_requested'];

function templateDocs() {
  const seen = new Set();
  const out = [];
  Object.keys(EVENTS).forEach((ev) => {
    if (LEGACY_EVENTS.indexOf(ev) !== -1) return;
    const t = EVENTS[ev].template;
    if (seen.has(t)) return;
    seen.add(t);
    out.push({ template: t, body: TEMPLATE_BODIES[t] || '', params: (EVENTS[ev].params({}) || []).length });
  });
  return out;
}

// Queues the customer's messages for one event: the email (if given) and the WhatsApp template, as two separate
// tracked rows that share an event id. Never throws and never waits on a provider, so a slow or failing channel
// cannot hold up (or fail) the request that triggered it, or the other channel.
async function send({ order, event, data, email, dedupeKey }) {
  try {
    if (!order) return { queued: [] };
    const def = EVENTS[event];
    const eventId = outbox.newEventId();
    const base = { orderId: order.id, orderCode: order.order_code, event, kind: event, eventId };
    const queued = [];

    if (order.customer_id && def && def.inapp && data) {
      db.insertOne('notifications', { customer_id: order.customer_id, message: def.inapp(data), link: `/track-order?order_code=${encodeURIComponent(order.order_code)}`, read: false })
        .catch((err) => console.error(`[notify] in-app notification failed (${event}):`, err.message));
    }
    if (email && order.email) {
      const r = await outbox.enqueueMail(Object.assign({ to: order.email, subject: email.subject, html: email.html, dedupeKey: dedupeKey ? dedupeKey + ':email' : undefined }, base));
      if (r) queued.push('email');
    }
    if (def && data && order.phone) {
      const to = toE164(order.phone);
      if (to) {
        const r = await outbox.enqueueWhatsApp(Object.assign({ to, template: def.template, params: def.params(data), dedupeKey: dedupeKey ? dedupeKey + ':whatsapp' : undefined }, base));
        if (r) queued.push('whatsapp');
      }
    }
    if (queued.length) outbox.kick();
    return { queued, eventId };
  } catch (err) {
    console.error(`[notify] could not queue ${event}:`, err.message);
    return { queued: [], error: err.message };
  }
}

// Backwards-compatible name used across the admin routes: queues WhatsApp (+ the email, if one is passed).
function notifyOrder(event, order, data, opts) {
  return send({ order, event, data, email: opts && opts.email, dedupeKey: opts && opts.dedupeKey });
}

module.exports = { notifyOrder, send, toE164, EVENTS, templateDocs, TEMPLATE_BODIES };
