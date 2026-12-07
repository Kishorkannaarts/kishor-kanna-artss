// Studio Academy helpers shared by the website routes, the Razorpay webhook and the tests.
//
// The plain functions at the top (prices, dates, seats, progress, download lines) do no database work,
// so they can be tested on their own. The functions further down read and write the database.
const db = require('../db');
const mailer = require('../mailer');
const { escapeHtml, slugify } = require('./helpers');
const { inr } = require('./money');

// ============================ Plain helpers ============================

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// 'YYYY-MM-DD' (what a date box sends) -> '14 Dec 2026'. Anything else -> ''.
function prettyDate(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return '';
  const mi = parseInt(m[2], 10) - 1;
  if (mi < 0 || mi > 11) return '';
  return `${parseInt(m[3], 10)} ${MONTHS[mi]} ${m[1]}`;
}

// '14 Dec 2026' or '14 Dec 2026 – 28 Dec 2026' (or '' when there is no date at all)
function dateRange(start, end) {
  const a = prettyDate(start), b = prettyDate(end);
  if (a && b && start !== end) return `${a} – ${b}`;
  return a || b || '';
}

// A date typed into a date box, checked: 'YYYY-MM-DD' for a real day, '' for anything else.
function cleanDate(v) {
  const s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const d = new Date(s + 'T00:00:00Z');
  return (!isNaN(d) && d.toISOString().slice(0, 10) === s) ? s : '';
}

