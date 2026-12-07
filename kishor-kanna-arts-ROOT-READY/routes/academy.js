// Studio Academy: public Courses pages, paid enrolment (Razorpay), student player,
// waitlist, and the admin course / lesson / student manager
const db = require('../db');
const mailer = require('../mailer');
const razorpay = require('../razorpay');
const { loginLimiter } = require('../services/limiters');
const courseAccess = require('../services/courses');
const { inr } = require('../services/money');   // one money style on every page: ₹2,999
const { COURSE_TRACKS, ah, csrfCheck, escapeHtml, isSpamBot, memoryUpload, requireAdmin, requireCustomer, slugify, uploadImage } = require('../services/helpers');

const LEVELS = ['All levels', 'Beginner', 'Intermediate', 'Advanced'];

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

async function uniqueSlug(title, ignoreId) {
  const base = slugify(title);
  let slug = base, n = 2;
  for (;;) {
    const hit = await db.findOne('courses', { slug });
    if (!hit || String(hit._id) === String(ignoreId)) return slug;
    slug = `${base}-${n++}`;
  }
}

// price_amount: blank = not on sale yet (waitlist), 0 = free, >0 = paid in rupees.
function parseAmount(v) {
  const s = String(v == null ? '' : v).replace(/[^0-9]/g, '');
  return s === '' ? null : parseInt(s, 10);
}

function decorate(c) {
  const amt = c.price_amount;
  c.buyable = amt !== null && amt !== undefined;
  c.display_price = c.buyable
    ? (amt > 0 ? inr(amt) : 'Free')
    : (/^\d[\d,]*$/.test(String(c.price || '').trim()) ? inr(c.price) : (c.price || ''));
  c.points = String(c.learn_points || '').split('\n').map(x => x.trim()).filter(Boolean).slice(0, 12);
  c.trailer_embed = lessonEmbedUrl(c.trailer_url);
  return c;
}

// Course fields shared by the admin add + update forms
function courseFields(body, track) {
  return {
    summary: String(body.summary || '').trim().slice(0, 300),
    description: String(body.description || '').trim().slice(0, 5000),
    price_amount: parseAmount(body.price_amount),
    level: LEVELS.includes(body.level) ? body.level : 'All levels',
    trailer_url: lessonEmbedUrl(body.trailer_url) ? String(body.trailer_url).trim() : '',
    learn_points: String(body.learn_points || '').trim().slice(0, 1500),
    track
  };
}

async function loadPublishedCourses() {
  const courses = db.normalize(await db.find('courses', { status: 'published' }, { created_at: -1 }));
  for (const c of courses) { decorate(c); c.lesson_count = await db.count('course_lessons', { course_id: c.id }); }
  return courses;
}

const sess = req => (req.session && req.session.customerId) || null;
const getEnrollment = (customerId, courseId) => db.findOne('course_enrollments', { customer_id: String(customerId), course_id: String(courseId), status: 'paid' });

