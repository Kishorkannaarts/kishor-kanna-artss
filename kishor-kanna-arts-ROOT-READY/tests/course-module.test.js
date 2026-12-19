// Studio Academy (the course module): the real route and service code, run against a pretend database.
//  - an empty course is never put on sale; a live course sells only while a batch has a free seat
//  - course coupons: scope (orders / courses / both), expiry, usage limit, price, 100% off, counted once when paid
//  - live batches: pick one, seats left, the private joining link stays private
//  - paying twice (webhook + return page) unlocks once; a payment on an older link still unlocks
//  - "Continue" resumes where the student stopped; progress; lesson downloads reach enrolled students only
//  - sketch feedback: stored on the right sketch, the student is told once, the student sees it
//  - admin: lesson order (up / down), lessons with notes only, batches, coupon scope
//  - the pages: light videos, phone enrol bar, nothing private in public pages, no blocked inline handlers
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

// ================================================================== plain helpers
test('priceAfterCoupon: whole rupees, never below zero, 100% makes it free', () => {
  assert.deepEqual(svc.priceAfterCoupon(600, 20), { list: 600, discount: 120, final: 480 });
  assert.deepEqual(svc.priceAfterCoupon(999, 15), { list: 999, discount: 150, final: 849 });
  assert.deepEqual(svc.priceAfterCoupon(600, 100), { list: 600, discount: 600, final: 0 });
  assert.deepEqual(svc.priceAfterCoupon(600, 250), { list: 600, discount: 600, final: 0 });
  assert.deepEqual(svc.priceAfterCoupon(600, -5), { list: 600, discount: 0, final: 600 });
  assert.deepEqual(svc.priceAfterCoupon('abc', 'x'), { list: 0, discount: 0, final: 0 });
});

test('dates and lengths: the words shown on the pages', () => {
  assert.equal(svc.prettyDate('2026-12-14'), '14 Dec 2026');
  assert.equal(svc.prettyDate('nonsense'), '');
  assert.equal(svc.dateRange('2026-12-14', '2026-12-28'), '14 Dec 2026 – 28 Dec 2026');
  assert.equal(svc.dateRange('2026-12-14', '2026-12-14'), '14 Dec 2026');
  assert.equal(svc.dateRange('2026-12-14', ''), '14 Dec 2026');
  assert.equal(svc.cleanDate('2026-02-30'), '', 'a day that does not exist');
  assert.equal(svc.cleanDate('2026-12-14'), '2026-12-14');
  assert.equal(svc.istToday(new Date('2026-12-07T20:00:00Z')), '2026-12-08', 'India is 5h30 ahead of UTC');
  assert.equal(svc.formatMinutes(75), '1 h 15 min');
  assert.equal(svc.formatMinutes(40), '40 min');
  assert.equal(svc.formatMinutes(120), '2 h');
  assert.equal(svc.formatMinutes(0), '');
});

test('lesson video links: YouTube, Vimeo and Google Drive only', () => {
  assert.match(svc.lessonEmbedUrl('https://youtu.be/abcdef12345'), /^https:\/\/www\.youtube\.com\/embed\/abcdef12345/);
  assert.match(svc.lessonEmbedUrl('https://vimeo.com/123456'), /player\.vimeo\.com\/video\/123456/);
  assert.match(svc.lessonEmbedUrl('https://drive.google.com/file/d/AbC_123/view'), /drive\.google\.com\/file\/d\/AbC_123\/preview/);
  assert.equal(svc.lessonEmbedUrl('https://evil.example.com/video.mp4'), null);
  assert.equal(svc.lessonEmbedUrl(''), null);
});

test('download lines: "Name | link", http(s) only, at most 10', () => {
  const list = svc.parseResources('Eye sheet | https://drive.google.com/file/d/1/view\nhttps://www.example.com/a.pdf\n   \nbad | javascript:alert(1)\nftp | ftp://x.test/f\nNo link here');
  assert.deepEqual(list, [
    { label: 'Eye sheet', url: 'https://drive.google.com/file/d/1/view' },
    { label: 'example.com', url: 'https://www.example.com/a.pdf' }
  ]);
  const many = Array.from({ length: 14 }, (_, i) => `File ${i} | https://x.test/${i}`).join('\n');
  assert.equal(svc.parseResources(many).length, 10);
  assert.equal(svc.parseResources('A'.repeat(200) + ' | https://x.test/a')[0].label.length, 80);
  assert.equal(svc.resourcesToText([{ label: 'A', url: 'https://x.test/a' }]), 'A | https://x.test/a');
  assert.ok(svc.isImageUrl('https://x.test/a.JPG?w=1'));
  assert.ok(svc.isImageUrl('https://res.cloudinary.com/x/image/upload/v1/kka/pic1.jpg'));
  assert.ok(!svc.isImageUrl('https://drive.google.com/file/d/1/view'));
});

test('progress: "Continue" opens where the student stopped, else the next lesson not done', () => {
  const lessons = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  assert.deepEqual(svc.progressFor(lessons, { completed: [] }), { completed: [], done: 0, total: 4, percent: 0, resume_id: 'a', finished: false });
  assert.equal(svc.progressFor(lessons, { completed: ['a', 'b'] }).resume_id, 'c');
  assert.equal(svc.progressFor(lessons, { completed: ['a', 'b'] }).percent, 50);
  assert.equal(svc.progressFor(lessons, { completed: ['a'], last_lesson_id: 'c' }).resume_id, 'c', 'was watching lesson 3');
  assert.equal(svc.progressFor(lessons, { completed: ['a', 'c'], last_lesson_id: 'c' }).resume_id, 'b', 'last one is done: first not done');
  const all = svc.progressFor(lessons, { completed: ['a', 'b', 'c', 'd'], last_lesson_id: 'b' });
  assert.equal(all.finished, true); assert.equal(all.percent, 100); assert.equal(all.resume_id, 'b');
  assert.equal(svc.progressFor(lessons, { completed: ['gone-lesson', 'a'] }).done, 1, 'a deleted lesson does not count');
  assert.equal(svc.progressFor([], { completed: [] }).resume_id, '');
  assert.equal(svc.progressFor(lessons, null).resume_id, 'a');
});

