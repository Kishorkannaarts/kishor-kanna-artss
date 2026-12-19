// The Academy ON / OFF switch (Admin > Site Settings > "Academy (Courses & Live Classes)").
//
//   ON : the Academy shows everywhere and works as before.
//   OFF: customers see nothing of it: no menu link, no home sections, no Courses / Workshops / course pages / waiting list (those say
//        "page not found"), and no lines in the website map. The owner keeps every Academy page in Admin. A student who ALREADY PAID keeps
//        My Courses and the lessons, a payment on its way is still recorded, and the certificate check page stays open.
//
// The real route files and views run here; only the outside world (database, mail, Razorpay, Cloudinary) is a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

const H = boot(['routes/public', 'routes/academy', 'routes/academy-extras']);
const { mongo, call } = H;
const db = require('../db');                          // the stand-in database the routes use
const razorpay = require('../razorpay');              // the stand-in payment service
const academySwitch = require('../services/academy-switch');
const lc = require('../layout-config');
const svc = require('../services/courses');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const file = (rel) => path.join(__dirname, '..', rel);

const ON = { site_name: 'Kishor Kanna Arts', courses_enabled: 'on' };
const OFF = { site_name: 'Kishor Kanna Arts', courses_enabled: 'off' };
const NEVER_SAVED = { site_name: 'Kishor Kanna Arts' };            // a site that has never saved the switch counts as OFF
const student = (extra) => Object.assign({ customerId: 'c1' }, extra || {});

// ---------------------------------------------------------------------------------------------------------------------------------------
// A very small Express: it keeps the routes in the order the real files register them, and plays a request through them the way Express
// does (app.use(fn) for every address, app.use('/account', fn) for that folder, then the matching page, next() going on to the next match,
// and "page not found" when nothing answered). This is what proves the gate really stands IN FRONT of the Academy pages.
function miniExpress() {
  const stack = [];
  const add = (method, p, fns) => stack.push({ method, path: p, fns: fns.flat(Infinity) });
  const app = {
    stack, locals: {}, set() {},
    use(a, ...rest) { if (typeof a === 'function') add(null, null, [a].concat(rest)); else add(null, a, rest); },
    get(p, ...h) { add('GET', p, h); },
    post(p, ...h) { add('POST', p, h); }
  };
  const matchOf = (entry, urlPath) => {
    if (entry.method === null && entry.path === null) return {};
    if (entry.method === null) return (urlPath === entry.path || urlPath.startsWith(entry.path + '/')) ? {} : null;
    const names = [];
    const source = entry.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:([A-Za-z]+)/g, (_, n) => { names.push(n); return '([^/]+)'; });
    const m = new RegExp('^' + source + '/?$', 'i').exec(urlPath);
    if (!m) return null;
    const params = {};
    names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
    return params;
  };
  app.dispatch = async function dispatch(method, url, { settings = OFF, session = {}, body = {}, query = {} } = {}) {
    const urlPath = url.split('?')[0];
    const out = { rendered: null, redirected: null, status: 200, sent: null, notFound: false, answeredBy: null, reached: [] };
    let ended = false;
    const res = {
      locals: { settings, siteUrl: 'https://shop.test', csrfToken: 'tok' },
      render(v, d) { out.rendered = { view: v, data: d }; ended = true; return res; },
      redirect(a, b) { out.redirected = typeof a === 'number' ? b : a; ended = true; return res; },
      status(s) { out.status = s; return res; },
      send(t) { out.sent = t; ended = true; return res; },
      json() { ended = true; return res; },
      set() { return res; }, setHeader() { return res; }, type() { return res; }, cookie() { return res; }
    };
    const req = { method, path: urlPath, originalUrl: url, url, query, params: {}, body: Object.assign({ _csrf: 'tok' }, body), headers: {}, ip: '1.1.1.1', protocol: 'https', get: () => 'shop.test', session: Object.assign({ csrfToken: 'tok' }, session) };
    for (const entry of stack) {
      if (ended) break;
      if (entry.method && entry.method !== method) continue;
      const params = matchOf(entry, urlPath);
      if (!params) continue;
      req.params = params;
      if (entry.method) out.reached.push(entry.method + ' ' + entry.path);
      let passedOn = true;
      for (const fn of entry.fns) {
        passedOn = false;
        await new Promise((resolve, reject) => {
          const next = (e) => { passedOn = true; if (e) reject(e); else resolve(); };
          let r;
          try { r = fn(req, res, next); } catch (e) { return reject(e); }
          if (r && r.then) r.then(() => resolve(), reject); else if (!passedOn) setImmediate(resolve);
        });
        if (ended) { out.answeredBy = entry.method ? entry.method + ' ' + entry.path : 'use ' + (entry.path || '*'); break; }
        if (!passedOn) break;
      }
      if (!passedOn && !ended) break;
    }
    if (!ended) { out.notFound = true; out.status = 404; out.rendered = { view: '404', data: {} }; }   // what server.js does when nothing answered
    out.locals = res.locals;
    return out;
  };
  return app;
}

