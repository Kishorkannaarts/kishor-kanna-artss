// Studio Academy helpers shared by the website routes, the Razorpay webhook and the tests.
//
// The plain functions at the top (prices, dates, seats, progress, download lines) do no database work,
// so they can be tested on their own. The functions further down read and write the database.
const db = require('../db');
const mailer = require('../mailer');
const { escapeHtml, slugify } = require('./helpers');
const { inr } = require('./money');
const { button: emailButton } = require('./email-links');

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
  const out = {}, seen = new Set();
  (enrols || []).forEach(e => {
    const k = String(e.course_id);
    const s = out[k] || (out[k] = { students: 0, income: 0, completed: 0, to_review: 0, pending: 0 });
    if (e.status === 'paid') {
      const who = e.customer_id ? k + ':' + e.customer_id : '';
      if (!who || !seen.has(who)) s.students += 1;      // a student who renewed after their access ended counts once
      if (who) seen.add(who);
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
  c.category = COURSE_CATEGORIES.includes(c.category) ? c.category : '';
  c.materials_list = parseLines(c.materials, 15, 120);
  c.faqs = parseFaqs(c.faqs_text);
  c.access_text = accessLabel(c.access_days);
  c.lifetime = !(Number(c.access_days) > 0);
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
  return !!(await activeEnrollment(customerId, courseId));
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
  const venue = batch.mode === 'in_person' && batch.venue ? `<br>Venue: ${escapeHtml(batch.venue)}` : '';
  const join = batch.mode !== 'in_person' && batch.meeting_link ? emailButton(batch.meeting_link, 'Join the live class') : '';
  return `<p><b>Your live class:</b> ${escapeHtml(batch.title || '')}<br>${escapeHtml([batch.mode === 'in_person' ? 'In person · Hyderabad' : 'Live online', dateRange(batch.start_date, batch.end_date), batch.schedule_text].filter(Boolean).join(' · '))}${venue}</p>${join}`;
}

// Flips an enrolment to paid (once, even if the webhook and the return page both arrive) and emails the student + you.
// Returns true only for the call that really did the flip.
async function markEnrollmentPaid(enrollment, { siteName, siteUrl }) {
  if (!enrollment || enrollment.status === 'paid') return false;
  const mdb = await db.getDB();
  const oid = new db.ObjectId(String(enrollment._id || enrollment.id));
  const course = await db.findById('courses', enrollment.course_id);
  const stamp = { status: 'paid', paid_at: new Date().toISOString() };
  if (course && Number(course.access_days) > 0) stamp.access_until = accessUntil(course.access_days);   // limited access: counted from the day of payment
  const flip = await mdb.collection('course_enrollments').updateOne({ _id: oid, status: { $ne: 'paid' } }, { $set: stamp });
  if (flip.modifiedCount !== 1) return false;   // someone else already unlocked it

  // A student coming back after their access ended keeps their progress, sketches and finish date.
  const olds = (await db.find('course_enrollments', { customer_id: String(enrollment.customer_id), course_id: String(enrollment.course_id), status: 'paid' }))
    .filter(r => String(r._id) !== String(oid));
  if (olds.length) {
    const done = [...new Set(olds.flatMap(r => (r.completed || []).map(String)))];
    const subs = olds.flatMap(r => r.submissions || []).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const last = olds.map(r => r.last_lesson_id).filter(Boolean).pop();
    const finished = olds.map(r => r.completed_at).filter(Boolean).sort()[0];
    const keep = {};
    if (done.length) keep.completed = done;
    if (subs.length) keep.submissions = subs;
    if (last) keep.last_lesson_id = last;
    if (finished) keep.completed_at = finished;
    if (Object.keys(keep).length) await mdb.collection('course_enrollments').updateOne({ _id: oid }, { $set: keep });
  }

  // The coupon counts as used once the student has really paid (a link nobody pays does not burn a use).
  if (enrollment.coupon_code && !enrollment.coupon_counted) {
    await mdb.collection('coupons').updateOne({ code: enrollment.coupon_code }, { $inc: { used_count: 1 } });
  }

  const customer = await db.findById('customers', enrollment.customer_id);
  if (!course || !customer) return true;
  const batch = enrollment.batch_id ? await db.findById('course_batches', enrollment.batch_id) : null;
  const url = `${siteUrl}/learn/${course.slug}`;
  mailer.sendMail({
    to: customer.email,
    subject: `You're enrolled in ${course.title}`,
    html: `<p>Hi ${escapeHtml(customer.name)},</p><p>Thank you! You now have full access to <b>${escapeHtml(course.title)}</b>.</p>${batchLines(batch)}${emailButton(url, 'Open your course')}<p>Log in with this email address.</p><p>— ${escapeHtml(siteName)}</p>`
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
    html: `<p>Hi ${escapeHtml(customer.name)},</p><p>Your artist has reviewed your practice sketch for <b>${escapeHtml(course.title)}</b>:</p><blockquote style="margin:12px 0;padding:10px 14px;border-left:3px solid #c9a24b;background:#faf6ef;">${escapeHtml(text).replace(/\n/g, '<br>')}</blockquote>${emailButton(siteUrl + link, 'See it with your sketch')}<p>— ${escapeHtml(siteName)}</p>`
  });
  notifyCustomer(customer._id || customer.id, `New feedback on your sketch in ${course.title}.`, link);
}

// ============================ Course details added for the academy upgrade ============================

// The art style a course teaches (the admin picks one). Used to link artwork pages and course pages.
const COURSE_CATEGORIES = ['Graphite', 'Charcoal', 'Watercolour', 'Canvas', 'Other'];

// One item per line (materials needed): trimmed, blank lines dropped.
function parseLines(text, max, maxLen) {
  return String(text || '').split(/\r?\n/).map(x => x.trim().slice(0, maxLen || 160)).filter(Boolean).slice(0, max || 15);
}

// FAQs are typed one per line as:  Question | Answer   (at most 12)
function parseFaqs(text) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach(raw => {
    const line = raw.trim(), bar = line.indexOf('|');
    if (bar < 1 || out.length >= 12) return;
    const q = line.slice(0, bar).trim().slice(0, 200), a = line.slice(bar + 1).trim().slice(0, 800);
    if (q && a) out.push({ q, a });
  });
  return out;
}

// Access period in days: blank or 0 = lifetime.
function parseAccessDays(v) { const n = parseAmount(v); return n && n > 0 ? Math.min(n, 3650) : null; }
function accessLabel(days) {
  const n = Number(days) > 0 ? Math.round(Number(days)) : 0;
  if (!n) return 'Lifetime access';
  if (n % 365 === 0) { const y = n / 365; return `${y} year${y === 1 ? '' : 's'} of access`; }
  if (n % 30 === 0) { const m = n / 30; return `${m} month${m === 1 ? '' : 's'} of access`; }
  return `${n} day${n === 1 ? '' : 's'} of access`;
}
function addDays(ymd, days) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
// The last day a student can still open the course (null = lifetime), counted from the day they paid.
const accessUntil = (days, from) => (Number(days) > 0 ? addDays(from || istToday(), Math.round(Number(days))) : null);
// A paid enrolment is open through the end of its last day.
const isOpen = (e, today) => !!e && e.status === 'paid' && !(e.access_until && e.access_until < (today || istToday()));
// Of one student's paid enrolments for a course: the open one that lasts longest (lifetime first), or null.
function pickOpen(rows, today) {
  const open = (rows || []).filter(e => isOpen(e, today));
  const key = e => e.access_until || '9999-12-31';
  return open.length ? open.sort((a, b) => key(b).localeCompare(key(a)))[0] : null;
}
// The student's open enrolment for a course, or null (never enrolled, not paid yet, or the access period has ended).
async function activeEnrollment(customerId, courseId, today) {
  if (!customerId) return null;
  return pickOpen(await db.find('course_enrollments', { customer_id: String(customerId), course_id: String(courseId), status: 'paid' }), today);
}

// Which course an artwork belongs to, from its art type name ('Charcoal Pencil Art' -> Charcoal). '' when unsure.
function categoryFromArtText(text) {
  const t = String(text || '').toLowerCase();
  if (/charcoal/.test(t)) return 'Charcoal';
  if (/water\s*-?\s*colou?r/.test(t)) return 'Watercolour';
  if (/canvas|acrylic|oil/.test(t)) return 'Canvas';
  if (/graphite|pencil|sketch|pen\b/.test(t)) return 'Graphite';
  return '';
}

// ---- genuine student reviews: only enrolled students write them, the owner approves each one
const REVIEW_NAME = (full) => { const p = String(full || 'Student').trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0].toUpperCase()}.` : p[0]; };
function reviewSummary(rows) {
  const list = rows || [];
  const n = list.length;
  const avg = n ? Math.round(list.reduce((a, r) => a + (Number(r.rating) || 0), 0) / n * 10) / 10 : 0;
  return { count: n, average: avg };
}
async function loadApprovedReviews(courseId) {
  return db.normalize(await db.find('course_reviews', { course_id: String(courseId), status: 'approved' }, { created_at: -1 })).slice(0, 500);
}

// ---- certificates: every certificate gets a stored record, so it can be checked on a public page
const certNumber = (enrollmentId) => 'KKA-' + String(enrollmentId).slice(-8).toUpperCase();
async function issueCertificate({ enrollment, course, customer }) {
  const number = certNumber(enrollment._id);
  const fields = { student_name: (customer && customer.name) || 'Student', course_title: course.title, course_id: String(course._id || course.id), completed_at: enrollment.completed_at || new Date().toISOString() };
  const rec = await db.findOne('course_certificates', { number });
  if (rec) {
    if (rec.student_name !== fields.student_name || rec.course_title !== fields.course_title) await db.updateById('course_certificates', String(rec._id), fields);
    return { ...rec, ...fields, number };
  }
  try {
    const made = await db.insertOne('course_certificates', { number, enrollment_id: String(enrollment._id), customer_id: String(enrollment.customer_id), ...fields, issued_at: new Date().toISOString() });
    return { ...made, number };
  } catch (e) {
    // Two page loads at the same moment: the other one saved it first. Use that record.
    const again = await db.findOne('course_certificates', { number });
    if (again) return { ...again, ...fields, number };
    throw e;
  }
}
// Looks a certificate number up. Certificates printed before this page existed are found through the finished enrolment.
async function findCertificate(input) {
  const number = String(input || '').trim().toUpperCase();
  if (!/^KKA-[0-9A-F]{8}$/.test(number)) return null;
  const rec = await db.findOne('course_certificates', { number });
  if (rec) return rec;
  const rows = await db.find('course_enrollments', { status: 'paid', completed_at: { $exists: true } }, { created_at: -1 }, 5000);
  const e = rows.find(r => certNumber(r._id) === number);
  if (!e) return null;
  const course = await db.findById('courses', e.course_id);
  const customer = await db.findById('customers', e.customer_id);
  if (!course) return null;
  return issueCertificate({ enrollment: e, course, customer });
}

// ---- linking artwork and courses
// The artist's finished work in one art style (Our Portfolio photos first, then shop artworks), shown on a course page.
async function showcaseFor(category, limit) {
  const max = limit || 6;
  if (!category || category === 'Other') return [];
  const out = [];
  const take = (rows, hrefOf, imgOf) => rows.forEach(r => {
    if (out.length < max && categoryFromArtText(r.category) === category && imgOf(r)) out.push({ title: r.title || r.category || 'Artwork', image: imgOf(r), href: hrefOf(r) });
  });
  take(db.normalize(await db.find('portfolio_items', {}, { created_at: -1 }, 150)), r => `/our-portfolio/${r.id}`, r => r.image_url);
  if (out.length < max) take(db.normalize(await db.find('artworks', {}, { created_at: -1 }, 150)), r => `/portfolio/${r.id}`, r => r.image);
  return out;
}

// The course an artwork page points to: a published course teaching the same art style (one that can be bought now comes first).
async function courseForArt(artText) {
  const category = categoryFromArtText(artText);
  if (!category) return null;
  const rows = db.normalize(await db.find('courses', { status: 'published', category }, { created_at: -1 })).map(decorate);
  if (!rows.length) return null;
  await attachFacts(rows);
  const pick = rows.find(c => c.sellable) || rows[0];
  return { category, count: rows.length, title: pick.title, slug: pick.slug, price: pick.display_price || '', level: pick.level || '' };
}

// ---- attendance and reports
const istMonth = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t + 330 * 60 * 1000).toISOString().slice(0, 7) : ''; };
// { held, present } for one student in one batch. `sessions` are the saved attendance days of that batch.
function attendanceSummary(sessions, customerId) {
  const list = sessions || [];
  return { held: list.length, present: list.filter(x => (x.present || []).map(String).includes(String(customerId))).length };
}
// The numbers on the admin Course Reports page. Pure: give it the rows, get the table.
//   students = different people who have paid (a renewal is not a second student); income = every paid rupee.
function buildCourseReport({ courses, enrollments, reviews, months, now }) {
  const nowIso = now || new Date().toISOString();
  const rows = (courses || []).map(c => {
    const mine = (enrollments || []).filter(e => String(e.course_id) === String(c.id || c._id));
    const paid = mine.filter(e => e.status === 'paid');
    const people = new Set(paid.map(e => String(e.customer_id)));
    const finished = new Set(paid.filter(e => e.completed_at).map(e => String(e.customer_id)));
    const rv = reviewSummary((reviews || []).filter(r => String(r.course_id) === String(c.id || c._id) && r.status === 'approved'));
    return {
      id: String(c.id || c._id), title: c.title, status: c.status,
      students: people.size, income: paid.reduce((a, e) => a + (Number(e.amount) || 0), 0), pending: mine.length - paid.length,
      completed: finished.size, completionPct: people.size ? Math.round(finished.size / people.size * 100) : 0,
      reviews: rv.count, rating: rv.average
    };
  });
  const n = Math.max(1, Math.min(24, months || 12));
  const nowMonth = istMonth(nowIso);
  const monthly = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(nowMonth + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - i);
    const key = d.toISOString().slice(0, 7);
    monthly.push({ month: key, label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`, income: 0, enrolments: 0 });
  }
  (enrollments || []).filter(e => e.status === 'paid').forEach(e => {
    const m = monthly.find(x => x.month === istMonth(e.paid_at || e.created_at));
    if (m) { m.income += Number(e.amount) || 0; m.enrolments += 1; }
  });
  const totals = { students: new Set((enrollments || []).filter(e => e.status === 'paid').map(e => String(e.customer_id))).size, income: rows.reduce((a, r) => a + r.income, 0), pending: rows.reduce((a, r) => a + r.pending, 0) };
  return { rows, monthly, totals };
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

