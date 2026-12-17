// "Ask for a review on WhatsApp": a ready-written thank-you message for a customer whose order was delivered. It tells them how to reach the
// website's "Leave a review" button: open the website, tap Track Order, enter the Order ID with their phone number, tap Leave a review
// (services/journey.js puts that button on the delivered step). It carries NO web address on purpose: a long link in a message from a
// business looks like a scam to many people.
//
// Why it exists: the review request email (automatic after delivery, or the "Ask for a Review" button) reaches only customers who gave an
// email, and the automatic WhatsApp message needs the WhatsApp Business API and a Meta-approved template. This is the always-available
// way, like the invoice, "artwork ready", "payment reminder" and "tracking details" buttons: a chat link the artist opens from their own
// WhatsApp and presses Send. The website sends nothing.
//
// Offered only while it is TRUE: the order is delivered (not cancelled) and the customer has a phone number.
// Pure: no database, no network.
'use strict';

const { toE164 } = require('../whatsapp');

const clean = (v, max) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

const isDelivered = (o) => !!o && (o.status === 'Delivered' || o.flow_status === 'Delivered')
  && o.status !== 'Cancelled' && o.flow_status !== 'Order Cancelled';

function messageText(order, siteName) {
  const first = clean(order.name, 200).split(' ')[0] || 'there';
  const shop = clean(siteName, 80) || 'Kishor Kanna Arts';
  return 'Hi ' + first + ', thank you for choosing ' + shop + '! We hope you love your artwork (order ' + order.order_code + '). ' +
    'If you have a minute, we would be so happy to read your review: open the ' + shop + ' website, tap Track Order, enter that Order ID with your phone number, and tap Leave a review. - ' + shop;
}

// Returns { url, text } or null.
function share(order, siteName) {
  try {
    if (!isDelivered(order)) return null;
    const e164 = toE164(order.phone);
    if (!e164) return null;
    const text = messageText(order, siteName);
    return { url: 'https://wa.me/' + e164.replace(/\D/g, '') + '?text=' + encodeURIComponent(text), text };
  } catch (e) {
    return null;
  }
}

module.exports = { share, messageText, isDelivered };