// The same two route files the website registers, in the same order, on the small Express.
function academyApp() {
  const app = miniExpress();
  require('../routes/academy')(app);
  require('../routes/academy-extras')(app);
  return app;
}
const app = academyApp();

function seed() {
  mongo.reset();
  mongo.seed('customers', [
    { _id: 'c1', name: 'Priya Sharma', email: 'priya@example.com', phone: '9999999999' },
    { _id: 'c2', name: 'Arjun Rao', email: 'arjun@example.com', phone: '8888888888' }
  ]);
  mongo.seed('courses', [
    { _id: 'k1', slug: 'portrait-basics', title: 'Portrait Basics', status: 'published', price_amount: 600, category: 'Graphite', created_at: '2026-01-01T00:00:00Z' },
    { _id: 'k2', slug: 'weekend-studio', title: 'Weekend Studio', status: 'published', price_amount: 3000, delivery: 'live', created_at: '2026-01-02T00:00:00Z' }
  ]);
  mongo.seed('course_lessons', [
    { _id: 'l1', course_id: 'k1', title: 'Lines', position: 1, created_at: '2026-01-01T00:00:00Z' },
    { _id: 'l2', course_id: 'k1', title: 'Shading', position: 2, created_at: '2026-01-02T00:00:00Z' }
  ]);
}
const paidEnrolment = (extra) => Object.assign({ _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'paid', amount: 600, created_at: '2026-06-01T00:00:00Z', paid_at: '2026-06-01T00:00:00Z' }, extra || {});

// ================================================================== the rules on their own
test('isOn: only the saved word "on" turns the Academy on (a switched-off or never-saved site is OFF)', () => {
  assert.equal(academySwitch.isOn({ courses_enabled: 'on' }), true);
  const off = [{ courses_enabled: 'off' }, {}, { courses_enabled: '' }, { courses_enabled: 'ON' }, { courses_enabled: true }, { courses_enabled: 1 }, { courses_enabled: 'Hello {name}' }, null, undefined];
  off.forEach((s) => assert.equal(academySwitch.isOn(s), false, JSON.stringify(s)));
});

test('isClosedPath: the shop-front pages are closed; lessons, payments, certificates, My Courses and Admin never are', () => {
  const closed = ['/courses', '/courses/', '/Courses', '/COURSES/', '/workshops', '/Workshops/', '/courses/graphite-art', '/courses/portrait-basics', '/courses/portrait-basics/',
    '/courses/waitlist', '/courses/portrait-basics/enrol', '/courses/portrait-basics/coupon', '/courses/x/enrol/return/more', '/courses/x/enrol/returns'];
  const open = ['/courses/portrait-basics/enrol/return', '/Courses/Portrait-Basics/Enrol/Return/', '/learn/portrait-basics', '/learn/x/lessons/l1/complete', '/learn/x/certificate',
    '/learn/x/review', '/account/courses', '/account/dashboard', '/verify-certificate', '/verify-certificate/KKA-0A1B2C3D', '/admin/courses', '/admin/course-waitlist',
    '/admin/courses/k1/preview', '/', '/portfolio', '/coursesX', '/workshopsX', '/my/courses', '', null, undefined];
  closed.forEach((p) => assert.equal(academySwitch.isClosedPath(p), true, 'closed: ' + p));
  open.forEach((p) => assert.equal(academySwitch.isClosedPath(p), false, 'open: ' + p));
});

test('the gate: OFF + a closed address = "page not found" (404) and nothing after it runs; everything else goes on', () => {
  const play = (settings, p) => {
    const seen = { status: null, view: null, nexted: 0 };
    const res = { locals: { settings }, status(c) { seen.status = c; return res; }, render(v) { seen.view = v; return res; } };
    academySwitch.gate({ path: p }, res, () => { seen.nexted += 1; });
    return seen;
  };
  assert.deepEqual(play(OFF, '/courses'), { status: 404, view: '404', nexted: 0 });
  assert.deepEqual(play(OFF, '/workshops/'), { status: 404, view: '404', nexted: 0 });
  assert.deepEqual(play(NEVER_SAVED, '/courses/portrait-basics'), { status: 404, view: '404', nexted: 0 });
  assert.deepEqual(play(OFF, '/learn/portrait-basics'), { status: null, view: null, nexted: 1 });
  assert.deepEqual(play(OFF, '/verify-certificate/KKA-1'), { status: null, view: null, nexted: 1 });
  assert.deepEqual(play(OFF, '/courses/portrait-basics/enrol/return'), { status: null, view: null, nexted: 1 });
  assert.deepEqual(play(OFF, '/portfolio'), { status: null, view: null, nexted: 1 });
  assert.deepEqual(play(ON, '/courses'), { status: null, view: null, nexted: 1 });
  assert.deepEqual(play(ON, '/workshops'), { status: null, view: null, nexted: 1 });
  // a request with no settings at all (should never happen) counts as OFF and does not crash
  const bare = { status: null, view: null, nexted: 0 };
  const res = { locals: {}, status(c) { bare.status = c; return res; }, render(v) { bare.view = v; return res; } };
  academySwitch.gate({ path: '/courses' }, res, () => { bare.nexted += 1; });
  assert.deepEqual(bare, { status: 404, view: '404', nexted: 0 });
});

