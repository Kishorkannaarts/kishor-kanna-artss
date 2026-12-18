// "Ready by about <date>": an honest date for the order form, from three things the owner controls and one thing the shop already knows.
//   leadDays        - days to make one portrait once it is confirmed (Admin > Calendar / Availability)
//   weeklyCapacity  - portraits the artist can finish in a week (same page)
//   active          - portraits being worked on right now (the Production Queue: paid, not yet shipped)
//   blocked dates   - days marked "not available" on the same Calendar page
// Rule: for every full week's worth of portraits already waiting, the date moves a week later. Express priority skips that wait.
// Days the artist has blocked do not count as working days. Dates are India's calendar (the shop's), as 'YYYY-MM-DD'.

const DEFAULTS = { leadDays: 2, weeklyCapacity: 10 };
const LEAD_MAX = 120;
const CAPACITY_MAX = 500;
const CACHE_MS = 60 * 1000;
const DONE_STATUS = ['Delivered', 'Cancelled', 'Shipped']; // same as the Production Queue page
const IST_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YMD = /^\d{4}-\d{2}-\d{2}$/;

// A whole number inside the limits, or the fallback. Text, lists and objects from a form never get through.
function wholeNumber(v, fallback, min, max) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\s*\d{1,4}\s*$/.test(v) ? parseInt(v, 10) : NaN);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

// What the owner has set. "On" unless switched off with 0.
function settingsFrom(s) {
  const o = s && typeof s === 'object' ? s : {};
  return {
    enabled: o.ready_by_enabled !== '0',
    leadDays: wholeNumber(o.ready_by_lead_days, DEFAULTS.leadDays, 1, LEAD_MAX),
    weeklyCapacity: wholeNumber(o.ready_by_weekly_capacity, DEFAULTS.weeklyCapacity, 1, CAPACITY_MAX)
  };
}

const istToday = (nowMs) => new Date((Number.isFinite(nowMs) ? nowMs : Date.now()) + IST_MS).toISOString().slice(0, 10);
const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
// 'Tue 23 Dec'
function label(ymd) {
  if (!YMD.test(String(ymd || ''))) return '';
  const d = new Date(ymd + 'T00:00:00Z');
  return DAY_NAMES[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTH_NAMES[d.getUTCMonth()];
}

// The date. Blocked days inside the stretch push it later, one day each (and a day pushed onto another blocked day moves on again).
function estimate({ today, leadDays, weeklyCapacity, active, blocked, express }) {
  const lead = wholeNumber(leadDays, DEFAULTS.leadDays, 1, LEAD_MAX);
  const cap = wholeNumber(weeklyCapacity, DEFAULTS.weeklyCapacity, 1, CAPACITY_MAX);
  const waiting = Math.max(0, Math.floor(Number(active) || 0));
  const waitDays = express ? 0 : Math.floor(waiting / cap) * 7;
  const base = YMD.test(String(today || '')) ? today : istToday();
  const off = new Set((Array.isArray(blocked) ? blocked : []).filter((d) => typeof d === 'string' && YMD.test(d)));
  const need = lead + waitDays;
  let extra = 0;
  for (let i = 0; i < 400; i += 1) {
    const end = addDays(base, need + extra);
    let n = 0;
    off.forEach((d) => { if (d > base && d <= end) n += 1; });
    if (n === extra) break;
    extra = n;
  }
  const date = addDays(base, need + extra);
  return { date, label: label(date), waitDays, blockedDays: extra };
}

// Both dates for the order form, from the shop's own numbers. Counting the queue is one small query, remembered for a minute.
let cache = { at: 0, n: 0 };
const clearCache = () => { cache = { at: 0, n: 0 }; };
async function activeCount(db, nowMs) {
  if (nowMs - cache.at < CACHE_MS) return cache.n;
  const mdb = await db.getDB();
  const n = await mdb.collection('orders').countDocuments({
    advance_paid: true, status: { $nin: DONE_STATUS }, order_type: { $ne: 'original' }, production_stage: { $ne: 'QC passed' }
  });
  cache = { at: nowMs, n };
  return n;
}

// Never throws: a problem here must not stop the order form. Returns null when switched off or if anything fails.
async function forForm(db, nowMs) {
  try {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const cfg = settingsFrom(await db.getAllSettings());
    if (!cfg.enabled) return null;
    const active = await activeCount(db, now);
    const blocked = (await db.find('blocked_dates', {}, { date: 1 })).map((r) => r && r.date);
    const base = { today: istToday(now), leadDays: cfg.leadDays, weeklyCapacity: cfg.weeklyCapacity, active, blocked };
    const normal = estimate(base);
    const express = estimate(Object.assign({}, base, { express: true }));
    return { enabled: true, leadDays: cfg.leadDays, weeklyCapacity: cfg.weeklyCapacity, active, busy: normal.waitDays > 0, normal, express };
  } catch (e) {
    console.error('[ready-by] could not work out a date:', e && e.message);
    return null;
  }
}

// What a page that is not the order form may say (the Prices page, an art style page): the ordinary date, and the Express date only when Express
// really is sooner. It comes from the very same forForm() as the order form, so the pages can never give a different date. Only the two dates leave
// here, never how many portraits are waiting. null when the date is switched off or could not be worked out: the page then leaves the line out.
async function forPage(db, nowMs) {
  const rb = await forForm(db, nowMs);
  if (!rb) return null;
  return { label: rb.normal.label, expressLabel: rb.express.date < rb.normal.date ? rb.express.label : '' };
}

// A chosen delivery date earlier than we can finish? Returns the message to show, or '' when it is fine (or nothing to check).
function tooEarlyMessage(chosen, readyBy, express) {
  if (!readyBy || !readyBy.enabled || typeof chosen !== 'string' || !YMD.test(chosen)) return '';
  const earliest = express ? readyBy.express : readyBy.normal;
  if (chosen >= earliest.date) return '';
  let msg = 'Sorry, we cannot finish it by ' + label(chosen) + '. The earliest we can have it ready to ship is ' + earliest.label + '.';
  if (!express && readyBy.express.date < readyBy.normal.date && chosen >= readyBy.express.date) msg += ' With Express priority it can be ready by ' + readyBy.express.label + '.';
  return msg + ' Please choose a later date' + (express ? '.' : ', or leave the date empty.');
}

module.exports = { DEFAULTS, settingsFrom, wholeNumber, estimate, label, addDays, istToday, forForm, forPage, tooEarlyMessage, clearCache, DONE_STATUS, CACHE_MS };
