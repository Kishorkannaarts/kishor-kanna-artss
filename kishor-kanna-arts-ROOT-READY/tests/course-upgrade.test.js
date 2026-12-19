// Studio Academy upgrade: access period, genuine reviews, certificate check page, attendance, reports, art-style links.
// Same pretend database and route runner as course-module.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { createFakeMongo } = require('./fake-mongo');

process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
delete process.env.NOTIFY_EMAIL;
let uploadFails = false;
const uploads = [];
let multerError = null;   // set to an Error to pretend the upload step refused the file (not a picture / too big)
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload(uri, opts) { if (uploadFails) throw new Error('cloudinary is down'); uploads.push(opts); return { secure_url: 'https://res.cloudinary.com/x/image/upload/v1/kka/pic' + uploads.length + '.jpg' }; }, async destroy() {} }, url() {} } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(multerError), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(),
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  bcryptjs: { hash: async () => 'hash', compare: async () => false, hashSync: () => 'hash', compareSync: () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

// ---------------------------------------------------------------- pretend database, mail and Razorpay
const fm = createFakeMongo();
fm.db.deleteById = async (name, id) => (await fm.db.getDB()).collection(name).deleteMany({ _id: id });
const put = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
put('../db', fm.db);
const mails = [];
put('../mailer', { sendMail(m) { mails.push(m); return Promise.resolve({ sent: true }); }, isConfigured: () => true });
const links = [];
let rzpOn = true;
const paidLinks = new Set();
put('../razorpay', {
  isConfigured: () => rzpOn,
  async createPaymentLink(o) { links.push(o); return { id: 'plink_' + links.length, short_url: 'https://rzp.test/l' + links.length }; },
  async fetchPaymentLink(id) { return { id, status: paidLinks.has(id) ? 'paid' : 'created' }; }
});

const svc = require('../services/courses');
const { checkCoupon } = require('../services/helpers');
const routes = {};
const fakeApp = { locals: {}, get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() {} };
require('../routes/academy')(fakeApp);
require('../routes/academy-extras')(fakeApp);
const adminCore = {};
require('../routes/admin/core')({ locals: {}, get: (p, ...h) => { adminCore['GET ' + p] = h; }, post: (p, ...h) => { adminCore['POST ' + p] = h; }, use() {} });

// Runs a whole route (every middleware in order, like the website does) and reports what happened.
async function run(key, { body = {}, query = {}, params = {}, file, session = {}, table = routes } = {}) {
  const out = { rendered: null, redirected: null, status: null, sent: null, json: null, passedOn: false };
  const res = {
    locals: { settings: { site_name: 'Kishor Kanna Arts', whatsapp_number: '+91 99999 11111', courses_enabled: 'on' }, siteUrl: 'https://shop.test' },   // these tests are about a LIVE Academy (switch ON); tests/academy-switch.test.js covers OFF
    render(view, data) { out.rendered = { view, data }; return res; },
    redirect(a, b) { if (typeof a === 'number') { out.status = a; out.redirected = b; } else { out.redirected = a; } return res; },
    status(c) { out.status = c; return res; },
    send(s) { out.sent = s; return res; },
    json(j) { out.json = j; return res; }
  };
  const req = { query, params, body: Object.assign({ _csrf: 'tok' }, body), file, headers: {}, session: Object.assign({ csrfToken: 'tok' }, session), originalUrl: key.split(' ')[1] };
  const chain = table[key];
  assert.ok(chain, 'route registered: ' + key);
  for (const step of chain) {
    let nexted = false;
    await new Promise((resolve, reject) => {
      const next = (e) => { nexted = true; e ? reject(e) : resolve(); };
      let r;
      try { r = step(req, res, next); } catch (e) { return reject(e); }
      if (r && r.then) r.then(() => resolve(), reject); else if (!nexted) resolve();
    });
    if (!nexted) break;
    if (step === chain[chain.length - 1]) out.passedOn = true;
  }
  return out;
}
const student = (extra) => Object.assign({ customerId: 'c1' }, extra || {});
const admin = (extra) => Object.assign({ isAdmin: true }, extra || {});
const FUTURE = '2099-12-14';
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function reset() {
  fm.reset(); mails.length = 0; links.length = 0; uploads.length = 0; paidLinks.clear(); rzpOn = true; uploadFails = false; multerError = null; delete process.env.NOTIFY_EMAIL;
  fm.seed('customers', [
    { _id: 'c1', name: 'Priya Sharma', email: 'priya@example.com', phone: '9999999999' },
    { _id: 'c2', name: 'Arjun Rao', email: 'arjun@example.com', phone: '8888888888' }
  ]);
  fm.seed('courses', [
    { _id: 'k1', slug: 'portrait-basics', title: 'Portrait Basics', status: 'published', price_amount: 600, created_at: '2026-01-01T00:00:00Z' },
    { _id: 'k2', slug: 'empty-course', title: 'Empty Course', status: 'published', price_amount: 900, created_at: '2026-01-02T00:00:00Z' },
    { _id: 'k3', slug: 'weekend-workshop', title: 'Weekend Workshop', status: 'published', price_amount: 3000, delivery: 'live', created_at: '2026-01-03T00:00:00Z' },
    { _id: 'k4', slug: 'free-sketching', title: 'Free Sketching', status: 'published', price_amount: 0, created_at: '2026-01-04T00:00:00Z' },
    { _id: 'k5', slug: 'unpriced', title: 'Unpriced', status: 'published', price_amount: null, created_at: '2026-01-05T00:00:00Z' },
    { _id: 'k6', slug: 'hidden-draft', title: 'Hidden Draft', status: 'draft', price_amount: 500, created_at: '2026-01-06T00:00:00Z' }
  ]);
  fm.seed('course_lessons', [
    { _id: 'l1', course_id: 'k1', title: 'Welcome', position: 1, video_url: 'https://youtu.be/abcdef12345', embed_url: 'https://www.youtube.com/embed/abcdef12345?rel=0&playsinline=1', is_free: true, duration_min: 10 },
    { _id: 'l2', course_id: 'k1', title: 'Eyes', position: 2, video_url: 'https://youtu.be/ghijkl67890', embed_url: 'https://www.youtube.com/embed/ghijkl67890?rel=0&playsinline=1', is_free: false, duration_min: 20, resources: [{ label: 'Eye practice sheet', url: 'https://drive.google.com/file/d/abc/view' }] },
    { _id: 'l3', course_id: 'k1', title: 'Lips', position: 3, video_url: 'https://youtu.be/mnopqr11111', embed_url: 'https://www.youtube.com/embed/mnopqr11111?rel=0&playsinline=1', is_free: false, duration_min: 30 },
    { _id: 'l4', course_id: 'k4', title: 'Free one', position: 1, video_url: 'https://youtu.be/free1234567', embed_url: 'https://www.youtube.com/embed/free1234567?rel=0&playsinline=1', is_free: false }
  ]);
  fm.seed('course_batches', [
    { _id: 'b1', course_id: 'k3', title: 'December batch', mode: 'online', start_date: FUTURE, end_date: '2099-12-15', schedule_text: 'Sat and Sun, 10 AM to 1 PM', seats: 2, meeting_link: 'https://meet.test/secret-room', status: 'open' },
    { _id: 'b2', course_id: 'k3', title: 'Old batch', mode: 'online', start_date: '2020-01-01', end_date: '2020-01-02', seats: 5, status: 'open' },
    { _id: 'b3', course_id: 'k3', title: 'Closed batch', mode: 'online', start_date: '2099-12-20', seats: 5, status: 'closed' },
    { _id: 'b4', course_id: 'k3', title: 'Studio batch', mode: 'in_person', start_date: '2099-12-21', schedule_text: 'Sunday 4 PM', seats: 6, venue: 'Studio, Hyderabad', meeting_link: 'https://meet.test/old-link', status: 'open' }
  ]);
  fm.seed('coupons', [
    { _id: 'cp1', code: 'ORDERS10', discount_percent: 10, active: true, used_count: 0 },
    { _id: 'cp2', code: 'COURSE20', scope: 'courses', discount_percent: 20, active: true, used_count: 0 },
    { _id: 'cp3', code: 'BOTH50', scope: 'both', discount_percent: 50, active: true, used_count: 0 },
    { _id: 'cp4', code: 'FREE100', scope: 'courses', discount_percent: 100, max_uses: 1, active: true, used_count: 0 },
    { _id: 'cp5', code: 'OLD', scope: 'courses', discount_percent: 30, expires_at: '2020-01-01', active: true, used_count: 0 },
    { _id: 'cp6', code: 'FULLUSE', scope: 'courses', discount_percent: 30, max_uses: 1, active: true, used_count: 1 },
    { _id: 'cp7', code: 'OFFNOW', scope: 'courses', discount_percent: 30, active: false, used_count: 0 }
  ]);
}
const enrolments = () => fm.all('course_enrollments');
const coupon = (code) => fm.all('coupons').find((c) => c.code === code);
const enrol = (slug, body, session) => run('POST /courses/:slug/enrol', { params: { slug }, body, session: session || student() });
const paid = (row) => svc.markEnrollmentPaid(Object.assign({}, row), { siteName: 'Kishor Kanna Arts', siteUrl: 'https://shop.test' });

// ================================================================== small helpers
const TODAY = svc.istToday();
const daysFrom = (n) => svc.accessUntil(n, TODAY);
const past = (n) => svc.accessUntil(-n, TODAY) || (() => { const d = new Date(TODAY + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); })();
const pastDay = (n) => { const d = new Date(TODAY + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
// (fm.seed replaces a whole collection, so each call adds to what is already there)
const addRows = (name, rows) => fm.seed(name, fm.all(name).concat(rows));
const seedEnrol = (extra) => addRows('course_enrollments', [Object.assign({ _id: 'e' + (fm.all('course_enrollments').length + 1), customer_id: 'c1', course_id: 'k1', status: 'paid', amount: 600, created_at: '2026-06-01T00:00:00Z', paid_at: '2026-06-01T00:00:00Z' }, extra || {})]);

test('FAQs: "Question | Answer" per line, broken lines skipped, at most 12', () => {
  assert.deepEqual(svc.parseFaqs('Need experience? | No, we start at zero.\nno bar here\n | answer without question\nQuestion only |\nSecond? | Yes | really'), [
    { q: 'Need experience?', a: 'No, we start at zero.' }, { q: 'Second?', a: 'Yes | really' }]);
  assert.equal(svc.parseFaqs(Array.from({ length: 20 }, (_, i) => `Q${i} | A${i}`).join('\n')).length, 12);
  assert.deepEqual(svc.parseFaqs(''), []);
});

test('access days: blank or 0 is lifetime; labels read naturally', () => {
  assert.equal(svc.parseAccessDays(''), null);
  assert.equal(svc.parseAccessDays('0'), null);
  assert.equal(svc.parseAccessDays('abc'), null);
  assert.equal(svc.parseAccessDays('365'), 365);
  assert.equal(svc.parseAccessDays('99999'), 3650);
  assert.equal(svc.accessLabel(null), 'Lifetime access');
  assert.equal(svc.accessLabel(365), '1 year of access');
  assert.equal(svc.accessLabel(730), '2 years of access');
  assert.equal(svc.accessLabel(90), '3 months of access');
  assert.equal(svc.accessLabel(45), '45 days of access');
  assert.equal(svc.accessLabel(1), '1 day of access');
  assert.equal(svc.accessUntil(null, '2026-12-01'), null);
  assert.equal(svc.accessUntil(30, '2026-12-01'), '2026-12-31');
  assert.equal(svc.accessUntil(365, '2026-12-15'), '2027-12-15');
});

test('an enrolment is open through the last day, then closed; lifetime never closes; the longest open one wins', () => {
  assert.equal(svc.isOpen({ status: 'paid' }, '2099-01-01'), true);
  assert.equal(svc.isOpen({ status: 'paid', access_until: '2026-12-15' }, '2026-12-15'), true);
  assert.equal(svc.isOpen({ status: 'paid', access_until: '2026-12-15' }, '2026-12-16'), false);
  assert.equal(svc.isOpen({ status: 'pending' }, '2026-12-15'), false);
  assert.equal(svc.isOpen(null, '2026-12-15'), false);
  const rows = [{ _id: 'a', status: 'paid', access_until: '2026-01-01' }, { _id: 'b', status: 'paid', access_until: '2027-06-01' }, { _id: 'c', status: 'paid' }];
  assert.equal(svc.pickOpen(rows, '2026-12-15')._id, 'c');
  assert.equal(svc.pickOpen(rows.slice(0, 2), '2026-12-15')._id, 'b');
  assert.equal(svc.pickOpen([rows[0]], '2026-12-15'), null);
});

test('art style comes from the art type name; reviewers appear as "First L."', () => {
  assert.equal(svc.categoryFromArtText('Charcoal Pencil Art'), 'Charcoal');
  assert.equal(svc.categoryFromArtText('Water Colour Portrait'), 'Watercolour');
  assert.equal(svc.categoryFromArtText('watercolor'), 'Watercolour');
  assert.equal(svc.categoryFromArtText('Acrylic on Canvas'), 'Canvas');
  assert.equal(svc.categoryFromArtText('Graphite Pencil Sketch'), 'Graphite');
  assert.equal(svc.categoryFromArtText('Digital collage'), '');
  assert.equal(svc.REVIEW_NAME('Priya Sharma'), 'Priya S.');
  assert.equal(svc.REVIEW_NAME('Anil Kumar Reddy'), 'Anil R.');
  assert.equal(svc.REVIEW_NAME('Madonna'), 'Madonna');
  assert.equal(svc.REVIEW_NAME(''), 'Student');
  assert.deepEqual(svc.reviewSummary([{ rating: 5 }, { rating: 4 }, { rating: 4 }]), { count: 3, average: 4.3 });
  assert.deepEqual(svc.reviewSummary([]), { count: 0, average: 0 });
});

// ================================================================== access period
test('a course with a limited access period stamps the last day when the student pays', async () => {
  reset();
  await fm.db.updateById('courses', 'k1', { access_days: 30 });
  fm.seed('course_enrollments', [{ _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600, created_at: '2026-06-01T00:00:00Z' }]);
  await paid({ _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600 });
  const row = enrolments().find((e) => e._id === 'e1');
  assert.equal(row.status, 'paid');
  assert.equal(row.access_until, daysFrom(30));
});

test('a lifetime course gets no end date', async () => {
  reset();
  fm.seed('course_enrollments', [{ _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600, created_at: '2026-06-01T00:00:00Z' }]);
  await paid({ _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600 });
  assert.equal(enrolments().find((e) => e._id === 'e1').access_until, undefined);
});

test('after the access period ends the student cannot open the lessons, and the course page says so', async () => {
  reset();
  seedEnrol({ access_until: pastDay(3), completed: ['l1'] });
  assert.equal(await svc.isEnrolled('c1', 'k1'), false);
  const learn = await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(learn.redirected, '/courses/portrait-basics');
  const page = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(page.rendered.view, 'course-detail');
  assert.equal(page.rendered.data.enrolled, false);
  assert.equal(page.rendered.data.expiredOn, pastDay(3));
  // the lesson videos stay locked
  assert.ok(page.rendered.data.lessons.every((l) => l.is_free || l.embed === null));
});

test('a student whose access runs until today can still learn', async () => {
  reset();
  seedEnrol({ access_until: TODAY });
  assert.equal(await svc.isEnrolled('c1', 'k1'), true);
  const learn = await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(learn.rendered.view, 'learn');
  assert.equal(learn.rendered.data.accessUntil, TODAY);
});

test('enrolling again after the access ended keeps the old progress and sketches', async () => {
  reset();
  seedEnrol({ _id: 'old', access_until: pastDay(10), completed: ['l1', 'l2'], last_lesson_id: 'l2', submissions: [{ url: 'https://x/y.jpg', created_at: '2026-06-02T00:00:00Z' }], completed_at: '2026-06-20T00:00:00Z' });
  addRows('course_enrollments', [{ _id: 'new', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600, created_at: '2026-12-01T00:00:00Z' }]);
  await paid({ _id: 'new', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600 });
  const row = enrolments().find((e) => e._id === 'new');
  assert.deepEqual(row.completed.sort(), ['l1', 'l2']);
  assert.equal(row.last_lesson_id, 'l2');
  assert.equal(row.submissions.length, 1);
  assert.equal(row.completed_at, '2026-06-20T00:00:00Z');
  assert.equal(await svc.isEnrolled('c1', 'k1'), true);
});

test('the student counts once in the admin numbers even after a renewal', () => {
  const sum = svc.summarizeEnrollments([
    { course_id: 'k1', customer_id: 'c1', status: 'paid', amount: 600 },
    { course_id: 'k1', customer_id: 'c1', status: 'paid', amount: 600 },
    { course_id: 'k1', customer_id: 'c2', status: 'paid', amount: 600 }]);
  assert.equal(sum.k1.students, 2);
  assert.equal(sum.k1.income, 1800);
});

// ================================================================== course page details
test('the course page carries the new details, with the Google title and description the owner typed', async () => {
  reset();
  await fm.db.updateById('courses', 'k1', { category: 'Graphite', language: 'Telugu and English', materials: 'HB pencil\n\n2B pencil', access_days: 365,
    faqs_text: 'Need experience? | No.', meta_title: 'Learn Portraits Online', meta_description: 'Step by step portrait drawing.' });
  const page = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } });
  const c = page.rendered.data.course;
  assert.equal(c.category, 'Graphite');
  assert.equal(c.language, 'Telugu and English');
  assert.deepEqual(c.materials_list, ['HB pencil', '2B pencil']);
  assert.equal(c.access_text, '1 year of access');
  assert.equal(c.lifetime, false);
  assert.equal(c.faqs.length, 1);
  assert.equal(c.meta_title, 'Learn Portraits Online');
  assert.equal(page.rendered.data.instructor.name, 'Kishor Kanna Arts');
});

