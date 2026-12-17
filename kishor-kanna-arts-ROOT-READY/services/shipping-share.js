// "Send tracking details": a ready-written WhatsApp message for a customer whose parcel is on its way. It holds the courier, the tracking
// number, the courier's own tracking link (when one was entered) and the customer's private Track Order link.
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
// Only a normal web address is ever put in the message (never javascript: and the like).
// An address that is too long is left out whole: a half-cut link would be sent to the customer broken.
const webUrl = (v) => { const s = clean(v, 601); return s.length <= 600 && /^https?:\/\/\S+$/i.test(s) ? s : ''; };

const isShipped = (o) => !!o && (o.status === 'Shipped' || o.flow_status === 'Shipped')
  && o.status !== 'Delivered' && o.flow_status !== 'Delivered' && o.status !== 'Cancelled' && o.flow_status !== 'Order Cancelled';

function details(order) {
  return { courier: clean(order.courier_name, 60), number: clean(order.tracking_number, 80), link: webUrl(order.tracking_url) };
}

function messageText(order, trackUrl, siteName) {
  const first = clean(order.name, 200).split(' ')[0] || 'there';
  const d = details(order);
  const parts = ['Hi ' + first + ', your artwork for order ' + order.order_code + ' is on its way!'];
  if (d.courier) parts.push('Courier: ' + d.courier + '.');
  if (d.number) parts.push('Tracking number: ' + d.number + '.');
  if (d.link) parts.push('Track your parcel: ' + d.link);
  parts.push('You can also see your order here: ' + trackUrl + ' - ' + (clean(siteName, 80) || 'Kishor Kanna Arts'));
  return parts.join(' ');
}

// Returns { url, text } or null.
function share(order, trackUrl, siteName) {
  try {
    if (!isShipped(order) || !trackUrl) return null;
    const d = details(order);
    if (!d.number && !d.link) return null;
    const e164 = toE164(order.phone);
    if (!e164) return null;
    const text = messageText(order, trackUrl, siteName);
    return { url: 'https://wa.me/' + e164.replace(/\D/g, '') + '?text=' + encodeURIComponent(text), text };
  } catch (e) {
    return null;
  }
}

module.exports = { share, messageText, isShipped, details };
