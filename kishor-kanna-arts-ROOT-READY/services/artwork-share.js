// "Send on WhatsApp": a ready-written WhatsApp message that tells the customer their artwork is ready and how to see it: open the
// website, tap Track Order, and enter the Order ID with their phone number. It carries NO web address on purpose: a long link in a
// message from a business looks like a scam to many people, and the Track Order page needs nothing more than the Order ID and the phone
// number the customer already has.
//
// Why it exists: the automatic WhatsApp message for "artwork ready" needs the WhatsApp Business API and a Meta-approved template, and many
// customers have no email at all. This is the same idea as the invoice page's WhatsApp button (services/invoice.js whatsappLink): a chat
// link the artist opens from their own WhatsApp and presses Send, so nothing needs approving and nothing is sent by the website.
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

function messageText(order, siteName) {
  const first = String(order.name || '').trim().split(/\s+/)[0] || 'there';
  const shop = String(siteName || '').trim() || 'Kishor Kanna Arts';
  return 'Hi ' + first + ', your artwork for order ' + order.order_code + ' is ready! To see it and approve it (or ask for a small change), open the ' +
    shop + ' website, tap Track Order, and enter that Order ID with your phone number. - ' + shop;
}

// { url, text } for the button and the preview, or null when there is nothing true to send (so the button is simply not shown).
function share(order, siteName) {
  if (!waitingForApproval(order)) return null;
  const e164 = toE164(order.phone);
  if (!e164) return null;
  const text = messageText(order, siteName);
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
