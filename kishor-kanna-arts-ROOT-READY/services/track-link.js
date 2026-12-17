// The private "Track my order" link a customer opens from an email or WhatsApp message: /track/<order code>/<signature>.
//
// Why it exists: the normal Track Order page asks for the Order ID AND the phone number. A customer who taps a link in
// our email already proved who they are by having that email, so the link opens their order straight away.
//
// How it stays safe:
//   - The signature is made with the website's secret (like the invoice link), so it cannot be guessed or worked out
//     from an order ID, and nothing about it is stored in the database.
//   - It is made differently from the invoice link on purpose: a customer who forwards an invoice (to an accountant, say)
//     does not hand over their Track Order page, and the other way round.
//   - Opening the link only LOOKS at the order. Approving the artwork or asking for a change still needs the emailed
//     6-digit code, exactly as before, so a forwarded link cannot approve anything.
//   - A wrong, damaged or old link is never an error page: the customer gets the normal Track Order form instead.
// SESSION_SECRET is required in production (server.js refuses to start without it), so links keep working after a restart.
'use strict';

const crypto = require('crypto');

const secret = () => String(process.env.SESSION_SECRET || 'dev-only-track-secret');

function tokenFor(order) {
  if (!order || !order.id || !order.order_code) return '';
  return crypto.createHmac('sha256', secret()).update('track-link:v1:' + String(order.id) + ':' + String(order.order_code)).digest('hex').slice(0, 32);
}

function isValidToken(order, given) {
  if (typeof given !== 'string') return false;
  const want = Buffer.from(tokenFor(order));
  const got = Buffer.from(given);
  return want.length > 0 && want.length === got.length && crypto.timingSafeEqual(want, got);
}

const publicPath = (order) => {
  const t = tokenFor(order);
  return t ? '/track/' + encodeURIComponent(order.order_code) + '/' + t : '';
};

// The address to put in a message. When a private link cannot be made (the order has no id yet), it is the old link that
// only fills in the Order ID, so a message never goes out with a broken link.
function urlFor(order, siteUrl) {
  const base = String(siteUrl || '').replace(/\/+$/, '');
  const path = publicPath(order);
  if (path) return base + path;
  const code = order && order.order_code ? '?order_code=' + encodeURIComponent(order.order_code) : '';
  return base + '/track-order' + code;
}

module.exports = { tokenFor, isValidToken, publicPath, urlFor };
