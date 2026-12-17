// "Send on WhatsApp": a ready-written WhatsApp message that tells the customer their artwork is ready, with their private
// Track Order link (services/track-link.js), so one tap opens the photo and the Confirm button.
//
// Why it exists: the automatic WhatsApp message for "artwork ready" carries no link (WhatsApp only allows wording that Meta
// has approved first, and that wording has no place for a link), and many customers have no email at all. This is the same
// idea as the invoice page's WhatsApp button (services/invoice.js whatsappLink): a chat link the artist opens from their own
// WhatsApp and presses Send, so nothing needs approving and nothing is sent by the website.
//
// The message is only offered while it is TRUE: a finished photo has been sent, the customer has not approved it, has not asked
// for a change that is still waiting for a new photo, and the order is not cancelled.
'use strict';

const { toE164 } = require('../whatsapp');

function waitingForApproval(order) {
  if (!order || !order.final_artwork_image) return false;
  if (order.customer_confirmed) return false;
  if (order.revision_pending) return false; // they asked for a change: the artist has to send the new photo first
  if (order.status === 'Cancelled' || order.flow_status === 'Order Cancelled') return false;
  return true;
}

function messageText(order, url, siteName) {
  const first = String(order.name || '').trim().split(/\s+/)[0] || 'there';
  return 'Hi ' + first + ', your artwork for order ' + order.order_code + ' is ready! Please have a look and approve it (or ask for a small change) here: ' +
    url + ' - ' + (siteName || 'Kishor Kanna Arts');
}

// { url, text } for the button and the preview, or null when there is nothing true to send (so the button is simply not shown).
function share(order, trackUrl, siteName) {
  if (!waitingForApproval(order) || !trackUrl) return null;
  const e164 = toE164(order.phone);
  if (!e164) return null;
  const text = messageText(order, trackUrl, siteName);
  return { url: 'https://wa.me/' + e164.replace(/\D/g, '') + '?text=' + encodeURIComponent(text), text };
}

module.exports = { waitingForApproval, messageText, share };