test('batches and what can be bought', () => {
  const today = '2026-12-07';
  const b = (o) => svc.decorateBatch(Object.assign({ start_date: '2026-12-20', status: 'open' }, o), o && o.taken || 0, today);
  assert.equal(b({ seats: 5 }).seats_left, 5);
  assert.equal(svc.decorateBatch({ start_date: '2026-12-20', seats: 5 }, 3, today).seats_left, 2);
  assert.equal(svc.decorateBatch({ start_date: '2026-12-20', seats: 5 }, 5, today).full, true);
  assert.equal(svc.decorateBatch({ start_date: '2026-12-20', seats: 5 }, 9, today).seats_left, 0, 'never below zero');
  assert.equal(svc.decorateBatch({ start_date: '2026-12-20' }, 40, today).seats_left, null, 'no limit');
  assert.equal(svc.decorateBatch({ start_date: '2026-12-20' }, 40, today).open, true);
  assert.equal(svc.decorateBatch({ start_date: '2026-11-01', end_date: '2026-11-02' }, 0, today).open, false, 'finished');
  assert.equal(svc.decorateBatch({ start_date: '2026-12-01', end_date: '2026-12-30' }, 0, today).open, true, 'running now, still joinable');
  assert.equal(svc.decorateBatch({ start_date: '2026-12-20', status: 'closed' }, 0, today).open, false);
  assert.equal(svc.decorateBatch({ start_date: '2026-12-20', mode: 'in_person' }, 0, today).mode_label, 'In person · Hyderabad');

  const open = svc.decorateBatch({ start_date: '2026-12-20', seats: 3 }, 0, today);
  const full = svc.decorateBatch({ start_date: '2026-12-20', seats: 3 }, 3, today);
  assert.equal(svc.sellState({ price_amount: null }, 5, []), 'waitlist');
  assert.equal(svc.sellState({ price_amount: 600 }, 0, []), 'coming_soon', 'priced but no lessons: nothing to sell');
  assert.equal(svc.sellState({ price_amount: 600 }, 3, []), 'on_sale');
  assert.equal(svc.sellState({ price_amount: 0 }, 3, []), 'on_sale');
  assert.equal(svc.sellState({ price_amount: 600, delivery: 'live' }, 0, [open]), 'on_sale', 'a live course needs a batch, not lessons');
  assert.equal(svc.sellState({ price_amount: 600, delivery: 'live' }, 9, []), 'coming_soon', 'lessons alone do not open a live course');
  assert.equal(svc.sellState({ price_amount: 600, delivery: 'live' }, 0, [full]), 'full');
});

test('the admin numbers: students, income, finished, sketches waiting', () => {
  const s = svc.summarizeEnrollments([
    { course_id: 'k1', status: 'paid', amount: 600, completed_at: '2026-12-01', submissions: [{ feedback: { text: 'good' } }, {}] },
    { course_id: 'k1', status: 'paid', amount: 480, submissions: [{}] },
    { course_id: 'k1', status: 'pending', amount: 600 },
    { course_id: 'k2', status: 'paid', amount: 0 }
  ]);
  assert.deepEqual(s.k1, { students: 2, income: 1080, completed: 1, to_review: 2, pending: 1 });
  assert.deepEqual(s.k2, { students: 1, income: 0, completed: 0, to_review: 0, pending: 0 });
});

// ================================================================== coupons
test('coupon scope: old codes stay on art orders, course codes work only on courses', async () => {
  reset();
  fm.seed('coupons', [
    { code: 'LEGACY', discount_percent: 10, active: true },            // saved before "scope" existed
    { code: 'C', scope: 'courses', discount_percent: 10, active: true },
    { code: 'B', scope: 'both', discount_percent: 10, active: true },
    { code: 'O', scope: 'orders', discount_percent: 10, active: true }
  ]);
  assert.equal((await checkCoupon('LEGACY')).valid, true, 'orders (the default) still accept an old code');
  assert.equal((await checkCoupon('legacy', 'orders')).valid, true, 'lower case is fine');
  const legacyOnCourse = await checkCoupon('LEGACY', 'courses');
  assert.equal(legacyOnCourse.valid, false); assert.equal(legacyOnCourse.reason, 'scope');
  assert.equal((await checkCoupon('C', 'courses')).valid, true);
  assert.equal((await checkCoupon('C', 'orders')).valid, false);
  assert.equal((await checkCoupon('B', 'courses')).valid, true);
  assert.equal((await checkCoupon('B', 'orders')).valid, true);
  assert.equal((await checkCoupon('O', 'courses')).valid, false);
  assert.equal((await checkCoupon('NOPE', 'courses')).reason, 'invalid');
  assert.equal((await checkCoupon('', 'courses')).reason, 'empty');
});

test('coupon expiry and usage limit are enforced for courses too', async () => {
  reset();
  assert.equal((await checkCoupon('OLD', 'courses')).reason, 'expired');
  assert.equal((await checkCoupon('FULLUSE', 'courses')).reason, 'limit');
  assert.equal((await checkCoupon('OFFNOW', 'courses')).reason, 'invalid', 'turned off');
});

test('the admin saves a coupon with where it works (orders by default)', async () => {
  reset();
  fm.seed('coupons', []);
  await run('POST /admin/coupons/save', { body: { code: 'diwali20', discount_percent: '20', scope: 'courses' }, session: admin(), table: adminCore });
  await run('POST /admin/coupons/save', { body: { code: 'festive', discount_percent: '10' }, session: admin(), table: adminCore });
  await run('POST /admin/coupons/save', { body: { code: 'weird', discount_percent: '10', scope: 'everything' }, session: admin(), table: adminCore });
  const by = (c) => fm.all('coupons').find((x) => x.code === c);
  assert.equal(by('DIWALI20').scope, 'courses');
  assert.equal(by('FESTIVE').scope, 'orders');
  assert.equal(by('WEIRD').scope, 'orders', 'an unknown choice falls back to orders only');
});

test('live coupon check on the course page: new price, or a plain reason', async () => {
  reset();
  const ok = (await run('POST /courses/:slug/coupon', { params: { slug: 'portrait-basics' }, body: { code: 'course20' }, session: student() })).json;
  assert.deepEqual([ok.valid, ok.list, ok.discount, ok.final, ok.final_text, ok.discount_text], [true, 600, 120, 480, '₹480', '₹120']);
  const wrong = (await run('POST /courses/:slug/coupon', { params: { slug: 'portrait-basics' }, body: { code: 'ORDERS10' } })).json;
  assert.equal(wrong.valid, false); assert.match(wrong.message, /art orders/);
  const free = (await run('POST /courses/:slug/coupon', { params: { slug: 'free-sketching' }, body: { code: 'COURSE20' } })).json;
  assert.equal(free.valid, false);
  assert.equal(coupon('COURSE20').used_count, 0, 'checking a code never uses it up');
});

// ================================================================== what can be bought
test('the course list: an empty course shows "coming soon", never a price to pay', async () => {
  reset();
  const d = (await run('GET /courses')).rendered.data;
  const by = (slug) => d.courses.find((c) => c.slug === slug);
  assert.equal(by('portrait-basics').sell, 'on_sale');
  assert.equal(by('portrait-basics').lesson_count, 3);
  assert.equal(by('portrait-basics').total_minutes, 60);
  assert.equal(by('empty-course').sell, 'coming_soon'); assert.equal(by('empty-course').sellable, false);
  assert.equal(by('unpriced').sell, 'waitlist');
  assert.equal(by('weekend-workshop').sell, 'on_sale', 'a live course with an open batch');
  assert.equal(d.courses.some((c) => c.slug === 'hidden-draft'), false, 'drafts stay hidden');
  assert.equal(JSON.stringify(d).includes('secret-room'), false, 'the private joining link is not in the public page data');
});

test('nobody can enrol in an empty or unpriced course, even by posting to the address', async () => {
  reset();
  const a = await enrol('empty-course');
  assert.equal(a.redirected, '/courses/empty-course?msg=soon');
  const b = await enrol('unpriced');
  assert.equal(b.redirected, '/courses/unpriced?msg=soon');
  assert.equal(enrolments().length, 0); assert.equal(links.length, 0);
});