// ================================================================== Academy pages (hub, art-style landing pages, workshops, homepage)
// One landing page per art style, plus one for beginners. A landing page exists ONLY while at least one published course fits it.
const LANDINGS = {
  'graphite-art': { category: 'Graphite', name: 'Graphite', title: 'Pencil Portrait Drawing Course Online', h1: 'Pencil Portrait Drawing Course',
    intro: 'Learn realistic graphite pencil portraits step by step: proportions, light and shadow, and smooth skin tones, taught by the artist.',
    description: 'Learn pencil portrait drawing with structured lessons, practical exercises and feedback from the artist. See the course, price and what you will learn.' },
  'charcoal-art': { category: 'Charcoal', name: 'Charcoal', title: 'Charcoal Drawing Classes Online', h1: 'Charcoal Drawing Classes',
    intro: 'Bold, dramatic charcoal portraits. Learn to build deep darks, soft edges and strong contrast, one lesson at a time.',
    description: 'Charcoal drawing classes with structured lessons and guidance from the artist. See the course, price and what you will learn.' },
  'watercolour-art': { category: 'Watercolour', name: 'Watercolour', title: 'Watercolour Painting Course', h1: 'Watercolour Painting Course',
    intro: 'Learn to control water and pigment: layering, blending and colour mixing for portraits and everyday subjects.',
    description: 'Watercolour painting course with structured lessons and guidance from the artist. See the course, price and what you will learn.' },
  'canvas-art': { category: 'Canvas', name: 'Canvas', title: 'Canvas Painting Classes', h1: 'Canvas Painting Classes',
    intro: 'Paint on canvas with confidence: planning the composition, mixing colour and finishing a piece you are proud to display.',
    description: 'Canvas painting classes with structured lessons and guidance from the artist. See the course, price and what you will learn.' },
  'beginners': { level: 'Beginner', name: 'Beginners', title: 'Drawing Classes for Beginners', h1: 'Drawing Classes for Beginners',
    intro: 'Never drawn before? These courses start from the very basics and go slowly, with clear steps you can follow at your own pace.',
    description: 'Drawing classes for beginners: start from the basics with structured lessons and guidance from the artist.' }
};
const LANDING_OF_CATEGORY = { Graphite: 'graphite-art', Charcoal: 'charcoal-art', Watercolour: 'watercolour-art', Canvas: 'canvas-art' };