test('an unknown art style typed into the form is ignored', async () => {
  reset();
  const r = await run('POST /admin/courses/:id/update', { params: { id: 'k1' }, body: { title: 'Portrait Basics', category: 'Pottery', level: 'Professional', access_days: '' }, session: admin() });
  assert.ok(r.redirected);
  const c = fm.all('courses').find((x) => x._id === 'k1');
  assert.equal(c.category, '');
  assert.equal(c.level, 'Professional');
  assert.equal(c.access_days, null);
});

test('the Courses page can be filtered by art style, offering only styles that have a course', async () => {
  reset();
  await fm.db.updateById('courses', 'k1', { category: 'Graphite' });
  await fm.db.updateById('courses', 'k3', { category: 'Charcoal' });
  const all = await run('GET /courses', {});
  assert.deepEqual(all.rendered.data.categories, ['Graphite', 'Charcoal']);
  const only = await run('GET /courses', { query: { category: 'Charcoal' } });
  assert.deepEqual(only.rendered.data.courses.map((c) => c.slug), ['weekend-workshop']);
  assert.equal(only.rendered.data.category, 'Charcoal');
});

// ================================================================== genuine reviews
test('only a student with open access who has started the course can review it', async () => {
  reset();
  const none = await run('POST /learn/:slug/review', { params: { slug: 'portrait-basics' }, body: { rating: '5', text: 'Lovely course, learned a lot.' }, session: student() });
  assert.equal(none.redirected, '/courses/portrait-basics');
  seedEnrol({ completed: [] });
  const early = await run('POST /learn/:slug/review', { params: { slug: 'portrait-basics' }, body: { rating: '5', text: 'Lovely course, learned a lot.' }, session: student() });
  assert.match(early.redirected, /msg=reviewearly/);
  assert.equal(fm.all('course_reviews').length, 0);
});

