// "Send tracking details": a ready-written WhatsApp message for a customer whose parcel is on its way. It holds the courier and the tracking
// number, and tells the customer how to follow the parcel: open the website, tap Track Order, and enter the Order ID with their phone number
// (that page shows the courier's tracking button). It carries NO web address on purpose: a long link in a message from a business looks like a
// scam to many people.
//
// Why it exists: when the artist saves tracking details, the shipped email goes only to customers who gave an email, and the automatic
// WhatsApp message needs the WhatsApp Business API and a Meta-approved template. This is the always-available way, like the invoice,
// "artwork ready" and "payment reminder" buttons: a chat link the artist opens from their own WhatsApp and presses Send. The website
// sends nothing.
//
// Offered only while it is TRUE: the order is shipped (not yet delivered, not cancelled), there is a tracking number or a tracking link
// to share, and the customer has a phone number. Pure: no database, no network.
'use strict';

const { toE164 } = require('../whatsapp');

const clean = (v, max) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
// A tracking link counts only when it is a normal web address (never javascript: and the like). It is not written in the message: the
// Track Order page shows it as a button. An address that is too long does not count: the page could not show it properly.
const webUrl = (v) => { const s = clean(v, 601); return s.length <= 600 && /^https?:\/\/\S+$/i.test(s) ? s : ''; };

const isShipped = (o) => !!o && (o.status === 'Shipped' || o.flow_status === 'Shipped')
  && o.status !== 'Delivered' && o.flow_status !== 'Delivered' && o.status !== 'Cancelled' && o.flow_status !== 'Order Cancelled';

function details(order) {
  return { courier: clean(order.courier_name, 60), number: clean(order.tracking_number, 80), link: webUrl(order.tracking_url) };
}

// expected: the arrival date range from services/arrival.js (for example "23\u201327 Dec"), or nothing. It is written only when it is given.
function messageText(order, siteName, expected) {
  const first = clean(order.name, 200).split(' ')[0] || 'there';
  const shop = clean(siteName, 80) || 'Kishor Kanna Arts';
  const d = details(order);
  const parts = ['Hi ' + first + ', your artwork for order ' + order.order_code + ' is on its way!'];
  if (d.courier) parts.push('Courier: ' + d.courier + '.');
  if (d.number) parts.push('Tracking number: ' + d.number + '.');
  const arrives = clean(expected, 40);
  if (arrives) parts.push('Expected to arrive about ' + arrives + '.');
  parts.push('To follow your parcel, open the ' + shop + ' website, tap Track Order, and enter that Order ID with your phone number. - ' + shop);
  return parts.join(' ');
}

// Returns { url, text } or null.
function share(order, siteName, expected) {
  try {
    if (!isShipped(order)) return null;
    const d = details(order);
    if (!d.number && !d.link) return null;
    const e164 = toE164(order.phone);
    if (!e164) return null;
    const text = messageText(order, siteName, expected);
    return { url: 'https://wa.me/' + e164.replace(/\D/g, '') + '?text=' + encodeURIComponent(text), text };
  } catch (e) {
    return null;
  }
}

module.exports = { share, messageText, isShipped, details };