// Every published course, with lessons, batches and prices filled in. Meeting links are removed: this is for public pages.
async function publishedCourses(today = istToday()) {
  const rows = db.normalize(await db.find('courses', { status: 'published' }, { created_at: -1 })).map(decorate);
  await attachFacts(rows, today);
  rows.forEach(c => {
    const strip = ({ meeting_link, ...rest }) => rest;
    c.batches = c.batches.map(strip);
    c.open_batches = c.open_batches.map(strip);
  });
  return rows;
}

// The page a landing address shows, or null when the address is not a landing page or no published course fits it.
function landingFor(slug, courses) {
  const def = LANDINGS[String(slug || '')];
  if (!def) return null;
  const list = (courses || []).filter(c => def.category ? c.category === def.category : (def.level ? c.level === def.level : false));
  return list.length ? Object.assign({ slug }, def, { courses: list }) : null;
}

// "Choose your learning journey": one card per art style that has a published course.
function journeyCards(courses) {
  const out = [];
  COURSE_CATEGORIES.filter(cat => LANDING_OF_CATEGORY[cat]).forEach(cat => {
    const list = (courses || []).filter(c => c.category === cat);
    if (!list.length) return;
    const prices = list.map(c => (c.buyable ? Number(c.price_amount) : NaN)).filter(n => Number.isFinite(n) && n > 0);
    const withPic = list.find(c => c.thumbnail_url);
    out.push({
      category: cat, slug: LANDING_OF_CATEGORY[cat], href: '/courses/' + LANDING_OF_CATEGORY[cat], count: list.length,
      from: prices.length ? Math.min.apply(null, prices) : null, image: withPic ? withPic.thumbnail_url : '',
      live: list.some(c => c.is_live), level: list.length === 1 ? list[0].level : ''
    });
  });
  return out;
}

