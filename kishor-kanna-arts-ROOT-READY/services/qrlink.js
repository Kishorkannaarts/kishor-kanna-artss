// Signed links for the payment QR pictures shown in emails.
// An email cannot hold a picture the website makes on the fly, so the email points at /pay/qr/<token>.png. The token holds the UPI payment
// link that the QR must contain, plus a signature only this website can make (the same idea as the private invoice link). So:
//   - the picture always matches the UPI ID and amount printed in that email, even if you change your UPI ID later;
//   - nobody can make our website draw a QR for a different UPI ID or amount: a link with the wrong signature finds nothing;
//   - nothing is stored in the database, and the link keeps working for as long as the email exists.
// SESSION_SECRET is required in production (server.js refuses to start without it), so links keep working after a restart.
'use strict';

const crypto = require('crypto');

const MAX_TEXT = 400;
const secret = () => String(process.env.SESSION_SECRET || 'dev-only-qr-secret');
const sign = (text) => crypto.createHmac('sha256', secret()).update('qr-link:v1:' + text).digest('base64url').slice(0, 27);

// Only UPI payment links can be signed: this can never become a general-purpose "draw any QR" address.
const isUpiLink = (text) => typeof text === 'string' && text.length <= MAX_TEXT && /^upi:\/\/pay\?/.test(text);

function tokenFor(text) {
  if (!isUpiLink(text)) return '';
  return Buffer.from(text, 'utf8').toString('base64url') + '.' + sign(text);
}

// The UPI link held in a token, or '' when the token is not one this website made.
function textFrom(token) {
  const t = String(token == null ? '' : token).replace(/\.png$/i, '');
  const dot = t.lastIndexOf('.');
  if (dot < 1 || t.length > 1000) return '';
  const body = t.slice(0, dot), given = t.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(given)) return '';
  const text = Buffer.from(body, 'base64url').toString('utf8');
  if (!isUpiLink(text)) return '';
  const want = Buffer.from(sign(text)), got = Buffer.from(given);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? text : '';
}

const pathFor = (text) => { const t = tokenFor(text); return t ? '/pay/qr/' + t + '.png' : ''; };
function urlFor(text, siteUrl) {
  const base = String(siteUrl || '').replace(/\/+$/, '');
  const p = pathFor(text);
  return p && /^https?:\/\//i.test(base) ? base + p : '';   // an email needs a full web address
}

module.exports = { isUpiLink, tokenFor, textFrom, pathFor, urlFor, MAX_TEXT };
