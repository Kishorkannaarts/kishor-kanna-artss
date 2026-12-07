// Builds the customer messages for each workflow event: the email (subject + HTML) and the WhatsApp template
// parameters. Pure and dependency-free (unit-testable). WhatsApp business-initiated messages MUST use templates
// approved by Meta; template names and the order of their {{n}} placeholders are documented in WHATSAPP_TEMPLATES.md.

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (minor) => '₹' + (Math.round(minor || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// WhatsApp rejects empty parameters, newlines and tabs inside a parameter.
const wa = (v, fallback) => { const t = String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim(); return (t || fallback || '-').slice(0, 900); };
const stageLabel = (stage) => stage === 'balance' ? 'Balance' : 'Advance';

const PAY_EVENTS = ['advance_instructions', 'balance_request', 'payment_rejected'];
const EVENTS = ['advance_instructions', 'payment_submitted', 'payment_verified', 'payment_rejected', 'production_started',
  'balance_request', 'final_payment', 'shipped', 'delivered'];

function layout(title, bodyHtml, siteName) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.5;">` +
    `<h2 style="margin:0 0 12px;">${esc(title)}</h2>${bodyHtml}` +
    `<p style="margin-top:24px;color:#666;font-size:13px;">${esc(siteName || 'Kishor Kanna Arts')}</p></div>`;
}
const row = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#555;">${esc(k)}</td><td style="padding:4px 0;"><b>${esc(v)}</b></td></tr>`;
const button = (href, label) => `<p><a href="${esc(href)}" style="background:#b8860b;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;">${esc(label)}</a></p>`;

// ctx: { orderCode, name, siteName, payUrl, trackUrl, stage, amountMinor, totalMinor, pay:{upi_id,payee_name,qr_url,instructions,contact_phone,contact_email},
//        reason, statusText, courier, trackingNumber, trackingUrl }
function buildMessage(event, ctx) {
  const c = ctx || {};
  const name = c.name || 'there';
  const code = c.orderCode || '';
  const label = stageLabel(c.stage);
  const hello = `<p>Hi ${esc(name)},</p>`;
  const site = c.siteName;

  switch (event) {
    case 'advance_instructions':
    case 'balance_request': {
      const adv = event === 'advance_instructions';
      const p = c.pay || {};
      const title = adv ? 'Your order is confirmed. Advance payment details' : 'Your artwork is ready. Balance payment details';
      const intro = adv
        ? `<p>Your order <b>${esc(code)}</b> is confirmed. To start your artwork, please pay the advance below.</p>`
        : `<p>Your artwork for order <b>${esc(code)}</b> is complete. Please pay the remaining balance below so we can pack and dispatch it.</p>`;
      const qr = p.qr_url ? `<p><img src="${esc(p.qr_url)}" alt="UPI QR code" width="220" style="background:#fff;padding:6px;border:1px solid #ddd;"></p>` +
        `<p><b>This QR code does not include the amount.</b> After scanning, type exactly <b>${esc(inr(c.amountMinor))}</b> and write <b>${esc(code)}</b> in the payment note.</p>` : '';
      const html = layout(title, hello + intro +
        `<table style="border-collapse:collapse;">${row('Order ID', code)}${row('Customer', name)}${row('Payment stage', label + ' payment')}` +
        `${row('Amount due', inr(c.amountMinor))}${row('Pay to', p.payee_name)}${row('UPI ID', p.upi_id)}${row('Payment note', code)}</table>` + qr +
        `<p>After paying, open the link below and enter your <b>UTR / reference number</b> and upload a screenshot of the payment.</p>` + button(c.payUrl, 'Submit payment details') +
        (p.instructions ? `<p style="white-space:pre-line;">${esc(p.instructions)}</p>` : '') +
        (p.contact_phone || p.contact_email ? `<p style="color:#555;">Need help? ${esc([p.contact_phone, p.contact_email].filter(Boolean).join(' · '))}</p>` : '') +
        `<p style="color:#555;font-size:13px;">We confirm your payment only after we see it in our bank.</p>`, site);
      return {
        email: { subject: `${adv ? 'Advance payment' : 'Balance payment'} for order ${code}: ${inr(c.amountMinor)}`, html },
        whatsapp: { template: adv ? 'kka_advance_instructions' : 'kka_balance_request',
          params: [wa(name), wa(code), wa(label), wa(inr(c.amountMinor)), wa(p.payee_name), wa(p.upi_id), wa(c.payUrl)] }
      };
    }
    case 'payment_submitted':
      return {
        email: { subject: `We received your ${label.toLowerCase()} payment details for ${code}`, html: layout('Payment details received',
          hello + `<p>Thank you. We received your UTR and screenshot for the <b>${esc(label.toLowerCase())}</b> payment of order <b>${esc(code)}</b>.</p>` +
          `<p>We will confirm once we see the money in our bank. No further action is needed.</p>` + button(c.trackUrl, 'Track my order'), site) },
        whatsapp: { template: 'kka_payment_received', params: [wa(name), wa(code), wa(label), wa(c.trackUrl)] }
      };
    case 'payment_verified':
      return {
        email: { subject: `Payment received, thank you! Order ${code}`, html: layout(`Payment received. Thank you!`,
          hello + `<p>We have verified your <b>${esc(label.toLowerCase())}</b> payment of <b>${esc(inr(c.amountMinor))}</b> for order <b>${esc(code)}</b>.</p>` +
          (c.statusText ? `<p>${esc(c.statusText)}</p>` : '') + button(c.trackUrl, 'Track my order'), site) },
        whatsapp: { template: 'kka_payment_verified', params: [wa(name), wa(code), wa(label), wa(inr(c.amountMinor)), wa(c.statusText, 'Thank you!')] }
      };
    case 'payment_rejected': {
      const p = c.pay || {};
      return {
        email: { subject: `We could not verify your ${label.toLowerCase()} payment for ${code}`, html: layout('Payment could not be verified',
          hello + `<p>We could not find your <b>${esc(label.toLowerCase())}</b> payment for order <b>${esc(code)}</b> in our bank.</p>` +
          (c.reason ? `<p><b>Reason:</b> ${esc(c.reason)}</p>` : '') +
          `<p>Please check the details and submit them again. Amount due: <b>${esc(inr(c.amountMinor))}</b> to UPI ID <b>${esc(p.upi_id)}</b> (${esc(p.payee_name)}).</p>` +
          button(c.payUrl, 'Submit payment details again'), site) },
        whatsapp: { template: 'kka_payment_rejected', params: [wa(name), wa(code), wa(label), wa(c.reason, 'Not found in our bank'), wa(c.payUrl)] }
      };
    }
    case 'production_started':
      return {
        email: { subject: `Your artwork has started: ${code}`, html: layout('Your artwork has started',
          hello + `<p>Good news. Your advance is confirmed and we have started creating your artwork for order <b>${esc(code)}</b>.</p>` + button(c.trackUrl, 'Track my order'), site) },
        whatsapp: { template: 'kka_production_started', params: [wa(name), wa(code), wa(c.trackUrl)] }
      };
    case 'final_payment':
      return {
        email: { subject: `Thank you! Your payment is complete: ${code}`, html: layout('Payment complete. Thank you!',
          hello + `<p>We have received your full payment of <b>${esc(inr(c.totalMinor))}</b> for order <b>${esc(code)}</b>. Thank you for trusting us with your artwork.</p><p>Your piece will now be carefully packed and dispatched, and we will send you the tracking details as soon as it is on its way.</p>` +
          button(c.trackUrl, 'Track my order'), site) },
        whatsapp: { template: 'kka_final_payment', params: [wa(name), wa(code), wa(inr(c.totalMinor)), wa(c.trackUrl)] }
      };
    case 'shipped':
      return {
        email: { subject: `Your order ${code} has been shipped`, html: layout('Your order is on its way',
          hello + `<p>Your order <b>${esc(code)}</b> has been shipped.</p><table style="border-collapse:collapse;">${row('Courier', c.courier || '-')}${row('Tracking number', c.trackingNumber || '-')}</table>` +
          (c.trackingUrl ? button(c.trackingUrl, 'Track the parcel') : '') + button(c.trackUrl, 'Order status'), site) },
        whatsapp: { template: 'kka_tracking', params: [wa(name), wa(code), wa(c.courier, 'Courier'), wa(c.trackingNumber || c.trackingUrl)] }
      };
    case 'delivered':
      return {
        email: { subject: `Your order ${code} has been delivered`, html: layout('Delivered',
          hello + `<p>Your order <b>${esc(code)}</b> has been delivered. We hope you love it!</p>`, site) },
        whatsapp: { template: 'kka_delivered', params: [wa(name), wa(code)] }
      };
    // The invoice the artist sends from Admin > Orders > Invoice. Email only: WhatsApp has no template for it, because the
    // artist sends it from their own WhatsApp with a ready-written chat link (see services/invoice.js whatsappLink).
    // It is deliberately NOT in EVENTS, so it never shows up among the automatic messages that can be switched on or off.
    case 'invoice': {
      const total = Number(c.totalMinor) || 0;
      const due = Number(c.dueMinor) || 0;
      const rows = row('Order ID', code) + row('Invoice date', c.orderDate || '-') + row('Artwork', c.item || '-') +
        (total > 0
          ? row('Order total', inr(total)) + row('Received so far', inr(c.receivedMinor)) +
            (c.cancelled ? row('Status', 'Order cancelled') : (due > 0 ? row('Balance due', inr(due)) : row('Payment', 'Paid in full')))
          : row('Order total', 'To be confirmed'));
      const html = layout('Your invoice', hello +
        `<p>Thank you for your order. Your invoice for order <b>${esc(code)}</b> is ready.</p>` +
        `<table style="border-collapse:collapse;">${rows}</table>` +
        (c.invoiceUrl ? button(c.invoiceUrl, 'View your invoice') + `<p style="color:#555;font-size:13px;">Open the link to see every detail, print it, or save it as a PDF.</p>` : '') +
        (c.contact ? `<p style="color:#555;">Questions? ${esc(c.contact)}</p>` : ''), site);
      return { email: { subject: `Your invoice for order ${code}`, html }, whatsapp: null };
    }
    default: return null;
  }
}

// Documentation of every WhatsApp template body (for submitting to Meta). Generated from code so it cannot drift.
const WHATSAPP_TEMPLATE_TEXT = {
  kka_advance_instructions: 'Hi {{1}}, your order {{2}} is confirmed. {{3}} payment due: {{4}}. Pay to {{5}} (UPI ID: {{6}}) and use your order ID as the payment note. Then submit your UTR number and screenshot here: {{7}} We confirm your payment once we see it in our bank.',
  kka_balance_request: 'Hi {{1}}, your artwork for order {{2}} is ready. {{3}} payment due: {{4}}. Pay to {{5}} (UPI ID: {{6}}) and use your order ID as the payment note. Then submit your UTR number and screenshot here: {{7}} We confirm your payment once we see it in our bank.',
  kka_payment_received: 'Hi {{1}}, we received your payment details for order {{2}} ({{3}} payment). We will confirm once we see it in our bank. Track your order: {{4}} Thank you.',
  kka_payment_verified: 'Hi {{1}}, your payment for order {{2}} is confirmed: {{3}} payment of {{4}}. {{5}} Thank you for choosing Kishor Kanna Arts.',
  kka_payment_rejected: 'Hi {{1}}, we could not verify your payment for order {{2}} ({{3}} payment). Reason: {{4}}. Please submit your details again: {{5}} Thank you.',
  kka_production_started: 'Hi {{1}}, your advance is confirmed and we have started your artwork for order {{2}}. Track your order: {{3}} Thank you.',
  kka_final_payment: 'Hi {{1}}, we received your full payment for order {{2}}. Total paid: {{3}}. We will now pack and dispatch your artwork. Track your order: {{4}} Thank you.',
  kka_tracking: 'Hi {{1}}, your order {{2}} has been shipped via {{3}}. Tracking: {{4}} Thank you.',
  kka_delivered: 'Hi {{1}}, your order {{2}} has been delivered. We hope you love it!'
};

// Which customer messages are sent by default. Only messages that ask the customer to act, confirm money received, or carry
// shipping details, are on; the rest are off so customers are not flooded. Admin can change each one.
const DEFAULT_ON = { advance_instructions: true, payment_verified: true, balance_request: true, final_payment: true, payment_rejected: true, shipped: true };
const EVENT_NAMES = {
  advance_instructions: 'Order confirmed + advance payment instructions',
  payment_submitted: 'Payment details received (customer just submitted the UTR)',
  payment_verified: 'Payment received: advance confirmed (or partial payment)',
  payment_rejected: 'Payment rejected (customer must pay or resubmit)',
  production_started: 'Artwork production started',
  balance_request: 'Final balance payment request',
  final_payment: 'Final payment received',
  shipped: 'Order shipped with tracking',
  delivered: 'Order delivered'
};
function eventEnabled(cfg, event) {
  const set = cfg && cfg.notify_events;
  if (set && Object.prototype.hasOwnProperty.call(set, event)) return !!set[event];
  return !!DEFAULT_ON[event];
}

module.exports = { DEFAULT_ON, EVENT_NAMES, eventEnabled, EVENTS, PAY_EVENTS, buildMessage, inr, esc, wa, stageLabel, WHATSAPP_TEMPLATE_TEXT };
