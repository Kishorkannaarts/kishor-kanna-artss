// The two numbers that persuade a visitor: how many customers you have, and the average stars of your reviews.
//
// They used to be typed in, and when nothing was typed the website showed a SAMPLE ("500+" customers, "4.9" stars). Nobody counted anything.
// Now the website counts them itself (services/real-numbers.js) and this file decides what to SHOW. It is plain code with no database, so the
// header, the home page, the About page, the artwork page and the admin pages all read the same answer through the same function.
//
//   A number you TYPED always wins (Admin > Homepage Content > Trust Numbers, or a box typed by hand in the Numbers Bar). It is your word.
//   Left empty, the website shows the REAL number:
//     customers = customers from BEFORE this website (typed, optional, so an artist with years of customers is not reset to zero)
//                 + different customers whose order was delivered here
//     rating    = the average stars of the reviews you have approved, cut down (never rounded up) to one decimal
//   A number too small to impress is NOT shown (fewer than MIN_CUSTOMERS customers, fewer than MIN_REVIEWS reviews). The box simply is not
//   there until it has something true to say. Nothing is ever made up, and nothing is "rounded up to look better".
'use strict';

const MIN_CUSTOMERS = 10;   // "3+ happy customers" hurts more than it helps, so it stays hidden until there are 10. Type a number to show earlier.
const MIN_REVIEWS = 3;      // one or two reviews are not an "average rating"

const clean = (v, max) => String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const typed = (settings, key, max) => clean(settings && settings[key], max);

// Customers from before this website: a whole number. "1,200" and "1 200" are read as 1200; anything else (empty, words, minus, decimals) is 0.
function beforeCount(settings) {
  const raw = typed(settings, 'stat_customers_before', 14).replace(/[,\s]/g, '');
  return /^\d{1,9}$/.test(raw) ? parseInt(raw, 10) : 0;
}

// A customers number typed by hand: digits only gets a "+" ("500" -> "500+"); anything else is shown exactly as typed ("500+", "1,200+").
function typedCustomers(settings) {
  const v = typed(settings, 'stat_customers', 20);
  return /^\d+$/.test(v) ? v + '+' : v;
}
const typedRating = (settings) => typed(settings, 'stat_rating', 10);

const countedCustomers = (real) => (real && Number.isFinite(real.customers) && real.customers > 0 ? Math.floor(real.customers) : 0);
const reviewCount = (real) => (real && real.rating && Number.isFinite(real.rating.count) ? real.rating.count : 0);

// "4.8" from {tenths: 48, count: 12}; '' when there are too few reviews.
function ratingText(real) {
  const r = real && real.rating;
  if (!r || !(r.count >= MIN_REVIEWS) || !Number.isFinite(r.tenths)) return '';
  return (r.tenths / 10).toFixed(1);
}

// { customers, rating } each null or { text, source: 'typed' | 'counted' } - what to show right now.
function resolve(settings, real) {
  const out = { customers: null, rating: null };
  const tc = typedCustomers(settings);
  if (tc) out.customers = { text: tc, source: 'typed' };
  else {
    const n = beforeCount(settings) + countedCustomers(real);
    if (n >= MIN_CUSTOMERS) out.customers = { text: n + '+', source: 'counted', n };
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

// Plain sentences for the admin pages, so the artist can see what is shown and why.
// `seen` (optional) is what visitors really see on the pages ({ customers, rating } from home-config getProofNumbers). A box in the
// Numbers Bar that has a number typed by hand comes first there, so when it differs the admin is told (barCustomers / barRating).
function describe(settings, real, seen) {
  const r = resolve(settings, real);
  const before = beforeCount(settings), counted = countedCustomers(real), total = before + counted;
  const reviews = reviewCount(real);
  const average = real && real.rating && Number.isFinite(real.rating.tenths) ? (real.rating.tenths / 10).toFixed(1) : '';
  const parts = deliveredPhrase(counted) + (before ? ' + ' + before + ' from before this website' : '');
  let customers, rating;
  if (r.customers && r.customers.source === 'typed') {
    customers = 'Showing the number you typed (' + r.customers.text + '). Empty the box and the website will count for you.';
  } else if (r.customers) {
    customers = 'Showing ' + r.customers.text + ': ' + parts + '.';
  } else {
    customers = 'Not shown yet: so far ' + parts + '. It appears at ' + MIN_CUSTOMERS + ' or more.';
  }
  if (r.rating && r.rating.source === 'typed') {
    rating = 'Showing the number you typed (' + r.rating.text + '). Empty the box and the website will work it out from your reviews.';
  } else if (r.rating) {
    rating = 'Showing ' + r.rating.text + ', the average of ' + plural(reviews, 'approved review', 'approved reviews') + '.';
  } else {
    rating = 'Not shown yet: ' + plural(reviews, 'approved review', 'approved reviews') + ' so far' + (average ? ' (average ' + average + ')' : '') + '. It appears at ' + MIN_REVIEWS + ' or more.';
  }
  const showingCustomers = r.customers ? r.customers.text : '', showingRating = r.rating ? r.rating.text : '';
  const barCustomers = seen && seen.customers && seen.customers !== showingCustomers ? String(seen.customers) : '';
  const barRating = seen && seen.rating && seen.rating !== showingRating ? String(seen.rating) : '';
  return { customers, rating, showingCustomers, showingRating, barCustomers, barRating, counted, before, total, reviews, average, minCustomers: MIN_CUSTOMERS, minReviews: MIN_REVIEWS };
}

module.exports = { MIN_CUSTOMERS, MIN_REVIEWS, beforeCount, typedCustomers, typedRating, ratingText, resolve, describe };
