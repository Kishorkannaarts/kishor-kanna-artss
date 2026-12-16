// "You did not finish your order" reminder: the rules, kept in one place so they can be tested without a database.
//
// What happens: while a customer fills the order form, the browser quietly saves what they typed (once an email is there) into
// `order_progress`. If they go quiet for a while and never place the order, ONE reminder email goes out with a private link
// that brings their answers back. These rules keep that safe:
//   - what is saved is cleaned and capped (nothing from a crafted request can be stored as a list or object);
//   - one reminder per email address in 14 days, however many times that address is typed in (a stranger cannot make us
//     email someone again and again);
//   - nobody is emailed about something they left more than 3 days ago, so a stopped or restarted website never sends old reminders;
//   - the link carries a random private code, not the person's name, phone or email;
//   - saved answers are deleted: a day after the order is placed, and after 30 days in any case.
const crypto = require('crypto');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const COOLDOWN_MS = 14 * DAY;        // at most one reminder per address in this time
const MAX_IDLE_MS = 3 * DAY;         // idle longer than this: too late to remind
const KEEP_MS = 30 * DAY;            // saved answers are deleted after this
const CONVERTED_KEEP_MS = DAY;       // ...and a day after the order was placed
const TOKEN_MS = 14 * DAY;           // how long the private link works
const MAX_PER_RUN = 20;              // emails per run of the job

// What is saved, and the most characters of each. (The street address and the free-text notes are deliberately NOT saved:
// the reminder does not need them, so they are not kept.)
const LIMITS = { name: 80, phone: 20, art_type: 60, size: 40, frame: 30, faces_count: 10, country: 60, occasion: 40, city: 60, state: 60, pincode: 12, coupon_code: 40 };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Only plain text is kept: anything that is not a string (a list, an object) becomes empty. Control characters become spaces.
const oneLine = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');

function cleanEmail(v) {
  const e = oneLine(v, 120).toLowerCase();
  return EMAIL_RE.test(e) ? e : '';
}

// The cleaned row to save, or null when there is no usable email.
function cleanProgress(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const email = cleanEmail(b.email);
  if (!email) return null;
  const out = { email };
  Object.keys(LIMITS).forEach((k) => { out[k] = oneLine(b[k], LIMITS[k]); });
  out.delivery_date = typeof b.delivery_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.delivery_date) ? b.delivery_date : '';
  const price = typeof b.estimated_price === 'string' || typeof b.estimated_price === 'number' ? String(b.estimated_price).trim() : '';
  out.estimated_price = /^\d{1,9}(\.\d{1,2})?$/.test(price) ? price : '';
  return out;
}

// What to do with a saved row right now.
//   'send'     - remind them now
//   'wait'     - they may still be filling the form
//   'expired'  - idle too long, do not email (and never will)
//   'cooldown' - this address was reminded in the last 14 days
//   'done'     - nothing to do (placed the order, or already reminded)
function stateOf(row, now, delayMs) {
  if (!row || row.converted || row.reminder_sent) return 'done';
  const updated = Date.parse(row.updated_at);
  if (!Number.isFinite(updated)) return 'expired';
  const idle = now - updated;
  if (idle < delayMs) return 'wait';
  if (idle > Math.max(MAX_IDLE_MS, delayMs + DAY)) return 'expired';
  const last = Date.parse(row.last_reminder_at);
  if (Number.isFinite(last) && now - last < COOLDOWN_MS) return 'cooldown';
  return 'send';
}

// Should a new save (the customer typed again) re-arm the reminder? Not while this address is still inside its 14 days.
function rearm(existing, now) {
  const last = existing ? Date.parse(existing.last_reminder_at) : NaN;
  return !(Number.isFinite(last) && now - last < COOLDOWN_MS);
}

// The private link code: random, and only its fingerprint is stored.
const newToken = () => crypto.randomBytes(24).toString('base64url');
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const looksLikeToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(t);

// The answers to put back in the form when someone follows their private link.
function prefillFrom(row) {
  const out = {};
  if (!row) return out;
  ['name', 'phone', 'email', 'art_type', 'size', 'frame', 'faces_count', 'country', 'occasion', 'city', 'state', 'pincode'].forEach((k) => {
    const v = row[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  });
  return out;
}

module.exports = {
  cleanProgress, cleanEmail, stateOf, rearm, newToken, hashToken, looksLikeToken, prefillFrom,
  COOLDOWN_MS, MAX_IDLE_MS, KEEP_MS, CONVERTED_KEEP_MS, TOKEN_MS, MAX_PER_RUN, LIMITS
};