test('enrol: a payment link for the full price, one pending row, nothing counted yet', async () => {
  reset();
  const o = await enrol('portrait-basics');
  assert.equal(o.redirected, 'https://rzp.test/l1');
  assert.equal(links.length, 1);
  assert.equal(links[0].amount, 600);
  assert.equal(links[0].callbackUrl, 'https://shop.test/courses/portrait-basics/enrol/return');
  const e = enrolments();
  assert.equal(e.length, 1);
  assert.deepEqual([e[0].status, e[0].amount, e[0].list_price, e[0].discount, e[0].coupon_code, e[0].batch_id], ['pending', 600, 600, 0, null, null]);
  assert.deepEqual(e[0].payment_link_ids, ['plink_1']);
});

test('enrol twice with nothing changed: the same link, no duplicate', async () => {
  reset();
  await enrol('portrait-basics');
  const again = await enrol('portrait-basics');
  assert.equal(again.redirected, 'https://rzp.test/l1');
  assert.equal(links.length, 1); assert.equal(enrolments().length, 1);
});

test('enrol with a course coupon: the discounted price goes to Razorpay, the use is counted only when paid', async () => {
  reset();
  const o = await enrol('portrait-basics', { coupon_code: ' course20 ' });
  assert.equal(o.redirected, 'https://rzp.test/l1');
  assert.equal(links[0].amount, 480);
  assert.match(links[0].description, /COURSE20/);
  const e = enrolments()[0];
  assert.deepEqual([e.amount, e.list_price, e.discount, e.coupon_code], [480, 600, 120, 'COURSE20']);
  assert.equal(coupon('COURSE20').used_count, 0, 'an unpaid link does not burn a use');
  assert.equal(await paid(e), true);
  assert.equal(coupon('COURSE20').used_count, 1, 'paid: now it counts');
  assert.equal(enrolments()[0].status, 'paid');
});

test('changing the coupon makes a new link; an older link still unlocks the course', async () => {
  reset();
  await enrol('portrait-basics');
  const second = await enrol('portrait-basics', { coupon_code: 'COURSE20' });
  assert.equal(second.redirected, 'https://rzp.test/l2');
  assert.equal(links.length, 2);
  assert.notEqual(links[0].referenceId, links[1].referenceId, 'Razorpay wants a different reference for every link');
  assert.ok(links[1].referenceId.length <= 40);
  const e = enrolments();
  assert.equal(e.length, 1, 'still one enrolment');
  assert.deepEqual(e[0].payment_link_ids, ['plink_1', 'plink_2']);
  // the webhook asks for the enrolment by the link that was paid: the OLD link is found too
  const found = await fm.db.findOne('course_enrollments', { $or: [{ payment_link_id: 'plink_1' }, { payment_link_ids: 'plink_1' }] });
  assert.ok(found, 'a payment on the first link still finds the enrolment');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'routes', 'webhooks.js'), 'utf8'), /payment_link_ids: link\.id/);
});

