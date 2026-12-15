// Studio Academy part 2: Courses hub, art-style pages, Workshops page, homepage sections, recommended menu.
// Same pretend database and route runner as course-upgrade.test.js.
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
    locals: { settings: { site_name: 'Kishor Kanna Arts', whatsapp_number: '+91 99999 11111' }, siteUrl: 'https://shop.test' },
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

const addRows = (name, rows) => fm.seed(name, fm.all(name).concat(rows));
function reset() {
  fm.reset(); mails.length = 0; links.length = 0; uploads.length = 0; paidLinks.clear();
  fm.seed('customers', [{ _id: 'c1', name: 'Priya Sharma', email: 'priya@example.com', phone: '9999999999' }]);
  fm.seed('courses', [
    { _id: 'k1', slug: 'graphite-basics', title: 'Graphite Basics', status: 'published', price_amount: 1499, category: 'Graphite', level: 'Beginner', thumbnail_url: 'https://img/k1.jpg', created_at: '2026-01-01T00:00:00Z' },
    { _id: 'k2', slug: 'graphite-pro', title: 'Graphite Pro', status: 'published', price_amount: 2999, category: 'Graphite', level: 'Professional', created_at: '2026-01-02T00:00:00Z' },
    { _id: 'k3', slug: 'weekend-studio', title: 'Weekend Studio', status: 'published', price_amount: 3500, delivery: 'live', category: 'Charcoal', level: 'Beginner', created_at: '2026-01-03T00:00:00Z' },
    { _id: 'k4', slug: 'draft-water', title: 'Draft Watercolour', status: 'draft', price_amount: 6000, category: 'Watercolour', created_at: '2026-01-04T00:00:00Z' }
  ]);
  fm.seed('course_lessons', [{ _id: 'l1', course_id: 'k1', title: 'Welcome', position: 1, video_url: 'https://youtu.be/abcdef12345', embed_url: 'https://www.youtube.com/embed/abcdef12345', is_free: true, duration_min: 10 }]);
  fm.seed('course_batches', [
    { _id: 'b1', course_id: 'k3', title: 'Later batch', mode: 'online', start_date: '2099-12-20', schedule_text: 'Sat 10 AM', seats: 5, meeting_link: 'https://meet.test/secret-late', status: 'open' },
    { _id: 'b2', course_id: 'k3', title: 'Sooner batch', mode: 'in_person', start_date: '2099-12-10', venue: 'Studio, Hyderabad', seats: 6, meeting_link: 'https://meet.test/secret-soon', status: 'open' },
    { _id: 'b3', course_id: 'k3', title: 'Old batch', mode: 'online', start_date: '2020-01-01', end_date: '2020-01-02', seats: 5, status: 'open' },
    { _id: 'b4', course_id: 'k3', title: 'Closed batch', mode: 'online', start_date: '2099-12-30', seats: 5, status: 'closed' }
  ]);
}
const get = (key, extra) => run(key, extra || {});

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

// ================================================================== art-style pages
test('an art-style page exists only while a published course fits it', async () => {
  reset();
  const ok = await get('GET /courses/:slug', { params: { slug: 'graphite-art' } });
  assert.equal(ok.rendered.view, 'courses');
  assert.equal(ok.rendered.data.landing.h1, 'Pencil Portrait Drawing Course');
  assert.deepEqual(ok.rendered.data.courses.map((c) => c.slug).sort(), ['graphite-basics', 'graphite-pro']);
  const charcoal = await get('GET /courses/:slug', { params: { slug: 'charcoal-art' } });
  assert.equal(charcoal.rendered.data.courses.length, 1);
  // a draft course does not count, and a style with no course at all is "not found"
  const water = await get('GET /courses/:slug', { params: { slug: 'watercolour-art' } });
  assert.equal(water.rendered, null); assert.equal(water.passedOn, true);
  const canvas = await get('GET /courses/:slug', { params: { slug: 'canvas-art' } });
  assert.equal(canvas.rendered, null);
  const unknown = await get('GET /courses/:slug', { params: { slug: 'nothing-here' } });
  assert.equal(unknown.rendered, null);
});

