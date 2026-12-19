// The numbers that persuade a visitor: how many orders you have received, how many customers you have, how many portraits you have completed,
// and the average stars of your reviews.
//
// They used to be typed in, and when nothing was typed the website showed a SAMPLE ("500+" customers, "4.9" stars, "1000+" portraits). Nobody counted anything.
// Now the website counts them itself (services/real-numbers.js) and this file decides what to SHOW. It is plain code with no database, so the
// header, the home page, the About page, the artwork page and the admin pages all read the same answer through the same function.
//
//   A number you TYPED always wins (Admin > Homepage Content > Trust Numbers, or a box typed by hand in the Numbers Bar). It is your word.
//   Left empty, the website shows the REAL number:
//     customers = customers from BEFORE this website (typed, optional, so an artist with years of customers is not reset to zero)
//                 + different customers whose order was delivered here
//     portraits = portraits from BEFORE this website (typed, optional, the same idea)
//                 + orders delivered here (one order is one portrait; two photos are two orders)
//     rating    = the average stars of the reviews you have approved, cut down (never rounded up) to one decimal
//     orders    = orders from BEFORE this website (the owner's own figure: 10,000 until she types another) + every order received here
//                 that was not cancelled. It is shown in steps ("10,000+", "10,500+") so it never claims more than it has.
//   A number too small to impress is NOT shown (fewer than MIN_CUSTOMERS customers, MIN_PORTRAITS portraits, MIN_REVIEWS reviews). The box simply
//   is not there until it has something true to say. Nothing is ever made up, and nothing is "rounded up to look better".
'use strict';

const MIN_CUSTOMERS = 10;   // "3+ happy customers" hurts more than it helps, so it stays hidden until there are 10. Type a number to show earlier.
const MIN_PORTRAITS = 10;   // the same reasoning as customers: "3+ portraits completed" would hurt, so it stays hidden until 10
const MIN_REVIEWS = 3;      // one or two reviews are not an "average rating"
const MIN_ORDERS = 10;      // the same reasoning as customers: a handful of orders hurts more than it helps
const ORDERS_BEFORE_DEFAULT = 10000;   // "10,000+ orders received" is the owner's own figure (her business notes). It is the starting number until she types another one.

const clean = (v, max) => String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const typed = (settings, key, max) => clean(settings && settings[key], max);

// A "from before this website" box: a whole number. "1,200" and "1 200" are read as 1200; anything else (empty, words, minus, decimals) is 0.
function wholeNumber(settings, key) {
  const raw = typed(settings, key, 14).replace(/[,\s]/g, '');
  return /^\d{1,9}$/.test(raw) ? parseInt(raw, 10) : 0;
}
const beforeCount = (settings) => wholeNumber(settings, 'stat_customers_before');
// Orders from before this website. Never saved = the owner's 10,000; a box she emptied on purpose = 0; words, minus or decimals = 0.
function ordersBefore(settings) {
  const raw = settings ? settings.stat_orders_before : undefined;
  if (raw === undefined || raw === null) return ORDERS_BEFORE_DEFAULT;
  return wholeNumber(settings, 'stat_orders_before');
}
const portraitsBefore = (settings) => wholeNumber(settings, 'stat_portraits_before');

// A number typed by hand: digits only gets a "+" ("500" -> "500+"); anything else is shown exactly as typed ("500+", "1,200+", "Over 300").
function typedPlus(settings, key) {
  const v = typed(settings, key, 20);
  return /^\d+$/.test(v) ? v + '+' : v;
}
// 10500 -> "10,500" (a number of a thousand or more gets its comma, in the Indian way for lakhs)
const withCommas = (n) => (n >= 1000 ? n.toLocaleString('en-IN') : String(n));
// The orders number as it is SHOWN: cut down (never rounded up) to a step, so "10,037 orders" reads "10,000+" and "10,620" reads "10,500+".
function stepText(n) {
  const step = n >= 10000 ? 500 : n >= 1000 ? 100 : n >= 100 ? 50 : 1;
  return withCommas(Math.floor(n / step) * step) + '+';
}
// A number typed by hand for the orders box: digits only is shown with its comma and a "+"; anything else exactly as typed.
function typedOrders(settings) {
  const v = typed(settings, 'stat_orders', 20);
  const plain = v.replace(/[,\s]/g, '');
  return /^\d{1,9}$/.test(plain) ? withCommas(parseInt(plain, 10)) + '+' : v;
}
const typedCustomers = (settings) => typedPlus(settings, 'stat_customers');
const typedPortraits = (settings) => typedPlus(settings, 'stat_portraits');
const typedRating = (settings) => typed(settings, 'stat_rating', 10);

