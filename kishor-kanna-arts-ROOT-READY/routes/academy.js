// Studio Academy: public Courses pages, enrolment (Razorpay, coupons, live batches), the student player
// (progress, downloads, sketches with feedback), the waitlist, and the admin course / lesson / batch / student manager.
// The plain rules (prices, seats, progress, download lines) live in services/courses.js so they can be tested on their own.
const db = require('../db');
const mailer = require('../mailer');
const razorpay = require('../razorpay');
const qr = require('../services/qr');
const { loginLimiter } = require('../services/limiters');
const courseAccess = require('../services/courses');
const academySwitch = require('../services/academy-switch');   // the ON / OFF switch in Admin > Settings (read its top comment)
const traffic = require('../services/traffic');
const { inr } = require('../services/money');   // one money style on every page: ₹2,999
const { COURSE_TRACKS, ah, checkCoupon, csrfCheck, escapeHtml, isSpamBot, memoryUpload, requireAdmin, requireCustomer, uploadImage, usesUpload } = require('../services/helpers');

const { decorate, attachFacts, loadBatches, progressFor, parseResources, parseAmount, lessonEmbedUrl, priceAfterCoupon, cleanDate, istToday, decorateBatch, summarizeEnrollments, uniqueSlug } = courseAccess;

const LEVELS = ['All levels', 'Beginner', 'Intermediate', 'Advanced', 'Professional'];

// The private joining link of a live class is only ever shown to students who have paid.
const publicBatch = ({ meeting_link, ...rest }) => rest;

// Picture uploads must never end in the "something went wrong" page: a wrong file or a Cloudinary hiccup comes back as a short message.
// tryUpload gives { url } (url is null when no picture was chosen) or { problem: 'type' | 'failed' }.
async function tryUpload(file, folder) {
  if (!file) return { url: null };
  try {
    const url = await uploadImage(file, folder);
    return url ? { url } : { problem: 'failed' };
  } catch (e) {
    return { problem: e && e.message === 'INVALID_FILE_TYPE' ? 'type' : 'failed' };
  }
}
// The upload step itself (multer) can refuse a file too: not a picture, or bigger than the limit.
function takeFile(field, onProblem) {
  const receive = memoryUpload.single(field);
  return usesUpload((req, res, next) => receive(req, res, err => {
    if (!err) return next();
    return onProblem(req, res, err.message === 'INVALID_FILE_TYPE' ? 'type' : 'failed');
  }));
}
const PICTURE_TYPE_TEXT = 'That file is not a picture. Please use a JPG, PNG or WebP photo.';
const PICTURE_FAIL_TEXT = 'The picture did not upload. Try a smaller photo.';

// Course fields shared by the admin add + update forms
function courseFields(body, track) {
  return {
    summary: String(body.summary || '').trim().slice(0, 300),
    description: String(body.description || '').trim().slice(0, 5000),
    price_amount: parseAmount(body.price_amount),
    level: LEVELS.includes(body.level) ? body.level : 'All levels',
    delivery: body.delivery === 'live' ? 'live' : 'recorded',
    trailer_url: lessonEmbedUrl(body.trailer_url) ? String(body.trailer_url).trim() : '',
    learn_points: String(body.learn_points || '').trim().slice(0, 1500),
    // details shown on the course page
    category: courseAccess.COURSE_CATEGORIES.includes(body.category) ? body.category : '',
    language: String(body.language || '').trim().slice(0, 40),
    materials: String(body.materials || '').trim().slice(0, 1500),
    access_days: courseAccess.parseAccessDays(body.access_days),      // blank = lifetime
    instructor_name: String(body.instructor_name || '').trim().slice(0, 80),
    instructor_bio: String(body.instructor_bio || '').trim().slice(0, 800),
    faqs_text: String(body.faqs_text || '').trim().slice(0, 4000),
    meta_title: String(body.meta_title || '').trim().slice(0, 70),
    meta_description: String(body.meta_description || '').trim().slice(0, 160),
    track
  };
}

async function loadPublishedCourses() {
  const courses = db.normalize(await db.find('courses', { status: 'published' }, { created_at: -1 })).map(decorate);
  await attachFacts(courses);
  courses.forEach(c => { c.batches = c.batches.map(publicBatch); c.open_batches = c.open_batches.map(publicBatch); });
  return courses;
}

const sess = req => (req.session && req.session.customerId) || null;
// Where a student who is not (or no longer) enrolled is sent: the course page (it says why) while the Academy is ON, and My Courses while it is
// OFF, because the course page is closed then and My Courses explains that the access ended.
const notEnrolledTo = (res, course) => (academySwitch.isOn(res.locals.settings) ? `/courses/${course.slug}` : '/account/courses');
// The student's OPEN enrolment (paid, and the access period has not ended). Null otherwise.
const getEnrollment = (customerId, courseId) => courseAccess.activeEnrollment(customerId, courseId);
const orderedLessons = async courseId => db.normalize(await db.find('course_lessons', { course_id: String(courseId) }, { position: 1, created_at: 1 }));