test('the beginners page lists only Beginner courses; a real course with the same web address wins', async () => {
  reset();
  const b = await get('GET /courses/:slug', { params: { slug: 'beginners' } });
  assert.deepEqual(b.rendered.data.courses.map((c) => c.slug).sort(), ['graphite-basics', 'weekend-studio']);
  addRows('courses', [{ _id: 'k9', slug: 'graphite-art', title: 'Graphite Art', status: 'published', price_amount: 100, created_at: '2026-02-01T00:00:00Z' }]);
  const course = await get('GET /courses/:slug', { params: { slug: 'graphite-art' } });
  assert.equal(course.rendered.view, 'course-detail');
});

test('the art-style page never leaks a meeting link', async () => {
  reset();
  const r = await get('GET /courses/:slug', { params: { slug: 'charcoal-art' } });
  assert.ok(!JSON.stringify(r.rendered.data).includes('meet.test'));
  const w = await get('GET /workshops');
  assert.ok(!JSON.stringify(w.rendered.data).includes('meet.test'));
});

test('journey cards: one per art style that has a published course, with the lowest price', async () => {
  reset();
  const cards = svc.journeyCards(await svc.publishedCourses());
  assert.deepEqual(cards.map((c) => c.category), ['Graphite', 'Charcoal']);
  const g = cards[0];
  assert.equal(g.href, '/courses/graphite-art'); assert.equal(g.count, 2); assert.equal(g.from, 1499); assert.equal(g.image, 'https://img/k1.jpg');
  assert.equal(cards[1].live, true);
  assert.deepEqual(svc.journeyCards([]), []);
});

test('the Courses hub passes the journey cards; a style filter passes none', async () => {
  reset();
  const hub = await get('GET /courses');
  assert.equal(hub.rendered.view, 'courses');
  assert.equal(hub.rendered.data.journey.length, 2);
  assert.equal(hub.rendered.data.landing, null);
  const filtered = await get('GET /courses', { query: { category: 'Graphite' } });
  assert.deepEqual(filtered.rendered.data.journey, []);
});

// ================================================================== workshops
test('workshops: only live batches that are still to come and not closed, soonest first', async () => {
  reset();
  const list = svc.upcomingWorkshops(await svc.publishedCourses());
  assert.deepEqual(list.map((w) => w.batch_title), ['Sooner batch', 'Later batch']);
  assert.equal(list[0].is_online, false); assert.equal(list[0].venue, 'Studio, Hyderabad');
  assert.equal(svc.upcomingWorkshops(await svc.publishedCourses(), 1).length, 1);
});

test('the Workshops page always opens, and says so (and stays out of Google) while no date is planned', async () => {
  reset();
  const full = await get('GET /workshops');
  assert.equal(full.rendered.view, 'workshops');
  assert.equal(full.rendered.data.workshops.length, 2);
  assert.equal(full.rendered.data.noindexPage, false);
  fm.seed('course_batches', []);
  const none = await get('GET /workshops');
  assert.equal(none.rendered.view, 'workshops');
  assert.equal(none.rendered.data.workshops.length, 0);
  assert.equal(none.rendered.data.noindexPage, true);
  const html = draws('workshops', none.rendered.data);
  assert.ok(html.includes('New workshop dates are coming soon') && html.includes('/courses#waitlist'));
  assert.ok(/noindexPage/.test(read('views/partials/header.ejs')));
});

test('the Workshops page draws every upcoming date with its price and place', async () => {
  reset();
  const w = await get('GET /workshops');
  const html = draws('workshops', w.rendered.data);
  for (const t of ['Art Workshops', 'Weekend Studio', 'Studio, Hyderabad', '/courses/weekend-studio#batches']) assert.ok(html.includes(t), t);
});