test('the return page: asks Razorpay about every link, and unlocks once one is paid', async () => {
  reset();
  await enrol('portrait-basics');
  await enrol('portrait-basics', { coupon_code: 'COURSE20' });
  const before = await run('GET /courses/:slug/enrol/return', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(before.redirected, '/courses/portrait-basics?msg=pending');
  paidLinks.add('plink_1');                     // the student paid the first (older) link
  const after = await run('GET /courses/:slug/enrol/return', { params: { slug: 'portrait-basics' }, session: student() });
  assert.equal(after.redirected, '/learn/portrait-basics?welcome=1');
  assert.equal(enrolments()[0].status, 'paid');
});

test('coupon problems send the student back with a clear reason, and nothing is created', async () => {
  reset();
  for (const [code, reason] of [['ORDERS10', 'scope'], ['OLD', 'expired'], ['FULLUSE', 'limit'], ['NOPE', 'invalid'], ['OFFNOW', 'invalid']]) {
    const o = await enrol('portrait-basics', { coupon_code: code });
    assert.equal(o.redirected, `/courses/portrait-basics?msg=coupon_${reason}&coupon=${code}`, code);
  }
  assert.equal(enrolments().length, 0); assert.equal(links.length, 0);
});

test('a coupon that takes off 100% unlocks the course at once and uses up one use', async () => {
  reset();
  const o = await enrol('portrait-basics', { coupon_code: 'FREE100' });
  assert.equal(o.redirected, '/learn/portrait-basics?welcome=1');
  assert.equal(links.length, 0, 'no payment needed');
  const e = enrolments();
  assert.equal(e.length, 1);
  assert.deepEqual([e[0].status, e[0].amount, e[0].method, e[0].coupon_code, e[0].discount], ['paid', 0, 'free', 'FREE100', 600]);
  assert.equal(coupon('FREE100').used_count, 1);
  // the next person finds the code used up (max 1)
  const second = await enrol('portrait-basics', { coupon_code: 'FREE100' }, student({ customerId: 'c2' }));
  assert.match(second.redirected, /msg=coupon_limit/);
  assert.equal(enrolments().length, 1);
  assert.equal(coupon('FREE100').used_count, 1);
  assert.ok(mails.some((m) => m.to === 'priya@example.com' && /enrolled/i.test(m.subject)), 'the student gets the welcome email');
});

test('a free course needs no payment and a coupon is ignored', async () => {
  reset();
  const o = await enrol('free-sketching', { coupon_code: 'COURSE20' });
  assert.equal(o.redirected, '/learn/free-sketching?welcome=1');
  assert.equal(links.length, 0);
  assert.equal(coupon('COURSE20').used_count, 0, 'nothing to discount, nothing used');
  assert.equal(enrolments()[0].status, 'paid');
});

test('payment link problems: a clear message, never a crash', async () => {
  reset();
  rzpOn = false;
  assert.equal((await enrol('portrait-basics')).redirected, '/courses/portrait-basics?msg=nopay');
});

test('someone already enrolled is sent to their lessons; a visitor is sent to log in', async () => {
  reset();
  fm.seed('course_enrollments', [{ _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'paid' }]);
  assert.equal((await enrol('portrait-basics')).redirected, '/learn/portrait-basics');
  const visitor = await enrol('portrait-basics', {}, {});
  assert.match(visitor.redirected, /^\/account\/login\?next=/);
});

test('paid twice at the same moment (webhook and return page): one unlock, one coupon use, one email', async () => {
  reset();
  process.env.NOTIFY_EMAIL = 'owner@example.com';
  await enrol('portrait-basics', { coupon_code: 'COURSE20' });
  const row = enrolments()[0];
  const results = await Promise.all([paid(row), paid(row), paid(row)]);
  assert.deepEqual(results.filter(Boolean).length, 1, 'exactly one call did the unlock');
  assert.equal(coupon('COURSE20').used_count, 1);
  assert.equal(mails.filter((m) => m.to === 'priya@example.com').length, 1);
  assert.equal(mails.filter((m) => m.to === 'owner@example.com').length, 1);
  assert.equal(fm.all('notifications').length, 1, 'one bell message');
  assert.match(fm.all('notifications')[0].message, /Portrait Basics/);
});

// ================================================================== live classes
test('a live course: choose a batch with a free seat, or the page says so', async () => {
  reset();
  assert.equal((await enrol('weekend-workshop')).redirected, '/courses/weekend-workshop?msg=pickbatch');
  assert.equal((await enrol('weekend-workshop', { batch_id: 'b2' })).redirected, '/courses/weekend-workshop?msg=pickbatch', 'a batch that is over');
  assert.equal((await enrol('weekend-workshop', { batch_id: 'b3' })).redirected, '/courses/weekend-workshop?msg=pickbatch', 'a batch you closed');
  assert.equal((await enrol('weekend-workshop', { batch_id: 'nope' })).redirected, '/courses/weekend-workshop?msg=pickbatch');
  assert.equal(enrolments().length, 0);
  const ok = await enrol('weekend-workshop', { batch_id: 'b1' });
  assert.equal(ok.redirected, 'https://rzp.test/l1');
  assert.equal(links[0].amount, 3000);
  assert.equal(enrolments()[0].batch_id, 'b1');
});

test('seats: two seats, two students, then the batch is full', async () => {
  reset();
  for (const id of ['c1', 'c2']) {
    await enrol('weekend-workshop', { batch_id: 'b1' }, student({ customerId: id }));
    await paid(enrolments().find((e) => e.customer_id === id));
  }
  let view = (await run('GET /courses/:slug', { params: { slug: 'weekend-workshop' } })).rendered.data;
  const b1 = view.batches.find((b) => b.id === 'b1');
  assert.deepEqual([b1.taken, b1.seats_left, b1.full, b1.open], [2, 0, true, false]);
  assert.equal(view.course.sell, 'on_sale', 'the Studio batch still has seats, so the course can still be bought');
  fm.all('course_batches').find((b) => b._id === 'b4').status = 'closed';
  view = (await run('GET /courses/:slug', { params: { slug: 'weekend-workshop' } })).rendered.data;
  assert.equal(view.course.sell, 'full', 'every batch is full or closed');
  // a third person is turned away
  fm.all('customers').push({ _id: 'c3', name: 'Third', email: 'third@example.com' });
  const third = await enrol('weekend-workshop', { batch_id: 'b1' }, student({ customerId: 'c3' }));
  assert.equal(third.redirected, '/courses/weekend-workshop?msg=full');
  assert.equal(enrolments().filter((e) => e.customer_id === 'c3').length, 0);
});

test('the private joining link is shown to the paid student only', async () => {
  reset();
  const visitor = (await run('GET /courses/:slug', { params: { slug: 'weekend-workshop' } })).rendered.data;
  assert.equal(JSON.stringify(visitor).includes('meet.test'), false, 'not on the public page');
  await enrol('weekend-workshop', { batch_id: 'b1' });
  const row = enrolments()[0];
  const stillPending = await run('GET /learn/:slug', { params: { slug: 'weekend-workshop' }, session: student() });
  assert.match(stillPending.redirected, /\/courses\/weekend-workshop/, 'unpaid students cannot open the class page');
  await paid(row);
  const learn = (await run('GET /learn/:slug', { params: { slug: 'weekend-workshop' }, session: student() })).rendered.data;
  assert.equal(learn.batch.title, 'December batch');
  assert.equal(learn.batch.meeting_link, 'https://meet.test/secret-room');
  const mine = (await run('GET /courses/:slug', { params: { slug: 'weekend-workshop' }, session: student() })).rendered.data;
  assert.equal(JSON.stringify(mine).includes('meet.test'), false, 'not even on the public page for a student');
  assert.ok(mails.some((m) => m.to === 'priya@example.com' && /secret-room/.test(m.html) && /December batch/.test(m.html)), 'the welcome email carries the class details');
  const list = (await run('GET /account/courses', { session: student() })).rendered.data.courses;
  assert.equal(list[0].my_batch.title, 'December batch');
  assert.equal('meeting_link' in list[0].my_batch, false);
});

test('an in-person (Hyderabad) batch: email and class page show the venue, not a web link', async () => {
  reset();
  await enrol('weekend-workshop', { batch_id: 'b4' });
  await paid(enrolments()[0]);
  const mail = mails.find((m) => m.to === 'priya@example.com');
  assert.match(mail.html, /Studio batch/);
  assert.match(mail.html, /In person · Hyderabad/);
  assert.match(mail.html, /Venue: Studio, Hyderabad/);
  assert.doesNotMatch(mail.html, /meet\.test/, 'an old online link left on an in-person batch is ignored');
  const learn = (await run('GET /learn/:slug', { params: { slug: 'weekend-workshop' }, session: student() })).rendered.data;
  assert.deepEqual([learn.batch.mode, learn.batch.venue], ['in_person', 'Studio, Hyderabad']);
  const visitor = (await run('GET /courses/:slug', { params: { slug: 'weekend-workshop' } })).rendered.data;
  assert.equal(visitor.batches.find((b) => b.id === 'b4').venue, 'Studio, Hyderabad', 'the address is public: students need it before they pay');
});

test('the last seat sold twice: the second student is still enrolled and the owner gets a clear warning', async () => {
  reset();
  process.env.NOTIFY_EMAIL = 'owner@example.com';
  fm.all('course_batches').find((b) => b._id === 'b1').seats = 1;
  fm.all('customers').push({ _id: 'c3', name: 'Third', email: 'third@example.com' });
  // both hold a payment link for the one remaining seat
  await enrol('weekend-workshop', { batch_id: 'b1' }, student({ customerId: 'c1' }));
  await enrol('weekend-workshop', { batch_id: 'b1' }, student({ customerId: 'c3' }));
  await paid(enrolments().find((e) => e.customer_id === 'c1'));
  assert.equal(mails.filter((m) => m.to === 'owner@example.com' && /over its seat limit/.test(m.html)).length, 0, 'the first payment fills the batch exactly: no warning');
  await paid(enrolments().find((e) => e.customer_id === 'c3'));
  const warn = mails.filter((m) => m.to === 'owner@example.com' && /over its seat limit/.test(m.html));
  assert.equal(warn.length, 1);
  assert.match(warn[0].html, /2 paid for 1 seats/);
  assert.equal(enrolments().filter((e) => e.status === 'paid').length, 2, 'nobody who paid is locked out');
});

test('the owner adds, edits and removes batches', async () => {
  reset();
  const bad = await run('POST /admin/courses/:id/batches/add', { params: { id: 'k3' }, body: { title: 'No date' }, session: admin() });
  assert.match(bad.redirected, /error=/);
  await run('POST /admin/courses/:id/batches/add', { params: { id: 'k3' }, session: admin(), body: { title: 'Spring batch', mode: 'in_person', start_date: '2099-03-01', end_date: '2099-02-01', schedule_text: 'Sundays', venue: 'Studio', meeting_link: 'javascript:alert(1)', seats: '12', status: 'open' } });
  const added = fm.all('course_batches').find((b) => b.title === 'Spring batch');
  assert.deepEqual([added.mode, added.start_date, added.end_date, added.seats, added.meeting_link], ['in_person', '2099-03-01', '', 12, ''], 'an end date before the start and a non-web link are dropped');
  await run('POST /admin/courses/:id/batches/:bid/update', { params: { id: 'k3', bid: added._id }, session: admin(), body: { title: 'Spring batch', mode: 'online', start_date: '2099-03-01', meeting_link: 'https://meet.test/spring', seats: '', status: 'closed' } });
  const edited = fm.all('course_batches').find((b) => b._id === added._id);
  assert.deepEqual([edited.mode, edited.meeting_link, edited.seats, edited.status], ['online', 'https://meet.test/spring', null, 'closed']);
  await run('POST /admin/courses/:id/batches/:bid/delete', { params: { id: 'k3', bid: added._id }, session: admin() });
  assert.equal(fm.all('course_batches').some((b) => b._id === added._id), false);
  const visitor = await run('POST /admin/courses/:id/batches/add', { params: { id: 'k3' }, body: { title: 'x', start_date: FUTURE }, session: {} });
  assert.equal(visitor.redirected, '/admin/login', 'only the owner can change batches');
});

// ================================================================== the student player
function enrolStudent(extra) {
  fm.seed('course_enrollments', [Object.assign({ _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'paid', completed: [], submissions: [] }, extra || {})]);
}

test('/learn opens where the student stopped, and remembers the lesson they open', async () => {
  reset();
  enrolStudent({ completed: ['l1'] });
  let d = (await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: student() })).rendered.data;
  assert.equal(d.current.id, 'l2', 'lesson 1 is done, so lesson 2');
  assert.equal(d.percent, 33);
  const open3 = await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, query: { lesson: 'l3' }, session: student() });
  assert.equal(open3.rendered.data.current.id, 'l3');
  assert.equal(fm.get('course_enrollments', 'e1').last_lesson_id, 'l3');
  d = (await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: student() })).rendered.data;
  assert.equal(d.current.id, 'l3', 'next visit: right back at lesson 3');
  assert.equal(d.preview, false); assert.equal(d.base, '/learn/portrait-basics');
});

