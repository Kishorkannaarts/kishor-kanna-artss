// The "Leave a review" link of a delivered order: /about?review=<order code>.<signature>#leave-review
//
// Why it exists: a review from someone who really bought is worth more to the next customer. The site already shows a "Verified" tag on a review
// card (views/partials/testimonial-card.ejs) and the artist can switch it on by hand, but only a customer logged in to their account earned it
// automatically. A customer who came from their Track Order page or from the review email was a stranger to the review form.
// This link carries a signature the website made for THAT order. The review form then knows which order the review is for, fills in the name
// (first name and the first letter of the last name, which the customer can change), and the review is saved with the Verified tag and the order it
// came from, so the artist sees it when approving.
//
// How it stays safe (the same way as the private Track link, services/track-link.js):
//   - The signature is made with the website's secret and is different from the Track and invoice links ("review-link" purpose), so none of the three
//     works for the others, and nothing about it is stored. It cannot be worked out from an order ID.
//   - It only opens the review form for ONE order that is delivered, and only ONE review can be saved for an order. The artist still approves every review.
//   - A wrong, damaged or old link is never an error: the form is the normal one and the review is not marked Verified.
// SESSION_SECRET is required in production (server.js refuses to start without it), so links keep working after a restart.
'use strict';

const crypto = require('crypto');
const reviewShare = require('./review-share');

const secret = () => String(process.env.SESSION_SECRET || 'dev-only-track-secret');
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9-]{2,59}$/;
const TOKEN_RE = /^[a-f0-9]{32}$/;
const PLAIN = '/about#leave-review';

function tokenFor(order) {
  if (!order || !order.id || !order.order_code) return '';
  return crypto.createHmac('sha256', secret()).update('review-link:v1:' + String(order.id) + ':' + String(order.order_code)).digest('hex').slice(0, 32);
}

function isValidToken(order, given) {
  if (typeof given !== 'string' || !TOKEN_RE.test(given)) return false;
  const want = Buffer.from(tokenFor(order));
  const got = Buffer.from(given);
  return want.length > 0 && want.length === got.length && crypto.timingSafeEqual(want, got);
}

// What travels in the address and in the form: "<order code>.<signature>". Order codes never hold a dot, so the last dot splits them.
function valueFor(order) {
  const t = tokenFor(order);
  return t ? String(order.order_code) + '.' + t : '';
}

// Anything that is not a plain piece of text of the right shape gives null (a query like ?review[a]=b arrives as an object, ?review=a&review=b as a list).
function parse(value) {
  if (typeof value !== 'string' || value.length > 120) return null;
  const dot = value.lastIndexOf('.');
  if (dot < 1) return null;
  const code = value.slice(0, dot), token = value.slice(dot + 1);
  return CODE_RE.test(code) && TOKEN_RE.test(token) ? { code, token } : null;
}

// The path to put on the Track page's and the email's "Leave a review" button. With no way to sign it (no order id yet) it is the plain form.
function hrefFor(order) {
  const v = valueFor(order);
  return v ? '/about?review=' + encodeURIComponent(v) + '#leave-review' : PLAIN;
}

function urlFor(order, siteUrl) {
  return String(siteUrl || '').replace(/\/+$/, '') + hrefFor(order);
}

// "Asha Rao" -> "Asha R.", "Asha" -> "Asha": enough to be a real person, not the whole name on a public page. The customer can change it.
function displayName(name) {
  const parts = String(name === null || name === undefined ? '' : name).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!parts.length) return '';
  const first = Array.from(parts[0]).slice(0, 40).join('');
  if (parts.length === 1) return first;
  const initial = Array.from(parts[parts.length - 1])[0].toUpperCase();
  return first + ' ' + initial + '.';
}

// Checks a value from the address or from the form against the database.
// Returns null when it is not a good link (wrong, for another order, order not delivered or cancelled, no such order).
// Otherwise { order, code, name, value, already }: already is true when this order already has a review.
async function resolve(value) {
  const p = parse(value);
  if (!p) return null;
  const db = require('../db');
  const order = db.normalize(await db.findOne('orders', { order_code: p.code }));
  if (!order || !isValidToken(order, p.token) || !reviewShare.isDelivered(order)) return null;
  const existing = await db.findOne('testimonials', { review_lock: String(order.id) });
  return { order, code: String(order.order_code), name: displayName(order.name), value: valueFor(order), already: !!existing };
}

// True when saving a review failed only because this order already has one (the database's one-per-order rule, see db.js).
const isAlreadyReviewed = (e) => !!e && e.code === 11000;

module.exports = { tokenFor, isValidToken, valueFor, parse, hrefFor, urlFor, displayName, resolve, isAlreadyReviewed, PLAIN };
