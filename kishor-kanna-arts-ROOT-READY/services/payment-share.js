// "Send payment details" / "Send payment reminder": a ready-written WhatsApp message for a customer who has been asked to pay (the advance, or the
// balance) and has not. It holds everything the customer needs to pay from their own UPI app, written out as plain words and NO web address:
// the amount, the shop's UPI ID, the name to pay, the Order ID to write in the payment note, and a request to reply with the UTR number.
//
// Why no link: some customers feel a link in a message may be a scam, so nothing in this message asks them to open a page. They pay in their own
// UPI app, reply with the UTR (the reference number that app shows), and the artist types it into the order (Admin -> Orders -> "Manage payment"
// -> "Save UTR", routes/admin/payflow.js), which sends it to the usual bank check. The payment page and the "Pay with UPI App" button in the emails are
// still there for customers who prefer them.
//
// Why it exists: the automatic reminder (services/reminders.js) is an email, sent once, after a day, and only to customers who gave an
// email. This is for the rest, and for the moment the artist chooses. Like the invoice and "artwork ready" buttons it is a chat link the
// artist opens from their own WhatsApp and presses Send, so nothing needs approving by Meta and the website sends nothing.
//
// It is offered only while it is TRUE, using the same rules as the customer's payment page: the order is waiting for the advance or the
// balance (not for the artist's bank check, not rejected, not cancelled), something is really due, UPI is set up, the customer has a phone
// number, and a ready-made original is still available for them. It never throws: if anything cannot be worked out, there is no button.
'use strict';

const { toE164 } = require('../whatsapp');
const upi = require('./upi');
const paymentConfig = require('./paymentconfig');
const orderflow = require('./orderflow');
const originals = require('./originals');
const { inr } = require('./messages');
const reminders = require('./reminders');

const PENDING = { 'Advance Payment Pending': 'advance', 'Balance Payment Pending': 'balance' };

// 'details' for a customer who was asked to pay less than a day ago (the same day the automatic email reminder waits, see services/reminders.js),
// 'reminder' after that. When nobody can tell when they were asked (an older order), it is a reminder.
function kindOf(order, nowMs) {
  const at = reminders.enteredAt(order, order.flow_status);
  return Number.isFinite(at) && at <= nowMs && nowMs - at < reminders.PAYMENT_AFTER_MS ? 'details' : 'reminder';
}

// info: { upi_id, payee_name } (the shop's UPI details). The lines are short on purpose so the UPI ID and the Order ID are easy to find.
function messageText(order, amountMinor, stage, info, siteName, kind) {
  const first = String(order.name || '').trim().split(/\s+/)[0] || 'there';
  const original = originals.isOriginalOrder(order);
  const what = original ? 'payment' : (stage === 'balance' ? 'remaining balance' : 'advance payment');
  const amount = what + ' of ' + inr(amountMinor) + ' for order ' + order.order_code;
  const intro = kind !== 'details'
    ? 'Hi ' + first + ', a friendly reminder: your ' + amount + ' has not reached us yet.'
    : 'Hi ' + first + ', ' + (stage === 'balance' ? 'your ' : 'thank you for your order! Your ') + amount + (original || stage === 'balance' ? ' is now due.' : ' is due so we can start your artwork.');
  const pay = ['To pay, open any UPI app (GPay, PhonePe, Paytm or any other) and send ' + inr(amountMinor) + ' to:',
    'UPI ID: ' + info.upi_id];
  if (info.payee_name) pay.push('Pay to: ' + info.payee_name);
  pay.push('Payment note: ' + order.order_code);
  return [intro, pay.join('\n'), 'After paying, please reply here with the UTR (reference) number shown in your UPI app.', '- ' + (siteName || 'Kishor Kanna Arts')].join('\n\n');
}

// opts: { siteName, info (the shop's UPI details, to save a lookup when many orders are shown; leave out to look them up), nowMs (for tests) }.
// Returns { url, text, amountMinor, stage, kind: 'details' | 'reminder' } or null.
async function share(order, opts) {
  try {
    const o = opts || {};
    const stage = order && PENDING[order.flow_status];
    if (!stage) return null;
    const e164 = toE164(order.phone);
    if (!e164) return null;
    if (originals.isOriginalOrder(order)) {
      if (order.original_conflict) return null;
      const a = await originals.availability(order);
      if (!a || !a.ok) return null;
    }
    const info = o.info !== undefined ? o.info : upi.publicPaymentInfo(await paymentConfig.getConfig());
    if (!info || !upi.isValidUpiId(info.upi_id)) return null;
    const due = await orderflow.dueFor(order, stage);
    if (!(due > 0)) return null;
    const kind = kindOf(order, o.nowMs != null ? o.nowMs : Date.now());
    const text = messageText(order, due, stage, info, o.siteName, kind);
    return { url: 'https://wa.me/' + e164.replace(/\D/g, '') + '?text=' + encodeURIComponent(text), text, amountMinor: due, stage, kind };
  } catch (e) {
    return null;
  }
}

module.exports = { share, messageText, kindOf, PENDING };