// Live and in-person batches that have not finished, soonest first. Used by /workshops and the homepage.
function upcomingWorkshops(courses, limit) {
  const rows = [];
  (courses || []).filter(c => c.is_live).forEach(c => {
    (c.batches || []).filter(b => b.upcoming && !b.closed).forEach(b => rows.push({
      course_id: c.id, course_title: c.title, course_slug: c.slug, thumbnail_url: c.thumbnail_url || '', price: c.display_price || '',
      level: c.level || '', category: c.category || '', batch_title: b.title || '', start_date: b.start_date || '', when: b.when || '',
      mode_label: b.mode_label, is_online: b.is_online, venue: b.venue || '', schedule_text: b.schedule_text || '',
      seats_left: b.seats_left, open: b.open, full: b.full
    }));
  });
  rows.sort((a, b) => String(a.start_date || '9999').localeCompare(String(b.start_date || '9999')));
  return limit ? rows.slice(0, limit) : rows;
}

// Everything the two homepage sections need. Nothing at all when Courses are switched off.
async function homeAcademy(settings) {
  if (!settings || settings.courses_enabled !== 'on') return { journey: [], workshops: [], total: 0 };
  const courses = await publishedCourses();
  return { journey: journeyCards(courses), workshops: upcomingWorkshops(courses, 3), total: courses.length };
}