// Today's date on the studio's clock (India), as 'YYYY-MM-DD'.
function istToday(now = new Date()) {
  return new Date(now.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

// 75 -> '1 h 15 min', 40 -> '40 min', 0 -> ''
function formatMinutes(total) {
  const n = Math.max(0, Math.round(Number(total) || 0));
  if (!n) return '';
  const h = Math.floor(n / 60), m = n % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// Rupees after a percentage coupon. Whole rupees only, never below zero.
function priceAfterCoupon(listPrice, percent) {
  const list = Math.max(0, Math.round(Number(listPrice) || 0));
  const pct = Math.min(100, Math.max(0, Number(percent) || 0));
  const discount = Math.min(list, Math.round(list * pct / 100));
  return { list, discount, final: list - discount };
}

// price_amount: blank = not on sale yet (waitlist), 0 = free, >0 = paid in rupees.
function parseAmount(v) {
  const s = String(v == null ? '' : v).replace(/[^0-9]/g, '');
  return s === '' ? null : parseInt(s, 10);
}

// Turns a pasted video link into a safe embed URL (YouTube, Vimeo, Google Drive).
function lessonEmbedUrl(url) {
  url = String(url || '').trim();
  if (!url) return null;
  let m = url.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/) || url.match(/[?&]v=([A-Za-z0-9_-]{6,})/) ||
          url.match(/youtube\.com\/(?:shorts|embed)\/([A-Za-z0-9_-]{6,})/);
  if (m) return `https://www.youtube.com/embed/${m[1]}?rel=0&playsinline=1`;
  m = url.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/);
  if (m) return `https://drive.google.com/file/d/${m[1]}/preview`;
  m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (m) return `https://player.vimeo.com/video/${m[1]}`;
  return null;
}

// One live batch (an online class or a Hyderabad workshop) with its seats worked out.
//   taken = students who have paid for it. seats blank / 0 = unlimited.
//   open  = can be chosen right now (not closed by the owner, not over, not full)
function decorateBatch(b, taken, today) {
  const seats = Number(b.seats) > 0 ? Math.round(Number(b.seats)) : null;
  const left = seats === null ? null : Math.max(0, seats - (taken || 0));
  const last = b.end_date || b.start_date || '';
  const over = !!last && last < today;
  const closed = b.status === 'closed';
  const full = left === 0;
  return Object.assign({}, b, {
    taken: taken || 0, seats, seats_left: left, full, over, closed,
    open: !closed && !over && !full,
    upcoming: !over,
    when: dateRange(b.start_date, b.end_date),
    is_online: b.mode !== 'in_person',
    mode_label: b.mode === 'in_person' ? 'In person · Hyderabad' : 'Live online'
  });
}

// Whether a course can be bought right now, and if not, why (the page words each reason differently):
//   'waitlist'    no price set, sales are not open
//   'coming_soon' priced, but nothing to learn yet (no lessons / no open live batch)
//   'full'        a live course whose batches are all full
//   'on_sale'
// `batches` are decorated batches (decorateBatch).
function sellState(course, lessonCount, batches) {
  const priced = course.price_amount !== null && course.price_amount !== undefined;
  if (!priced) return 'waitlist';
  if (course.delivery === 'live') {
    const list = batches || [];
    if (list.some(b => b.open)) return 'on_sale';
    return list.some(b => b.upcoming && !b.closed && b.full) ? 'full' : 'coming_soon';
  }
  return lessonCount > 0 ? 'on_sale' : 'coming_soon';
}

// How far a student is: which lessons are done, the percentage, and which lesson to open next.
// `lessons` are in course order and have a string `id`.
function progressFor(lessons, enrollment) {
  const completed = ((enrollment && enrollment.completed) || []).map(String);
  const ids = lessons.map(l => String(l.id));
  const done = ids.filter(id => completed.includes(id)).length;
  const total = ids.length;
  const last = enrollment && enrollment.last_lesson_id ? String(enrollment.last_lesson_id) : '';
  let resume;
  if (last && ids.includes(last) && !completed.includes(last)) resume = last;                 // where they stopped
  else resume = ids.find(id => !completed.includes(id)) || (ids.includes(last) ? last : (ids[0] || ''));
  return { completed, done, total, percent: total ? Math.round(done / total * 100) : 0, resume_id: resume, finished: total > 0 && done === total };
}

// Lesson downloads are typed one per line as:  Name | https://link   (a bare link works too).
// Only http(s) links are kept, at most 10 per lesson.
const MAX_RESOURCES = 10;
function parseResources(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach(raw => {
    const line = raw.trim();
    if (!line || out.length >= MAX_RESOURCES) return;
    let label = '', url = line;
    const bar = line.indexOf('|');
    if (bar >= 0) { label = line.slice(0, bar).trim(); url = line.slice(bar + 1).trim(); }
    if (!/^https?:\/\/[^\s<>"']+$/i.test(url)) return;
    if (!label) { try { label = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { label = 'Download'; } }
    out.push({ label: label.slice(0, 80), url: url.slice(0, 600) });
  });
  return out;
}
const resourcesToText = list => (list || []).map(r => `${r.label} | ${r.url}`).join('\n');
const isImageUrl = url => /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(String(url || '')) || /res\.cloudinary\.com\/.+\/image\/upload\//.test(String(url || ''));

// The numbers the admin Courses page shows, from every enrolment: students, income, finished, sketches waiting for a reply.
function summarizeEnrollments(enrols) {
  const out = {};
  (enrols || []).forEach(e => {
    const k = String(e.course_id);
    const s = out[k] || (out[k] = { students: 0, income: 0, completed: 0, to_review: 0, pending: 0 });
    if (e.status === 'paid') {
      s.students += 1;
      s.income += Number(e.amount) || 0;
      if (e.completed_at) s.completed += 1;
      (e.submissions || []).forEach(sb => { if (!(sb && sb.feedback && sb.feedback.text)) s.to_review += 1; });
    } else s.pending += 1;
  });
  return out;
}

// What a course page needs besides the course itself.
//   delivery: 'recorded' (video lessons, the default for every older course) or 'live' (batches)
function decorate(c) {
  const amt = c.price_amount;
  c.delivery = c.delivery === 'live' ? 'live' : 'recorded';
  c.is_live = c.delivery === 'live';
  c.buyable = amt !== null && amt !== undefined;
  c.display_price = c.buyable
    ? (amt > 0 ? inr(amt) : 'Free')
    : (/^\d[\d,]*$/.test(String(c.price || '').trim()) ? inr(c.price) : (c.price || ''));
  c.points = String(c.learn_points || '').split('\n').map(x => x.trim()).filter(Boolean).slice(0, 12);
  c.trailer_embed = lessonEmbedUrl(c.trailer_url);
  return c;
}

// ============================ Database helpers ============================

// Batches of the given courses (one query for the batches, one count per batch for the seats).
// Returns { courseId: [decorated batches, earliest first] }.
async function loadBatchesFor(courseIds, today = istToday()) {
  const ids = [...new Set((courseIds || []).map(String))];
  const out = {};
  ids.forEach(id => { out[id] = []; });
  if (!ids.length) return out;
  const rows = db.normalize(await db.find('course_batches', { course_id: { $in: ids } }, { start_date: 1, created_at: 1 }));
  for (const b of rows) {
    const taken = await db.count('course_enrollments', { course_id: String(b.course_id), batch_id: b.id, status: 'paid' });
    (out[String(b.course_id)] = out[String(b.course_id)] || []).push(decorateBatch(b, taken, today));
  }
  return out;
}
const loadBatches = async (courseId, today) => (await loadBatchesFor([courseId], today))[String(courseId)] || [];

// Adds lesson_count, total_minutes, batches, open_batches, sell and sellable to every course in the list.
async function attachFacts(courses, today = istToday()) {
  const ids = courses.map(c => String(c.id));
  const lessonRows = ids.length ? await db.find('course_lessons', { course_id: { $in: ids } }, { position: 1 }) : [];
  const byCourse = {};
  lessonRows.forEach(l => { const k = String(l.course_id); (byCourse[k] = byCourse[k] || []).push(l); });
  const batches = await loadBatchesFor(ids, today);
  courses.forEach(c => {
    const ls = byCourse[String(c.id)] || [];
    c.lesson_count = ls.length;
    c.total_minutes = ls.reduce((a, l) => a + (parseInt(l.duration_min, 10) || 0), 0);
    c.batches = batches[String(c.id)] || [];
    c.open_batches = c.batches.filter(b => b.open);
    c.sell = sellState(c, c.lesson_count, c.batches);
    c.sellable = c.sell === 'on_sale';
  });
  return courses;
}

async function isEnrolled(customerId, courseId) {
  if (!customerId) return false;
  return !!(await db.findOne('course_enrollments', { customer_id: String(customerId), course_id: String(courseId), status: 'paid' }));
}

// Takes one use of a coupon, only if it still has room (same check the art orders use). True when a use was taken.
async function claimCouponUse(code) {
  const mdb = await db.getDB();
  const r = await mdb.collection('coupons').updateOne(
    { code, active: true, $expr: { $or: [{ $not: ['$max_uses'] }, { $lt: [{ $ifNull: ['$used_count', 0] }, '$max_uses'] }] } },
    { $inc: { used_count: 1 } });
  return r.modifiedCount === 1;
}
async function releaseCouponUse(code) {
  const mdb = await db.getDB();
  await mdb.collection('coupons').updateOne({ code }, { $inc: { used_count: -1 } });
}

// A bell message in the student's account (best effort, never stops the page).
function notifyCustomer(customerId, message, link) {
  return db.insertOne('notifications', { customer_id: String(customerId), message, link, read: false })
    .catch(err => console.error('[courses] in-app notification failed:', err.message));
}

// "Your live class" lines for an email.
function batchLines(batch) {
  if (!batch) return '';
  const where = batch.mode === 'in_person'
    ? (batch.venue ? `<br>Venue: ${escapeHtml(batch.venue)}` : '')
    : (batch.meeting_link ? `<br>Join link: <a href="${escapeHtml(batch.meeting_link)}">${escapeHtml(batch.meeting_link)}</a>` : '');
  return `<p><b>Your live class:</b> ${escapeHtml(batch.title || '')}<br>${escapeHtml([batch.mode === 'in_person' ? 'In person · Hyderabad' : 'Live online', dateRange(batch.start_date, batch.end_date), batch.schedule_text].filter(Boolean).join(' · '))}${where}</p>`;
}

// Flips an enrolment to paid (once, even if the webhook and the return page both arrive) and emails the student + you.
// Returns true only for the call that really did the flip.
async function markEnrollmentPaid(enrollment, { siteName, siteUrl }) {
  if (!enrollment || enrollment.status === 'paid') return false;
  const mdb = await db.getDB();
  const oid = new db.ObjectId(String(enrollment._id || enrollment.id));
  const flip = await mdb.collection('course_enrollments').updateOne({ _id: oid, status: { $ne: 'paid' } }, { $set: { status: 'paid', paid_at: new Date().toISOString() } });
  if (flip.modifiedCount !== 1) return false;   // someone else already unlocked it

  // The coupon counts as used once the student has really paid (a link nobody pays does not burn a use).
  if (enrollment.coupon_code && !enrollment.coupon_counted) {
    await mdb.collection('coupons').updateOne({ code: enrollment.coupon_code }, { $inc: { used_count: 1 } });
  }

  const course = await db.findById('courses', enrollment.course_id);
  const customer = await db.findById('customers', enrollment.customer_id);
  if (!course || !customer) return true;
  const batch = enrollment.batch_id ? await db.findById('course_batches', enrollment.batch_id) : null;
  const url = `${siteUrl}/learn/${course.slug}`;
  mailer.sendMail({
    to: customer.email,
    subject: `You're enrolled in ${course.title}`,
    html: `<p>Hi ${escapeHtml(customer.name)},</p><p>Thank you! You now have full access to <b>${escapeHtml(course.title)}</b>.</p>${batchLines(batch)}<p><a href="${url}">Open your course</a> (log in with this email address).</p><p>— ${escapeHtml(siteName)}</p>`
  });
  notifyCustomer(enrollment.customer_id, `You're enrolled in ${course.title}.`, `/learn/${course.slug}`);
  if (process.env.NOTIFY_EMAIL) {
    const extra = [batch ? 'batch: ' + escapeHtml(batch.title || '') : '', enrollment.coupon_code ? 'coupon ' + escapeHtml(enrollment.coupon_code) : ''].filter(Boolean).join(', ');
    // Two students can hold a payment link for the last seat at the same time; the one who pays second is still enrolled, and you are told.
    let crowded = '';
    if (batch && batch.seats !== null && batch.seats !== undefined && batch.seats !== '' && Number.isFinite(Number(batch.seats))) {
      const taken = await db.count('course_enrollments', { course_id: String(enrollment.course_id), batch_id: String(batch._id), status: 'paid' });
      if (taken > Number(batch.seats)) crowded = `<p><b>Heads up:</b> this batch is now over its seat limit (${taken} paid for ${Number(batch.seats)} seats). Please contact the student, or move them to another batch.</p>`;
    }
    mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: 'New course enrolment',
      html: `<p><b>${escapeHtml(customer.name)}</b> (${escapeHtml(customer.email)}) enrolled in <b>${escapeHtml(course.title)}</b>${enrollment.amount ? ' — ' + inr(enrollment.amount) : ''}${extra ? ' (' + extra + ')' : ''}.</p>${crowded}` });
  }
  return true;
}

// Tells a student their sketch has feedback: an email plus a message in their account bell.
function notifySketchFeedback({ customer, course, text, siteName, siteUrl }) {
  if (!customer || !course) return;
  const link = `/learn/${course.slug}#sketches`;
  mailer.sendMail({
    to: customer.email,
    subject: `Feedback on your sketch · ${course.title}`,
    html: `<p>Hi ${escapeHtml(customer.name)},</p><p>Your artist has reviewed your practice sketch for <b>${escapeHtml(course.title)}</b>:</p><blockquote style="margin:12px 0;padding:10px 14px;border-left:3px solid #c9a24b;background:#faf6ef;">${escapeHtml(text).replace(/\n/g, '<br>')}</blockquote><p><a href="${siteUrl}${link}">See it with your sketch</a></p><p>— ${escapeHtml(siteName)}</p>`
  });
  notifyCustomer(customer._id || customer.id, `New feedback on your sketch in ${course.title}.`, link);
}

// A slug that no other course uses (course-name, course-name-2, ...).
async function uniqueSlug(title, ignoreId) {
  const base = slugify(title);
  let slug = base, n = 2;
  for (;;) {
    const hit = await db.findOne('courses', { slug });
    if (!hit || String(hit._id) === String(ignoreId)) return slug;
    slug = `${base}-${n++}`;
  }
}

module.exports = {
  // plain helpers
  prettyDate, dateRange, cleanDate, istToday, formatMinutes, priceAfterCoupon, parseAmount, lessonEmbedUrl,
  decorateBatch, sellState, progressFor, parseResources, resourcesToText, isImageUrl, summarizeEnrollments, decorate, MAX_RESOURCES,
  // database helpers
  loadBatchesFor, loadBatches, attachFacts, isEnrolled, claimCouponUse, releaseCouponUse, notifyCustomer,
  markEnrollmentPaid, notifySketchFeedback, uniqueSlug
};
