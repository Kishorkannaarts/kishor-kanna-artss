// Customer emails never print a web address. Every address is hidden behind a button with a clear name ("Track my order", "Pay now",
// "Leave a review"), because a long address in an email looks like a scam to many people. (The WhatsApp messages the artist sends from
// her own phone follow the same idea: services/artwork-share.js, shipping-share.js and review-share.js carry no address either.)
//
// renderEmailTemplate(text, data) is renderTemplate (services/helpers.js) for the BODY of an email. It fills the same {{placeholders}}
// in the same way, except that the placeholders which hold a web address become a button instead of printing the address. It acts on the
// placeholders, not on the default wording, so it also works for the owner's own wording (Admin > Email Templates).
//
// Pure: no database, no network.
'use strict';

// Which placeholder becomes which button. The label is fixed here: it never comes from an order or from a customer.
const LABELS = Object.freeze({
  track_url: 'Track my order',
  payment_link: 'Pay now',
  tracking_url: 'Track the parcel',
  review_url: 'Leave a review',
  continue_url: 'Finish my order',
  order_url: 'Order now',
  video_url: 'Watch the video',
  artwork_image: 'See my artwork',
  progress_image: 'See the progress photo'
});

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Only a normal web address ever becomes a button (never javascript: or anything else). '' when it is not one.
function webAddress(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return s.length <= 2000 && /^https?:\/\/\S+$/i.test(s) ? s : '';
}

// The same gold button the other emails use (services/messages.js), on its own line.
const BUTTON_STYLE = 'background:#b8860b;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;';
function button(href, label) {
  const url = webAddress(href);
  return url ? '<p><a href="' + esc(url) + '" style="' + BUTTON_STYLE + '">' + esc(label) + '</a></p>' : '';
}

// The same button inside a line of text (the owner's templates put the placeholder after a sentence, or on a line of its own).
function inlineButton(href, label) {
  const url = webAddress(href);
  return url ? '<a href="' + esc(url) + '" style="' + BUTTON_STYLE + 'margin:6px 0;">' + esc(label) + '</a>' : '';
}

// opts.skip: placeholder names to leave empty (for an email that already adds its own button, such as the review invitation).
function renderEmailTemplate(str, data, opts) {
  const skip = (opts && opts.skip) || [];
  const d = data || {};
  return String(str === null || str === undefined ? '' : str).replace(/{{\s*(\w+)\s*}}/g, (m, key) => {
    if (Object.prototype.hasOwnProperty.call(LABELS, key)) return skip.indexOf(key) >= 0 ? '' : inlineButton(d[key], LABELS[key]);
    return (d[key] !== undefined && d[key] !== null) ? esc(d[key]) : '';
  });
}

module.exports = { LABELS, webAddress, button, inlineButton, renderEmailTemplate };