// ---------- Student artwork: shown on the website only with the student's permission, and only after the owner approves it ----------
// A sketch lives on the student's enrolment (submissions[]). `share: true` is the student's permission. When the owner approves it,
// a copy is kept in `student_works` (the only thing the public pages read), so withdrawing or hiding just deletes that copy.
const workKey = (enrolId, at) => String(enrolId) + ':' + String(at);
// 'off' no permission given; 'waiting' permission given and the owner has not decided; 'live' shown on the website; 'hidden' the owner chose not to show it
function shareState(sb) {
  if (!sb || sb.share !== true) return 'off';
  if (sb.show === true) return 'live';
  if (sb.hidden === true) return 'hidden';
  return 'waiting';
}
// Approved student work, newest first. Work of a course that is no longer published is not shown.
async function studentWorks(opts) {
  const o = opts || {};
  const q = { status: 'live' };
  if (o.courseId) q.course_id = String(o.courseId);
  let rows = db.normalize(await db.find('student_works', q, { approved_at: -1 }));
  if (!rows.length) return [];
  const courses = db.normalize(await db.find('courses', { status: 'published' }));
  const byId = Object.fromEntries(courses.map(c => [String(c.id), c]));
  rows = rows.filter(r => byId[String(r.course_id)] && r.image_url);
  if (o.limit) rows = rows.slice(0, o.limit);
  return rows.map(r => ({ id: r.id, image: r.image_url, name: r.student_name || 'Student', note: r.note || '', course_title: byId[String(r.course_id)].title, course_slug: byId[String(r.course_id)].slug, approved_at: r.approved_at || '' }));
}
// What the homepage section needs. Nothing at all while Courses are switched off.
async function homeStudents(settings) {
  if (!settings || settings.courses_enabled !== 'on') return { works: [], total: 0 };
  const all = await studentWorks();
  return { works: all.slice(0, 8), total: all.length };
}
// Stop showing one sketch (the student withdrew, or the owner hid it).
async function removeStudentWork(enrolId, at) {
  const rows = await db.find('student_works', { key: workKey(enrolId, at) });
  for (const r of rows) await db.deleteById('student_works', String(r._id));
}