test('/learn: not enrolled (or not logged in) means no lessons', async () => {
  reset();
  assert.equal((await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: student() })).redirected, '/courses/portrait-basics');
  assert.match((await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: {} })).redirected, /login/);
  fm.seed('course_enrollments', [{ _id: 'e9', customer_id: 'c1', course_id: 'k1', status: 'pending' }]);
  assert.equal((await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: student() })).redirected, '/courses/portrait-basics', 'unpaid is not enrolled');
});

test('lesson downloads reach the enrolled student, and are never in the public course page', async () => {
  reset();
  enrolStudent();
  const learn = (await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, query: { lesson: 'l2' }, session: student() })).rendered.data;
  assert.deepEqual(learn.current.resources, [{ label: 'Eye practice sheet', url: 'https://drive.google.com/file/d/abc/view' }]);
  const visitor = (await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } })).rendered.data;
  assert.equal(JSON.stringify(visitor).includes('drive.google.com/file/d/abc'), false, 'only the count is public');
  assert.equal(visitor.lessons[1].downloads, 1);
});

test('the public course page sends a video link only for free previews, and none to a student', async () => {
  reset();
  const visitor = (await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } })).rendered.data;
  assert.deepEqual(visitor.lessons.map((l) => !!l.embed), [true, false, false], 'free preview only');
  assert.equal(JSON.stringify(visitor).includes('ghijkl67890'), false, 'a locked lesson link is never sent');
  enrolStudent({ completed: ['l1'] });
  const mine = (await run('GET /courses/:slug', { params: { slug: 'portrait-basics' }, session: student() })).rendered.data;
  assert.equal(mine.enrolled, true);
  assert.deepEqual(mine.lessons.map((l) => l.embed), [null, null, null], 'the page stays light: the player has the videos');
  assert.deepEqual([mine.progress.done, mine.progress.percent, mine.progress.resume_id], [1, 33, 'l2']);
});

test('My Courses shows progress and where to continue', async () => {
  reset();
  enrolStudent({ completed: ['l1', 'l2'] });
  const c = (await run('GET /account/courses', { session: student() })).rendered.data.courses[0];
  assert.deepEqual([c.progress.done, c.progress.total, c.progress.percent, c.progress.resume_id, c.progress.finished], [2, 3, 67, 'l3', false]);
});

test('marking lessons complete: moves on, stamps the finish date, undo clears it', async () => {
  reset();
  enrolStudent({ completed: ['l1', 'l2'] });
  const done = await run('POST /learn/:slug/lessons/:lid/complete', { params: { slug: 'portrait-basics', lid: 'l3' }, session: student() });
  assert.equal(done.redirected, '/learn/portrait-basics?lesson=l3', 'the last lesson stays on itself');
  const row = fm.get('course_enrollments', 'e1');
  assert.deepEqual(row.completed, ['l1', 'l2', 'l3']);
  assert.ok(row.completed_at);
  await run('POST /learn/:slug/lessons/:lid/complete', { params: { slug: 'portrait-basics', lid: 'l3' }, body: { undo: '1' }, session: student() });
  assert.deepEqual(fm.get('course_enrollments', 'e1').completed, ['l1', 'l2']);
  assert.equal(fm.get('course_enrollments', 'e1').completed_at, undefined);
  const next = await run('POST /learn/:slug/lessons/:lid/complete', { params: { slug: 'portrait-basics', lid: 'l2' }, body: { undo: '1' }, session: student() });
  assert.equal(next.redirected, '/learn/portrait-basics?lesson=l2');
});

// ================================================================== sketches and feedback
const SK = [
  { url: 'https://res.cloudinary.com/x/image/upload/a.jpg', note: 'first eye', lesson_id: 'l2', created_at: '2026-12-01T10:00:00.000Z' },
  { url: 'https://res.cloudinary.com/x/image/upload/b.jpg', note: 'second', lesson_id: 'l3', created_at: '2026-12-02T10:00:00.000Z' }
];
const feedback = (id, body, session) => run('POST /admin/course-students/:id/feedback', { params: { id }, body, session: session || admin() });

test('feedback on a sketch: saved on that sketch, the student is told, only once', async () => {
  reset();
  enrolStudent({ submissions: SK });
  const o = await feedback('e1', { idx: '1', at: SK[1].created_at, text: '  Nice shading. Soften the edge of the lips.  ' });
  assert.match(o.redirected, /^\/admin\/course-students\?msg=Feedback%20sent%20to%20the%20student\./);
  assert.match(o.redirected, /#sk-e1-1$/);
  const row = fm.get('course_enrollments', 'e1');
  assert.equal(row.submissions[1].feedback.text, 'Nice shading. Soften the edge of the lips.');
  assert.ok(row.submissions[1].feedback.at);
  assert.equal(row.submissions[0].feedback, undefined, 'the other sketch is untouched');
  assert.equal(row.submissions.length, 2);
  const mail = mails.find((m) => m.to === 'priya@example.com');
  assert.ok(mail, 'the student is emailed');
  assert.match(mail.subject, /Feedback on your sketch/);
  assert.match(mail.html, /Soften the edge/);
  assert.match(mail.html, /https:\/\/shop\.test\/learn\/portrait-basics#sketches/);
  const bell = fm.all('notifications');
  assert.equal(bell.length, 1);
  assert.deepEqual([bell[0].customer_id, bell[0].link, bell[0].read], ['c1', '/learn/portrait-basics#sketches', false]);
  // fixing a typo later updates the words but does not email again
  mails.length = 0;
  const again = await feedback('e1', { idx: '1', at: SK[1].created_at, text: 'Nice shading. Soften the edge of the lips a little.' });
  assert.match(again.redirected, /Feedback%20updated\./);
  assert.equal(mails.length, 0); assert.equal(fm.all('notifications').length, 1);
  assert.match(fm.get('course_enrollments', 'e1').submissions[1].feedback.text, /a little\.$/);
});

test('feedback: the student sees it next to the sketch, newest first, with a waiting note on the rest', async () => {
  reset();
  enrolStudent({ submissions: SK });
  await feedback('e1', { idx: '0', at: SK[0].created_at, text: 'Good start.' });
  const subs = (await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: student() })).rendered.data.submissions;
  assert.deepEqual(subs.map((s) => s.idx), [1, 0], 'newest first, and each keeps its own number');
  assert.equal(subs[1].feedback.text, 'Good start.');
  assert.equal(subs[0].feedback, undefined);
  assert.equal(subs[1].lesson_title, 'Eyes');
});