module.exports = function registerAcademyRoutes(app) {

  app.locals.COURSE_TRACKS = COURSE_TRACKS;
  app.locals.COURSE_LEVELS = LEVELS;

  // ======================= Public =======================
  app.get('/courses', ah(async (req, res) => {
    res.render('courses', { submitted: false, error: null, courses: await loadPublishedCourses() });
  }));

  app.get('/courses/:slug', ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug, status: 'published' }));
    if (!course) return next();
    decorate(course);
    const enrolled = await courseAccess.isEnrolled(sess(req), course.id);
    const lessons = db.normalize(await db.find('course_lessons', { course_id: course.id }, { position: 1, created_at: 1 }))
      // Video links of locked lessons are never sent to the browser.
      .map(l => ({ id: l.id, title: l.title, description: l.description, is_free: !!l.is_free, embed: (enrolled || l.is_free) ? l.embed_url : null }));
    res.render('course-detail', { course, lessons, enrolled, loggedIn: !!sess(req), flash: req.query.msg || '' });
  }));

  app.post('/courses/waitlist', loginLimiter, ah(async (req, res) => {
    const courses = await loadPublishedCourses();
    if (isSpamBot(req)) return res.render('courses', { submitted: true, error: null, courses });
    const name = String(req.body.name || '').trim().slice(0, 100);
    const email = String(req.body.email || '').toLowerCase().trim();
    const whatsapp = String(req.body.whatsapp || '').replace(/[^\d+]/g, '').slice(0, 16);
    const track = COURSE_TRACKS.includes(req.body.track) ? req.body.track : COURSE_TRACKS[0];
    if (!name || !/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).render('courses', { submitted: false, error: 'Please enter your name and a valid email.', courses });
    }
    const mdb = await db.getDB();
    const existing = await mdb.collection('course_waitlist').findOne({ email });
    await mdb.collection('course_waitlist').updateOne(
      { email },
      { $set: { name, email, whatsapp, track, whatsapp_optin: !!whatsapp }, $setOnInsert: { created_at: new Date().toISOString() } },
      { upsert: true }
    );
    if (!existing) {
      const s = res.locals.settings;
      mailer.sendMail({ to: email, subject: `You're on the ${s.site_name} Academy waitlist`,
        html: `<p>Hi ${escapeHtml(name)},</p><p>Thank you for joining the priority waitlist for the <b>${escapeHtml(s.site_name)} Studio Academy</b>. You asked about: <b>${escapeHtml(track)}</b>.</p><p>We'll email you first when enrolment opens${whatsapp ? ' and message you on WhatsApp' : ''}.</p><p>— ${escapeHtml(s.site_name)}</p>` });
      if (process.env.NOTIFY_EMAIL) {
        mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: 'New Academy waitlist signup',
          html: `<p><b>${escapeHtml(name)}</b> (${escapeHtml(email)}${whatsapp ? ', ' + escapeHtml(whatsapp) : ''}) — ${escapeHtml(track)}</p>` });
      }
    }
    res.render('courses', { submitted: true, error: null, courses });
  }));

  // ======================= Enrolment / payment =======================
  app.post('/courses/:slug/enrol', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug, status: 'published' }));
    if (!course) return next();
    decorate(course);
    const back = `/courses/${course.slug}`;
    const customerId = sess(req);
    if (!course.buyable) return res.redirect(`${back}?msg=soon`);
    if (await courseAccess.isEnrolled(customerId, course.id)) return res.redirect(`/learn/${course.slug}`);

    // Free course: unlock straight away
    if (course.price_amount === 0) {
      await db.insertOne('course_enrollments', { customer_id: String(customerId), course_id: course.id, status: 'paid', amount: 0, method: 'free', paid_at: new Date().toISOString() });
      return res.redirect(`/learn/${course.slug}?welcome=1`);
    }

    if (!razorpay.isConfigured()) return res.redirect(`${back}?msg=nopay`);

    // Reuse an open payment link for the same price instead of creating duplicates
    let pending = await db.findOne('course_enrollments', { customer_id: String(customerId), course_id: course.id, status: 'pending' });
    if (pending && pending.payment_link_url && pending.amount === course.price_amount) return res.redirect(pending.payment_link_url);

    const customer = await db.findById('customers', customerId);
    const pendingId = pending ? String(pending._id) : (await db.insertOne('course_enrollments', { customer_id: String(customerId), course_id: course.id, status: 'pending', amount: course.price_amount, method: 'razorpay' })).id;
    try {
      const link = await razorpay.createPaymentLink({
        amount: course.price_amount,
        description: `Course: ${course.title}`,
        name: customer.name, phone: customer.phone || undefined, email: customer.email,
        referenceId: `course-${pendingId}`.slice(0, 40),
        callbackUrl: `${res.locals.siteUrl}/courses/${course.slug}/enrol/return`
      });
      await db.updateById('course_enrollments', pendingId, { amount: course.price_amount, payment_link_id: link.id, payment_link_url: link.short_url });
      return res.redirect(link.short_url);
    } catch (e) {
      console.error('[courses] payment link failed:', e.message);
      return res.redirect(`${back}?msg=nopay`);
    }
  }));

  // Razorpay sends the student back here after paying. We ask Razorpay directly
  // whether the link is paid, so access is granted even if the webhook is late.
  app.get('/courses/:slug/enrol/return', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const pending = await db.findOne('course_enrollments', { customer_id: String(sess(req)), course_id: course.id, status: 'pending' });
    if (pending && pending.payment_link_id) {
      const link = await razorpay.fetchPaymentLink(pending.payment_link_id).catch(() => null);
      if (link && link.status === 'paid') {
        await courseAccess.markEnrollmentPaid(pending, { siteName: res.locals.settings.site_name, siteUrl: res.locals.siteUrl });
        return res.redirect(`/learn/${course.slug}?welcome=1`);
      }
      return res.redirect(`/courses/${course.slug}?msg=pending`);
    }
    if (await courseAccess.isEnrolled(sess(req), course.id)) return res.redirect(`/learn/${course.slug}?welcome=1`);
    res.redirect(`/courses/${course.slug}`);
  }));

  // ======================= Student area =======================
  app.get('/account/courses', requireCustomer, ah(async (req, res) => {
    const enrols = db.normalize(await db.find('course_enrollments', { customer_id: String(sess(req)), status: 'paid' }, { created_at: -1 }));
    const courses = [];
    for (const e of enrols) {
      const c = db.normalize(await db.findById('courses', e.course_id));
      if (c) { decorate(c); c.lesson_count = await db.count('course_lessons', { course_id: c.id }); courses.push(c); }
    }
    res.render('account/my-courses', { courses });
  }));

  app.get('/learn/:slug', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    if (!(await courseAccess.isEnrolled(sess(req), course.id))) return res.redirect(`/courses/${course.slug}`);
    const lessons = db.normalize(await db.find('course_lessons', { course_id: course.id }, { position: 1, created_at: 1 }));
    const current = lessons.find(l => l.id === req.query.lesson) || lessons[0] || null;
    const enrollment = await getEnrollment(sess(req), course.id);
    const completed = (enrollment.completed || []).map(String);
    const done = lessons.filter(l => completed.includes(l.id)).length;
    res.render('learn', {
      course, lessons, current, welcome: !!req.query.welcome, msg: req.query.msg || '',
      completed, done, percent: lessons.length ? Math.round(done / lessons.length * 100) : 0,
      certificateReady: lessons.length > 0 && done === lessons.length,
      submissions: (enrollment.submissions || []).slice().reverse()
    });
  }));

  // Mark a lesson complete / not complete
  app.post('/learn/:slug/lessons/:lid/complete', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const enrollment = await getEnrollment(sess(req), course.id);
    if (!enrollment) return res.redirect(`/courses/${course.slug}`);
    const lessonsAll = await db.find('course_lessons', { course_id: course.id }, { position: 1, created_at: 1 });
    const ordered = db.normalize(lessonsAll);
    const idx = ordered.findIndex(l => l.id === req.params.lid);
    if (idx >= 0) {
      const mdb = await db.getDB();
      const col = mdb.collection('course_enrollments');
      await col.updateOne({ _id: enrollment._id }, req.body.undo ? { $pull: { completed: req.params.lid } } : { $addToSet: { completed: req.params.lid } });
      // Stamp the completion date when every lesson is finished (clear it if one is undone)
      const fresh = await col.findOne({ _id: enrollment._id });
      const doneAll = ordered.every(l => (fresh.completed || []).includes(l.id));
      if (doneAll && !fresh.completed_at) await col.updateOne({ _id: enrollment._id }, { $set: { completed_at: new Date().toISOString() } });
      if (!doneAll && fresh.completed_at) await col.updateOne({ _id: enrollment._id }, { $unset: { completed_at: '' } });
      if (!req.body.undo && ordered[idx + 1]) return res.redirect(`/learn/${course.slug}?lesson=${ordered[idx + 1].id}`);
    }
    res.redirect(`/learn/${course.slug}?lesson=${req.params.lid}`);
  }));

  // Student uploads a practice sketch for you to review
  app.post('/learn/:slug/submissions', requireCustomer, memoryUpload.single('sketch'), csrfCheck, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const enrollment = await getEnrollment(sess(req), course.id);
    if (!enrollment) return res.redirect(`/courses/${course.slug}`);
    const back = `/learn/${course.slug}`;
    if (!req.file) return res.redirect(`${back}?msg=nofile#sketches`);
    if ((enrollment.submissions || []).length >= 30) return res.redirect(`${back}?msg=toomany#sketches`);
    const url = await uploadImage(req.file, 'course-sketches');
    if (!url) return res.redirect(`${back}?msg=uploadfail#sketches`);
    const mdb = await db.getDB();
    await mdb.collection('course_enrollments').updateOne({ _id: enrollment._id }, { $push: { submissions: {
      url, note: String(req.body.note || '').trim().slice(0, 200), lesson_id: String(req.body.lesson_id || ''), created_at: new Date().toISOString()
    } } });
    if (process.env.NOTIFY_EMAIL) {
      const customer = await db.findById('customers', sess(req));
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: 'New student sketch submitted',
        html: `<p><b>${escapeHtml(customer ? customer.name : 'A student')}</b> uploaded a practice sketch for <b>${escapeHtml(course.title)}</b>.</p><p><a href="${url}">View sketch</a></p>` });
    }
    res.redirect(`${back}?msg=sketchok#sketches`);
  }));

  // Printable certificate, only after every lesson is marked complete
  app.get('/learn/:slug/certificate', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const enrollment = await getEnrollment(sess(req), course.id);
    if (!enrollment) return res.redirect(`/courses/${course.slug}`);
    const lessons = db.normalize(await db.find('course_lessons', { course_id: course.id }));
    const completed = (enrollment.completed || []).map(String);
    if (!lessons.length || !lessons.every(l => completed.includes(l.id))) return res.redirect(`/learn/${course.slug}`);
    const customer = await db.findById('customers', sess(req));
    res.render('certificate', {
      student: customer ? customer.name : 'Student', course,
      date: new Date(enrollment.completed_at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }),
      certId: 'KKA-' + String(enrollment._id).slice(-8).toUpperCase()
    });
  }));

  // ======================= Admin: waitlist =======================
  app.get('/admin/course-waitlist', requireAdmin, ah(async (req, res) => {
    res.render('admin/course-waitlist', { signups: db.normalize(await db.find('course_waitlist', {}, { created_at: -1 })) });
  }));

  // ======================= Admin: courses =======================
  app.get('/admin/courses', requireAdmin, ah(async (req, res) => {
    const courses = db.normalize(await db.find('courses', {}, { created_at: -1 })).map(decorate);
    const counts = {}, students = {};
    for (const c of courses) {
      counts[c.id] = await db.count('course_lessons', { course_id: c.id });
      students[c.id] = await db.count('course_enrollments', { course_id: c.id, status: 'paid' });
    }
    res.render('admin/courses', { courses, counts, students });
  }));

  app.post('/admin/courses/add', requireAdmin, memoryUpload.single('thumbnail'), csrfCheck, ah(async (req, res) => {
    const title = String(req.body.title || '').trim().slice(0, 120);
    if (!title) return res.redirect('/admin/courses');
    const thumb = await uploadImage(req.file, 'courses');
    const r = await db.insertOne('courses', {
      title, slug: await uniqueSlug(title), ...courseFields(req.body, COURSE_TRACKS.includes(req.body.track) ? req.body.track : ''),
      thumbnail_url: thumb || null,
      status: 'draft'
    });
    res.redirect(r && r.id ? `/admin/courses/${r.id}` : '/admin/courses');
  }));

  app.get('/admin/courses/:id', requireAdmin, ah(async (req, res, next) => {
    const course = db.normalize(await db.findById('courses', req.params.id));
    if (!course) return next();
    const lessons = db.normalize(await db.find('course_lessons', { course_id: course.id }, { position: 1, created_at: 1 }));
    res.render('admin/course-edit', { course, lessons, error: req.query.error || null });
  }));

  app.post('/admin/courses/:id/update', requireAdmin, memoryUpload.single('thumbnail'), csrfCheck, ah(async (req, res) => {
    const title = String(req.body.title || '').trim().slice(0, 120);
    if (!title) return res.redirect(`/admin/courses/${req.params.id}`);
    const set = {
      title, slug: await uniqueSlug(title, req.params.id),
      ...courseFields(req.body, COURSE_TRACKS.includes(req.body.track) ? req.body.track : ''),
      status: req.body.status === 'published' ? 'published' : 'draft'
    };
    const thumb = await uploadImage(req.file, 'courses');
    if (thumb) set.thumbnail_url = thumb;
    await db.updateById('courses', req.params.id, set);
    res.redirect(`/admin/courses/${req.params.id}`);
  }));

  app.post('/admin/courses/:id/delete', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    await mdb.collection('course_lessons').deleteMany({ course_id: req.params.id });
    await db.deleteById('courses', req.params.id);
    res.redirect('/admin/courses');
  }));

  // ======================= Admin: lessons =======================
  const lessonFields = body => ({
    title: String(body.title || '').trim().slice(0, 120) || 'Untitled lesson',
    description: String(body.description || '').trim().slice(0, 2000),
    video_url: String(body.video_url || '').trim(), embed_url: lessonEmbedUrl(body.video_url),
    is_free: body.is_free === 'on'
  });
  const badLink = (res, id) => res.redirect(`/admin/courses/${id}?error=` + encodeURIComponent('Use a YouTube, Vimeo or Google Drive video link.'));

  app.post('/admin/courses/:id/lessons/add', requireAdmin, ah(async (req, res) => {
    const f = lessonFields(req.body);
    if (!f.embed_url) return badLink(res, req.params.id);
    const existing = await db.count('course_lessons', { course_id: req.params.id });
    await db.insertOne('course_lessons', { course_id: req.params.id, ...f, position: parseInt(req.body.position) || existing + 1 });
    res.redirect(`/admin/courses/${req.params.id}`);
  }));

  app.post('/admin/courses/:id/lessons/:lid/update', requireAdmin, ah(async (req, res) => {
    const f = lessonFields(req.body);
    if (!f.embed_url) return badLink(res, req.params.id);
    await db.updateById('course_lessons', req.params.lid, { ...f, position: parseInt(req.body.position) || 1 });
    res.redirect(`/admin/courses/${req.params.id}`);
  }));

  app.post('/admin/courses/:id/lessons/:lid/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('course_lessons', req.params.lid);
    res.redirect(`/admin/courses/${req.params.id}`);
  }));

  // ======================= Admin: students =======================
  app.get('/admin/course-students', requireAdmin, ah(async (req, res) => {
    const enrols = db.normalize(await db.find('course_enrollments', {}, { created_at: -1 }));
    const courses = db.normalize(await db.find('courses', {}, { created_at: -1 }));
    const cById = Object.fromEntries(courses.map(c => [c.id, c]));
    const ids = [...new Set(enrols.map(e => e.customer_id))].filter(Boolean);
    let custs = [];
    try { custs = db.normalize(await db.find('customers', { _id: { $in: ids.map(i => new db.ObjectId(i)) } }, { created_at: -1 })); } catch { custs = []; }
    const uById = Object.fromEntries(custs.map(c => [c.id, c]));
    const lessonTotals = {};
    for (const c of courses) lessonTotals[c.id] = await db.count('course_lessons', { course_id: c.id });
    const rows = enrols.map(e => ({ ...e, student: uById[e.customer_id] || null, course: cById[e.course_id] || null,
      done: (e.completed || []).length, total: lessonTotals[e.course_id] || 0 }));
    res.render('admin/course-students', { rows, courses, msg: req.query.msg || '' });
  }));

  app.post('/admin/course-students/grant', requireAdmin, ah(async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    const customer = await db.findOne('customers', { email });
    const course = await db.findById('courses', req.body.course_id);
    if (!customer || !course) return res.redirect('/admin/course-students?msg=' + encodeURIComponent('No account with that email yet. Ask them to create an account first, then try again.'));
    const existing = await db.findOne('course_enrollments', { customer_id: String(customer._id), course_id: String(course._id) });
    if (existing) {
      await courseAccess.markEnrollmentPaid(existing, { siteName: res.locals.settings.site_name, siteUrl: res.locals.siteUrl });
      await db.updateById('course_enrollments', String(existing._id), { status: 'paid' });
    } else {
      const e = await db.insertOne('course_enrollments', { customer_id: String(customer._id), course_id: String(course._id), status: 'pending', amount: parseAmount(req.body.amount) || 0, method: 'manual' });
      await courseAccess.markEnrollmentPaid(e, { siteName: res.locals.settings.site_name, siteUrl: res.locals.siteUrl });
    }
    res.redirect('/admin/course-students?msg=' + encodeURIComponent('Access granted.'));
  }));

  app.post('/admin/course-students/:id/revoke', requireAdmin, ah(async (req, res) => {
    await db.deleteById('course_enrollments', req.params.id);
    res.redirect('/admin/course-students?msg=' + encodeURIComponent('Access removed.'));
  }));
};