// What the website counted for a key ('customers' or 'portraits'): a whole number, 0 when it is missing or broken.
const countedOf = (real, key) => (real && Number.isFinite(real[key]) && real[key] > 0 ? Math.floor(real[key]) : 0);
const countedCustomers = (real) => countedOf(real, 'customers');
const countedPortraits = (real) => countedOf(real, 'portraits');
const countedOrders = (real) => countedOf(real, 'orders');
const reviewCount = (real) => (real && real.rating && Number.isFinite(real.rating.count) ? real.rating.count : 0);

// "4.8" from {tenths: 48, count: 12}; '' when there are too few reviews.
function ratingText(real) {
  const r = real && real.rating;
  if (!r || !(r.count >= MIN_REVIEWS) || !Number.isFinite(r.tenths)) return '';
  return (r.tenths / 10).toFixed(1);
}

// { orders, customers, portraits, rating } each null or { text, source: 'typed' | 'counted' } - what to show right now.
function resolve(settings, real) {
  const out = { orders: null, customers: null, portraits: null, rating: null };
  const to = typedOrders(settings);
  if (to) out.orders = { text: to, source: 'typed' };
  else {
    const n = ordersBefore(settings) + countedOrders(real);
    if (n >= MIN_ORDERS) out.orders = { text: stepText(n), source: 'counted', n };
  }
  const tc = typedCustomers(settings);
  if (tc) out.customers = { text: tc, source: 'typed' };
  else {
    const n = beforeCount(settings) + countedCustomers(real);
    if (n >= MIN_CUSTOMERS) out.customers = { text: n + '+', source: 'counted', n };
  }
  const tp = typedPortraits(settings);
  if (tp) out.portraits = { text: tp, source: 'typed' };
  else {
    const n = portraitsBefore(settings) + countedPortraits(real);
    if (n >= MIN_PORTRAITS) out.portraits = { text: n + '+', source: 'counted', n };
  }
  const tr = typedRating(settings);
  if (tr) out.rating = { text: tr, source: 'typed' };
  else {
    const t = ratingText(real);
    if (t) out.rating = { text: t, source: 'counted', count: reviewCount(real) };
  }
  return out;
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const deliveredPhrase = (n) => plural(n, 'customer whose order was', 'customers whose orders were') + ' delivered here';
const portraitsPhrase = (n) => plural(n, 'portrait', 'portraits') + ' delivered here';

// Plain sentences for the admin pages, so the artist can see what is shown and why.
// `seen` (optional) is what visitors really see on the pages ({ customers, portraits, rating } from home-config getProofNumbers). A box in the
// Numbers Bar that has a number typed by hand comes first there, so when it differs the admin is told (barCustomers / barPortraits / barRating).
function describe(settings, real, seen) {
  const r = resolve(settings, real);
  const before = beforeCount(settings), counted = countedCustomers(real), total = before + counted;
  const reviews = reviewCount(real);
  const average = real && real.rating && Number.isFinite(real.rating.tenths) ? (real.rating.tenths / 10).toFixed(1) : '';
  const parts = deliveredPhrase(counted) + (before ? ' + ' + before + ' from before this website' : '');
  const ordersOld = ordersBefore(settings), ordersDone = countedOrders(real), ordersAll = ordersOld + ordersDone;
  const orderParts = plural(ordersDone, 'order', 'orders') + ' received here' + (ordersOld ? ' + ' + withCommas(ordersOld) + ' from before this website' : '');
  const portraitsDone = countedPortraits(real), portraitsOld = portraitsBefore(settings), portraitsAll = portraitsOld + portraitsDone;
  const portraitParts = portraitsPhrase(portraitsDone) + (portraitsOld ? ' + ' + portraitsOld + ' from before this website' : '');
  let orders, customers, portraits, rating;
  if (r.orders && r.orders.source === 'typed') {
    orders = 'Showing the number you typed (' + r.orders.text + '). Empty the box and the website will count for you.';
  } else if (r.orders) {
    orders = 'Showing ' + r.orders.text + ': ' + orderParts + '. It grows by itself as orders come in.';
  } else {
    orders = 'Not shown yet: so far ' + orderParts + '. It appears at ' + MIN_ORDERS + ' or more.';
  }
  if (r.customers && r.customers.source === 'typed') {
    customers = 'Showing the number you typed (' + r.customers.text + '). Empty the box and the website will count for you.';
  } else if (r.customers) {
    customers = 'Showing ' + r.customers.text + ': ' + parts + '.';
  } else {
    customers = 'Not shown yet: so far ' + parts + '. It appears at ' + MIN_CUSTOMERS + ' or more.';
  }
  if (r.portraits && r.portraits.source === 'typed') {
    portraits = 'Showing the number you typed (' + r.portraits.text + '). Empty the box and the website will count for you.';
  } else if (r.portraits) {
    portraits = 'Showing ' + r.portraits.text + ': ' + portraitParts + '.';
  } else {
    portraits = 'Not shown yet: so far ' + portraitParts + '. It appears at ' + MIN_PORTRAITS + ' or more.';
  }
  if (r.rating && r.rating.source === 'typed') {
    rating = 'Showing the number you typed (' + r.rating.text + '). Empty the box and the website will work it out from your reviews.';
  } else if (r.rating) {
    rating = 'Showing ' + r.rating.text + ', the average of ' + plural(reviews, 'approved review', 'approved reviews') + '.';
  } else {
    rating = 'Not shown yet: ' + plural(reviews, 'approved review', 'approved reviews') + ' so far' + (average ? ' (average ' + average + ')' : '') + '. It appears at ' + MIN_REVIEWS + ' or more.';
  }
  const showingOrders = r.orders ? r.orders.text : '';
  const barOrders = seen && seen.orders && seen.orders !== showingOrders ? String(seen.orders) : '';
  const showingCustomers = r.customers ? r.customers.text : '', showingPortraits = r.portraits ? r.portraits.text : '', showingRating = r.rating ? r.rating.text : '';
  const barCustomers = seen && seen.customers && seen.customers !== showingCustomers ? String(seen.customers) : '';
  const barPortraits = seen && seen.portraits && seen.portraits !== showingPortraits ? String(seen.portraits) : '';
  const barRating = seen && seen.rating && seen.rating !== showingRating ? String(seen.rating) : '';
  return {
    orders, showingOrders, barOrders, ordersCounted: ordersDone, ordersBefore: ordersOld, ordersTotal: ordersAll, minOrders: MIN_ORDERS,
    customers, portraits, rating, showingCustomers, showingPortraits, showingRating, barCustomers, barPortraits, barRating,
    counted, before, total, portraitsCounted: portraitsDone, portraitsBefore: portraitsOld, portraitsTotal: portraitsAll, reviews, average,
    minCustomers: MIN_CUSTOMERS, minPortraits: MIN_PORTRAITS, minReviews: MIN_REVIEWS
  };
}

module.exports = { MIN_CUSTOMERS, MIN_PORTRAITS, MIN_REVIEWS, MIN_ORDERS, ORDERS_BEFORE_DEFAULT, beforeCount, portraitsBefore, ordersBefore, typedCustomers, typedPortraits, typedOrders, typedRating, stepText, ratingText, resolve, describe };