test('feedback: only the owner, only a real sketch, only with words', async () => {
  reset();
  enrolStudent({ submissions: SK });
  assert.equal((await feedback('e1', { idx: '0', at: SK[0].created_at, text: 'x' }, {})).redirected, '/admin/login', 'a visitor is turned away');
  assert.equal((await feedback('e1', { idx: '0', at: SK[0].created_at, text: 'x' }, student())).redirected, '/admin/login', 'so is a student');
  const wrongStamp = await feedback('e1', { idx: '0', at: 'not-the-time', text: 'x' });
  assert.match(wrongStamp.redirected, /could%20not%20be%20found/);
  assert.match((await feedback('e1', { idx: '7', at: SK[0].created_at, text: 'x' })).redirected, /could%20not%20be%20found/);
  assert.match((await feedback('nope', { idx: '0', at: SK[0].created_at, text: 'x' })).redirected, /could%20not%20be%20found/);
  assert.match((await feedback('e1', { idx: '0', at: SK[0].created_at, text: '   ' })).redirected, /Write%20your%20feedback/);
  assert.equal(fm.get('course_enrollments', 'e1').submissions[0].feedback, undefined);
  assert.equal(mails.length, 0);
});

test('a new sketch from the student is added without touching the feedback already given', async () => {
  reset();
  enrolStudent({ submissions: SK });
  await feedback('e1', { idx: '0', at: SK[0].created_at, text: 'Good start.' });
  const up = await run('POST /learn/:slug/submissions', { params: { slug: 'portrait-basics' }, body: { note: 'third try', lesson_id: 'l3' }, file: { buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]), mimetype: 'image/png', originalname: 's.png' }, session: student() });
  assert.equal(up.redirected, '/learn/portrait-basics?msg=sketchok#sketches');
  const row = fm.get('course_enrollments', 'e1');
  assert.equal(row.submissions.length, 3);
  assert.equal(row.submissions[0].feedback.text, 'Good start.');
  assert.equal(row.submissions[2].note, 'third try');
});

test('the owner sees which sketches wait for a reply, and can filter by course', async () => {
  reset();
  fm.seed('course_enrollments', [
    { _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'paid', completed: ['l1'], submissions: [Object.assign({}, SK[0], { feedback: { text: 'ok', at: 'x' } }), SK[1]], coupon_code: 'COURSE20', discount: 120, amount: 480, batch_id: null },
    { _id: 'e2', customer_id: 'c2', course_id: 'k4', status: 'paid', completed: [], submissions: [] }
  ]);
  const all = (await run('GET /admin/course-students', { session: admin() })).rendered.data;
  assert.equal(all.toReview, 1);
  assert.equal(all.rows.length, 2);
  const r1 = all.rows.find((r) => r.id === 'e1');
  assert.deepEqual(r1.submissions.map((s) => s.idx), [1, 0]);
  assert.deepEqual([r1.done, r1.total, r1.student.name, r1.coupon_code], [1, 3, 'Priya Sharma', 'COURSE20']);
  const waiting = (await run('GET /admin/course-students', { query: { filter: 'feedback' }, session: admin() })).rendered.data;
  assert.deepEqual(waiting.rows.map((r) => r.id), ['e1']);
  const oneCourse = (await run('GET /admin/course-students', { query: { course: 'k4' }, session: admin() })).rendered.data;
  assert.deepEqual(oneCourse.rows.map((r) => r.id), ['e2']);
  assert.equal(oneCourse.courseId, 'k4');
});

// ================================================================== owner: courses and lessons
test('the owner course list: numbers, and a warning on a published course that cannot sell', async () => {
  reset();
  fm.seed('course_enrollments', [
    { _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'paid', amount: 600, completed_at: '2026-12-01', submissions: [{}] },
    { _id: 'e2', customer_id: 'c2', course_id: 'k1', status: 'paid', amount: 480 }
  ]);
  const d = (await run('GET /admin/courses', { session: admin() })).rendered.data;
  assert.equal(d.stats.k1.students, 2); assert.equal(d.stats.k1.income, 1080); assert.equal(d.stats.k1.completed, 1); assert.equal(d.stats.k1.to_review, 1);
  assert.match(d.notes.k2, /no lessons/i);
  assert.match(d.notes.k5, /no price/i);
  assert.equal(d.notes.k1, undefined, 'a good course has no warning');
  assert.equal(d.notes.k6, undefined, 'a draft is not on show, so no warning');
});

test('the edit page tells the owner in plain words what is missing before it can sell', async () => {
  reset();
  const empty = (await run('GET /admin/courses/:id', { params: { id: 'k2' }, session: admin() })).rendered.data;
  assert.deepEqual(empty.checks.map((c) => c.ok), [true, false, true]);
  assert.match(empty.checks[1].text, /No lessons yet/);
  const good = (await run('GET /admin/courses/:id', { params: { id: 'k1' }, session: admin() })).rendered.data;
  assert.ok(good.checks.every((c) => c.ok));
  const live = (await run('GET /admin/courses/:id', { params: { id: 'k3' }, session: admin() })).rendered.data;
  assert.match(live.checks[1].text, /2 batches are open/);
  assert.deepEqual(live.batches.map((b) => b.title).sort(), ['Closed batch', 'December batch', 'Old batch', 'Studio batch']);
});

test('lessons: video link, length, notes and downloads are saved; a bad link or an empty lesson is refused', async () => {
  reset();
  const add = (body, file) => run('POST /admin/courses/:id/lessons/add', { params: { id: 'k2' }, body, file, session: admin() });
  const bad = await add({ title: 'Wrong site', video_url: 'https://evil.example.com/v.mp4' });
  assert.match(bad.redirected, /error=Use%20a%20YouTube/);
  const empty = await add({ title: 'Nothing in it' });
  assert.match(empty.redirected, /error=Add%20a%20video%20link%2C%20or%20at%20least%20some%20notes/);
  assert.equal(fm.all('course_lessons').filter((l) => l.course_id === 'k2').length, 0);
  const ok = await add({ title: 'Shading', video_url: 'https://youtu.be/abcdef99999', duration_min: '12', is_free: 'on', description: 'Soft pencil.', resources_text: 'Sheet | https://drive.google.com/file/d/9/view\nnonsense' });
  assert.match(ok.redirected, /^\/admin\/courses\/k2\?msg=lesson_added#lsn-/);
  const l = fm.all('course_lessons').find((x) => x.title === 'Shading');
  assert.deepEqual([l.duration_min, l.is_free, l.position, l.resources.length, !!l.embed_url], [12, true, 1, 1, true]);
  const notes = await add({ title: 'Class notes', description: 'Bring an HB pencil and a kneaded eraser.' });
  assert.match(notes.redirected, /lesson_added/);
  const n = fm.all('course_lessons').find((x) => x.title === 'Class notes');
  assert.deepEqual([n.embed_url, n.position], [null, 2], 'a notes-only lesson is fine, and goes to the end');
});

test('lessons: a picture upload becomes one more download', async () => {
  reset();
  const png = { buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]), mimetype: 'image/png', originalname: 'ref.png' };
  const o = await run('POST /admin/courses/:id/lessons/:lid/update', { params: { id: 'k1', lid: 'l3' }, session: admin(), file: png,
    body: { title: 'Lips', video_url: 'https://youtu.be/mnopqr11111', resources_text: '', resource_image_label: 'Lip reference' } });
  assert.match(o.redirected, /lesson_saved/);
  const l = fm.get('course_lessons', 'l3');
  assert.equal(l.resources.length, 1);
  assert.equal(l.resources[0].label, 'Lip reference');
  assert.match(l.resources[0].url, /^https:\/\/res\.cloudinary\.com\//);
  assert.equal(l.position, 3, 'saving a lesson does not move it');
  uploadFails = true;
  const failed = await run('POST /admin/courses/:id/lessons/:lid/update', { params: { id: 'k1', lid: 'l3' }, session: admin(), file: png, body: { title: 'Lips', video_url: 'https://youtu.be/mnopqr11111' } });
  assert.match(failed.redirected, /error=The%20picture%20did%20not%20upload/);
});