test('a review needs a star rating and a few words; it waits for approval and shows the name as First L.', async () => {
  reset();
  seedEnrol({ completed: ['l1'] });
  const bad1 = await run('POST /learn/:slug/review', { params: { slug: 'portrait-basics' }, body: { rating: '9', text: 'Lovely course, learned a lot.' }, session: student() });
  const bad2 = await run('POST /learn/:slug/review', { params: { slug: 'portrait-basics' }, body: { rating: '4', text: 'ok' }, session: student() });
  assert.match(bad1.redirected, /msg=reviewbad/);
  assert.match(bad2.redirected, /msg=reviewbad/);
  const ok = await run('POST /learn/:slug/review', { params: { slug: 'portrait-basics' }, body: { rating: '5', text: 'Lovely course, learned a lot.' }, session: student() });
  assert.match(ok.redirected, /msg=reviewok/);
  const rows = fm.all('course_reviews');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'pending');
  assert.equal(rows[0].name, 'Priya S.');
  assert.equal(rows[0].rating, 5);
  // not public yet
  const page = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } });
  assert.equal(page.rendered.data.reviews.length, 0);
  assert.equal(page.rendered.data.reviewStats.count, 0);
});

test('writing again replaces the review (one per student) and asks for approval again; the owner decides what shows', async () => {
  reset();
  seedEnrol({ completed: ['l1'] });
  await run('POST /learn/:slug/review', { params: { slug: 'portrait-basics' }, body: { rating: '3', text: 'It was fine for a start.' }, session: student() });
  const id = fm.all('course_reviews')[0]._id;
  const approve = await run('POST /admin/course-reviews/:id/approve', { params: { id }, body: {}, session: admin() });
  assert.match(approve.redirected, /\/admin\/course-reviews/);
  let page = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } });
  assert.equal(page.rendered.data.reviews.length, 1);
  assert.deepEqual(page.rendered.data.reviewStats, { count: 1, average: 3 });
  await run('POST /learn/:slug/review', { params: { slug: 'portrait-basics' }, body: { rating: '5', text: 'After more practice it is wonderful.' }, session: student() });
  assert.equal(fm.all('course_reviews').length, 1);
  assert.equal(fm.all('course_reviews')[0].status, 'pending');
  page = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } });
  assert.equal(page.rendered.data.reviews.length, 0);
  await run('POST /admin/course-reviews/:id/approve', { params: { id }, body: {}, session: admin() });
  await run('POST /admin/course-reviews/:id/hide', { params: { id }, body: {}, session: admin() });
  page = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } });
  assert.equal(page.rendered.data.reviews.length, 0);
  await run('POST /admin/course-reviews/:id/delete', { params: { id }, body: {}, session: admin() });
  assert.equal(fm.all('course_reviews').length, 0);
});