// ================================================================== the gate stands in front of the Academy pages
test('routes/academy.js registers the gate first and the account-tab rule second, both before any page of its own', () => {
  const fresh = miniExpress();
  require('../routes/academy')(fresh);
  assert.equal(fresh.stack[0].method, null);
  assert.equal(fresh.stack[0].path, null, 'the gate is app.use(fn): it sees every address');
  assert.equal(fresh.stack[0].fns[0], academySwitch.gate);
  assert.equal(fresh.stack[1].method, null);
  assert.equal(fresh.stack[1].path, '/account');
  const firstPage = fresh.stack.findIndex((e) => e.method !== null);
  assert.ok(firstPage >= 2, 'no page is registered before the gate');
  const source = read('routes/academy.js');
  assert.ok(source.indexOf('app.use(academySwitch.gate)') < source.indexOf("app.get('/courses'"), 'the gate line comes before the first page');
});

test('OFF: every shop-front address answers "page not found" at the gate and no page of the Academy runs', async () => {
  seed();
  const tries = [
    ['GET', '/courses'], ['GET', '/courses/'], ['GET', '/Courses'], ['GET', '/workshops'], ['GET', '/courses/graphite-art'], ['GET', '/courses/portrait-basics'],
    ['GET', '/courses/portrait-basics?msg=pending'], ['POST', '/courses/waitlist'], ['POST', '/courses/portrait-basics/enrol'], ['POST', '/courses/portrait-basics/coupon'],
    ['GET', '/courses/portrait-basics/enrol']
  ];
  for (const settings of [OFF, NEVER_SAVED]) {
    for (const [method, url] of tries) {
      const r = await app.dispatch(method, url, { settings, session: student() });
      const label = method + ' ' + url + ' (' + (settings === OFF ? 'saved OFF' : 'never saved') + ')';
      assert.equal(r.status, 404, label);
      assert.equal(r.rendered.view, '404', label);
      assert.equal(r.notFound, false, label + ': the gate itself answered');
      assert.equal(r.answeredBy, 'use *', label);
      assert.deepEqual(r.reached, [], label + ': no page ran');
    }
  }
  assert.equal(mongo.all('course_enrollments').length, 0, 'nothing was created');
  assert.equal(mongo.all('course_waitlist').length, 0, 'nobody was put on the waiting list');
});

test('ON: the same addresses reach their own pages', async () => {
  seed();
  const list = await app.dispatch('GET', '/courses', { settings: ON, session: student() });
  assert.equal(list.rendered.view, 'courses');
  assert.deepEqual(list.reached, ['GET /courses']);
  const w = await app.dispatch('GET', '/workshops', { settings: ON });
  assert.equal(w.rendered.view, 'workshops');
  const one = await app.dispatch('GET', '/courses/portrait-basics', { settings: ON });
  assert.equal(one.rendered.view, 'course-detail');
  assert.equal(one.status, 200);
  const landing = await app.dispatch('GET', '/courses/graphite-art', { settings: ON });
  assert.equal(landing.status, 200, 'an art-style page is not stopped either');
});

test('OFF: lessons, the payment return page, the certificate check and My Courses keep working for students who paid', async () => {
  seed();
  mongo.seed('course_enrollments', [paidEnrolment()]);
  const lesson = await app.dispatch('GET', '/learn/portrait-basics', { settings: OFF, session: student() });
  assert.equal(lesson.rendered.view, 'learn', 'a paid student still opens the lessons');
  assert.equal(lesson.status, 200);
  const mine = await app.dispatch('GET', '/account/courses', { settings: OFF, session: student() });
  assert.equal(mine.rendered.view, 'account/my-courses');
  assert.equal(mine.rendered.data.courses.length, 1);
  assert.equal(mine.rendered.data.courses[0].slug, 'portrait-basics');
  const form = await app.dispatch('GET', '/verify-certificate', { settings: OFF });
  assert.equal(form.rendered.view, 'verify-certificate', 'the certificate check stays open (the QR code on a certificate points to it)');
  const check = await app.dispatch('GET', '/verify-certificate/KKA-00000000', { settings: OFF });
  assert.equal(check.rendered.view, 'verify-certificate');
  assert.equal(check.notFound, false);
});