// ================================================================== homepage sections
test('the homepage sections have nothing to show while Courses are off', async () => {
  reset();
  assert.deepEqual(await svc.homeAcademy({}), { journey: [], workshops: [], total: 0 });
  assert.deepEqual(await svc.homeAcademy({ courses_enabled: 'off' }), { journey: [], workshops: [], total: 0 });
  assert.deepEqual(await svc.homeAcademy(null), { journey: [], workshops: [], total: 0 });
});

test('with Courses on, the homepage gets the style cards and the next three workshops', async () => {
  reset();
  const a = await svc.homeAcademy({ courses_enabled: 'on' });
  assert.equal(a.journey.length, 2); assert.equal(a.total, 3);
  assert.deepEqual(a.workshops.map((w) => w.batch_title), ['Sooner batch', 'Later batch']);
  addRows('course_batches', [
    { _id: 'b5', course_id: 'k3', title: 'Third', mode: 'online', start_date: '2099-12-25', seats: 5, status: 'open' },
    { _id: 'b6', course_id: 'k3', title: 'Fourth', mode: 'online', start_date: '2099-12-26', seats: 5, status: 'open' }]);
  assert.equal((await svc.homeAcademy({ courses_enabled: 'on' })).workshops.length, 3);
});

test('the two homepage partials hide themselves without data and draw with data', async () => {
  reset();
  const base = { settings: { site_name: 'Kishor Kanna Arts', courses_enabled: 'on' } };
  const sec = (key) => ({ key, heading: key === 'academy' ? 'Learn Art. Create Beautiful Things.' : 'Upcoming Workshops', sub: '' });
  const empty = { journey: [], workshops: [], total: 0 };
  const dataAcademy = await svc.homeAcademy({ courses_enabled: 'on' });
  const inc = (f, d) => (/journey-cards/.test(f) ? renderEjs(read('views/partials/journey-cards.ejs'), Object.assign({}, pageLocals(base), d)) : '');
  const L = (academy, key) => Object.assign({}, pageLocals(base), { academy, section: sec(key), sec: sec(key), include: inc });
  const hiddenA = renderEjs(read('views/partials/home/academy.ejs'), L(empty, 'academy')).trim();
  const hiddenW = renderEjs(read('views/partials/home/workshops.ejs'), L(empty, 'workshops')).trim();
  assert.equal(hiddenA, ''); assert.equal(hiddenW, '');
  const shownA = renderEjs(read('views/partials/home/academy.ejs'), L(dataAcademy, 'academy'));
  assert.ok(shownA.includes('Graphite Courses') && shownA.includes('/courses/graphite-art') && shownA.includes('Explore Art Courses'));
  const shownW = renderEjs(read('views/partials/home/workshops.ejs'), L(dataAcademy, 'workshops'));
  assert.ok(shownW.includes('Sooner batch') || shownW.includes('Weekend Studio'));
  assert.ok(shownW.includes('/workshops'));
});

test('the sections are registered for the Homepage Builder, in front of "Meet the artist"', () => {
  const hc = require('../home-config');
  const keys = hc.SECTION_DEFS.map((d) => d.key);
  assert.ok(keys.includes('academy') && keys.includes('workshops'));
  assert.ok(keys.indexOf('academy') < keys.indexOf('workshops') && keys.indexOf('workshops') < keys.indexOf('artist'));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'views/partials/home/academy.ejs')) && fs.existsSync(path.join(__dirname, '..', 'views/partials/home/workshops.ejs')));
});