test('the admin review list filters by status and names the course', async () => {
  reset();
  fm.seed('course_reviews', [
    { _id: 'r1', course_id: 'k1', customer_id: 'c1', rating: 5, text: 'Great teacher indeed.', name: 'Priya S.', status: 'pending', created_at: '2026-12-01T00:00:00Z' },
    { _id: 'r2', course_id: 'k1', customer_id: 'c2', rating: 4, text: 'Good pace and clear.', name: 'Arjun R.', status: 'approved', created_at: '2026-12-02T00:00:00Z' }]);
  const waiting = await run('GET /admin/course-reviews', { session: admin() });
  assert.deepEqual(waiting.rendered.data.rows.map((r) => r._id || r.id), ['r1']);
  assert.equal(waiting.rendered.data.rows[0].course_title, 'Portrait Basics');
  assert.deepEqual(waiting.rendered.data.counts, { pending: 1, approved: 1, hidden: 0, all: 2 });
  const all = await run('GET /admin/course-reviews', { query: { filter: 'all' }, session: admin() });
  assert.equal(all.rendered.data.rows.length, 2);
  const guest = await run('GET /admin/course-reviews', {});
  assert.equal(guest.rendered, null);
});

// ================================================================== certificates
function finishCourse(extra) {
  seedEnrol(Object.assign({ _id: 'e9abcdef12', completed: ['l1', 'l2', 'l3'], completed_at: '2026-12-01T10:00:00Z' }, extra || {}));
}