module.exports = function registerAcademyRoutes(app) {

  app.locals.COURSE_TRACKS = COURSE_TRACKS;
  app.locals.COURSE_LEVELS = LEVELS;
  app.locals.COURSE_CATEGORIES = courseAccess.COURSE_CATEGORIES;
  // small text helpers the course pages use (kept in one place: services/courses.js)
  app.locals.formatMinutes = courseAccess.formatMinutes;
  app.locals.prettyDate = courseAccess.prettyDate;
  app.locals.isImageUrl = courseAccess.isImageUrl;
  app.locals.resourcesToText = courseAccess.resourcesToText;

  // ======================= The Academy switch =======================
  // First, so it runs before every route below. OFF closes the public pages (a missing address) but never a payment on its way
  // and never a student's own lessons. See services/academy-switch.js.
  app.use(academySwitch.gate);
  // The "My Courses" tab in the account: shown while the Academy is ON, and while it is OFF only to a student who has already paid.
  app.use('/account', async (req, res, next) => {
    try {
      res.locals.showMyCourses = academySwitch.isOn(res.locals.settings) || !!(sess(req) && await db.findOne('course_enrollments', { customer_id: String(sess(req)), status: 'paid' }));
    } catch (e) { res.locals.showMyCourses = false; }   // never stop an account page from opening
    next();
  });

  // ======================= Public =======================
  app.get('/courses', ah(async (req, res) => {
    const all = await loadPublishedCourses();
    // Art-style filter (?category=Graphite). Only styles that have a published course are offered.
    const categories = courseAccess.COURSE_CATEGORIES.filter(cat => all.some(c => c.category === cat));
    const category = categories.includes(req.query.category) ? req.query.category : '';
    const courses = category ? all.filter(c => c.category === category) : all;
    // A signed-in student sees which courses they already own, with their progress.
    const mine = {};
    if (sess(req) && courses.length) {
      const enrols = (await db.find('course_enrollments', { customer_id: String(sess(req)), status: 'paid' }, { created_at: -1 })).filter(e => courseAccess.isOpen(e));
      enrols.forEach(e => {
        const c = courses.find(x => x.id === String(e.course_id));
        if (c) mine[c.id] = { percent: c.lesson_count ? Math.min(100, Math.round((e.completed || []).length / c.lesson_count * 100)) : 0 };
      });
    }
    res.render('courses', { submitted: false, error: null, courses, mine, category, categories, landing: null, journey: category ? [] : courseAccess.journeyCards(all) });
  }));

  // Art workshops: live and in-person batches that have not finished. With none, the page says so and offers the waitlist
  // (so a menu link to it never lands on an error), and it is kept out of search results until there is a date.
  app.get('/workshops', ah(async (req, res) => {
    const all = await loadPublishedCourses();
    const workshops = courseAccess.upcomingWorkshops(all);
    res.render('workshops', { workshops, noindexPage: workshops.length === 0 });
  }));

  app.get('/courses/:slug', ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug, status: 'published' }));
    if (!course) {
      // Not a course: it may be an art-style page such as /courses/graphite-art (only while a published course fits it).
      const all = courseAccess.LANDINGS[req.params.slug] ? await loadPublishedCourses() : [];
      const landing = courseAccess.landingFor(req.params.slug, all);
      if (!landing) return next();
      const mine = {};
      if (sess(req)) {
        const enrols = (await db.find('course_enrollments', { customer_id: String(sess(req)), status: 'paid' }, { created_at: -1 })).filter(e => courseAccess.isOpen(e));
        enrols.forEach(e => { const c = landing.courses.find(x => x.id === String(e.course_id)); if (c) mine[c.id] = { percent: c.lesson_count ? Math.min(100, Math.round((e.completed || []).length / c.lesson_count * 100)) : 0 }; });
      }
      return res.render('courses', { submitted: false, error: null, courses: landing.courses, mine, category: '', categories: [], landing, journey: [] });
    }
    decorate(course);
    await attachFacts([course]);
    course.batches = course.batches.map(publicBatch);
    course.open_batches = course.open_batches.map(publicBatch);
    const enrolment = sess(req) ? await getEnrollment(sess(req), course.id) : null;
    const enrolled = !!enrolment;
    const all = await orderedLessons(course.id);
    // Video links of locked lessons are never sent to the browser. Only free previews carry one (loaded when clicked).
    const lessons = all.map(l => ({
      id: l.id, title: l.title, description: l.description, is_free: !!l.is_free,
      minutes: parseInt(l.duration_min, 10) || 0, downloads: (l.resources || []).length, has_video: !!l.embed_url,
      embed: (!enrolled && l.is_free) ? l.embed_url : null
    }));
    const progress = enrolled ? progressFor(all, enrolment) : null;
    const myBatch = enrolled && enrolment.batch_id ? (course.batches.find(b => b.id === String(enrolment.batch_id)) || null) : null;
    const batches = course.batches.filter(b => b.upcoming && !b.closed);
    const reviews = await courseAccess.loadApprovedReviews(course.id);
    const showcase = await courseAccess.showcaseFor(course.category, 6);
    // A student whose access period has ended is told so (and can enrol again).
    let expiredOn = '';
    if (sess(req) && !enrolled) {
      const old = await db.find('course_enrollments', { customer_id: String(sess(req)), course_id: course.id, status: 'paid' });
      expiredOn = old.map(r => r.access_until).filter(Boolean).sort().pop() || '';
    }
    const st = res.locals.settings || {};
    const instructor = {
      name: course.instructor_name || st.artist_name || st.site_name || '',
      role: st.artist_role || 'Artist & teacher',
      bio: course.instructor_bio || st.artist_bio_home || '',
      photo: st.about_image_url || ''
    };
    res.render('course-detail', {
      course, lessons, enrolled, loggedIn: !!sess(req), flash: req.query.msg || '', prefillCoupon: String(req.query.coupon || '').slice(0, 40),
      progress, batches, myBatch, reviews: reviews.slice(0, 12), reviewStats: courseAccess.reviewSummary(reviews), showcase, expiredOn, instructor,
      works: await courseAccess.studentWorks({ courseId: course.id, limit: 8 })
    });
  }));

  // Live price check for the coupon box on the course page. The real check is repeated when the student enrols.
  app.post('/courses/:slug/coupon', ah(async (req, res) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug, status: 'published' }));
    if (!course || !(course.price_amount > 0)) return res.json({ valid: false, message: 'This course does not need a coupon.' });
    const r = await checkCoupon(req.body.code, 'courses');
    if (!r.valid) return res.json({ valid: false, message: r.message });
    const price = priceAfterCoupon(course.price_amount, r.coupon.discount_percent);
    res.json({ valid: true, message: `Coupon applied: ${r.coupon.discount_percent}% off`, list: price.list, discount: price.discount, final: price.final,
      list_text: inr(price.list), discount_text: inr(price.discount), final_text: price.final === 0 ? 'Free' : inr(price.final) });
  }));

  app.post('/courses/waitlist', loginLimiter, ah(async (req, res) => {
    const courses = await loadPublishedCourses();
    if (isSpamBot(req)) return res.render('courses', { submitted: true, error: null, courses, mine: {} });
    const name = String(req.body.name || '').trim().slice(0, 100);
    const email = String(req.body.email || '').toLowerCase().trim();
    const whatsapp = String(req.body.whatsapp || '').replace(/[^\d+]/g, '').slice(0, 16);
    const track = COURSE_TRACKS.includes(req.body.track) ? req.body.track : COURSE_TRACKS[0];
    if (!name || !/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).render('courses', { submitted: false, error: 'Please enter your name and a valid email.', courses, mine: {} });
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
    res.render('courses', { submitted: true, error: null, courses, mine: {} });
  }));

  // ======================= Enrolment / payment =======================
  app.post('/courses/:slug/enrol', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug, status: 'published' }));
    if (!course) return next();
    decorate(course);
    await attachFacts([course]);
    const back = `/courses/${course.slug}`;
    const customerId = String(sess(req));
    if (await courseAccess.isEnrolled(customerId, course.id)) return res.redirect(`/learn/${course.slug}`);
    // Nothing to buy yet (no price, no lessons, no open batch): never take money for an empty course.
    if (!course.sellable) return res.redirect(`${back}?msg=${course.sell === 'full' ? 'full' : 'soon'}`);

    // A live class needs a batch that still has a free seat.
    let batch = null;
    if (course.is_live) {
      batch = course.open_batches.find(b => b.id === String(req.body.batch_id || ''));
      if (!batch) return res.redirect(`${back}?msg=pickbatch`);
    }

    // Optional coupon: checked again here, whatever the page showed.
    let coupon = null;
    let price = { list: course.price_amount, discount: 0, final: course.price_amount };
    const codeRaw = String(req.body.coupon_code || '').trim().slice(0, 40);
    if (codeRaw && course.price_amount > 0) {
      const r = await checkCoupon(codeRaw, 'courses');
      if (!r.valid) return res.redirect(`${back}?msg=coupon_${r.reason}&coupon=${encodeURIComponent(codeRaw)}`);
      coupon = r.coupon;
      price = priceAfterCoupon(course.price_amount, coupon.discount_percent);
    }
    const terms = { list_price: price.list, discount: price.discount, coupon_code: coupon ? coupon.code : null, batch_id: batch ? batch.id : null };
    const mail = { siteName: res.locals.settings.site_name, siteUrl: res.locals.siteUrl };
    const pending = await db.findOne('course_enrollments', { customer_id: customerId, course_id: course.id, status: 'pending' });

    // Free (a free course, or a coupon that takes the whole price off): unlock straight away.
    if (price.final === 0) {
      if (coupon && !(await courseAccess.claimCouponUse(coupon.code))) return res.redirect(`${back}?msg=coupon_limit&coupon=${encodeURIComponent(codeRaw)}`);
      const row = { amount: 0, method: 'free', ...terms, coupon_counted: !!coupon };
      let e;
      if (pending) { await db.updateById('course_enrollments', String(pending._id), row); e = { ...pending, ...row }; }
      else e = await db.insertOne('course_enrollments', { customer_id: customerId, course_id: course.id, status: 'pending', traffic_source: traffic.snapshot(req), ...row });
      await courseAccess.markEnrollmentPaid(e, mail);
      return res.redirect(`/learn/${course.slug}?welcome=1`);
    }

    if (!razorpay.isConfigured()) return res.redirect(`${back}?msg=nopay`);

    // Reuse an open payment link when nothing has changed (same price, batch and coupon) instead of creating duplicates.
    if (pending && pending.payment_link_url && pending.amount === price.final &&
        (pending.batch_id || null) === terms.batch_id && (pending.coupon_code || null) === terms.coupon_code) {
      return res.redirect(pending.payment_link_url);
    }

    const customer = await db.findById('customers', customerId);
    const row = { amount: price.final, method: 'razorpay', ...terms, coupon_counted: false };
    let pendingId;
    if (pending) { pendingId = String(pending._id); await db.updateById('course_enrollments', pendingId, row); }
    else pendingId = (await db.insertOne('course_enrollments', { customer_id: customerId, course_id: course.id, status: 'pending', traffic_source: traffic.snapshot(req), ...row })).id;
    try {
      // Every link made for this enrolment is remembered, so a payment on an older link still unlocks the course.
      const oldIds = [...new Set([pending && pending.payment_link_id, ...((pending && pending.payment_link_ids) || [])].filter(Boolean))];
      const link = await razorpay.createPaymentLink({
        amount: price.final,
        description: `Course: ${course.title}${coupon ? ' (coupon ' + coupon.code + ')' : ''}`,
        name: customer.name, phone: customer.phone || undefined, email: customer.email,
        referenceId: `course-${pendingId}-${oldIds.length + 1}`.slice(0, 40),
        callbackUrl: `${res.locals.siteUrl}/courses/${course.slug}/enrol/return`
      });
      await db.updateById('course_enrollments', pendingId, { payment_link_id: link.id, payment_link_url: link.short_url, payment_link_ids: [...oldIds, link.id] });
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
    const linkIds = pending ? [...new Set([...((pending.payment_link_ids) || []), pending.payment_link_id].filter(Boolean))].reverse() : [];
    if (pending && linkIds.length) {
      for (const id of linkIds) {
        const link = await razorpay.fetchPaymentLink(id).catch(() => null);
        if (link && link.status === 'paid') {
          await courseAccess.markEnrollmentPaid(pending, { siteName: res.locals.settings.site_name, siteUrl: res.locals.siteUrl });
          return res.redirect(`/learn/${course.slug}?welcome=1`);
        }
      }
      return res.redirect(academySwitch.isOn(res.locals.settings) ? `/courses/${course.slug}?msg=pending` : '/');   // the course page is closed while the Academy is OFF
    }
    if (await courseAccess.isEnrolled(sess(req), course.id)) return res.redirect(`/learn/${course.slug}?welcome=1`);
    res.redirect(academySwitch.isOn(res.locals.settings) ? `/courses/${course.slug}` : '/');   // the course page is closed while the Academy is OFF
  }));

  // ======================= Student area =======================
  app.get('/account/courses', requireCustomer, ah(async (req, res, next) => {
    const customerId = String(sess(req));
    const enrols = db.normalize(await db.find('course_enrollments', { customer_id: customerId, status: 'paid' }, { created_at: -1 }));
    if (!enrols.length && !academySwitch.isOn(res.locals.settings)) return next();   // Academy OFF and nothing bought: the page does not exist for this customer
    const today = istToday();
    const byCourse = {};
    enrols.forEach(e => { (byCourse[e.course_id] = byCourse[e.course_id] || []).push(e); });
    const courses = [], payments = [], upcoming = [];
    for (const e of enrols) {
      const c0 = db.normalize(await db.findById('courses', e.course_id));
      payments.push({ date: e.paid_at || e.created_at || '', title: c0 ? c0.title : 'Course', amount: Number(e.amount) || 0, method: e.method || '', coupon: e.coupon_code || '' });
    }
    for (const [courseId, rows] of Object.entries(byCourse)) {
      // One card per course: the open enrolment if there is one, otherwise the newest.
      const e = courseAccess.pickOpen(rows, today) || rows[0];
      const c = db.normalize(await db.findById('courses', courseId));
      if (!c) continue;
      decorate(c);
      const lessons = await orderedLessons(c.id);
      c.lesson_count = lessons.length;
      c.progress = progressFor(lessons, e);
      c.minutes_total = lessons.reduce((a, l) => a + (parseInt(l.duration_min, 10) || 0), 0);
      c.open = courseAccess.isOpen(e, today);
      c.access_until = e.access_until || '';
      const b = e.batch_id ? await db.findById('course_batches', e.batch_id) : null;
      c.my_batch = b ? publicBatch(decorateBatch(db.normalize(b), 0, today)) : null;
      if (b) {
        const sessions = await db.find('course_attendance', { batch_id: String(e.batch_id) });
        c.attendance = sessions.length ? { held: sessions.length, present: sessions.filter(x => (x.present || []).map(String).includes(customerId)).length } : null;
        const full = decorateBatch(db.normalize(b), 0, today);
        if (c.open && !full.over && !full.closed) upcoming.push({ course: c.title, slug: c.slug, title: full.title, when: full.when, schedule_text: full.schedule_text || '', mode_label: full.mode_label, is_online: full.is_online, venue: full.venue || '', meeting_link: full.is_online ? (full.meeting_link || '') : '', start: full.start_date || '' });
      }
      courses.push(c);
    }
    upcoming.sort((a, b) => String(a.start).localeCompare(String(b.start)));
    const totals = {
      mine: courses.length,
      inProgress: courses.filter(c => c.open && !c.progress.finished).length,
      completed: courses.filter(c => c.progress.finished).length
    };
    res.render('account/my-courses', { courses, totals, upcoming, payments });
  }));

  // What the player page shows. Used for a real student and for the owner's preview (no enrolment).
  async function learnPage(course, enrollment, query, { preview }) {
    const lessons = await orderedLessons(course.id);
    const prog = progressFor(lessons, enrollment);
    const wanted = lessons.find(l => l.id === query.lesson);
    const current = wanted || lessons.find(l => l.id === prog.resume_id) || lessons[0] || null;
    // Remember where the student is, so "Continue" opens the same lesson next time.
    if (!preview && wanted && enrollment && enrollment.last_lesson_id !== wanted.id) {
      try { await db.updateById('course_enrollments', String(enrollment._id), { last_lesson_id: wanted.id }); } catch (e) { /* not worth failing the page */ }
    }
    const titles = Object.fromEntries(lessons.map(l => [l.id, l.title]));
    const submissions = ((enrollment && enrollment.submissions) || []).map((sb, i) => ({ ...sb, idx: i, lesson_title: titles[sb.lesson_id] || '' })).reverse();
    const b = enrollment && enrollment.batch_id ? await db.findById('course_batches', enrollment.batch_id) : null;
    const myReview = !preview && enrollment ? db.normalize(await db.findOne('course_reviews', { course_id: String(course.id), customer_id: String(enrollment.customer_id) })) : null;
    return {
      accessUntil: enrollment && enrollment.access_until ? enrollment.access_until : '',
      myReview, canReview: !preview && !!enrollment && (prog.done >= 1 || lessons.length === 0),
      course, lessons, current, welcome: !!query.welcome, msg: query.msg || '',
      completed: prog.completed, done: prog.done, percent: prog.percent, certificateReady: prog.finished,
      submissions, shareState: courseAccess.shareState, batch: b ? decorateBatch(db.normalize(b), 0, istToday()) : null,
      preview: !!preview, base: preview ? `/admin/courses/${course.id}/preview` : `/learn/${course.slug}`
    };
  }

  app.get('/learn/:slug', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    decorate(course);
    const enrollment = await getEnrollment(sess(req), course.id);
    if (!enrollment) return res.redirect(notEnrolledTo(res, course));   // not enrolled, or the access period has ended (the course page says which)
    res.render('learn', await learnPage(course, enrollment, req.query, { preview: false }));
  }));

  // Mark a lesson complete / not complete
  app.post('/learn/:slug/lessons/:lid/complete', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const enrollment = await getEnrollment(sess(req), course.id);
    if (!enrollment) return res.redirect(notEnrolledTo(res, course));
    const ordered = await orderedLessons(course.id);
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
  const sketchProblem = (req, res, kind) => res.redirect(`/learn/${encodeURIComponent(req.params.slug)}?msg=${kind === 'type' ? 'badfile' : 'uploadfail'}#sketches`);
  app.post('/learn/:slug/submissions', requireCustomer, takeFile('sketch', sketchProblem), csrfCheck, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const enrollment = await getEnrollment(sess(req), course.id);
    if (!enrollment) return res.redirect(notEnrolledTo(res, course));
    const back = `/learn/${course.slug}`;
    if (!req.file) return res.redirect(`${back}?msg=nofile#sketches`);
    if ((enrollment.submissions || []).length >= 30) return res.redirect(`${back}?msg=toomany#sketches`);
    const up = await tryUpload(req.file, 'course-sketches');
    if (up.problem) return sketchProblem(req, res, up.problem);
    const url = up.url;
    const mdb = await db.getDB();
    const now = new Date().toISOString();
    const agreed = req.body.share_ok === '1';   // the student ticked "you may show this on the website"
    await mdb.collection('course_enrollments').updateOne({ _id: enrollment._id }, { $push: { submissions: Object.assign({
      url, note: String(req.body.note || '').trim().slice(0, 200), lesson_id: String(req.body.lesson_id || ''), created_at: now
    }, agreed ? { share: true, share_at: now } : {}) } });
    if (process.env.NOTIFY_EMAIL) {
      const customer = await db.findById('customers', sess(req));
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: agreed ? 'New student sketch submitted (the student allows showing it)' : 'New student sketch submitted',
        html: `<p><b>${escapeHtml(customer ? customer.name : 'A student')}</b> uploaded a practice sketch for <b>${escapeHtml(course.title)}</b>.</p><p><a href="${url}">View sketch</a> · <a href="${res.locals.siteUrl}/admin/course-students?filter=feedback">Reply with feedback</a></p>` });
    }
    res.redirect(`${back}?msg=sketchok#sketches`);
  }));

  // The student gives or withdraws permission to show one sketch on the website. It works even after the access period has
  // ended, so permission can always be withdrawn. Giving it only asks the owner; nothing is public until the owner approves.
  app.post('/learn/:slug/submissions/share', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const back = `/learn/${course.slug}`;
    const at = String(req.body.at || ''), i = parseInt(req.body.idx, 10), on = req.body.share === '1';
    const mine = await db.find('course_enrollments', { customer_id: String(sess(req)), course_id: String(course.id), status: 'paid' });
    const enrol = mine.find(e => Array.isArray(e.submissions) && Number.isInteger(i) && e.submissions[i] && e.submissions[i].created_at === at);
    if (!enrol) return res.redirect(`${back}?msg=sketchgone#sketches`);
    const sb = enrol.submissions[i];
    const state = courseAccess.shareState(sb);
    const mdb = await db.getDB();
    if (on) {
      if (state !== 'off') return res.redirect(`${back}?msg=shareon#sketches`);   // already given (or the owner decided): nothing changes
      await mdb.collection('course_enrollments').updateOne({ _id: enrol._id }, { $set: { [`submissions.${i}.share`]: true, [`submissions.${i}.share_at`]: new Date().toISOString(), [`submissions.${i}.show`]: false, [`submissions.${i}.hidden`]: false } });
      if (process.env.NOTIFY_EMAIL) {
        mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: 'A student allows showing a sketch',
          html: `<p>A student of <b>${escapeHtml(course.title)}</b> allows you to show a sketch on the website.</p><p>Look at it and approve it in Admin &rarr; Student Artwork: <a href="${res.locals.siteUrl}/admin/student-gallery">${res.locals.siteUrl}/admin/student-gallery</a></p>` }).catch(() => {});
      }
      return res.redirect(`${back}?msg=shareon#sketches`);
    }
    await mdb.collection('course_enrollments').updateOne({ _id: enrol._id }, { $set: { [`submissions.${i}.share`]: false, [`submissions.${i}.show`]: false, [`submissions.${i}.hidden`]: false } });
    await courseAccess.removeStudentWork(enrol._id, sb.created_at);
    res.redirect(`${back}?msg=shareoff#sketches`);
  }));

  // Printable certificate, only after every lesson is marked complete. It stays available after the access period ends.
  // Every certificate gets a stored record, so anyone can check it on /verify-certificate/<number> (the QR code points there).
  app.get('/learn/:slug/certificate', requireCustomer, ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug }));
    if (!course) return next();
    const rows = await db.find('course_enrollments', { customer_id: String(sess(req)), course_id: course.id, status: 'paid' }, { created_at: -1 });
    if (!rows.length) return res.redirect(notEnrolledTo(res, course));
    const lessons = db.normalize(await db.find('course_lessons', { course_id: course.id }));
    const finished = r => lessons.length > 0 && lessons.every(l => (r.completed || []).map(String).includes(l.id));
    const enrollment = rows.find(finished);
    if (!enrollment) return res.redirect(`/learn/${course.slug}`);
    const customer = await db.findById('customers', sess(req));
    const cert = await courseAccess.issueCertificate({ enrollment, course, customer });
    const verifyUrl = `${res.locals.siteUrl}/verify-certificate/${cert.number}`;
    let qrSvg = '';
    try { qrSvg = qr.toSvg(qr.encode(verifyUrl, { level: 'M' }), { label: 'Scan to check this certificate', border: 1 }); } catch (e) { qrSvg = ''; }
    const st = res.locals.settings || {};
    res.render('certificate', {
      student: cert.student_name, course,
      date: new Date(enrollment.completed_at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }),
      certId: cert.number, verifyUrl, qrSvg,
      signer: st.artist_name || st.site_name || '', signerRole: st.artist_role || 'Artist & Founder'
    });
  }));

  // ======================= Admin: waitlist =======================
  app.get('/admin/course-waitlist', requireAdmin, ah(async (req, res) => {
    res.render('admin/course-waitlist', { signups: db.normalize(await db.find('course_waitlist', {}, { created_at: -1 })) });
  }));

  // ======================= Admin: courses =======================
  // A plain-words list of what is still missing before a course can sell.
  function readiness(course, lessonCount, batches) {
    const openBatches = batches.filter(b => b.open).length;
    const checks = [];
    checks.push(course.buyable
      ? { ok: true, text: `Price is set: ${course.display_price}` }
      : { ok: false, text: 'No price yet. Visitors see the waitlist instead of an Enrol button.' });
    if (course.is_live) {
      checks.push(openBatches > 0
        ? { ok: true, text: `${openBatches} batch${openBatches === 1 ? ' is' : 'es are'} open with seats left` }
        : { ok: false, text: 'No open batch with a free seat. Add a batch below, or open a closed one.' });
    } else {
      checks.push(lessonCount > 0
        ? { ok: true, text: `${lessonCount} lesson${lessonCount === 1 ? '' : 's'} added` }
        : { ok: false, text: 'No lessons yet. Nobody can enrol until you add the first lesson.' });
    }
    checks.push(course.status === 'published'
      ? { ok: true, text: 'Published on the website' }
      : { ok: false, text: 'Still a draft, so it is hidden from the website. Set Status to Published and save.' });
    return checks;
  }

  app.get('/admin/courses', requireAdmin, ah(async (req, res) => {
    const courses = db.normalize(await db.find('courses', {}, { created_at: -1 })).map(decorate);
    await attachFacts(courses);
    const stats = summarizeEnrollments(await db.find('course_enrollments', {}));
    const notes = {};
    courses.forEach(c => {
      if (c.status !== 'published') return;
      if (!c.buyable) notes[c.id] = 'Published, but no price is set, so visitors see the waitlist.';
      else if (!c.sellable) notes[c.id] = c.is_live ? 'Published, but no open batch with a free seat, so nobody can enrol yet.' : 'Published, but it has no lessons yet, so visitors see "Coming soon". Add a lesson to start selling.';
    });
    res.render('admin/courses', { courses, stats, notes, error: req.query.error || '' });
  }));

  // A refused cover picture on the "new course" form: nothing is created yet, so go back to the list with a message and the owner tries again.
  app.post('/admin/courses/add', requireAdmin, takeFile('thumbnail', (req, res, kind) => res.redirect('/admin/courses?error=' + encodeURIComponent('The course was not created. ' + (kind === 'type' ? PICTURE_TYPE_TEXT : PICTURE_FAIL_TEXT)))), csrfCheck, ah(async (req, res) => {
    const title = String(req.body.title || '').trim().slice(0, 120);
    if (!title) return res.redirect('/admin/courses');
    const up = await tryUpload(req.file, 'courses');
    const r = await db.insertOne('courses', {
      title, slug: await uniqueSlug(title), ...courseFields(req.body, COURSE_TRACKS.includes(req.body.track) ? req.body.track : ''),
      thumbnail_url: up.url || null,
      status: 'draft'
    });
    if (!(r && r.id)) return res.redirect('/admin/courses');
    // The course is created either way; if the cover did not upload, say so on its page.
    res.redirect(`/admin/courses/${r.id}` + (up.problem ? '?error=' + encodeURIComponent('The course was created, but the cover picture did not upload. ' + (up.problem === 'type' ? PICTURE_TYPE_TEXT : PICTURE_FAIL_TEXT)) : ''));
  }));

  app.get('/admin/courses/:id', requireAdmin, ah(async (req, res, next) => {
    const course = db.normalize(await db.findById('courses', req.params.id));
    if (!course) return next();
    decorate(course);
    const lessons = await orderedLessons(course.id);
    const batches = await loadBatches(course.id);
    const stats = summarizeEnrollments(await db.find('course_enrollments', { course_id: course.id }))[course.id] || { students: 0, income: 0, completed: 0, to_review: 0, pending: 0 };
    res.render('admin/course-edit', {
      course, lessons, batches, stats, checks: readiness(course, lessons.length, batches),
      error: req.query.error || null, msg: req.query.msg || ''
    });
  }));

  // The owner's own look at the student player: every lesson open, nothing saved.
  app.get('/admin/courses/:id/preview', requireAdmin, ah(async (req, res, next) => {
    const course = db.normalize(await db.findById('courses', req.params.id));
    if (!course) return next();
    decorate(course);
    res.render('learn', await learnPage(course, null, req.query, { preview: true }));
  }));

  app.post('/admin/courses/:id/update', requireAdmin, takeFile('thumbnail', (req, res, kind) => res.redirect(`/admin/courses/${encodeURIComponent(req.params.id)}?error=` + encodeURIComponent('Nothing was saved. ' + (kind === 'type' ? PICTURE_TYPE_TEXT : PICTURE_FAIL_TEXT)))), csrfCheck, ah(async (req, res) => {
    const title = String(req.body.title || '').trim().slice(0, 120);
    if (!title) return res.redirect(`/admin/courses/${req.params.id}`);
    const set = {
      title, slug: await uniqueSlug(title, req.params.id),
      ...courseFields(req.body, COURSE_TRACKS.includes(req.body.track) ? req.body.track : ''),
      status: req.body.status === 'published' ? 'published' : 'draft'
    };
    const up = await tryUpload(req.file, 'courses');
    if (up.url) set.thumbnail_url = up.url;
    await db.updateById('courses', req.params.id, set);
    // Everything else is saved; only the new cover picture is missing.
    if (up.problem) return res.redirect(`/admin/courses/${req.params.id}?error=` + encodeURIComponent('Your changes are saved, but the new cover picture did not upload. ' + (up.problem === 'type' ? PICTURE_TYPE_TEXT : PICTURE_FAIL_TEXT)));
    res.redirect(`/admin/courses/${req.params.id}?msg=saved`);
  }));

  app.post('/admin/courses/:id/delete', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    await mdb.collection('course_lessons').deleteMany({ course_id: req.params.id });
    await mdb.collection('course_batches').deleteMany({ course_id: req.params.id });
    await db.deleteById('courses', req.params.id);
    res.redirect('/admin/courses');
  }));

  // ======================= Admin: lessons =======================
  const clampInt = (v, min, max) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0; };
  const lessonFields = body => ({
    title: String(body.title || '').trim().slice(0, 120) || 'Untitled lesson',
    description: String(body.description || '').trim().slice(0, 2000),
    video_url: String(body.video_url || '').trim(), embed_url: lessonEmbedUrl(body.video_url),
    is_free: body.is_free === 'on',
    duration_min: clampInt(body.duration_min, 0, 600) || null,
    resources: parseResources(body.resources_text)
  });
  const lessonError = (res, id, text) => res.redirect(`/admin/courses/${id}?error=` + encodeURIComponent(text));
  // A lesson needs a supported video link, or (for a notes-only lesson) some notes or downloads.
  const lessonProblem = f => {
    if (f.video_url && !f.embed_url) return 'Use a YouTube, Vimeo or Google Drive video link.';
    if (!f.video_url && !f.description && !f.resources.length) return 'Add a video link, or at least some notes or a download for this lesson.';
    return '';
  };
  // An optional picture upload becomes one more download line.
  async function withUploadedImage(f, req) {
    if (!req.file) return { f };
    const up = await tryUpload(req.file, 'course-downloads');
    if (up.problem) return { problem: up.problem === 'type' ? PICTURE_TYPE_TEXT : PICTURE_FAIL_TEXT };
    if (f.resources.length < courseAccess.MAX_RESOURCES) f.resources.push({ label: String(req.body.resource_image_label || '').trim().slice(0, 80) || 'Reference image', url: up.url });
    return { f };
  }
  const lessonPictureProblem = (req, res, kind) => lessonError(res, req.params.id, kind === 'type' ? PICTURE_TYPE_TEXT : PICTURE_FAIL_TEXT);

  app.post('/admin/courses/:id/lessons/add', requireAdmin, takeFile('resource_image', lessonPictureProblem), csrfCheck, ah(async (req, res) => {
    const up = await withUploadedImage(lessonFields(req.body), req);
    if (up.problem) return lessonError(res, req.params.id, up.problem);
    const f = up.f;
    const problem = lessonProblem(f);
    if (problem) return lessonError(res, req.params.id, problem);
    const existing = await db.count('course_lessons', { course_id: req.params.id });
    const r = await db.insertOne('course_lessons', { course_id: req.params.id, ...f, position: existing + 1 });
    res.redirect(`/admin/courses/${req.params.id}?msg=lesson_added#lsn-${r.id}`);
  }));

  app.post('/admin/courses/:id/lessons/:lid/update', requireAdmin, takeFile('resource_image', lessonPictureProblem), csrfCheck, ah(async (req, res) => {
    const up = await withUploadedImage(lessonFields(req.body), req);
    if (up.problem) return lessonError(res, req.params.id, up.problem);
    const f = up.f;
    const problem = lessonProblem(f);
    if (problem) return lessonError(res, req.params.id, problem);
    await db.updateById('course_lessons', req.params.lid, f);   // the order is changed with the up / down buttons
    res.redirect(`/admin/courses/${req.params.id}?msg=lesson_saved#lsn-${req.params.lid}`);
  }));

  // Writes 1, 2, 3 ... as the lesson order (only for lessons whose number changed).
  async function renumberLessons(courseId, list) {
    for (let k = 0; k < list.length; k++) if (list[k].position !== k + 1) await db.updateById('course_lessons', list[k].id, { position: k + 1 });
  }

  app.post('/admin/courses/:id/lessons/:lid/move', requireAdmin, ah(async (req, res) => {
    const list = await orderedLessons(req.params.id);
    const i = list.findIndex(l => l.id === req.params.lid);
    const j = req.body.dir === 'up' ? i - 1 : i + 1;
    if (i >= 0 && j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
    await renumberLessons(req.params.id, list);
    res.redirect(`/admin/courses/${req.params.id}#lsn-${req.params.lid}`);
  }));

  app.post('/admin/courses/:id/lessons/:lid/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('course_lessons', req.params.lid);
    await renumberLessons(req.params.id, await orderedLessons(req.params.id));
    res.redirect(`/admin/courses/${req.params.id}?msg=lesson_deleted#lessons`);
  }));

  // ======================= Admin: live batches =======================
  const batchFields = body => {
    const start = cleanDate(body.start_date);
    let end = cleanDate(body.end_date);
    if (end && start && end < start) end = '';
    const link = String(body.meeting_link || '').trim();
    const seats = parseInt(body.seats, 10);
    return {
      title: String(body.title || '').trim().slice(0, 100) || 'Live class',
      mode: body.mode === 'in_person' ? 'in_person' : 'online',
      start_date: start, end_date: end,
      schedule_text: String(body.schedule_text || '').trim().slice(0, 160),
      venue: String(body.venue || '').trim().slice(0, 300),
      meeting_link: /^https?:\/\/[^\s<>"']+$/i.test(link) ? link.slice(0, 500) : '',
      seats: seats > 0 ? Math.min(seats, 10000) : null,
      status: body.status === 'closed' ? 'closed' : 'open'
    };
  };

  app.post('/admin/courses/:id/batches/add', requireAdmin, ah(async (req, res) => {
    const f = batchFields(req.body);
    if (!f.start_date) return lessonError(res, req.params.id, 'Please pick the start date of the batch.');
    await db.insertOne('course_batches', { course_id: req.params.id, ...f });
    res.redirect(`/admin/courses/${req.params.id}?msg=batch_added#batches`);
  }));

  app.post('/admin/courses/:id/batches/:bid/update', requireAdmin, ah(async (req, res) => {
    const f = batchFields(req.body);
    if (!f.start_date) return lessonError(res, req.params.id, 'Please pick the start date of the batch.');
    await db.updateById('course_batches', req.params.bid, f);
    res.redirect(`/admin/courses/${req.params.id}?msg=batch_saved#batches`);
  }));

  app.post('/admin/courses/:id/batches/:bid/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('course_batches', req.params.bid);
    res.redirect(`/admin/courses/${req.params.id}?msg=batch_deleted#batches`);
  }));

  // ======================= Admin: students =======================
  app.get('/admin/course-students', requireAdmin, ah(async (req, res) => {
    const enrols = db.normalize(await db.find('course_enrollments', {}, { created_at: -1 }));
    const courses = db.normalize(await db.find('courses', {}, { created_at: -1 }));
    const batches = db.normalize(await db.find('course_batches', {}, { start_date: 1 }));
    const cById = Object.fromEntries(courses.map(c => [c.id, c]));
    const bById = Object.fromEntries(batches.map(b => [b.id, b]));
    const ids = [...new Set(enrols.map(e => e.customer_id))].filter(Boolean);
    let custs = [];
    try { custs = db.normalize(await db.find('customers', { _id: { $in: ids.map(i => new db.ObjectId(i)) } }, { created_at: -1 })); } catch { custs = []; }
    const uById = Object.fromEntries(custs.map(c => [c.id, c]));
    const lessonTotals = {};
    for (const c of courses) lessonTotals[c.id] = await db.count('course_lessons', { course_id: c.id });
    let rows = enrols.map(e => ({
      ...e, student: uById[e.customer_id] || null, course: cById[e.course_id] || null, batch: bById[e.batch_id] || null,
      done: (e.completed || []).length, total: lessonTotals[e.course_id] || 0,
      submissions: (e.submissions || []).map((sb, idx) => ({ ...sb, idx })).reverse()
    }));
    const toReview = rows.reduce((n, r) => n + (r.status === 'paid' ? r.submissions.filter(sb => !(sb.feedback && sb.feedback.text)).length : 0), 0);
    const filter = req.query.filter === 'feedback' ? 'feedback' : '';
    const courseId = cById[req.query.course] ? String(req.query.course) : '';
    if (courseId) rows = rows.filter(r => String(r.course_id) === courseId);
    if (filter === 'feedback') rows = rows.filter(r => r.status === 'paid' && r.submissions.some(sb => !(sb.feedback && sb.feedback.text)));
    const upcoming = batches.filter(b => (b.end_date || b.start_date || '9999') >= istToday())
      .map(b => ({ id: b.id, course_id: b.course_id, label: `${(cById[b.course_id] || {}).title || 'Course'} · ${b.title}${b.start_date ? ' (' + courseAccess.prettyDate(b.start_date) + ')' : ''}` }));
    res.render('admin/course-students', { rows, courses, msg: req.query.msg || '', filter, courseId, toReview, upcoming });
  }));

  app.post('/admin/course-students/grant', requireAdmin, ah(async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    const customer = await db.findOne('customers', { email });
    const course = await db.findById('courses', req.body.course_id);
    if (!customer || !course) return res.redirect('/admin/course-students?msg=' + encodeURIComponent('No account with that email yet. Ask them to create an account first, then try again.'));
    // Optional batch (live classes): only accepted when it belongs to this course.
    let batchId = null;
    if (req.body.batch_id) {
      const b = await db.findById('course_batches', req.body.batch_id);
      if (b && String(b.course_id) === String(course._id)) batchId = String(b._id);
    }
    const mail = { siteName: res.locals.settings.site_name, siteUrl: res.locals.siteUrl };
    const existing = await db.findOne('course_enrollments', { customer_id: String(customer._id), course_id: String(course._id) });
    if (existing) {
      if (batchId && !existing.batch_id) { await db.updateById('course_enrollments', String(existing._id), { batch_id: batchId }); existing.batch_id = batchId; }
      // Already paid but the access period has ended: give a fresh period (or lifetime if the course is now lifetime).
      if (existing.status === 'paid' && !courseAccess.isOpen(existing)) {
        const mdb = await db.getDB();
        const until = courseAccess.accessUntil(course.access_days);
        await mdb.collection('course_enrollments').updateOne({ _id: existing._id }, until ? { $set: { access_until: until } } : { $unset: { access_until: '' } });
        return res.redirect('/admin/course-students?msg=' + encodeURIComponent('Access extended.'));
      }
      await courseAccess.markEnrollmentPaid(existing, mail);
    } else {
      const e = await db.insertOne('course_enrollments', { customer_id: String(customer._id), course_id: String(course._id), status: 'pending', amount: parseAmount(req.body.amount) || 0, method: 'manual', batch_id: batchId });
      await courseAccess.markEnrollmentPaid(e, mail);
    }
    res.redirect('/admin/course-students?msg=' + encodeURIComponent('Access granted.'));
  }));

  // The artist's reply to one practice sketch. The student gets an email and a message in their account.
  app.post('/admin/course-students/:id/feedback', requireAdmin, ah(async (req, res) => {
    const stay = req.body.filter === 'feedback' ? '&filter=feedback' : '';
    const done = (text, anchor) => res.redirect('/admin/course-students?msg=' + encodeURIComponent(text) + stay + (anchor || ''));
    const enrol = await db.findById('course_enrollments', req.params.id);
    const i = parseInt(req.body.idx, 10);
    const sb = enrol && Array.isArray(enrol.submissions) && Number.isInteger(i) ? enrol.submissions[i] : null;
    if (!sb || sb.created_at !== req.body.at) return done('That sketch could not be found. Refresh the page and try again.');
    const text = String(req.body.text || '').trim().slice(0, 1500);
    if (!text) return done('Write your feedback first, then press Send.');
    const first = !(sb.feedback && sb.feedback.text);
    const mdb = await db.getDB();
    await mdb.collection('course_enrollments').updateOne({ _id: enrol._id }, { $set: { [`submissions.${i}.feedback`]: { text, at: new Date().toISOString() } } });
    if (first) {
      // Only the first reply is sent to the student; fixing a typo later just updates the text on their page.
      const customer = await db.findById('customers', enrol.customer_id);
      const course = await db.findById('courses', enrol.course_id);
      courseAccess.notifySketchFeedback({ customer, course, text, siteName: res.locals.settings.site_name, siteUrl: res.locals.siteUrl });
    }
    done(first ? 'Feedback sent to the student.' : 'Feedback updated.', `#sk-${req.params.id}-${i}`);
  }));

  app.post('/admin/course-students/:id/revoke', requireAdmin, ah(async (req, res) => {
    // Removing a student also removes any of their work shown on the website.
    for (const w of await db.find('student_works', { enrollment_id: String(req.params.id) })) await db.deleteById('student_works', String(w._id));
    await db.deleteById('course_enrollments', req.params.id);
    res.redirect('/admin/course-students?msg=' + encodeURIComponent('Access removed.'));
  }));
};