test('lesson order: ▲ ▼ swap neighbours, and delete closes the gap', async () => {
  reset();
  const order = () => fm.all('course_lessons').filter((l) => l.course_id === 'k1').sort((a, b) => a.position - b.position).map((l) => l._id);
  assert.deepEqual(order(), ['l1', 'l2', 'l3']);
  await run('POST /admin/courses/:id/lessons/:lid/move', { params: { id: 'k1', lid: 'l3' }, body: { dir: 'up' }, session: admin() });
  assert.deepEqual(order(), ['l1', 'l3', 'l2']);
  await run('POST /admin/courses/:id/lessons/:lid/move', { params: { id: 'k1', lid: 'l1' }, body: { dir: 'down' }, session: admin() });
  assert.deepEqual(order(), ['l3', 'l1', 'l2']);
  await run('POST /admin/courses/:id/lessons/:lid/move', { params: { id: 'k1', lid: 'l3' }, body: { dir: 'up' }, session: admin() });
  assert.deepEqual(order(), ['l3', 'l1', 'l2'], 'the first lesson cannot go higher');
  await run('POST /admin/courses/:id/lessons/:lid/move', { params: { id: 'k1', lid: 'l2' }, body: { dir: 'down' }, session: admin() });
  assert.deepEqual(order(), ['l3', 'l1', 'l2'], 'the last lesson cannot go lower');
  await run('POST /admin/courses/:id/lessons/:lid/delete', { params: { id: 'k1', lid: 'l1' }, session: admin() });
  assert.deepEqual(fm.all('course_lessons').filter((l) => l.course_id === 'k1').sort((a, b) => a.position - b.position).map((l) => [l._id, l.position]), [['l3', 1], ['l2', 2]]);
});

test('picture problems end in a short message, never the error page', async () => {
  reset();
  enrolStudent();
  const png = { buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]), mimetype: 'image/png', originalname: 'ok.png' };
  const sketch = (file) => run('POST /learn/:slug/submissions', { params: { slug: 'portrait-basics' }, body: { note: 'try' }, file, session: student() });
  // the student: not a picture (refused by the upload step), too big, a fake picture, the picture service down
  multerError = new Error('INVALID_FILE_TYPE');
  assert.equal((await sketch(undefined)).redirected, '/learn/portrait-basics?msg=badfile#sketches');
  multerError = Object.assign(new Error('File too large'), { code: 'LIMIT_FILE_SIZE' });
  assert.equal((await sketch(undefined)).redirected, '/learn/portrait-basics?msg=uploadfail#sketches');
  multerError = null;
  assert.equal((await sketch({ buffer: Buffer.from('not really a picture'), mimetype: 'image/png', originalname: 'x.png' })).redirected, '/learn/portrait-basics?msg=badfile#sketches');
  uploadFails = true;
  assert.equal((await sketch(png)).redirected, '/learn/portrait-basics?msg=uploadfail#sketches');
  uploadFails = false;
  assert.equal(fm.get('course_enrollments', 'e1').submissions.length, 0, 'nothing half-saved');
  // the owner: a lesson download that is not a picture
  multerError = new Error('INVALID_FILE_TYPE');
  const lesson = await run('POST /admin/courses/:id/lessons/add', { params: { id: 'k2' }, session: admin(), body: { title: 'x', video_url: 'https://youtu.be/abcdef99999' } });
  assert.match(lesson.redirected, /error=That%20file%20is%20not%20a%20picture/);
  assert.equal(fm.all('course_lessons').filter((l) => l.course_id === 'k2').length, 0);
  // the owner: a new course whose cover is refused is not created, and the list page says why
  const refused = await run('POST /admin/courses/add', { session: admin(), body: { title: 'Never Created' } });
  assert.match(refused.redirected, /^\/admin\/courses\?error=The%20course%20was%20not%20created/);
  assert.equal(fm.all('courses').some((c) => c.title === 'Never Created'), false);
  multerError = null;
  // the owner: the picture service is down; the words are still saved and the page says what is missing
  uploadFails = true;
  const upd = await run('POST /admin/courses/:id/update', { params: { id: 'k1' }, session: admin(), file: png, body: { title: 'Portrait Basics Renamed', price_amount: '650', status: 'published' } });
  assert.match(upd.redirected, /error=Your%20changes%20are%20saved%2C%20but%20the%20new%20cover%20picture%20did%20not%20upload/);
  assert.deepEqual([fm.get('courses', 'k1').title, fm.get('courses', 'k1').price_amount], ['Portrait Basics Renamed', 650]);
  const added = await run('POST /admin/courses/add', { session: admin(), file: png, body: { title: 'Brand New Course' } });
  assert.match(added.redirected, /^\/admin\/courses\/[^?]+\?error=The%20course%20was%20created%2C%20but%20the%20cover%20picture%20did%20not%20upload/);
  const made = fm.all('courses').find((c) => c.title === 'Brand New Course');
  assert.ok(made && !made.thumbnail_url && made.status === 'draft');
  uploadFails = false;
  // and the page that shows these messages
  assert.match(read('views/learn.ejs'), /msg === 'badfile'/);
  assert.match(read('views/admin/courses.ejs'), /alert alert-error/);
});

test('the owner preview of the player: every lesson, nothing saved, links stay in the preview', async () => {
  reset();
  const o = await run('GET /admin/courses/:id/preview', { params: { id: 'k1' }, query: { lesson: 'l2' }, session: admin() });
  const d = o.rendered.data;
  assert.equal(o.rendered.view, 'learn');
  assert.deepEqual([d.preview, d.base, d.current.id, d.done, d.submissions.length], [true, '/admin/courses/k1/preview', 'l2', 0, 0]);
  assert.equal((await run('GET /admin/courses/:id/preview', { params: { id: 'k1' }, session: student() })).redirected, '/admin/login');
});

test('the course form saves the course type; "live" is kept, anything else is recorded', async () => {
  reset();
  const up = (delivery) => run('POST /admin/courses/:id/update', { params: { id: 'k1' }, session: admin(), body: { title: 'Portrait Basics', delivery, price_amount: '₹ 700', status: 'published' } });
  await up('live'); assert.equal(fm.get('courses', 'k1').delivery, 'live'); assert.equal(fm.get('courses', 'k1').price_amount, 700);
  await up('weird'); assert.equal(fm.get('courses', 'k1').delivery, 'recorded');
});

