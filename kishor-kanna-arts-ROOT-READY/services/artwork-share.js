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
const dashboard = require('./dashboard');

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

// How long the customer has had the photo, in India's days, for the Orders list: 'sent today', '1 day', '4 days'.
// '' when we are not waiting for them (or the day the photo was sent was never saved), so nothing wrong is ever shown.
function waitingWords(order, now) {
  if (!waitingForApproval(order) || !order.artwork_sent_at) return '';
  const sent = dashboard.istDay(order.artwork_sent_at);
  if (!sent) return '';
  const days = Math.max(0, dashboard.daysBetween(sent, dashboard.istDay(now || new Date())));
  return days === 0 ? 'sent today' : days === 1 ? '1 day' : days + ' days';
}

module.exports = { waitingForApproval, messageText, share, waitingWords };