module.exports = {
  // plain helpers
  prettyDate, dateRange, cleanDate, istToday, formatMinutes, priceAfterCoupon, parseAmount, lessonEmbedUrl,
  decorateBatch, sellState, progressFor, parseResources, resourcesToText, isImageUrl, summarizeEnrollments, decorate, MAX_RESOURCES,
  // database helpers
  loadBatchesFor, loadBatches, attachFacts, isEnrolled, claimCouponUse, releaseCouponUse, notifyCustomer,
  markEnrollmentPaid, notifySketchFeedback, uniqueSlug,
  // course details, access period, reviews, certificates (academy upgrade)
  COURSE_CATEGORIES, parseLines, parseFaqs, parseAccessDays, accessLabel, accessUntil, isOpen, pickOpen, activeEnrollment,
  categoryFromArtText, REVIEW_NAME, reviewSummary, loadApprovedReviews, certNumber, issueCertificate, findCertificate,
  showcaseFor, courseForArt, attendanceSummary, buildCourseReport, istMonth,
  // academy pages
  LANDINGS, LANDING_OF_CATEGORY, publishedCourses, landingFor, journeyCards, upcomingWorkshops, homeAcademy,
  // student artwork
  workKey, shareState, studentWorks, homeStudents, removeStudentWork
};