test('a finished student gets a certificate with a number, a check link and a QR code; it is stored for the check page', async () => {
  reset();
  finishCourse();
  const r = await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(r.rendered.view, 'certificate');
  const d = r.rendered.data;
  assert.equal(d.student, 'Priya Sharma');
  assert.equal(d.certId, 'KKA-ABCDEF12');
  assert.match(d.certId, /^KKA-[0-9A-F]{8}$/);
  assert.equal(d.verifyUrl, 'https://shop.test/verify-certificate/' + d.certId);
  assert.match(d.qrSvg, /^<svg/);
  assert.equal(fm.all('course_certificates').length, 1);
  // opening it twice does not make a second record
  await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(fm.all('course_certificates').length, 1);
});

test('the certificate stays available after the access period ends, but not before finishing', async () => {
  reset();
  finishCourse({ access_until: pastDay(30) });
  const r = await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(r.rendered.view, 'certificate');
  reset();
  seedEnrol({ completed: ['l1'] });
  const early = await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(early.redirected, '/learn/portrait-basics');
  const other = await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student({ customerId: 'c2' }) });
  assert.equal(other.redirected, '/courses/portrait-basics');
});

test('anyone can check a certificate number; unknown or badly typed numbers are "not found"', async () => {
  reset();
  finishCourse();
  const made = await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student() });
  const number = made.rendered.data.certId;
  const good = await run('GET /verify-certificate/:number', { params: { number: number.toLowerCase() } });
  assert.equal(good.rendered.view, 'verify-certificate');
  assert.equal(good.rendered.data.cert.student_name, 'Priya Sharma');
  assert.equal(good.rendered.data.cert.course_title, 'Portrait Basics');
  assert.notEqual(good.status, 404);
  for (const bad of ['KKA-00000000', 'nonsense', 'KKA-1234', "KKA-'; DROP", '']) {
    const r = await run('GET /verify-certificate/:number', { params: { number: bad } });
    assert.equal(r.rendered.data.cert, null, bad);
    assert.equal(r.status, 404, bad);
  }
  const typed = await run('GET /verify-certificate', { query: { number: ' kka-0a1b2c3d ' } });
  assert.equal(typed.redirected, '/verify-certificate/KKA-0A1B2C3D');
  const blank = await run('GET /verify-certificate', {});
  assert.equal(blank.rendered.data.checked, false);
});

test('a certificate printed before the check page existed can still be checked', async () => {
  reset();
  finishCourse();
  assert.equal(fm.all('course_certificates').length, 0);
  const cert = await svc.findCertificate(svc.certNumber('e9abcdef12'));
  assert.equal(cert.student_name, 'Priya Sharma');
  assert.equal(cert.course_title, 'Portrait Basics');
  assert.equal(fm.all('course_certificates').length, 1);
  assert.equal(await svc.findCertificate('KKA-FFFFFFFF'), null);
});

test('if the student or course is renamed, the check page shows the current names', async () => {
  reset();
  finishCourse();
  await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student() });
  await fm.db.updateById('courses', 'k1', { title: 'Portrait Basics Plus' });
  await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student() });
  const cert = await svc.findCertificate(svc.certNumber('e9abcdef12'));
  assert.equal(cert.course_title, 'Portrait Basics Plus');
  assert.equal(fm.all('course_certificates').length, 1);
});

// ================================================================== student dashboard
test('My Courses shows totals, payment history, live classes to come and the end of access', async () => {
  reset();
  seedEnrol({ _id: 'p1', completed: ['l1', 'l2', 'l3'], completed_at: '2026-11-01T00:00:00Z', access_until: pastDay(5), amount: 600, method: 'razorpay' });
  seedEnrol({ _id: 'p2', course_id: 'k3', batch_id: 'b1', amount: 3000, method: 'razorpay', coupon_code: 'COURSE20' });
  const r = await run('GET /account/courses', { session: student() });
  assert.equal(r.rendered.view, 'account/my-courses');
  const d = r.rendered.data;
  assert.deepEqual(d.totals, { mine: 2, inProgress: 1, completed: 1 });
  assert.equal(d.payments.length, 2);
  assert.ok(d.payments.some((p) => p.amount === 3000 && p.coupon === 'COURSE20'));
  const ended = d.courses.find((c) => c.slug === 'portrait-basics');
  assert.equal(ended.open, false);
  assert.equal(ended.access_until, pastDay(5));
  assert.equal(d.upcoming.length, 1);
  assert.match(d.upcoming[0].title, /December batch/);
  assert.equal(d.upcoming[0].meeting_link, 'https://meet.test/secret-room');
});

test('a student sees only their own courses, payments and meeting links', async () => {
  reset();
  seedEnrol({ customer_id: 'c2', course_id: 'k3', batch_id: 'b1', amount: 3000 });
  const r = await run('GET /account/courses', { session: student() });
  assert.deepEqual(r.rendered.data.totals, { mine: 0, inProgress: 0, completed: 0 });
  assert.equal(r.rendered.data.payments.length, 0);
  assert.equal(r.rendered.data.upcoming.length, 0);
});

