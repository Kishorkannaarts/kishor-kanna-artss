// Counts the real numbers (see services/proof-numbers.js for what is shown and why):
//   orders    = orders received on this website that were not cancelled (a price enquiry the customer has not accepted is not an order yet)
//   customers = DIFFERENT customers whose order was delivered on this website
//   portraits = orders delivered on this website (one order is one portrait; a customer who orders twice has two portraits)
//   rating    = average stars of the reviews the artist has approved
// It is asked on every page, so the answer is kept for a minute and the database is asked at most once in that time. It never throws:
// if the database is busy the last good answer is used (or "nothing counted yet", which simply shows no number).
'use strict';

const reviewShare = require('./review-share');

const TTL_MS = 60 * 1000;     // the answer is reused for this long
const RETRY_MS = 15 * 1000;   // after a database problem, wait this long before asking again
const NOTHING = Object.freeze({ orders: 0, customers: 0, portraits: 0, rating: null });

// Average stars of the rows given. Only real stars (1 to 5) count; anything else (empty, text, 0, 9) is left out, so one typing mistake in the
// admin cannot move the average. The average is CUT to one decimal, never rounded up: 4.96 shows as 4.9, so the website never claims more than it has.
// Returns { count, tenths } (tenths = 48 for 4.8) or null when there is no review.
function ratingStats(rows) {
  let sum = 0, count = 0;
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const v = row ? row.rating : undefined;
    const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    if (Number.isFinite(n) && n >= 1 && n <= 5) { sum += n; count += 1; }
  });
  return count ? { count, tenths: Math.floor((sum * 10) / count) } : null;
}

// The ways one customer can be recognised on an order: the phone (last 10 digits, so "+91 98765 00001" and "9876500001" are one person) and the email.
function keysOf(order) {
  const keys = [];
  const digits = String(order && order.phone !== undefined && order.phone !== null ? order.phone : '').replace(/\D+/g, '');
  if (digits.length >= 7) keys.push('p:' + (digits.length > 10 ? digits.slice(-10) : digits));
  const email = String(order && order.email !== undefined && order.email !== null ? order.email : '').trim().toLowerCase();
  if (email.indexOf('@') > 0) keys.push('e:' + email);
  return keys;
}

// How many DIFFERENT customers have a delivered order. Two orders that share a phone OR an email are one person (a customer who changed
// phone but kept the email is still one customer), so the number is never higher than the truth. An order with neither is counted alone.
function countCustomers(orders) {
  const parent = new Map();
  const add = (k) => { if (!parent.has(k)) parent.set(k, k); return k; };
  const find = (k) => { let r = k; while (parent.get(r) !== r) r = parent.get(r); while (parent.get(k) !== r) { const next = parent.get(k); parent.set(k, r); k = next; } return r; };
  let alone = 0;
  (Array.isArray(orders) ? orders : []).forEach((o) => {
    if (!reviewShare.isDelivered(o)) return;
    const keys = keysOf(o);
    if (!keys.length) { alone += 1; return; }
    add(keys[0]);
    keys.slice(1).forEach((k) => { const a = find(add(keys[0])), b = find(add(k)); if (a !== b) parent.set(a, b); });
  });
  const people = new Set();
  parent.forEach((_, k) => people.add(find(k)));
  return people.size + alone;
}

// How many portraits have been delivered: every delivered order is one (an order that was cancelled after it was marked is not).
function countPortraits(orders) {
  return (Array.isArray(orders) ? orders : []).filter((o) => reviewShare.isDelivered(o)).length;
}

// The rows that count as "an order received": every order on the website except a cancelled one and a price enquiry that is not an order (yet).
// A custom-artwork enquiry is saved with the orders, with quote_status 'quote_requested' (waiting for your price), 'quote_sent' (price sent, not accepted)
// or 'quote_declined' (the customer said no). It becomes an order when the customer accepts the price ('quote_accepted' and what follows).
const RECEIVED_FILTER = { status: { $ne: 'Cancelled' }, flow_status: { $nin: ['Order Cancelled'] }, quote_status: { $nin: ['quote_requested', 'quote_sent', 'quote_declined'] } };

// One look at the database. `db` is the project's db.js.
async function compute(db) {
  const reviews = await db.find('testimonials', { approved: true }, { _id: 1 }, 0, { rating: 1 });   // _id order: no sorting work for the database
  const orders = await db.find('orders', { $or: [{ status: 'Delivered' }, { flow_status: 'Delivered' }] }, { _id: 1 }, 0, { status: 1, flow_status: 1, phone: 1, email: 1 });
  let received = 0;
  try { received = Math.max(0, Math.floor(Number(await db.count('orders', RECEIVED_FILTER)) || 0)); } catch (e) { received = cache ? cache.value.orders || 0 : 0; }   // a failed count never hides the other numbers
  return { orders: received, customers: countCustomers(orders), portraits: countPortraits(orders), rating: ratingStats(reviews) };
}

let cache = null;        // { at, value } - the last good answer
let pending = null;      // a look that is already running (many pages at once share it)
let failedAt = 0;
let generation = 0;      // goes up when something changes the answer, so a look that started before the change is not trusted

async function get() {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.value;
  if (pending) return pending;
  if (failedAt && now - failedAt < RETRY_MS) return cache ? cache.value : NOTHING;
  const started = generation;
  pending = (async () => {
    try {
      const value = await compute(require('../db'));
      cache = { at: started === generation ? Date.now() : 0, value };   // changed while counting: use it now, but count again next time
      failedAt = 0;
      return value;
    } catch (e) {
      failedAt = Date.now();
      console.error('[numbers] could not count customers and reviews, using the last answer:', e && e.message);
      return cache ? cache.value : NOTHING;
    } finally { pending = null; }
  })();
  return pending;
}

// Called when something that changes the answer happens (a review approved, hidden, changed or deleted), so the artist sees it at once.
function invalidate() { generation += 1; if (cache) cache.at = 0; failedAt = 0; }
function reset() { cache = null; pending = null; failedAt = 0; generation = 0; }

module.exports = { TTL_MS, RETRY_MS, NOTHING, RECEIVED_FILTER, ratingStats, keysOf, countCustomers, countPortraits, compute, get, invalidate, reset };