test('OFF: a payment that was started before the switch went OFF is still finished and the student still gets in', async () => {
  seed();
  mongo.seed('course_enrollments', [{ _id: 'e9', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600, payment_link_id: 'plink_paid', created_at: '2026-06-01T00:00:00Z' }]);
  const original = razorpay.fetchPaymentLink;
  razorpay.fetchPaymentLink = async (id) => ({ id, status: id === 'plink_paid' ? 'paid' : 'created' });
  try {
    const back = await app.dispatch('GET', '/courses/portrait-basics/enrol/return', { settings: OFF, session: student() });
    assert.equal(back.notFound, false, 'the return page is not closed');
    assert.equal(back.redirected, '/learn/portrait-basics?welcome=1');
    assert.equal(mongo.all('course_enrollments')[0].status, 'paid', 'the payment was recorded');
    // a payment that Razorpay has not confirmed yet: the course page is closed, so the student goes to the home page instead of "page not found"
    mongo.seed('course_enrollments', [{ _id: 'e10', customer_id: 'c1', course_id: 'k2', status: 'pending', amount: 3000, payment_link_id: 'plink_waiting', created_at: '2026-06-01T00:00:00Z' }]);
    const waiting = await app.dispatch('GET', '/courses/weekend-studio/enrol/return', { settings: OFF, session: student() });
    assert.equal(waiting.redirected, '/');
    const waitingOn = await app.dispatch('GET', '/courses/weekend-studio/enrol/return', { settings: ON, session: student() });
    assert.equal(waitingOn.redirected, '/courses/weekend-studio?msg=pending', 'ON: the course page says the payment is still being confirmed');
    // nothing started and nothing bought
    const none = await app.dispatch('GET', '/courses/portrait-basics/enrol/return', { settings: OFF, session: student({ customerId: 'c2' }) });
    assert.equal(none.redirected, '/');
  } finally { razorpay.fetchPaymentLink = original; }
});

test('OFF: a student who is not (or no longer) enrolled is sent to My Courses, never to a closed course page', async () => {
  seed();
  mongo.seed('course_enrollments', [paidEnrolment({ access_until: '2020-01-01' })]);   // access ended
  const ended = await app.dispatch('GET', '/learn/portrait-basics', { settings: OFF, session: student() });
  assert.equal(ended.redirected, '/account/courses');
  const stranger = await app.dispatch('GET', '/learn/portrait-basics', { settings: OFF, session: student({ customerId: 'c2' }) });
  assert.equal(stranger.redirected, '/account/courses');
  const on = await app.dispatch('GET', '/learn/portrait-basics', { settings: ON, session: student({ customerId: 'c2' }) });
  assert.equal(on.redirected, '/courses/portrait-basics', 'ON: as before, the course page explains');
  const cert = await app.dispatch('GET', '/learn/portrait-basics/certificate', { settings: OFF, session: student({ customerId: 'c2' }) });
  assert.equal(cert.redirected, '/account/courses');
  const certOn = await app.dispatch('GET', '/learn/portrait-basics/certificate', { settings: ON, session: student({ customerId: 'c2' }) });
  assert.equal(certOn.redirected, '/courses/portrait-basics');
  const review = await app.dispatch('POST', '/learn/portrait-basics/review', { settings: OFF, session: student({ customerId: 'c2' }), body: { rating: '5', text: 'Lovely' } });
  assert.equal(review.redirected, '/account/courses');
  const complete = await app.dispatch('POST', '/learn/portrait-basics/lessons/l1/complete', { settings: OFF, session: student({ customerId: 'c2' }) });
  assert.equal(complete.redirected, '/account/courses');
});

// ================================================================== My Courses
test('My Courses: while OFF it opens only for a student who has paid; ON it opens for everyone (with its empty page)', async () => {
  seed();
  const off = await app.dispatch('GET', '/account/courses', { settings: OFF, session: student() });
  assert.equal(off.notFound, true, 'OFF and nothing bought: the page does not exist');
  assert.equal(off.status, 404);
  const never = await app.dispatch('GET', '/account/courses', { settings: NEVER_SAVED, session: student() });
  assert.equal(never.notFound, true);
  const loggedOut = await app.dispatch('GET', '/account/courses', { settings: OFF });
  assert.match(loggedOut.redirected, /^\/account\/login\?next=/, 'logged out: asked to log in, not told whether the page exists');
  mongo.seed('course_enrollments', [{ _id: 'e2', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600, created_at: '2026-06-01T00:00:00Z' }]);
  const pendingOnly = await app.dispatch('GET', '/account/courses', { settings: OFF, session: student() });
  assert.equal(pendingOnly.notFound, true, 'an unpaid enrolment does not open it');
  const on = await app.dispatch('GET', '/account/courses', { settings: ON, session: student() });
  assert.equal(on.rendered.view, 'account/my-courses');
  assert.equal(on.rendered.data.courses.length, 0);
  mongo.seed('course_enrollments', [paidEnrolment()]);
  const paid = await app.dispatch('GET', '/account/courses', { settings: OFF, session: student() });
  assert.equal(paid.rendered.view, 'account/my-courses');
  const other = await app.dispatch('GET', '/account/courses', { settings: OFF, session: student({ customerId: 'c2' }) });
  assert.equal(other.notFound, true, "another customer's purchase opens nothing for this customer");
});