// ================================================================== menu
test('a Learn dropdown that already holds the Courses link does not get a second Courses link', () => {
  const lc = require('../layout-config');
  const nav = lc.getNav({ courses_enabled: 'on', nav_portfolio_decided: '1', nav_items_json: JSON.stringify(lc.recommendedNav()) });
  assert.equal(nav.filter((i) => i.url === '/courses').length, 0);
  assert.equal(nav.length, 6);
  // with the old menu, the Courses link is still added
  const old = lc.getNav({ courses_enabled: 'on', nav_portfolio_decided: '1' });
  assert.ok(old.some((i) => i.url === '/courses'));
  // and nothing is added while Courses are off
  assert.ok(!lc.getNav({ nav_portfolio_decided: '1', nav_items_json: JSON.stringify(lc.recommendedNav()) }).some((i) => i.url === '/courses'));
});

test('the recommended menu is six items, survives the menu cleaner unchanged, and links only to real pages', () => {
  const lc = require('../layout-config');
  const rec = lc.recommendedNav();
  assert.deepEqual(rec.map((i) => i.label), ['Home', 'Art Collections', 'Custom Artwork', 'Learn', 'Our Journey', 'More']);
  assert.deepEqual(lc.sanitizeNav(JSON.parse(JSON.stringify(rec))), rec);
  const urls = [];
  rec.forEach((i) => { if (i.url) urls.push(i.url); (i.children || []).forEach((c) => urls.push(c.url)); });
  const server = read('server.js') + ['routes/public.js', 'routes/academy.js', 'routes/orders.js', 'routes/account.js'].map((f) => { try { return read(f); } catch (e) { return ''; } }).join('\n');
  for (const u of urls) assert.ok(server.includes("'" + u + "'") || server.includes('`' + u + '`') || ['/'].includes(u), 'a page answers ' + u);
});

test('the admin menu editor has the one-click recommended menu button, and the route supplies the menu', () => {
  assert.ok(read('views/admin/site-layout.ejs').includes('useRecommendedNav'));
  assert.ok(read('routes/admin/content.js').includes('recommendedNav: siteLayout.recommendedNav()'));
});

test('the old default menu is unchanged for owners who never saved one', () => {
  const lc = require('../layout-config');
  assert.deepEqual(lc.defaultNav().map((i) => i.label), ['Home', 'Portraits', 'Gallery', 'More']);
});

// ================================================================== sitemap and page quality
test('the sitemap lists an art-style page only while it has a course, and /workshops only while a date is planned', () => {
  const src = read('routes/public.js');
  assert.ok(src.includes('courseAccess.landingFor(k, pub)') && src.includes('courseAccess.upcomingWorkshops(pub).length'));
});

test('the new pages have balanced EJS tags and no inline click handlers', () => {
  for (const f of ['views/workshops.ejs', 'views/courses.ejs', 'views/partials/journey-cards.ejs', 'views/partials/home/academy.ejs', 'views/partials/home/workshops.ejs', 'views/admin/partials/sidebar.ejs', 'views/admin/site-layout.ejs']) {
    const s = read(f);
    assert.deepEqual(ejsProblems(s), [], f);
    assert.ok(!/\sonclick=/i.test(s.replace(/onclick: function/g, '')), f + ' has an inline click handler');
  }
});

// ================================================================== admin menu by department
test('every admin page appears once in the department menu, and each help entry still exists', () => {
  const s = read('views/admin/partials/sidebar.ejs');
  const keys = [...s.matchAll(/\{ key: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(keys.length, new Set(keys).size, 'no page is listed twice');
  assert.ok(keys.length >= 49);
  for (const must of ['dashboard', 'orders', 'quotes', 'payments', 'courses', 'course-students', 'course-reviews', 'course-reports', 'course-waitlist', 'seo', 'analytics', 'customers', 'newsletter', 'settings', 'help', 'backup']) assert.ok(keys.includes(must), must);
  const titles = [...s.matchAll(/\{ title: '([^']+)'/g)].map((m) => m[1]);
  for (const t of ['Order management', 'Artwork sales', 'Custom artwork', 'Payments', 'Shipping', 'Art academy', 'Student management', 'Marketing', 'CRM', 'SEO', 'Content', 'Analytics']) assert.ok(titles.includes(t), t);
});
