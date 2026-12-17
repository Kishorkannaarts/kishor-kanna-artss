// "Ask for a review on WhatsApp": a ready-written thank-you message for a customer whose order was delivered, with the link to the
// website's "Leave a review" form.
//
// Why it exists: the review request email (automatic after delivery, or the "Ask for a Review" button) reaches only customers who gave an
// email, and the automatic WhatsApp message needs the WhatsApp Business API and a Meta-approved template. This is the always-available
// way, like the invoice, "artwork ready", "payment reminder" and "tracking details" buttons: a chat link the artist opens from their own
// WhatsApp and presses Send. The website sends nothing.
//
// Offered only while it is TRUE: the order is delivered (not cancelled), the customer has a phone number, and there is a review link.
// Pure: no database, no network.
'use strict';

const { toE164 } = require('../whatsapp');

const clean = (v, max) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

const isDelivered = (o) => !!o && (o.status === 'Delivered' || o.flow_status === 'Delivered')
  && o.status !== 'Cancelled' && o.flow_status !== 'Order Cancelled';

function messageText(order, reviewUrl, siteName) {
  const first = clean(order.name, 200).split(' ')[0] || 'there';
  const shop = clean(siteName, 80) || 'Kishor Kanna Arts';
  return 'Hi ' + first + ', thank you for choosing ' + shop + '! We hope you love your artwork (order ' + order.order_code + '). ' +
    'If you have a minute, we would be so happy to read your review here: ' + reviewUrl + ' - ' + shop;
}

// Returns { url, text } or null.
function share(order, reviewUrl, siteName) {
  try {
    if (!isDelivered(order)) return null;
    // A link that is too long is refused whole: a half-cut link would be sent to the customer broken.
    const link = clean(reviewUrl, 601);
    if (link.length > 600 || !/^https?:\/\/\S+$/i.test(link)) return null;
    const e164 = toE164(order.phone);
    if (!e164) return null;
    const text = messageText(order, link, siteName);
    return { url: 'https://wa.me/' + e164.replace(/\D/g, '') + '?text=' + encodeURIComponent(text), text };
  } catch (e) {
    return null;
  }
}

module.exports = { share, messageText, isDelivered };
