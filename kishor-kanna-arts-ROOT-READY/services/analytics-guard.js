// Which pages must NEVER be sent to Google Analytics or the Meta Pixel.
//
// Both tools read the address of the page (and the address of the page the visitor came from) and send it to Google / Meta. Some of our
// addresses are private: a private link has a secret in it (/track/<order>/<key>, /quote/<key>, /pay/open/<key>, a password-reset link),
// a payment page has an order ID, an unsubscribe link has an e-mail address. The pages behind them hold photos, delivery details and
// payment details as well. So on those pages neither tool is loaded at all (views/partials/header.ejs), and the pages whose address
// itself is a secret also tell no other page where they came from (Referrer-Policy: no-referrer, set in server.js).
//
// What is still counted: visits to the ordinary pages, and the "order placed" / "price request sent" events. Those events carry only the
// kind and the value, never a name, phone number, e-mail, photo, order ID or payment reference (see views/order.ejs and views/custom-artwork.ejs).
'use strict';

// Pages whose whole section is private: no analytics there.
const NO_ANALYTICS = [
  '/track', '/track-order', '/invoice', '/quote', '/pay', '/gift-vouchers/pay', '/gift-vouchers/redeem', '/order/resume',
  '/account', '/unsubscribe', '/admin'
];
// Pages whose ADDRESS is a secret (or holds a customer's order): they also send no "came from" address anywhere.
const SECRET_ADDRESS = [
  '/track', '/track-order', '/invoice', '/quote', '/pay', '/gift-vouchers/pay', '/gift-vouchers/redeem', '/order/resume',
  '/account/reset-password', '/unsubscribe'
];
// A page address that carries one of these in its "?..." part is private, whatever the page is (a review link, a payment return, a code).
const PRIVATE_QUERY = [
  'review', 'token', 't', 'e', 'email', 'phone', 'order_code', 'code', 'otp', 'utr', 'order_id', 'payment_id',
  'razorpay_payment_id', 'razorpay_payment_link_id', 'razorpay_payment_link_reference_id', 'razorpay_order_id', 'razorpay_signature'
];

const clean = (path) => String(path || '').split('?')[0].split('#')[0].replace(/\/{2,}/g, '/').toLowerCase();
// "/track" matches /track and /track/anything, but not /tracking-tips
const under = (path, list) => list.some((p) => path === p || path.startsWith(p + '/'));
const privateQuery = (query) => !!query && typeof query === 'object' && Object.keys(query).some((k) => PRIVATE_QUERY.indexOf(String(k).toLowerCase()) !== -1);

function analyticsOff(path, query) {
  const p = clean(path);
  return under(p, NO_ANALYTICS) || privateQuery(query);
}

function secretAddress(path, query) {
  const p = clean(path);
  return under(p, SECRET_ADDRESS) || privateQuery(query);
}

module.exports = { NO_ANALYTICS, SECRET_ADDRESS, PRIVATE_QUERY, analyticsOff, secretAddress };
