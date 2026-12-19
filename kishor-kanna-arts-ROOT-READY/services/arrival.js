// "Expected to arrive": the day a parcel was sent plus the delivery days typed in Admin > Delivery & Extra Charges for the customer's country
// group, as a short date range such as "23\u201327 Dec".
//
// Pure (no database, no Express). Every place that tells the customer when the parcel should arrive uses this one file, so they always show the
// same dates: the Track Order page (services/journey.js), the "Send tracking details" WhatsApp message (services/shipping-share.js) and the
// shipped email (services/messages.js).
//
// Days are counted as calendar days from the day the parcel was sent, on Indian time (the shop and its customers have no daylight saving).
// Nothing is returned when no delivery time was typed for the group, when the day the parcel was sent is not known, or when the last expected
// day has already passed: a date in the past would only worry a customer whose parcel is late, and the courier's own tracking answers that better.
'use strict';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function toMs(v) {
  if (v === null || v === undefined || v === '') return null;
  const t = v instanceof Date ? v.getTime() : (typeof v === 'number' ? v : Date.parse(String(v)));
  return Number.isFinite(t) ? t : null;
}

// Whole days since 1 Jan 1970 on Indian time, and a day back as "2026-12-23". Done by hand so it never depends on ICU data.
const istDay = (ms) => Math.floor((ms + IST_OFFSET_MS) / DAY_MS);
const isoOf = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const partsOf = (day) => { const d = new Date(day * DAY_MS); return { d: d.getUTCDate(), m: MONTHS[d.getUTCMonth()], y: d.getUTCFullYear() }; };

// "24 Dec", "23\u201327 Dec", "29 Dec \u2013 2 Jan". The year is written after the last date only when that date is not in the current year ("30 Dec \u2013 2 Jan 2027").
function labelFor(first, last, today) {
  const a = partsOf(first), b = partsOf(last);
  const tail = b.y !== partsOf(today).y ? ' ' + b.y : '';
  if (first === last) return b.d + ' ' + b.m + tail;
  if (a.y === b.y && a.m === b.m) return a.d + '\u2013' + b.d + ' ' + b.m + tail;
  return a.d + ' ' + a.m + ' \u2013 ' + b.d + ' ' + b.m + tail;
}

// When the parcel was sent: when the artist saved the tracking details, else the first time the workflow moved the order to Shipped.
// null when neither is known. The Track Order page shows the same time as the date of its "Shipped" step.
function shippedAtMs(order) {
  const o = order && typeof order === 'object' ? order : {};
  const direct = toMs(o.dispatched_at);
  if (direct !== null) return direct;
  let first = null;
  (Array.isArray(o.flow_history) ? o.flow_history : []).forEach((h) => {
    if (h && h.to === 'Shipped') { const t = toMs(h.at); if (t !== null && (first === null || t < first)) first = t; }
  });
  return first;
}

// shippedMs: when the parcel was sent. range: { minDays, maxDays } from services/pricing.js deliveryRange (null = no delivery time was typed).
// nowMs: only tests pass it. Returns { label: '23\u201327 Dec', first: '2026-12-23', last: '2026-12-27' }, or null.
function expected(shippedMs, range, nowMs) {
  const sent = toMs(shippedMs);
  const min = range && range.minDays, max = range && range.maxDays;
  if (sent === null || !Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) return null;
  const now = nowMs === undefined || nowMs === null ? Date.now() : nowMs;
  if (!Number.isFinite(now)) return null;
  const first = istDay(sent) + min, last = istDay(sent) + max, today = istDay(now);
  if (today > last) return null;
  return { label: labelFor(first, last, today), first: isoOf(first), last: isoOf(last) };
}

// The same for an order that has already been sent (when it was sent is read from the order itself).
const forOrder = (order, range, nowMs) => expected(shippedAtMs(order), range, nowMs);

// The other side of the same question, for the owner: the parcel was sent, it is still not marked Delivered, and the LAST expected day has passed.
// range is read exactly as in expected(). When no delivery time was typed for the customer's country group (range is null or not usable) the parcel
// counts as late fallbackDays after it was sent, so a parcel that has been on the road for weeks is never silently missed.
// Returns { last: '2026-12-27', daysLate: 3, onWay: 12, byFallback: false } or null (not late yet, day sent unknown, or bad input).
function overdue(shippedMs, range, nowMs, fallbackDays) {
  const sent = toMs(shippedMs);
  const now = nowMs === undefined || nowMs === null ? Date.now() : nowMs;
  if (sent === null || !Number.isFinite(now)) return null;
  const min = range && range.minDays, max = range && range.maxDays;
  const typed = Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max >= min;
  const days = typed ? max : fallbackDays;
  if (!Number.isInteger(days) || days < 1) return null;
  const sentDay = istDay(sent), last = sentDay + days, today = istDay(now);
  if (today <= last) return null;
  return { last: isoOf(last), daysLate: today - last, onWay: today - sentDay, byFallback: !typed };
}

module.exports = { expected, forOrder, shippedAtMs, overdue };