test('deleting a course also removes its lessons and batches', async () => {
  reset();
  await run('POST /admin/courses/:id/delete', { params: { id: 'k3' }, session: admin() });
  assert.equal(fm.all('course_batches').filter((b) => b.course_id === 'k3').length, 0);
  assert.equal(fm.all('courses').some((c) => c._id === 'k3'), false);
});

test('manual access: unlocks, optionally puts the student in a batch of that course only', async () => {
  reset();
  const grant = (body) => run('POST /admin/course-students/grant', { body, session: admin() });
  await grant({ email: 'ARJUN@example.com', course_id: 'k3', batch_id: 'b1', amount: '₹ 2,500' });
  let e = enrolments().find((x) => x.customer_id === 'c2');
  assert.deepEqual([e.status, e.batch_id, e.method, e.amount], ['paid', 'b1', 'manual', 2500]);
  await grant({ email: 'priya@example.com', course_id: 'k1', batch_id: 'b1' });
  e = enrolments().find((x) => x.customer_id === 'c1');
  assert.equal(e.batch_id, null, 'a batch from another course is ignored');
  const nobody = await grant({ email: 'ghost@example.com', course_id: 'k1' });
  assert.match(nobody.redirected, /No%20account%20with%20that%20email/);
});

// ================================================================== the pages (template source)

test('course page: light and phone friendly', () => {
  const v = read('views/course-detail.ejs');
  assert.doesNotMatch(v, /<iframe[^>]*<%=\s*l\.embed/, 'no video box is drawn for every lesson');
  assert.match(v, /data-embed="<%= l\.embed %>"/, 'a free preview loads when its button is pressed');
  assert.match(v, /data-embed="<%= tr %>"/, 'the trailer loads when played');
  assert.match(v, /id="cdFixBar"/, 'a bottom Enrol bar for phones');
  assert.match(v, /@media \(max-width:859px\)[\s\S]*\.cd-fixbar \{ display:flex; /);
  assert.match(v, /body\.cd-bar-on \.float-stack \{ bottom:84px; \}/, 'the round chat buttons lift above that bar');
  assert.match(v, /IntersectionObserver/, 'the bar hides while the Enrol box is on screen');
  assert.ok(v.indexOf('class="cd-side"') < v.indexOf('class="cd-rest"'), 'the Enrol box comes before the long text, so on a phone it is near the top');
  assert.match(v, /pageImage = course\.thumbnail_url/);
  assert.match(v, /"@type": "Course"/);
  assert.match(v, /https:\/\/wa\.me\//, 'ask on WhatsApp');
  assert.match(v, /name="coupon_code"/); assert.match(v, /name="batch_id"/);
  assert.doesNotMatch(v, /meeting_link/, 'the joining link is never in the public page');
  assert.match(v, /encodeURIComponent\(b\.venue\)/);
});

test('player page: downloads, feedback, the live class card, and the preview mode', () => {
  const v = read('views/learn.ejs');
  assert.match(v, /Downloads for this lesson/);
  assert.match(v, /rel="noopener noreferrer"/);
  assert.match(v, /Feedback from your artist/);
  assert.match(v, /Waiting for feedback/);
  assert.match(v, /Your live class/);
  assert.match(v, /<% if \(!preview\) \{ %>[\s\S]*\/complete/, 'no save buttons in the preview');
  assert.match(v, /<%= base %>\?lesson=/, 'lesson links follow the preview / student address');
  assert.match(v, /object-fit:contain/, 'a sketch is shown whole, never cropped');
});

test('My Courses and the course list show progress', () => {
  assert.match(read('views/account/my-courses.ejs'), /mc-bar/);
  assert.match(read('views/account/my-courses.ejs'), /Continue learning/);
  const list = read('views/courses.ejs');
  assert.match(list, /Coming soon/); assert.match(list, /✓ Enrolled/); assert.match(list, /Live class/);
  assert.doesNotMatch(list, /meeting_link/);
});

test('admin pages: coupon scope, lesson buttons, batches, feedback form', () => {
  assert.match(read('views/admin/coupons.ejs'), /<select name="scope">/);
  assert.match(read('views/admin/coupons.ejs'), /a use is counted when the student has paid/);
  const edit = read('views/admin/course-edit.ejs');
  assert.match(edit, /lessons\/<%= l\.id %>\/move/);
  assert.match(edit, /name="duration_min"/); assert.match(edit, /name="resources_text"/); assert.match(edit, /name="resource_image"/);
  assert.match(edit, /batches\/add/); assert.match(edit, /name="meeting_link"/); assert.match(edit, /name="delivery"/);
  assert.match(edit, /enctype="multipart\/form-data"/);
  const students = read('views/admin/course-students.ejs');
  assert.match(students, /\/feedback"/); assert.match(students, /name="idx"/); assert.match(students, /name="at"/);
  assert.match(read('views/admin/courses.ejs'), /name="delivery"/);
});

test('none of the course pages use inline click handlers (the site blocks them)', () => {
  ['views/course-detail.ejs', 'views/courses.ejs', 'views/learn.ejs', 'views/account/my-courses.ejs', 'views/admin/courses.ejs', 'views/admin/course-edit.ejs', 'views/admin/course-students.ejs', 'views/admin/coupons.ejs'].forEach((f) => {
    assert.doesNotMatch(read(f), /\s(onclick|onchange|onsubmit|oninput|onload)\s*=/i, f);
  });
});

test('cover pictures: a fixed frame showing the whole picture, so a tall cover never stretches a card or gets cropped', () => {
  ['views/courses.ejs', 'views/account/my-courses.ejs'].forEach((f) => {
    const v = read(f);
    assert.match(v, /aspect-ratio:16\/10; overflow:hidden;/, f + ': the frame cannot grow with a tall picture');
    assert.match(v, /\.cv-main \{ object-fit:contain; \}/, f + ': the whole picture is shown');
    assert.match(v, /\.cv-bg \{ object-fit:cover; filter:blur/, f + ': a soft copy fills the sides');
    assert.match(v, /class="cv-bg"[\s\S]{0,120}?alt="" aria-hidden="true"/, f + ': the soft copy is decoration only');
    assert.match(v, /cld\(u, t\)/, f + ': smaller picture copies, so the page loads fast');
    assert.match(v, /\.none \{ aspect-ratio:16\/6;/, f + ': a course without a cover is short on a phone');
  });
  const d = read('views/course-detail.ejs');
  assert.match(d, /\.cd-video \.cv-main \{ object-fit:contain; \}/);
  assert.match(d, /pic\(course\.thumbnail_url, 'w_1000,c_limit'\)/);
});

test('small page details: lesson title stays left, sketch chooser is styled, tick boxes sit beside their words, sketch links have a name', () => {
  assert.match(read('views/learn.ejs'), /\.ln-title \{[^}]*text-align:left !important/);
  assert.match(read('views/learn.ejs'), /input\[type=file\]::file-selector-button/);
  assert.equal((read('views/admin/course-edit.ejs').match(/name="is_free" style="width:auto;"/g) || []).length, 2);
  assert.match(read('views/admin/course-students.ejs'), /aria-label="Open this sketch full size"/);
  assert.match(read('views/course-detail.ejs'), /\.cd-back \{ display:inline-flex; align-items:center; min-height:40px;/);
});