// ================================================================== attendance
test('the owner marks who came to a live class; only paid students of that batch count; a future date is refused', async () => {
  reset();
  seedEnrol({ _id: 'a1', customer_id: 'c1', course_id: 'k3', batch_id: 'b1', amount: 3000 });
  seedEnrol({ _id: 'a2', customer_id: 'c2', course_id: 'k3', batch_id: 'b4', amount: 3000 });
  const page = await run('GET /admin/courses/:id/attendance', { params: { id: 'k3' }, query: { batch: 'b1' }, session: admin() });
  assert.equal(page.rendered.view, 'admin/course-attendance');
  assert.deepEqual(page.rendered.data.students.map((s) => s.id), ['c1']);
  const day = pastDay(2);
  const save = await run('POST /admin/courses/:id/attendance', { params: { id: 'k3' }, body: { batch_id: 'b1', date: day, present: ['c1', 'c2', 'zzz'] }, session: admin() });
  assert.match(save.redirected, /msg=saved/);
  const rows = fm.all('course_attendance');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].present, ['c1']);
  assert.equal(rows[0].date, day);
  // saving the same day again changes it instead of adding a second record
  await run('POST /admin/courses/:id/attendance', { params: { id: 'k3' }, body: { batch_id: 'b1', date: day }, session: admin() });
  assert.equal(fm.all('course_attendance').length, 1);
  assert.deepEqual(fm.all('course_attendance')[0].present, []);
  const future = await run('POST /admin/courses/:id/attendance', { params: { id: 'k3' }, body: { batch_id: 'b1', date: '2099-01-01', present: ['c1'] }, session: admin() });
  assert.match(future.redirected, /msg=baddate/);
  assert.equal(fm.all('course_attendance').length, 1);
  // a batch of another course is refused
  const wrong = await run('POST /admin/courses/:id/attendance', { params: { id: 'k1' }, body: { batch_id: 'b1', date: day, present: ['c1'] }, session: admin() });
  assert.equal(wrong.redirected, '/admin/courses/k1/attendance');
  assert.equal(fm.all('course_attendance').length, 1);
});

test('the student sees how many classes they attended', async () => {
  reset();
  seedEnrol({ _id: 'a1', customer_id: 'c1', course_id: 'k3', batch_id: 'b1', amount: 3000 });
  fm.seed('course_attendance', [
    { _id: 't1', course_id: 'k3', batch_id: 'b1', date: pastDay(3), present: ['c1'] },
    { _id: 't2', course_id: 'k3', batch_id: 'b1', date: pastDay(2), present: [] },
    { _id: 't3', course_id: 'k3', batch_id: 'b1', date: pastDay(1), present: ['c1', 'c2'] }]);
  const r = await run('GET /account/courses', { session: student() });
  assert.deepEqual(r.rendered.data.courses.find((c) => c.slug === 'weekend-workshop').attendance, { held: 3, present: 2 });
  assert.deepEqual(svc.attendanceSummary(fm.all('course_attendance'), 'c2'), { held: 3, present: 1 });
});

// ================================================================== reports
test('the report counts each student once, adds up income, completion and reviews, and covers 12 months', () => {
  const enrollments = [
    { course_id: 'k1', customer_id: 'c1', status: 'paid', amount: 600, paid_at: '2026-12-02T05:00:00Z', completed_at: '2026-12-10T00:00:00Z' },
    { course_id: 'k1', customer_id: 'c1', status: 'paid', amount: 600, paid_at: '2026-11-02T05:00:00Z' },
    { course_id: 'k1', customer_id: 'c2', status: 'paid', amount: 500, paid_at: '2026-11-20T05:00:00Z' },
    { course_id: 'k1', customer_id: 'c3', status: 'pending', amount: 600, created_at: '2026-11-21T05:00:00Z' },
    { course_id: 'k2', customer_id: 'c1', status: 'paid', amount: 900, paid_at: '2026-12-03T05:00:00Z' }];
  const reviews = [{ course_id: 'k1', rating: 5, status: 'approved' }, { course_id: 'k1', rating: 4, status: 'approved' }, { course_id: 'k1', rating: 1, status: 'pending' }];
  const rep = svc.buildCourseReport({ courses: [{ id: 'k1', title: 'Portrait Basics', status: 'published' }, { id: 'k2', title: 'Other', status: 'draft' }], enrollments, reviews, months: 12, now: '2026-12-15T06:00:00Z' });
  const k1 = rep.rows.find((r) => r.id === 'k1');
  assert.deepEqual([k1.students, k1.income, k1.pending, k1.completed, k1.completionPct, k1.reviews, k1.rating], [2, 1700, 1, 1, 50, 2, 4.5]);
  assert.equal(rep.totals.students, 2);
  assert.equal(rep.totals.income, 2600);
  assert.equal(rep.totals.pending, 1);
  assert.equal(rep.monthly.length, 12);
  assert.equal(rep.monthly[11].month, '2026-12');
  assert.deepEqual([rep.monthly[11].enrolments, rep.monthly[11].income], [2, 1500]);
  assert.deepEqual([rep.monthly[10].enrolments, rep.monthly[10].income], [2, 1100]);
});

test('the report page is for the owner only', async () => {
  reset();
  const guest = await run('GET /admin/course-reports', {});
  assert.equal(guest.rendered, null);
  const owner = await run('GET /admin/course-reports', { session: admin() });
  assert.equal(owner.rendered.view, 'admin/course-reports');
  assert.equal(owner.rendered.data.report.rows.length, 6);
});

