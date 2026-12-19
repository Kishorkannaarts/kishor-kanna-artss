// Builds the customer messages for each workflow event: the email (subject + HTML) and the WhatsApp template
// parameters. Pure and dependency-free (unit-testable). WhatsApp business-initiated messages MUST use templates
// approved by Meta; template names and the order of their {{n}} placeholders are documented in WHATSAPP_TEMPLATES.md.

const couriers = require('./couriers');   // pure: the courier's own tracking page when the owner typed no link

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
// "Track on DTDC" for a courier we know, when no tracking link was typed; '' otherwise.
const courierButton = (c) => { const a = couriers.trackingLink(c.courier, c.trackingNumber); return a ? button(a.url, 'Track on ' + a.name) : ''; };
const button = (href, label) => `<p><a href="${esc(href)}" style="background:#b8860b;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;">${esc(label)}</a></p>`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "9 Dec 2026, 7:49 pm IST" for a stored time. '' when the time is not valid.
function istStamp(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t + 330 * 60000);
  const h = d.getUTCHours();
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'} IST`;
}

// The payment email for the advance (order confirmed) and for the remaining balance (artwork ready). One card: a green tick, the amount,
// a gold "Pay with UPI App" button (one tap opens Google Pay, PhonePe, Paytm or any UPI app on a phone, with the amount and order ID filled
// in), a QR code that already holds the amount and the order ID, the UPI ID for those who prefer to type it, and a black "I Have Paid" button.
// The button is a normal web address (c.appUrl, see services/qrlink.js openUrlFor) that opens the UPI app: Gmail and Outlook do not open a upi:// link
// written straight into an email, so this email never contains one. The UPI ID stays plain text so it can be selected and copied.
// Built from plain table markup with inline styles so it looks right in Gmail, Outlook and phone mail apps.
function paymentCard(c, adv) {
  const p = c.pay || {};
  const code = c.orderCode || '';
  const name = c.name || 'there';
  const original = !!c.original;
  const due = Math.round(c.amountMinor || 0), total = Math.round(c.totalMinor || 0), received = Math.round(c.receivedMinor || 0);
  const amount = inr(due);
  const until = original && c.holdUntil ? istStamp(c.holdUntil) : '';
  const stage = original ? 'Full payment' : (adv ? 'Advance payment' : 'Balance payment');
  const ref = `<b>#${esc(code)}</b>`;
  const art = original && c.artworkTitle ? `<b>${esc(c.artworkTitle)}</b>` : 'This original artwork';
  const lead = adv
    ? `<p style="margin:0 0 6px;">Your order ${ref} is confirmed.</p>` +
      (original ? `<p style="margin:0 0 6px;">${art} is now reserved for you${until ? ` until <b>${esc(until)}</b>` : ''}.</p>` : '')
    : `<p style="margin:0 0 6px;">Your artwork for order ${ref} is ready.</p>`;
  const ask = adv
    ? (original ? 'Please pay the full amount to make this original artwork yours.' : 'Please complete the advance payment to start production.')
    : 'Please pay the remaining balance to proceed with dispatch.';
  const amountLabel = adv ? (original ? 'Amount to pay' : 'Advance amount') : 'Remaining amount';
  let sub = '';
  if (adv && !original && total > due) sub = `Order total ${inr(total)}. The balance of ${inr(total - due)} is paid when your artwork is ready.`;
  else if (!adv && total > 0 && received > 0) sub = `Order total ${inr(total)}. Already paid ${inr(received)}.`;

  const cell = (inner, pad) => `<tr><td align="center" style="padding:${pad || '16px 22px 0'};">${inner}</td></tr>`;
  const head = (t) => `<div style="font-size:15px;font-weight:bold;color:#1d1a16;margin:0 0 8px;">${t}</div>`;
  // One tap on a phone opens the customer's UPI app. Shown only when the website could make the address (a UPI ID, an amount and the site's web address).
  const app = c.appUrl ? cell(
    `<a href="${esc(c.appUrl)}" style="display:block;background:#c99a3a;color:#1d1a16;text-decoration:none;font-weight:bold;font-size:17px;padding:15px 18px;border-radius:10px;">Pay with UPI App</a>` +
    `<div style="font-size:12px;color:#777777;margin-top:8px;">Opens Google Pay, PhonePe, Paytm or any UPI app on your phone, with the amount already filled in.</div>`, '18px 22px 0') : '';
  let qr = '';
  if (c.qrUrl) {
    const pic = `<img src="${esc(c.qrUrl)}" width="200" height="200" alt="UPI QR code to pay ${esc(amount)} for order ${esc(code)}" style="display:block;margin:0 auto;width:200px;height:200px;border:1px solid #e0d5bd;padding:8px;background:#ffffff;border-radius:10px;">`;
    qr = cell(head('Scan &amp; Pay') +
      // Tapping the picture does the same as the button (a phone cannot scan its own screen).
      (c.appUrl ? `<a href="${esc(c.appUrl)}" style="text-decoration:none;border:0;">${pic}</a>` : pic) +
      `<div style="font-size:13px;color:#555555;margin-top:8px;">The amount and your order ID are already filled in. Open any UPI app and scan.</div>`);
  } else if (p.qr_url) {
    qr = cell(head('Scan &amp; Pay') +
      `<img src="${esc(p.qr_url)}" width="220" alt="UPI QR code" style="display:block;margin:0 auto;width:220px;max-width:100%;height:auto;border:1px solid #e0d5bd;padding:8px;background:#ffffff;border-radius:10px;">` +
      `<div style="font-size:13px;color:#555555;margin-top:8px;"><b>This QR code does not include the amount.</b> After scanning, type exactly <b>${esc(amount)}</b> and write <b>${esc(code)}</b> in the payment note.</div>`);
  }
  const upiBox = cell(head(qr ? 'Or Pay using UPI ID' : 'Pay using UPI ID') +
    `<div style="background:#f7f3ea;border:1px dashed #cdbb94;border-radius:10px;padding:12px;font-size:17px;font-weight:bold;color:#1d1a16;word-break:break-all;">${esc(p.upi_id)}</div>` +
    `<div style="font-size:13px;color:#555555;margin-top:8px;">Pay to <b>${esc(p.payee_name)}</b>. Payment note: <b>${esc(code)}</b></div>`, '18px 22px 0');
  const after = adv ? (original ? 'After payment verification, we will pack and dispatch your original artwork.' : 'After payment verification, we will start working on your artwork.')
    : 'After payment verification, we will pack and dispatch your artwork.';
  const contact = [p.contact_phone, p.contact_email].filter(Boolean).join(' · ');

  return `<div style="background:#f4efe6;padding:20px 10px;font-family:Arial,Helvetica,sans-serif;">` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:#f4efe6;">${esc(ask)} ${esc(amount)}</div>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e8dcc6;border-radius:14px;color:#222222;line-height:1.5;">` +
    cell(`<div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#b8860b;font-weight:bold;">${esc(c.siteName || 'Kishor Kanna Arts')}</div>`, '24px 22px 0') +
    cell(`<div style="width:58px;height:58px;line-height:58px;border-radius:29px;background:#2f9e5c;color:#ffffff;font-size:32px;font-weight:bold;text-align:center;margin:0 auto;">&#10003;</div>` +
      `<h1 style="margin:14px 0 8px;font-size:26px;line-height:1.2;color:#1d1a16;">${adv ? 'Order Confirmed!' : 'Artwork Ready!'}</h1>` +
      `<p style="margin:0 0 6px;">Hi ${esc(name)},</p>${lead}<p style="margin:0;"><b>${esc(ask)}</b></p>`, '10px 22px 0') +
    cell(`<div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#7a6a4a;">${amountLabel}</div>` +
      `<div style="font-size:34px;font-weight:bold;color:#1d1a16;line-height:1.2;">${esc(amount)}</div>` +
      `<div style="font-size:13px;color:#555555;margin-top:2px;">${esc(stage)}${sub ? '. ' + esc(sub) : ''}</div>` +
      (original ? `<div style="font-size:13px;color:#8a5a00;margin-top:6px;">${until ? `Please pay before ${esc(until)}, otherwise the reservation ends and the artwork goes back on sale.` : 'If the payment does not arrive in time, the reservation ends and the artwork goes back on sale.'}</div>` : ''), '16px 22px 0') +
    app + qr + upiBox +
    cell(`<a href="${esc(c.payUrl)}" style="display:block;background:#111111;color:#ffffff;text-decoration:none;font-weight:bold;font-size:16px;padding:14px 18px;border-radius:10px;">I Have Paid (Submit UTR)</a>` +
      `<div style="font-size:12px;color:#777777;margin-top:8px;">After paying, enter your UTR / reference number and upload a screenshot of the payment.</div>`, '22px 22px 0') +
    cell(`<div style="background:#f5ecd9;border-radius:10px;padding:12px 14px;font-size:14px;color:#5b4a2a;">${esc(after)}</div>`, '18px 22px 0') +
    cell((p.instructions ? `<div style="font-size:12px;color:#777777;white-space:pre-line;margin-bottom:6px;">${esc(p.instructions)}</div>` : '') +
      (contact ? `<div style="font-size:12px;color:#777777;margin-bottom:6px;">Need help? ${esc(contact)}</div>` : '') +
      `<div style="font-size:12px;color:#777777;">We confirm your payment only after we see it in our bank.</div>`, '18px 22px 24px') +
    `</table></div>`;
}

