// Studio Academy extras: genuine student reviews (written by enrolled students, approved by the owner), the public certificate
// check page, attendance for live batches, and the admin course reports.
// The rules (names, averages, report numbers, certificate lookups) live in services/courses.js so they can be tested on their own.
const db = require('../db');
const mailer = require('../mailer');
const courseAccess = require('../services/courses');
const { trackLimiter } = require('../services/limiters');
const { ah, escapeHtml, requireAdmin, requireCustomer } = require('../services/helpers');

const sess = req => (req.session && req.session.customerId) || null;

module.exports = function registerAcademyExtras(app) {

  // ======================= Student: write a review =======================
  // Only a student with open access who has started the course (or a course with no lessons) can write one.
  // It stays hidden until the owner approves it. One review per student per course: writing again replaces it and asks for approval again.
  app.post('/learn/:slug/review', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const enrollment = await courseAccess.activeEnrollment(sess(req), course.id);
    if (!enrollment) return res.redirect(`/courses/${course.slug}`);
    const back = `/learn/${course.slug}`;
    const lessons = await db.find('course_lessons', { course_id: course.id });
    const done = new Set((enrollment.completed || []).map(String));
    if (lessons.length && !lessons.some(l => done.has(String(l._id)))) return res.redirect(`${back}?msg=reviewearly#review`);
    const rating = parseInt(req.body.rating, 10);
    const text = String(req.body.text || '').trim().slice(0, 600);
    if (!(rating >= 1 && rating <= 5) || text.length < 10) return res.redirect(`${back}?msg=reviewbad#review`);
    const customer = await db.findById('customers', sess(req));
    const fields = { rating, text, name: courseAccess.REVIEW_NAME(customer && customer.name), status: 'pending' };
    const mine = await db.findOne('course_reviews', { course_id: String(course.id), customer_id: String(sess(req)) });
    if (mine) await db.updateById('course_reviews', String(mine._id), fields);
    else await db.insertOne('course_reviews', { course_id: String(course.id), customer_id: String(sess(req)), ...fields });
    if (process.env.NOTIFY_EMAIL) {
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: 'New course review to approve',
        html: `<p><b>${escapeHtml(fields.name)}</b> reviewed <b>${escapeHtml(course.title)}</b> (${rating} of 5):</p><blockquote>${escapeHtml(text)}</blockquote><p>Approve it in Admin &rarr; Course Reviews.</p>` });
    }
    res.redirect(`${back}?msg=reviewok#review`);
  }));

  // ======================= Public: check a certificate =======================
  app.get('/verify-certificate', trackLimiter, ah(async (req, res) => {
    const typed = String(req.query.number || '').trim();
    if (typed) return res.redirect('/verify-certificate/' + encodeURIComponent(typed.toUpperCase().slice(0, 20)));
    res.render('verify-certificate', { number: '', cert: null, checked: false });
  }));
  app.get('/verify-certificate/:number', trackLimiter, ah(async (req, res) => {
    const cert = await courseAccess.findCertificate(req.params.number);
    res.status(cert ? 200 : 404).render('verify-certificate', { number: String(req.params.number || '').slice(0, 20).toUpperCase(), cert, checked: true });
  }));

  // ======================= Admin: approve reviews =======================
  const REVIEW_FILTERS = ['pending', 'approved', 'hidden', 'all'];
  app.get('/admin/course-reviews', requireAdmin, ah(async (req, res) => {
    const filter = REVIEW_FILTERS.includes(req.query.filter) ? req.query.filter : 'pending';
    const all = db.normalize(await db.find('course_reviews', {}, { created_at: -1 }));
    const courses = db.normalize(await db.find('courses', {}));
    const title = Object.fromEntries(courses.map(c => [c.id, c.title]));
    const counts = { pending: 0, approved: 0, hidden: 0, all: all.length };
    all.forEach(r => { counts[r.status === 'approved' ? 'approved' : r.status === 'hidden' ? 'hidden' : 'pending'] += 1; });
    const rows = all.filter(r => filter === 'all' || (filter === 'approved' ? r.status === 'approved' : filter === 'hidden' ? r.status === 'hidden' : (r.status !== 'approved' && r.status !== 'hidden')))
      .map(r => ({ ...r, course_title: title[r.course_id] || 'Deleted course' }));
    res.render('admin/course-reviews', { rows, filter, counts });
  }));
  const setReview = (status) => ah(async (req, res) => {
    const filter = REVIEW_FILTERS.includes(req.body.filter) ? req.body.filter : 'pending';
    const r = await db.findById('course_reviews', req.params.id);
    if (r) await db.updateById('course_reviews', req.params.id, { status });
    res.redirect('/admin/course-reviews?filter=' + filter);
  });
  app.post('/admin/course-reviews/:id/approve', requireAdmin, setReview('approved'));
  app.post('/admin/course-reviews/:id/hide', requireAdmin, setReview('hidden'));
  app.post('/admin/course-reviews/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('course_reviews', req.params.id);
    res.redirect('/admin/course-reviews?filter=' + (REVIEW_FILTERS.includes(req.body.filter) ? req.body.filter : 'pending'));
  }));

  // ======================= Admin: attendance for a live batch =======================
  const paidOfBatch = async (courseId, batchId) => {
    const rows = await db.find('course_enrollments', { course_id: String(courseId), batch_id: String(batchId), status: 'paid' }, { created_at: 1 });
    const seen = new Set(), out = [];
    for (const e of rows) {
      const id = String(e.customer_id);
      if (seen.has(id)) continue;
      seen.add(id);
      const c = db.normalize(await db.findById('customers', id));
      out.push({ id, name: c ? c.name : 'Student', email: c ? c.email : '' });
    }
    return out;
  };
  app.get('/admin/courses/:id/attendance', requireAdmin, ah(async (req, res, next) => {
    const course = db.normalize(await db.findById('courses', req.params.id));
    if (!course) return next();
    const batches = db.normalize(await db.find('course_batches', { course_id: course.id }, { start_date: 1 }));
    const today = courseAccess.istToday();
    // Which batch to show first: the one chosen, else the one running today, else the one that started most recently, else the first.
    const running = batches.find(b => b.start_date && b.start_date <= today && (!b.end_date || b.end_date >= today));
    const started = batches.filter(b => b.start_date && b.start_date <= today).sort((a, b) => String(b.start_date).localeCompare(String(a.start_date)))[0];
    const batch = batches.find(b => b.id === String(req.query.batch || '')) || running || started || batches[0] || null;
    const date = courseAccess.cleanDate(req.query.date) || today;
    let students = [], sessions = [], record = null;
    if (batch) {
      students = await paidOfBatch(course.id, batch.id);
      sessions = await db.find('course_attendance', { batch_id: batch.id }, { date: -1 });
      record = sessions.find(x => x.date === date) || null;
      students.forEach(st => { const sum = courseAccess.attendanceSummary(sessions, st.id); st.present = sum.present; st.held = sum.held; st.here = !!(record && (record.present || []).map(String).includes(st.id)); });
    }
    res.render('admin/course-attendance', { course, batches, batch, students, sessions, date, today, saved: !!record, msg: req.query.msg || '' });
  }));
  app.post('/admin/courses/:id/attendance', requireAdmin, ah(async (req, res, next) => {
    const course = db.normalize(await db.findById('courses', req.params.id));
    if (!course) return next();
    const batch = db.normalize(await db.findById('course_batches', String(req.body.batch_id || '')));
    const date = courseAccess.cleanDate(req.body.date);
    const base = `/admin/courses/${course.id}/attendance`;
    if (!batch || String(batch.course_id) !== String(course.id)) return res.redirect(base);
    if (!date || date > courseAccess.istToday()) return res.redirect(`${base}?batch=${batch.id}&msg=baddate`);
    const allowed = new Set((await paidOfBatch(course.id, batch.id)).map(x => x.id));
    const present = [...new Set([].concat(req.body.present || []).map(String))].filter(id => allowed.has(id));
    const existing = await db.findOne('course_attendance', { batch_id: batch.id, date });
    const row = { present, marked_at: new Date().toISOString() };
    if (existing) await db.updateById('course_attendance', String(existing._id), row);
    else await db.insertOne('course_attendance', { course_id: course.id, batch_id: batch.id, date, ...row });
    res.redirect(`${base}?batch=${batch.id}&date=${date}&msg=saved`);
  }));

  // ======================= Admin: course reports =======================
  app.get('/admin/course-reports', requireAdmin, ah(async (req, res) => {
    const [courses, enrollments, reviews] = await Promise.all([
      db.normalize(await db.find('courses', {}, { created_at: -1 })),
      db.find('course_enrollments', {}),
      db.find('course_reviews', {})
    ]);
    res.render('admin/course-reports', { report: courseAccess.buildCourseReport({ courses, enrollments, reviews, months: 12 }) });
  }));
};