// ================================================================== art style links
test('an artwork page points to a course of the same art style, and to nothing when there is none', async () => {
  reset();
  await fm.db.updateById('courses', 'k1', { category: 'Graphite' });
  const hit = await svc.courseForArt('Graphite Pencil Portrait');
  assert.equal(hit.slug, 'portrait-basics');
  assert.equal(hit.category, 'Graphite');
  assert.equal(hit.count, 1);
  assert.equal(await svc.courseForArt('Watercolour'), null);
  assert.equal(await svc.courseForArt('Digital collage'), null);
  assert.equal(await svc.courseForArt(''), null);
});

test('a draft course is never offered on an artwork page', async () => {
  reset();
  await fm.db.updateById('courses', 'k6', { category: 'Charcoal' });
  assert.equal(await svc.courseForArt('Charcoal Portrait'), null);
});

test("the course page shows the artist's own finished work in the same style (portfolio photos first)", async () => {
  reset();
  fm.seed('portfolio_items', [
    { _id: 'pi1', title: 'Grandfather', category: 'Graphite Pencil', image_url: 'https://img/pi1.jpg', created_at: '2026-12-01T00:00:00Z' },
    { _id: 'pi2', title: 'Charcoal Girl', category: 'Charcoal', image_url: 'https://img/pi2.jpg', created_at: '2026-12-02T00:00:00Z' },
    { _id: 'pi3', title: 'No photo', category: 'Graphite', image_url: '', created_at: '2026-12-03T00:00:00Z' }]);
  fm.seed('artworks', [{ _id: 'aw1', title: 'Pencil Sketch', category: 'Graphite Sketch', image: 'https://img/aw1.jpg', created_at: '2026-11-01T00:00:00Z' }]);
  const list = await svc.showcaseFor('Graphite', 6);
  assert.deepEqual(list.map((x) => x.href), ['/our-portfolio/pi1', '/portfolio/aw1']);
  assert.deepEqual(await svc.showcaseFor('Other', 6), []);
  assert.deepEqual(await svc.showcaseFor('', 6), []);
  assert.equal((await svc.showcaseFor('Graphite', 1)).length, 1);
});

// ================================================================== pages and security
const PAGE_FILES = ['views/verify-certificate.ejs', 'views/certificate.ejs', 'views/course-detail.ejs', 'views/courses.ejs', 'views/learn.ejs', 'views/account/my-courses.ejs',
  'views/admin/course-reviews.ejs', 'views/admin/course-attendance.ejs', 'views/admin/course-reports.ejs', 'views/admin/course-edit.ejs', 'views/partials/learn-card.ejs'];

function ejsProblems(src) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => src.slice(0, i).split('\n').length;
  while ((m = re.exec(src))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ' opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '"'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}
// A tiny stand-in for EJS, enough to prove a page draws with real route data.
function renderEjs(src, locals) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let code = 'let __o="";'; let last = 0; let m;
  const re = /<%([-=_#]?)([\s\S]*?)([-_]?)%>/g;
  while ((m = re.exec(src))) {
    code += '__o+=' + JSON.stringify(src.slice(last, m.index)) + ';';
    if (m[1] === '=') code += '__o+=__esc(' + m[2] + ');'; else if (m[1] === '-') code += '__o+=(' + m[2] + ');'; else if (m[1] !== '#') code += m[2] + '\n';
    last = re.lastIndex;
  }
  code += '__o+=' + JSON.stringify(src.slice(last)) + ';return __o;';
  return new Function('__esc', 'with(this){' + code + '}').call(locals, esc);
}
const pageLocals = (data) => Object.assign({
  settings: { site_name: 'Kishor Kanna Arts', whatsapp_number: '+91 99999 11111', artist_name: 'Kishor Kanna' }, siteUrl: 'https://shop.test',
  include: (f, d) => (/learn-card/.test(f) ? renderEjs(read('views/partials/learn-card.ejs'), Object.assign({}, pageLocals(data), d)) : ''),
  prettyDate: svc.prettyDate, formatMinutes: svc.formatMinutes, isImageUrl: svc.isImageUrl, resourcesToText: svc.resourcesToText,
  cld: (u) => u, safeJson: (o) => JSON.stringify(o), COURSE_LEVELS: ['All levels', 'Beginner', 'Intermediate', 'Advanced', 'Professional'],
  COURSE_CATEGORIES: svc.COURSE_CATEGORIES, COURSE_TRACKS: ['Self-Paced Foundations'], active: '', csrfToken: 'tok', isCustomer: true
}, data);
const draws = (view, data) => renderEjs(read('views/' + view + '.ejs'), pageLocals(data));

test('every new or changed course page has balanced EJS tags and no inline click handlers', () => {
  for (const f of PAGE_FILES) {
    const src = read(f);
    assert.deepEqual(ejsProblems(src), [], f);
    const markup = src.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<%[\s\S]*?%>/g, '');
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(markup), f + ': inline handlers are blocked on the live site');
  }
});

test('the course page draws with real data: details, teacher, reviews, FAQs, finished artwork', async () => {
  reset();
  await fm.db.updateById('courses', 'k1', { category: 'Graphite', language: 'Telugu', materials: 'HB pencil', access_days: 365, faqs_text: 'Need experience? | No.' });
  fm.seed('portfolio_items', [{ _id: 'pi1', title: 'Grandfather', category: 'Graphite', image_url: 'https://img/pi1.jpg' }]);
  fm.seed('course_reviews', [{ _id: 'r1', course_id: 'k1', customer_id: 'c1', rating: 5, text: 'Great teacher, clear steps.', name: 'Priya S.', status: 'approved' }]);
  const r = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } });
  const html = draws('course-detail', r.rendered.data);
  for (const t of ['Course details', 'Telugu', '1 year of access', 'HB pencil', 'Need experience?', 'Priya S.', 'Verified student', 'Grandfather', 'Finished artwork by your teacher', 'Kishor Kanna']) assert.ok(html.includes(t), t);
  assert.ok(!html.includes('https://youtu.be/ghijkl67890') && !html.includes('ghijkl67890'), 'locked lesson video stays out of the public page');
});

