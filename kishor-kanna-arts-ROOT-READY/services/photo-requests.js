// "Delete my photos": a customer asks, the owner deletes (Admin > Orders > "Delete photos now", routes/admin/orders.js).
//
// It is a REQUEST and not an instant delete on purpose: while the artwork is still being made the photo is needed to finish it, and the owner
// decides when it is safe. The customer can ask from the Track Order page (after the private link or the emailed code) or, when logged in,
// from Account > Privacy. Asking twice changes nothing. The owner gets an email (NOTIFY_EMAIL) and the order shows a badge in Admin > Orders.
'use strict';

const db = require('../db');
const mailer = require('../mailer');
const photoVault = require('./photo-vault');

const esc = (v) => String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Asks for the photos of ONE order to be deleted. Returns what happened:
//   'asked'   - the request was saved and the owner was told
//   'already' - the request was already there
//   'done'    - the photos were already deleted
//   'none'    - the order has no photos stored
async function ask(order) {
  const st = photoVault.deleteState(order);
  if (st.state === 'requested') return 'already';
  if (st.state === 'done') return 'done';
  if (st.state !== 'can') return 'none';
  await db.updateById('orders', order.id, { photo_delete_requested_at: new Date().toISOString() });
  if (process.env.NOTIFY_EMAIL) {
    try {
      await mailer.sendMail({
        to: process.env.NOTIFY_EMAIL, subject: 'Photo deletion requested - ' + order.order_code,
        html: '<h2>A customer asked to delete their photos</h2><p><b>Order:</b> ' + esc(order.order_code) + '</p><p><b>Customer:</b> ' + esc(order.name) + '</p>' +
          '<p>Open Admin &gt; Orders and press <b>Delete photos now</b> on this order. If the artwork is still being made, you may want to finish it first.</p>'
      });
    } catch (e) { console.error('[photo-requests] owner e-mail failed:', e && e.message); }
  }
  return 'asked';
}

// The words shown to the customer for each answer.
const WORDS = {
  asked: 'Thank you. We have your request. We will delete your photos and email you when it is done.',
  already: 'We already have your request. We will email you when your photos are deleted.',
  done: 'Your photos have already been deleted.',
  none: 'There are no photos stored for this order.'
};

module.exports = { ask, WORDS };
