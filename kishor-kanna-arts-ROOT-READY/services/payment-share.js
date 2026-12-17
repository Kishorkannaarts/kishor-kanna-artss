// "Send payment reminder": a ready-written WhatsApp message for a customer who has been asked to pay (the advance, or the balance)
// and has not. It holds the amount and the same "Pay with UPI App" link the payment emails carry, which opens the customer's UPI app
// with the amount and the order ID already filled in, and has an "I Have Paid" button for the UTR number.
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
const qrlink = require('./qrlink');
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

function messageText(order, amountMinor, stage, appUrl, siteName, kind) {
  const first = String(order.name || '').trim().split(/\s+/)[0] || 'there';
  const original = originals.isOriginalOrder(order);
  const what = original ? 'payment' : (stage === 'balance' ? 'remaining balance' : 'advance payment');
  const amount = what + ' of ' + inr(amountMinor) + ' for order ' + order.order_code;
  const how = ' You can pay with any UPI app here: ' + appUrl + ' (after paying, tap "I Have Paid" on that page and send us your UTR number) - ' + (siteName || 'Kishor Kanna Arts');
  if (kind !== 'details') return 'Hi ' + first + ', a friendly reminder: your ' + amount + ' has not reached us yet.' + how;
  const why = original || stage === 'balance' ? ' is now due.' : ' is due so we can start your artwork.';
  return 'Hi ' + first + ', ' + (stage === 'balance' ? 'your ' : 'thank you for your order! Your ') + amount + why + how;
}

// opts: { baseUrl (the website's address, required: a WhatsApp link needs a full web address), siteName, info (the shop's UPI details, to
// save a lookup when many orders are shown; leave out to look them up), nowMs (for tests) }.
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
    if (!info || !info.upi_id) return null;
    const due = await orderflow.dueFor(order, stage);
    if (!(due > 0)) return null;
    const uri = upi.buildUpiUri({ upiId: info.upi_id, payeeName: info.payee_name, amountMinor: due, orderCode: order.order_code });
    const appUrl = qrlink.openUrlFor(uri, o.baseUrl);
    if (!appUrl) return null;
    const kind = kindOf(order, o.nowMs != null ? o.nowMs : Date.now());
    const text = messageText(order, due, stage, appUrl, o.siteName, kind);
    return { url: 'https://wa.me/' + e164.replace(/\D/g, '') + '?text=' + encodeURIComponent(text), text, amountMinor: due, stage, kind };
  } catch (e) {
    return null;
  }
}

module.exports = { share, messageText, kindOf, PENDING };