test('the course page draws for a student whose access ended', async () => {
  reset();
  seedEnrol({ access_until: pastDay(2) });
  const r = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' }, session: student() });
  const html = draws('course-detail', Object.assign({}, r.rendered.data, { loggedIn: true }));
  assert.match(html, /Your access to this course ended on/);
});

test('the Courses list, My Courses, the review box and the certificate pages draw with real data', async () => {
  reset();
  await fm.db.updateById('courses', 'k1', { category: 'Graphite' });
  seedEnrol({ _id: '64b0c0ffee0123456789abcd', completed: ['l1', 'l2', 'l3'], completed_at: '2026-12-01T10:00:00Z', access_until: daysFrom(40) });
  seedEnrol({ _id: 'p2', course_id: 'k3', batch_id: 'b1', amount: 3000, method: 'razorpay', coupon_code: 'COURSE20' });
  const list = await run('GET /courses', { session: student() });
  assert.match(draws('courses', list.rendered.data), /Graphite/);
  const mine = await run('GET /account/courses', { session: student() });
  const mineHtml = draws('account/my-courses', mine.rendered.data);
  for (const t of ['Payment history', 'Upcoming live classes', 'December batch', 'COURSE20', 'Completed']) assert.ok(mineHtml.includes(t), t);
  const learn = await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: student() });
  const learnHtml = draws('learn', Object.assign({}, learn.rendered.data, { msg: '' }));
  assert.ok(learnHtml.includes('Rate this course') && learnHtml.includes('/learn/portrait-basics/review'));
  assert.ok(learnHtml.includes('Your access runs until'));
  const cert = await run('GET /learn/:slug/certificate', { params: { slug: 'portrait-basics' }, session: student() });
  const certHtml = draws('certificate', cert.rendered.data);
  for (const t of ['Priya Sharma', 'Portrait Basics', cert.rendered.data.certId, 'not a government-recognised qualification', '<svg', 'verify-certificate']) assert.ok(certHtml.includes(t), t);
  const ver = await run('GET /verify-certificate/:number', { params: { number: cert.rendered.data.certId } });
  const verHtml = draws('verify-certificate', ver.rendered.data);
  assert.ok(verHtml.includes('This certificate is genuine') && verHtml.includes('Priya Sharma'));
  const no = await run('GET /verify-certificate/:number', { params: { number: 'KKA-00000000' } });
  assert.ok(draws('verify-certificate', no.rendered.data).includes('We could not find that certificate'));
});

test('the new admin pages draw with real data', async () => {
  reset();
  fm.seed('course_reviews', [{ _id: 'r1', course_id: 'k1', customer_id: 'c1', rating: 5, text: 'Great teacher, clear steps.', name: 'Priya S.', status: 'pending', created_at: '2026-12-01T00:00:00Z' }]);
  seedEnrol({ _id: 'a1', customer_id: 'c1', course_id: 'k3', batch_id: 'b1', amount: 3000 });
  const rev = await run('GET /admin/course-reviews', { session: admin() });
  assert.ok(draws('admin/course-reviews', rev.rendered.data).includes('Great teacher, clear steps.'));
  const att = await run('GET /admin/courses/:id/attendance', { params: { id: 'k3' }, query: { batch: 'b1' }, session: admin() });
  const attHtml = draws('admin/course-attendance', att.rendered.data);
  assert.ok(attHtml.includes('Priya Sharma') && attHtml.includes('name="present"'));
  const none = await run('GET /admin/courses/:id/attendance', { params: { id: 'k1' }, session: admin() });
  assert.ok(draws('admin/course-attendance', none.rendered.data).includes('no batch yet'));
  const rep = await run('GET /admin/course-reports', { session: admin() });
  const repHtml = draws('admin/course-reports', rep.rendered.data);
  assert.ok(repHtml.includes('Portrait Basics') && repHtml.includes('Last 12 months'));
  const edit = await run('GET /admin/courses/:id', { params: { id: 'k1' }, session: admin() });
  const editHtml = draws('admin/course-edit', Object.assign({ fm: svc.formatMinutes }, edit.rendered.data));
  for (const t of ['name="category"', 'name="access_days"', 'name="faqs_text"', 'name="meta_title"', 'Professional']) assert.ok(editHtml.includes(t), t);
});

test('the new routes are loaded by server.js, so the site-wide security-token check (tests/csrf-coverage.test.js) covers every POST in them', () => {
  const server = read('server.js');
  assert.match(server, /require\('\.\/routes\/academy-extras'\)\(app\)/);
  const extras = read('routes/academy-extras.js');
  assert.ok(!/app\.(all|route)\(|Router\(/.test(extras), 'plain app.get / app.post only, so the token check wraps them');
  assert.equal((extras.match(/app\.post\(/g) || []).length, 7);   // review, 3 review actions, attendance, student artwork approve and hide
});

test('only the owner can reach the new admin pages and actions', async () => {
  reset();
  fm.seed('course_reviews', [{ _id: 'r1', course_id: 'k1', customer_id: 'c1', rating: 5, text: 'Great teacher indeed.', name: 'Priya S.', status: 'pending' }]);
  for (const [key, params] of [['GET /admin/course-reviews', {}], ['GET /admin/course-reports', {}], ['GET /admin/courses/:id/attendance', { id: 'k3' }]]) {
    const r = await run(key, { params, session: student() });
    assert.equal(r.rendered, null, key);
  }
  await run('POST /admin/course-reviews/:id/approve', { params: { id: 'r1' }, session: student() });
  await run('POST /admin/course-reviews/:id/delete', { params: { id: 'r1' }, session: student() });
  assert.equal(fm.all('course_reviews').length, 1);
  assert.equal(fm.all('course_reviews')[0].status, 'pending');
});