test('the "My Courses" tab: ON shows it; OFF shows it only to a student who has paid, and a broken lookup never stops an account page', async () => {
  seed();
  const tab = async (settings, session) => (await app.dispatch('GET', '/account/dashboard', { settings, session })).locals.showMyCourses;
  assert.equal(await tab(ON, student()), true);
  assert.equal(await tab(ON, {}), true, 'ON: shown to everyone');
  assert.equal(await tab(OFF, student()), false, 'OFF, bought nothing');
  assert.equal(await tab(OFF, {}), false, 'OFF, not logged in');
  assert.equal(await tab(NEVER_SAVED, student()), false);
  mongo.seed('course_enrollments', [{ _id: 'e2', customer_id: 'c1', course_id: 'k1', status: 'pending', amount: 600 }]);
  assert.equal(await tab(OFF, student()), false, 'OFF, only an unpaid enrolment');
  mongo.seed('course_enrollments', [paidEnrolment()]);
  assert.equal(await tab(OFF, student()), true, 'OFF, has paid');
  assert.equal(await tab(OFF, student({ customerId: 'c2' })), false, "OFF, somebody else's purchase");
  // ON asks the database nothing
  const real = db.findOne; let asked = 0;
  db.findOne = async (...a) => { asked += 1; return real.apply(db, a); };
  try {
    await tab(ON, student());
    assert.equal(asked, 0, 'ON does not look anything up');
    db.findOne = async () => { throw new Error('database down'); };
    const r = await app.dispatch('GET', '/account/dashboard', { settings: OFF, session: student() });
    assert.equal(r.locals.showMyCourses, false);
    assert.equal(r.notFound, true, 'the request still went on to the account pages (here: nothing registered, so "not found")');
  } finally { db.findOne = real; }
});

// ================================================================== the website map
test('the website map: OFF (saved "off" or never saved) lists nothing of the Academy; ON lists the courses page and each published course', async () => {
  seed();
  mongo.seed('course_lessons', [{ _id: 'l1', course_id: 'k1', title: 'Lines', position: 1 }]);
  const academyLines = (xml) => (xml.match(/<loc>[^<]*\/(?:courses|workshops)[^<]*<\/loc>/g) || []);
  for (const settings of [OFF, NEVER_SAVED]) {
    const xml = String((await call('GET /sitemap.xml', { locals: { settings } })).sent || '');
    assert.match(xml, /<urlset/, 'the map still works');
    assert.match(xml, /\/portfolio<\/loc>/, 'the rest of the site is still listed');
    assert.deepEqual(academyLines(xml), [], settings === OFF ? 'saved "off"' : 'never saved');
  }
  const xml = String((await call('GET /sitemap.xml', { locals: { settings: ON } })).sent || '');
  const lines = academyLines(xml);
  assert.ok(lines.some((l) => /\/courses<\/loc>/.test(l)), 'ON: the courses page');
  assert.ok(lines.some((l) => /\/courses\/portrait-basics<\/loc>/.test(l)), 'ON: a published course');
});

// ================================================================== the menu
const sampleMenu = () => [
  { type: 'link', label: 'Home', url: '/', children: [] },
  { type: 'link', label: 'Courses', url: '/courses', children: [] },
  { type: 'link', label: 'Workshops', url: '/workshops?from=menu', children: [] },
  { type: 'link', label: 'Waiting list', url: '/courses#waitlist', children: [] },
  { type: 'link', label: 'Portfolio', url: '/portfolio', children: [] },
  { type: 'dropdown', label: 'Learn', url: '', children: [{ label: 'Art Courses & Academy', url: '/courses' }, { label: 'Workshops', url: '/workshops' }] },
  { type: 'dropdown', label: 'More', url: '', children: [{ label: 'How It Works', url: '/how-it-works' }, { label: 'Workshops', url: '/workshops' }, { label: 'Graphite Course', url: '/courses/graphite-art' }, { label: 'FAQ', url: '/faq' }] },
  { type: 'dropdown', label: 'Only Academy', url: '', children: [{ label: 'Courses', url: '/Courses/' }] },
  { type: 'shop', label: 'Shop', url: '/portfolio', children: [] }
];

test('the menu a visitor sees while OFF: no Courses / Workshops links, an Academy-only dropdown goes with them, every other link stays', () => {
  const before = JSON.stringify(sampleMenu());
  const shown = lc.withoutAcademy(sampleMenu());
  assert.deepEqual(shown.map((i) => i.label), ['Home', 'Portfolio', 'More', 'Shop']);
  assert.deepEqual(shown.find((i) => i.label === 'More').children.map((c) => c.label), ['How It Works', 'FAQ'], 'a mixed dropdown keeps its other links');
  assert.equal(JSON.stringify(sampleMenu()), before, 'the sample itself is unchanged');
  const input = sampleMenu();
  lc.withoutAcademy(input);
  assert.equal(JSON.stringify(input), before, 'the saved menu that goes in is never changed (the Site Layout page keeps showing it whole)');
  assert.deepEqual(lc.withoutAcademy(null), []);
  assert.deepEqual(lc.withoutAcademy([null, undefined]), []);
  // a link to anything else, even one that merely starts with the same letters, stays
  const keep = [{ type: 'link', label: 'Coursework', url: '/coursework', children: [] }, { type: 'link', label: 'Learn', url: '/learn-more', children: [] }];
  assert.deepEqual(lc.withoutAcademy(keep), keep);
});

