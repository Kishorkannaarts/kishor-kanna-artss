// A customer fixing the delivery address or phone number of their own order, until it ships.
//
// Pure (no database, no network). The Track Order page and POST /track-order/address (routes/orders.js) use it to decide
//   * whether the customer may still change the details   -> availability(order)
//   * what the page should show                           -> forPage(order, { verified })
//   * whether what they typed is usable                   -> clean(body, order)
//
// The rules that keep a stranger from sending someone's parcel somewhere else:
//   * only an order with an e-mail address on file can be changed this way, and only after the 6-digit code that was e-mailed to that
//     address (the same code the "Confirm artwork" and "Request a change" buttons need); an order without an e-mail goes through WhatsApp
//   * only before the parcel is sent (and never on a cancelled order), at most 3 times
//   * the country is never changed here: it decides the price and the delivery time, so that goes through the shop
// The customer is told by e-mail every time (so a change they did not make is noticed) and so is the shop.
'use strict';

const MAX_CHANGES = 3;
const FIELDS = ['address_line', 'city', 'state', 'pincode', 'phone'];
const SENT_STATUS = ['Shipped', 'Delivered'];
const SENT_FLOW = ['Shipped', 'Delivered'];
const CANCELLED_STATUS = ['Cancelled'];
const CANCELLED_FLOW = ['Order Cancelled', 'Refund Initiated', 'Refund Completed'];
// Once an order is in any of these the details are locked. The route repeats the same test inside its database update, so an order that
// is sent a moment after the page was opened cannot be changed either.
const CLOSED_STATUS = SENT_STATUS.concat(CANCELLED_STATUS);
const CLOSED_FLOW = SENT_FLOW.concat(CANCELLED_FLOW);
const LIMITS = { address_line: 200, city: 80, state: 80, pincode: 12 };

const MESSAGES = {
  shipped: 'Your parcel has already been sent, so the address cannot be changed here. If something is wrong, please message us on WhatsApp.',
  cancelled: 'This order was cancelled, so its details cannot be changed.',
  'no-email': 'To change the address or phone number of this order, please message us on WhatsApp.',
  limit: 'You have already changed these details ' + MAX_CHANGES + ' times. Please message us on WhatsApp for any further change.',
  verify: 'Please check the code we e-mailed you first.'
};

// One line of text from a form: letters, digits and the usual marks only. Anything that could be read as a web page tag or a hidden
// control character is dropped, spaces are tidied, and a value that is not text at all becomes ''.
function text(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}

// The same cleaning as the order form (services/helpers.js cleanPhone): digits, with a leading + kept.
function cleanPhone(raw) {
  const t = String(raw === null || raw === undefined ? '' : raw).trim();
  const digits = t.replace(/\D/g, '');
  return (t.startsWith('+') ? '+' : '') + digits;
}

const isIndia = (order) => { const c = text(order && order.country).toLowerCase(); return !c || c === 'india'; };
const changesOf = (order) => (Array.isArray(order && order.address_changes) ? order.address_changes : []);

// { ok: true, left } while the customer may still change the details, else { ok: false, reason } (a key of MESSAGES).
function availability(order) {
  if (!order || typeof order !== 'object') return { ok: false, reason: 'cancelled' };
  const status = String(order.status || ''), flow = String(order.flow_status || '');
  if (CANCELLED_STATUS.includes(status) || CANCELLED_FLOW.includes(flow)) return { ok: false, reason: 'cancelled' };
  if (SENT_STATUS.includes(status) || SENT_FLOW.includes(flow) || order.dispatched_at || order.delivered_at || order.tracking_number || order.tracking_url) return { ok: false, reason: 'shipped' };
  if (!text(order.email)) return { ok: false, reason: 'no-email' };
  const left = MAX_CHANGES - changesOf(order).length;
  if (left <= 0) return { ok: false, reason: 'limit' };
  return { ok: true, left };
}

// What the Track Order page shows for this order. state: 'form' (verified, can type), 'verify' (needs the e-mailed code first),
// 'note' (a short sentence, nothing to type) or 'none' (show nothing: delivered, cancelled).
function forPage(order, opts) {
  const a = availability(order);
  if (!a.ok) {
    if (a.reason === 'cancelled') return { state: 'none' };
    // Already delivered: nothing to say. Sent but not yet delivered: say why the details cannot be changed any more.
    if (a.reason === 'shipped' && (order.status === 'Delivered' || order.flow_status === 'Delivered' || order.delivered_at)) return { state: 'none' };
    return { state: 'note', message: MESSAGES[a.reason] };
  }
  const verified = !!(opts && opts.verified);
  if (!verified) return { state: 'verify', left: a.left };
  return {
    state: 'form', left: a.left, india: isIndia(order), country: text(order.country) || 'India',
    values: { address_line: text(order.address_line), city: text(order.city), state: text(order.state), pincode: text(order.pincode), phone: cleanPhone(order.phone) }
  };
}

const ASK = {
  address_line: 'Please type the full address: house or flat number, street and area.',
  city: 'Please type the city.',
  state: 'Please type the state.',
  phone: 'Please type a valid phone number (7 to 15 digits, with the country code if it is outside India).'
};

// What the customer typed -> { ok: true, values, changed: [field, ...] } or { ok: false, error }.
// Nothing is saved from here; the route decides. Every field is checked, in the order they appear on the page.
function clean(body, order) {
  const b = body && typeof body === 'object' ? body : {};
  const india = isIndia(order);
  const values = {
    address_line: text(b.address_line), city: text(b.city), state: text(b.state), pincode: text(b.pincode).toUpperCase(), phone: cleanPhone(typeof b.new_phone === 'string' ? b.new_phone : '')
  };
  if (values.address_line.length < 4) return { ok: false, error: ASK.address_line };
  if (values.address_line.length > LIMITS.address_line) return { ok: false, error: 'The address is too long. Please keep it under ' + LIMITS.address_line + ' letters.' };
  if (values.city.length < 2) return { ok: false, error: ASK.city };
  if (values.city.length > LIMITS.city) return { ok: false, error: 'The city name is too long.' };
  if (values.state.length < 2) return { ok: false, error: ASK.state };
  if (values.state.length > LIMITS.state) return { ok: false, error: 'The state name is too long.' };
  if (india ? !/^\d{6}$/.test(values.pincode) : !/^[A-Z0-9][A-Z0-9 -]{1,10}[A-Z0-9]$/.test(values.pincode)) {
    return { ok: false, error: india ? 'Please type a 6-digit PIN code.' : 'Please type the postal code.' };
  }
  if (!/^\+?\d{7,15}$/.test(values.phone)) return { ok: false, error: ASK.phone };
  const now = {
    address_line: text(order && order.address_line), city: text(order && order.city), state: text(order && order.state),
    pincode: text(order && order.pincode).toUpperCase(), phone: cleanPhone(order && order.phone)
  };
  return { ok: true, values, changed: FIELDS.filter((f) => values[f] !== now[f]), before: now };
}

// "12 Rose Street, Chennai, Tamil Nadu 600001. Phone +919876543210" for an e-mail.
function describe(v) {
  const x = v || {};
  const place = [x.address_line, x.city, [x.state, x.pincode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return place + (x.phone ? '. Phone ' + x.phone : '');
}

module.exports = { MAX_CHANGES, FIELDS, MESSAGES, CLOSED_STATUS, CLOSED_FLOW, availability, forPage, clean, describe, text, cleanPhone };