// ctx: { orderCode, name, siteName, payUrl, trackUrl, stage, amountMinor, totalMinor, receivedMinor, pay:{upi_id,payee_name,qr_url,instructions,contact_phone,contact_email},
//        qrUrl (the QR picture with the amount filled in), appUrl (the "Pay with UPI App" page for this payment), original, holdUntil, artworkTitle (ready-made originals),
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
      const subjectStage = c.original ? 'Payment' : (adv ? 'Advance payment' : 'Balance payment');
      return {
        email: { subject: `${subjectStage} for order ${code}: ${inr(c.amountMinor)}`, html: paymentCard(c, adv) },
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
          hello + `<p>Your order <b>${esc(code)}</b> has been shipped.</p><table style="border-collapse:collapse;">${row('Courier', c.courier || '-')}${row('Tracking number', c.trackingNumber || '-')}${c.expectedArrival ? row('Expected arrival', 'About ' + c.expectedArrival) : ''}</table>` +
          (c.trackingUrl ? button(c.trackingUrl, 'Track the parcel') : courierButton(c)) + button(c.trackUrl, 'Order status'), site) },
        whatsapp: { template: 'kka_tracking', params: [wa(name), wa(code), wa(c.courier, 'Courier'), wa(c.trackingNumber || c.trackingUrl)] }
      };
    case 'delivered':
      return {
        email: { subject: `Your order ${code} has been delivered`, html: layout('Delivered',
          hello + `<p>Your order <b>${esc(code)}</b> has been delivered. We hope you love it!</p>`, site) },
        whatsapp: { template: 'kka_delivered', params: [wa(name), wa(code)] }
      };
    // Sent when a reserved original's payment time ran out and the order was cancelled (services/reservations.js). Email only.
    // Like the invoice it is NOT in EVENTS: it is a notice about money-free housekeeping, never an optional marketing message.
    case 'reservation_expired': {
      const art = c.artworkTitle ? `"${c.artworkTitle}"` : 'the original artwork';
      const html = layout('Your reservation has ended', hello +
        `<p>We did not receive the payment for order <b>${esc(code)}</b> in time, so we have cancelled it and put ${esc(art)} back on sale. <b>Nothing was charged to you.</b></p>` +
        `<p>If you still love it, you are welcome to order it again while it is available.</p>` +
        (c.artworkUrl ? button(c.artworkUrl, 'See the artwork') : '') +
        (c.contact ? `<p style="color:#555;">Questions? ${esc(c.contact)}</p>` : ''), site);
      return { email: { subject: `Your reservation for order ${code} has ended`, html }, whatsapp: null };
    }
    // Automatic reminders (services/reminders.js). Email only, because a WhatsApp reminder would need its own template approved by Meta.
    // Like the invoice, they are NOT in EVENTS: they have their own two switches in Admin > Settings (Automatic reminders).
    // payment_reminder: the payment the customer was already asked for (advance or balance) has not arrived after a day. Sent once.
    case 'payment_reminder': {
      const adv = c.stage !== 'balance';
      const p = c.pay || {};
      const what = adv ? 'advance payment' : 'remaining balance';
      const then = adv ? 'We start your artwork only after the advance is verified.' : 'We pack and dispatch your artwork only after the balance is verified.';
      const contact = [p.contact_phone, p.contact_email].filter(Boolean).join(' · ');
      const html = layout('A friendly payment reminder', hello +
        `<p>Your ${what} of <b>${esc(inr(c.amountMinor))}</b> for order <b>${esc(code)}</b> has not reached us yet.</p>` +
        `<p>${esc(then)}</p>` +
        (c.appUrl ? button(c.appUrl, 'Pay with UPI App') : '') + (c.payUrl ? button(c.payUrl, 'Open my payment page') : '') +
        (p.upi_id ? `<p style="color:#555;font-size:13px;">UPI ID: <b>${esc(p.upi_id)}</b>${p.payee_name ? ' (' + esc(p.payee_name) + ')' : ''}. Payment note: <b>${esc(code)}</b></p>` : '') +
        `<p style="color:#555;font-size:13px;">Already paid? Please enter your UTR / reference number and a screenshot on the payment page so we can confirm it.${contact ? ' Questions? ' + esc(contact) : ''}</p>`, site);
      return { email: { subject: `Reminder: ${adv ? 'advance payment' : 'balance payment'} for order ${code}`, html }, whatsapp: null };
    }
    // quote_reminder: ONE friendly nudge when a customer has not answered their quote after 2 days. Email only, not in EVENTS (its own switch is in
    // Settings > Automatic reminders). It carries the same private link as the first quote email, the price, what is included and the last day.
    case 'quote_reminder': {
      const html = layout('Your quote is waiting for you', hello +
        `<p>You asked us for a price for order <b>${esc(code)}</b>, and your quote is ready.</p>` +
        `<table style="border-collapse:collapse;">${row('Price', inr(c.amountMinor))}${c.expiresText ? row('Valid until', c.expiresText) : ''}</table>` +
        (c.scope ? `<p style="color:#555;font-size:14px;"><b>Included:</b> ${esc(c.scope)}</p>` : '') +
        (c.quoteUrl ? button(c.quoteUrl, 'Review my quote') : '') +
        `<p style="color:#555;font-size:13px;">You can accept it, or tell us you would like something different, on the same page. If you already answered, please ignore this email.</p>`, site);
      return { email: { subject: `Your quote for order ${code} is waiting`, html }, whatsapp: null };
    }
    // review_invite: one request for a review, a week after delivery. The words are the owner's own "review request" email template
    // (Admin > Email Templates), already filled in by the reminder job (c.subject, c.bodyHtml), plus a button to the review form.
    case 'review_invite': {
      const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#222;line-height:1.5;">${c.bodyHtml || ''}` +
        (c.reviewUrl ? button(c.reviewUrl, 'Leave a review') : '') + `</div>`;
      return { email: { subject: c.subject || 'How did we do?', html }, whatsapp: null };
    }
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
        (c.invoiceUrl ? button(c.invoiceUrl, 'View your invoice') + `<p style="color:#555;font-size:13px;">Tap the button to see every detail, print it, or save it as a PDF.</p>` : '') +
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

module.exports = { DEFAULT_ON, EVENT_NAMES, eventEnabled, EVENTS, PAY_EVENTS, buildMessage, inr, esc, wa, stageLabel, istStamp, WHATSAPP_TEMPLATE_TEXT };