test('the recommended menu has a "Learn" dropdown; while OFF a visitor does not see it, and the saved menu itself still has it', () => {
  const saved = lc.getNav({ nav_items_json: JSON.stringify(lc.recommendedNav()), nav_portfolio_decided: '1' });
  assert.ok(saved.some((i) => i.label === 'Learn'), 'the saved menu has Learn (so the Site Layout page shows it)');
  const visitor = lc.withoutAcademy(saved);
  assert.ok(!visitor.some((i) => i.label === 'Learn'));
  assert.ok(!JSON.stringify(visitor).includes('/courses') && !JSON.stringify(visitor).includes('/workshops'));
  assert.equal(visitor.length, saved.length - 1);
});

test('the menu on every page (views/partials/main-nav-links.ejs): OFF has no Academy links, ON has them all', () => {
  const nav = sampleMenu();
  const draw = (settings) => {
    const data = { navItems: nav, settings, siteLayout: lc, artTypes: ['Graphite'] };
    data.locals = data;   // like EJS: `locals` is the data itself
    return render(file('views/partials/main-nav-links.ejs'), data);
  };
  const off = draw(OFF);
  assert.ok(!/href="\/(?:courses|workshops)/i.test(off), 'no Academy address anywhere in the menu');
  assert.ok(!off.includes('>Learn<') && !off.includes('Only Academy'), 'the Academy-only dropdowns are gone, not left empty');
  assert.match(off, /href="\/how-it-works"/);
  assert.match(off, /href="\/faq"/);
  assert.match(off, /href="\/portfolio"/);
  const never = draw(NEVER_SAVED);
  assert.ok(!/href="\/(?:courses|workshops)/i.test(never), 'never saved counts as OFF');
  const on = draw(ON);
  ['/courses"', '/workshops?from=menu"', '/courses#waitlist"', '/courses/graphite-art"', '>Learn<', 'Art Courses &amp; Academy'].forEach((t) => assert.ok(on.includes(t), 'ON shows ' + t));
  assert.equal(nav.length, 9, 'drawing the menu does not change it');
});

test('the Site Layout page still gets the whole saved menu, whatever the switch says', () => {
  const src = read('server.js');
  assert.match(src, /res\.locals\.navItems = siteLayout\.getNav\(res\.locals\.settings\)/, 'the menu in res.locals is not cut down');
  const content = read('routes/admin/content.js');
  assert.ok(content.includes('res.locals.navItems') && !content.includes('withoutAcademy'), 'the editor reads the saved menu');
  assert.ok(read('views/partials/main-nav-links.ejs').includes('siteLayout.withoutAcademy(_allNav)'), 'only the visitor menu is cut down');
});

// ================================================================== My Courses and the account tabs (what a student sees)
const tabsOf = (extra) => render(file('views/partials/account-nav.ejs'), Object.assign({ activeTab: 'orders' }, extra || {}));

test('the account tabs: "My Courses" shows unless the page says this customer should not see it', () => {
  assert.match(tabsOf(), /href="\/account\/courses"[^>]*>My Courses</, 'a page that says nothing (every other account page): shown');
  assert.match(tabsOf({ showMyCourses: true }), /My Courses</);
  assert.ok(!tabsOf({ showMyCourses: false }).includes('My Courses'));
  assert.ok(!tabsOf({ showMyCourses: false }).includes('/account/courses'));
  ['My Orders', 'Profile', 'Saved Addresses', 'Wishlist'].forEach((t) => assert.ok(tabsOf({ showMyCourses: false }).includes(t), t + ' is never hidden'));
});

async function myCoursesPage(settings, enrolments, student0) {
  seed();
  mongo.seed('course_enrollments', enrolments);
  const r = await app.dispatch('GET', '/account/courses', { settings, session: student(student0) });
  assert.equal(r.rendered.view, 'account/my-courses', 'the route drew the page');
  const data = Object.assign({
    settings, siteUrl: 'https://shop.test', csrfToken: 'tok', active: '',
    include: () => '', prettyDate: svc.prettyDate, formatMinutes: svc.formatMinutes, isImageUrl: svc.isImageUrl, cld: (u) => u, safeJson: (o) => JSON.stringify(o)
  }, r.rendered.data);
  return render(file('views/account/my-courses.ejs'), data);
}

test('My Courses while OFF: a course whose access ended is a plain box with no link to the closed course page; ON it links to enrol again', async () => {
  const ended = [paidEnrolment({ access_until: '2020-01-01' })];
  const off = await myCoursesPage(OFF, ended);
  assert.match(off, /Access ended on/);
  assert.match(off, /Enrolment is closed for now\. Your progress is kept\./);
  assert.match(off, /Closed for now/);
  assert.ok(!off.includes('/courses/portrait-basics') && !off.includes('Enrol again') && !off.includes('Open the course page'), 'nothing sends the student to a closed page');
  assert.match(off, /<div class="mc-card">/, 'the card is a box, not a link');
  assert.ok(!/<a class="mc-card"/.test(off));
  const on = await myCoursesPage(ON, ended);
  assert.match(on, /<a class="mc-card" href="\/courses\/portrait-basics">/);
  assert.match(on, /Open the course page to enrol again/);
  assert.match(on, /Enrol again/);
});

test('My Courses while OFF: an open course, a finished course and the page chrome work exactly as before', async () => {
  const open = await myCoursesPage(OFF, [paidEnrolment()]);
  assert.match(open, /<a class="mc-card" href="\/learn\/portrait-basics">/);
  assert.match(open, /Start learning/);
  assert.ok(!open.includes('Browse Courses'));
  const finished = await myCoursesPage(OFF, [paidEnrolment({ completed: ['l1', 'l2'], completed_at: '2026-12-01T10:00:00Z', access_until: '2020-01-01' })]);
  assert.match(finished, /<a class="mc-card" href="\/learn\/portrait-basics\/certificate">/, 'a finished student can still open the certificate');
  assert.match(finished, /Your certificate is still available\./);
  assert.match(finished, /View certificate/);
  assert.ok(!finished.includes('Enrolment is closed'), 'no closed-enrolment words on a finished course');
});

test('My Courses with nothing to show: the "Browse Courses" button only while the Academy is ON', () => {
  const draw = (settings) => render(file('views/account/my-courses.ejs'), {
    settings, courses: [], totals: { mine: 0, inProgress: 0, completed: 0 }, upcoming: [], payments: [],
    include: () => '', prettyDate: svc.prettyDate, formatMinutes: svc.formatMinutes, isImageUrl: svc.isImageUrl, cld: (u) => u
  });
  assert.match(draw(ON), /<a class="btn" href="\/courses">Browse Courses<\/a>/);
  assert.ok(!draw(OFF).includes('Browse Courses'));
  assert.match(draw(OFF), /You have not enrolled in any course yet\./);
  assert.ok(!draw(NEVER_SAVED).includes('/courses"'));
});

// ================================================================== Admin
test('Settings: the switch says what ON and OFF do, is one real checkbox that is ticked only for "on", and the Academy admin pages can link to it', () => {
  const v = read('views/admin/settings.ejs');
  assert.match(v, /<h3 id="academy-switch"[^>]*>Academy \(Courses &amp; Live Classes\)<\/h3>/);
  assert.match(v, /<input type="checkbox"[^\n]*name="courses_enabled" <%= settings\.courses_enabled === 'on' \? 'checked' : '' %>><span>Academy is ON: show Courses and Workshops on my website<\/span><\/label>/);
  assert.match(v, /Right now the Academy is <b><%= settings\.courses_enabled === 'on' \? 'ON' : 'OFF' %><\/b>/);
  ['menu', 'home page', 'course pages', 'workshops', 'waiting list', 'website map', 'already paid keep their lessons', 'certificates they already have'].forEach((t) => assert.ok(v.includes(t), 'the help says: ' + t));
  assert.ok(!v.includes('Show "Courses" in the main menu'), 'the old, too-small wording is gone');
  assert.ok(read('views/admin/partials/academy-off-note.ejs').includes('href="/admin/settings#academy-switch"'));
  assert.match(read('routes/admin/core.js'), /courses_enabled: req\.body\.courses_enabled \? 'on' : 'off'|courses_enabled/, 'the save still stores on / off');
});

test('the "Academy is OFF" note: shows on OFF and never-saved, is empty on ON, and sits on all eight Academy admin pages', () => {
  const noteFile = file('views/admin/partials/academy-off-note.ejs');
  const off = render(noteFile, { settings: OFF });
  assert.match(off, /class="alert alert-warn"/);
  assert.match(off, /The Academy is OFF\./);
  assert.match(off, /href="\/admin\/settings#academy-switch"/);
  assert.match(off, /Students who have already paid keep their lessons\./);
  assert.ok(render(noteFile, { settings: NEVER_SAVED }).includes('The Academy is OFF.'));
  assert.ok(render(noteFile, {}).includes('The Academy is OFF.'), 'no settings at all: still safe, shows the note');
  assert.equal(render(noteFile, { settings: ON }).trim(), '', 'ON: nothing');
  for (const page of ['courses', 'course-edit', 'course-waitlist', 'course-students', 'course-reviews', 'course-reports', 'course-attendance', 'student-gallery']) {
    assert.ok(read('views/admin/' + page + '.ejs').includes("include('partials/academy-off-note')"), page + ' shows the note');
  }
  assert.ok(!/onclick=/i.test(read('views/admin/partials/academy-off-note.ejs')), 'no inline click handlers (blocked on the live site)');
  assert.ok(!/#[0-9a-f]{3,6}\b/i.test(read('views/admin/partials/academy-off-note.ejs').replace(/#academy-switch/g, '')), 'no fixed colours: it follows the dark and light admin themes');
});

test('the admin Courses, waiting-list and course pages do not offer links that would say "page not found" while OFF', () => {
  const noteFile = file('views/admin/partials/academy-off-note.ejs');
  const base = (settings, extra) => Object.assign({ settings, active: 'courses', error: '', msg: '', COURSE_LEVELS: ['All levels', 'Beginner'], COURSE_TRACKS: ['Self-Paced Foundations'], COURSE_CATEGORIES: svc.COURSE_CATEGORIES, include: (f, d) => (/academy-off-note/.test(f) ? render(noteFile, { settings }) : '') }, extra || {});
  const list = (settings) => render(file('views/admin/courses.ejs'), base(settings, {
    courses: [{ id: 'k1', title: 'Portrait Basics', slug: 'portrait-basics', status: 'published', price_amount: 600, lesson_count: 2, enrolled: 0, students: 0, thumbnail_url: '' }],
    stats: { total: 1, published: 1, students: 0, revenue: 0 }, notes: {}
  }));
  const off = list(OFF);
  assert.ok(!/href="\/courses/.test(off), 'no public link while OFF');
  assert.match(off, /Preview/, 'the owner can still preview as a student');
  assert.match(off, /once the Academy is ON/);
  assert.match(off, /The Academy is OFF\./);
  const on = list(ON);
  assert.match(on, /href="\/courses" target="_blank">Courses<\/a>/);
  assert.match(on, /href="\/courses\/portrait-basics" target="_blank">View<\/a>/);
  assert.ok(!on.includes('The Academy is OFF.'));
  const wait = (settings) => render(file('views/admin/course-waitlist.ejs'), base(settings, { signups: [] }));
  assert.ok(!/href="\/courses/.test(wait(OFF)));
  assert.match(wait(ON), /href="\/courses" target="_blank">Courses<\/a>/);
  const edit = read('views/admin/course-edit.ejs');
  assert.match(edit, /course\.status === 'published' && _acadOn\) \{ %> · <a href="\/courses\/<%= course\.slug %>" target="_blank">View on website/);
  assert.match(edit, /Preview as a student/);
});

// ================================================================== nothing else changed for the owner
test('the Academy switch changes no admin address: the owner can still reach every Academy page and the preview while OFF', async () => {
  seed();
  mongo.seed('course_enrollments', [paidEnrolment()]);
  const ADMIN = { isAdmin: true, adminUser: 'kishor' };
  for (const url of ['/admin/courses', '/admin/course-waitlist', '/admin/course-students', '/admin/course-reviews', '/admin/course-reports', '/admin/student-gallery']) {
    const r = await app.dispatch('GET', url, { settings: OFF, session: ADMIN });
    assert.ok(r.rendered && /^admin\//.test(r.rendered.view), url + ' opens while OFF (' + (r.rendered && r.rendered.view) + ')');
    assert.equal(r.notFound, false, url);
  }
  const edit = await app.dispatch('GET', '/admin/courses/k1', { settings: OFF, session: ADMIN });
  assert.equal(edit.rendered.view, 'admin/course-edit');
  const preview = await app.dispatch('GET', '/admin/courses/k1/preview', { settings: OFF, session: ADMIN });
  assert.equal(preview.rendered.view, 'learn', 'the owner can preview the lessons as a student while OFF');
});

test('the payment webhook for course payments does not look at the switch', () => {
  const src = read('routes/webhooks.js');
  assert.ok(!/courses_enabled|academy-switch|academySwitch/.test(src), 'a paid course link is recorded whether the Academy is ON or OFF');
  assert.ok(!/courses_enabled/.test(read('services/courses.js').replace(/\/\/[^\n]*/g, '').split('\n').filter((l) => /markEnrollmentPaid/.test(l)).join('\n')));
});

test('every place that asks "is the Academy on?" uses the same exact word "on" (a saved "off" is never read as "on")', () => {
  const offenders = [];
  for (const rel of ['routes/public.js', 'routes/academy.js', 'routes/academy-extras.js', 'layout-config.js', 'services/courses.js', 'services/academy-switch.js', 'server.js']) {
    read(rel).split('\n').forEach((line, i) => {
      if (!/courses_enabled/.test(line) || /^\s*\/\//.test(line)) return;
      if (/courses_enabled\s*[!=]==\s*'on'/.test(line)) return;   // === 'on' or !== 'on': both are the exact word
      offenders.push(rel + ':' + (i + 1) + ': ' + line.trim().slice(0, 120));
    });
  }
  assert.deepEqual(offenders, [], 'a bare "settings.courses_enabled" is true for the saved word "off" too');
});
