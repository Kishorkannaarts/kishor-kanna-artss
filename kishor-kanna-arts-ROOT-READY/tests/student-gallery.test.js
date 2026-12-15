// Student artwork: shown on the website only with the student's permission AND the owner's approval; withdrawing removes it at once.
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

const PNG = { buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]), mimetype: 'image/png', originalname: 'ok.png' };
const T1 = '2026-12-01T10:00:00.000Z', T2 = '2026-12-02T10:00:00.000Z';
function reset() {
  fm.reset(); mails.length = 0; uploads.length = 0; uploadFails = false; multerError = null; delete process.env.NOTIFY_EMAIL;
  fm.seed('customers', [
    { _id: 'c1', name: 'Priya Sharma', email: 'priya@example.com' },
    { _id: 'c2', name: 'Arjun Rao', email: 'arjun@example.com' }]);
  fm.seed('courses', [
    { _id: 'k1', slug: 'portrait-basics', title: 'Portrait Basics', status: 'published', price_amount: 600, category: 'Graphite', created_at: '2026-01-01T00:00:00Z' },
    { _id: 'k2', slug: 'old-draft', title: 'Old Draft', status: 'draft', price_amount: 600, created_at: '2026-01-02T00:00:00Z' }]);
  fm.seed('course_lessons', [{ _id: 'l1', course_id: 'k1', title: 'Welcome', position: 1, video_url: 'https://youtu.be/abcdef12345', embed_url: 'https://www.youtube.com/embed/abcdef12345', is_free: true, duration_min: 10 }]);
  fm.seed('course_enrollments', [
    { _id: 'e1', customer_id: 'c1', course_id: 'k1', status: 'paid', completed: [], submissions: [
      { url: 'https://img/a.jpg', note: 'first eye', created_at: T1, feedback: { text: 'Lovely shading, but you were late twice.', at: T1 } },
      { url: 'https://img/b.jpg', note: '', created_at: T2 }] },
    { _id: 'e2', customer_id: 'c2', course_id: 'k1', status: 'paid', completed: [], submissions: [{ url: 'https://img/c.jpg', note: 'nose', created_at: T1 }] }]);
}
const me = (extra) => Object.assign({ customerId: 'c1' }, extra || {});
const share = (idx, at, on, who) => run('POST /learn/:slug/submissions/share', { params: { slug: 'portrait-basics' }, body: { idx: String(idx), at, share: on ? '1' : '0' }, session: who || me() });
const approve = (id, idx, at, note) => run('POST /admin/student-gallery/approve', { body: { id, idx: String(idx), at, note: note || '', filter: 'waiting' }, session: admin() });
const hide = (id, idx, at) => run('POST /admin/student-gallery/hide', { body: { id, idx: String(idx), at, filter: 'waiting' }, session: admin() });
const sub = (id, i) => fm.get('course_enrollments', id).submissions[i];

// ================================================================== the student's permission
test('a sketch is private unless the student ticks the box', async () => {
  reset();
  const plain = await run('POST /learn/:slug/submissions', { params: { slug: 'portrait-basics' }, body: { note: 'plain' }, file: PNG, session: me() });
  assert.equal(plain.redirected, '/learn/portrait-basics?msg=sketchok#sketches');
  const ticked = await run('POST /learn/:slug/submissions', { params: { slug: 'portrait-basics' }, body: { note: 'ticked', share_ok: '1' }, file: PNG, session: me() });
  assert.equal(ticked.redirected, '/learn/portrait-basics?msg=sketchok#sketches');
  const rows = fm.get('course_enrollments', 'e1').submissions;
  assert.equal(rows[2].share, undefined); assert.equal(svc.shareState(rows[2]), 'off');
  assert.equal(rows[3].share, true); assert.equal(svc.shareState(rows[3]), 'waiting');
  assert.equal(fm.all('student_works').length, 0, 'ticking the box shows nothing until the owner approves');
});

test('the four states of a sketch', () => {
  assert.equal(svc.shareState({}), 'off'); assert.equal(svc.shareState(null), 'off');
  assert.equal(svc.shareState({ share: true }), 'waiting');
  assert.equal(svc.shareState({ share: true, show: true }), 'live');
  assert.equal(svc.shareState({ share: true, hidden: true }), 'hidden');
  assert.equal(svc.shareState({ share: false, show: true }), 'off', 'no permission means off, whatever else is saved');
});

test('the student can allow an older sketch later, and the owner is told', async () => {
  reset(); process.env.NOTIFY_EMAIL = 'owner@example.com';
  const r = await share(0, T1, true);
  assert.equal(r.redirected, '/learn/portrait-basics?msg=shareon#sketches');
  assert.equal(svc.shareState(sub('e1', 0)), 'waiting');
  assert.equal(svc.shareState(sub('e1', 1)), 'off', 'other sketches are untouched');
  await new Promise((ok) => setTimeout(ok, 5));
  assert.ok(mails.some((m) => /allows showing a sketch/.test(m.subject)));
});

test('a student can only change their own sketches', async () => {
  reset();
  const r = await share(1, T2, true, me({ customerId: 'c2' }));   // c2 has only one sketch, so c1's second sketch is out of reach
  assert.equal(r.redirected, '/learn/portrait-basics?msg=sketchgone#sketches');
  assert.equal(svc.shareState(sub('e1', 1)), 'off');
  const own = await share(0, T1, true, me({ customerId: 'c2' }));   // the same position and time, but it is c2's own sketch
  assert.equal(own.redirected, '/learn/portrait-basics?msg=shareon#sketches');
  assert.equal(svc.shareState(sub('e2', 0)), 'waiting');
  assert.equal(svc.shareState(sub('e1', 0)), 'off', "c1's sketch did not change");
  const wrongTime = await share(0, '1999-01-01T00:00:00.000Z', true);
  assert.equal(wrongTime.redirected, '/learn/portrait-basics?msg=sketchgone#sketches');
  const noLogin = await run('POST /learn/:slug/submissions/share', { params: { slug: 'portrait-basics' }, body: { idx: '0', at: T1, share: '1' }, session: {} });
  assert.equal(noLogin.redirected === null || /login/.test(String(noLogin.redirected)), true);
  assert.equal(svc.shareState(sub('e1', 0)), 'off');
});

// ================================================================== the owner decides
test('nothing is public until the owner approves; then it shows as First L., with the owner\'s own note', async () => {
  reset();
  await share(0, T1, true);
  assert.deepEqual(await svc.studentWorks(), []);
  const ok = await approve('e1', 0, T1, 'A lovely first eye.');
  assert.match(ok.redirected, /student-gallery\?filter=waiting/);
  const works = await svc.studentWorks();
  assert.equal(works.length, 1);
  assert.deepEqual([works[0].name, works[0].note, works[0].course_slug, works[0].image], ['Priya S.', 'A lovely first eye.', 'portrait-basics', 'https://img/a.jpg']);
  assert.equal(svc.shareState(sub('e1', 0)), 'live');
  assert.ok(!JSON.stringify(works).includes('late twice'), 'the private feedback is never shown');
});

test('the owner cannot approve a sketch the student did not allow', async () => {
  reset();
  const r = await approve('e1', 0, T1, 'x');
  assert.match(decodeURIComponent(r.redirected), /could not be found, or the student no longer allows/);
  assert.equal(fm.all('student_works').length, 0);
  assert.equal(svc.shareState(sub('e1', 0)), 'off');
});

test('approving twice keeps one picture and updates the note', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1, 'one'); await approve('e1', 0, T1, 'two');
  const works = await svc.studentWorks();
  assert.equal(works.length, 1); assert.equal(works[0].note, 'two');
});

test('hiding takes it off the website at once, and the student cannot bring it back by asking again', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1);
  await hide('e1', 0, T1);
  assert.deepEqual(await svc.studentWorks(), []);
  assert.equal(svc.shareState(sub('e1', 0)), 'hidden');
  await share(0, T1, true);   // the student asks again
  assert.equal(svc.shareState(sub('e1', 0)), 'hidden');
  assert.deepEqual(await svc.studentWorks(), []);
  await approve('e1', 0, T1, 'back');   // only the owner can bring it back
  assert.equal((await svc.studentWorks()).length, 1);
});

test('only the owner can reach the gallery page and its actions', async () => {
  reset();
  await share(0, T1, true);
  assert.equal((await run('GET /admin/student-gallery', { session: me() })).rendered, null);
  await run('POST /admin/student-gallery/approve', { body: { id: 'e1', idx: '0', at: T1 }, session: me() });
  assert.deepEqual(await svc.studentWorks(), []);
  assert.equal(fm.all('student_works').length, 0);
});

// ================================================================== withdrawing
test('the student stops sharing: it disappears at once and the owner must approve again if they ever allow it again', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1);
  assert.equal((await svc.studentWorks()).length, 1);
  const r = await share(0, T1, false);
  assert.equal(r.redirected, '/learn/portrait-basics?msg=shareoff#sketches');
  assert.deepEqual(await svc.studentWorks(), []);
  assert.equal(svc.shareState(sub('e1', 0)), 'off');
  await share(0, T1, true);
  assert.equal(svc.shareState(sub('e1', 0)), 'waiting');
  assert.deepEqual(await svc.studentWorks(), []);
});

test('a student whose access period ended can still withdraw', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1);
  await fm.db.updateById('course_enrollments', 'e1', { access_until: '2020-01-01' });
  const r = await share(0, T1, false);
  assert.equal(r.redirected, '/learn/portrait-basics?msg=shareoff#sketches');
  assert.deepEqual(await svc.studentWorks(), []);
});

test('removing a student from the course also removes their work from the website', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1);
  await run('POST /admin/course-students/:id/revoke', { params: { id: 'e1' }, session: admin() });
  assert.deepEqual(await svc.studentWorks(), []);
  assert.equal(fm.all('student_works').length, 0);
});

test('work of a course that is no longer published is not shown', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1);
  assert.equal((await svc.studentWorks()).length, 1);
  await fm.db.updateById('courses', 'k1', { status: 'draft' });
  assert.deepEqual(await svc.studentWorks(), []);
});

// ================================================================== where it shows
test('the homepage section has nothing to show while Courses are off, and at most 8 pictures when on', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1);
  assert.deepEqual(await svc.homeStudents({}), { works: [], total: 0 });
  assert.equal((await svc.homeStudents({ courses_enabled: 'on' })).works.length, 1);
  const many = []; for (let n = 0; n < 12; n++) many.push({ _id: 'w' + n, key: 'x:' + n, enrollment_id: 'e1', customer_id: 'c1', course_id: 'k1', image_url: 'https://img/' + n + '.jpg', student_name: 'Priya S.', note: '', status: 'live', approved_at: '2026-12-1' + (n % 10) });
  addRows('student_works', many);
  const h = await svc.homeStudents({ courses_enabled: 'on' });
  assert.equal(h.works.length, 8); assert.equal(h.total, 13);
});

test('the course page gets only the work of that course', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1, 'nice');
  const page = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } });
  assert.equal(page.rendered.view, 'course-detail');
  assert.equal(page.rendered.data.works.length, 1);
  assert.ok(draws('course-detail', page.rendered.data).includes('Work by our students'));
});

test('a course without student work shows no student section', async () => {
  reset();
  const page = await run('GET /courses/:slug', { params: { slug: 'portrait-basics' } });
  assert.equal(page.rendered.data.works.length, 0);
  assert.ok(!draws('course-detail', page.rendered.data).includes('Work by our students'));
});

test('the homepage partial draws the pictures with first name and note, and hides when there are none', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1, 'A lovely first eye.');
  const students = await svc.homeStudents({ courses_enabled: 'on' });
  const L = (st) => Object.assign({}, pageLocals({}), { students: st, sec: { heading: 'Student Artwork', sub: 'Work by our students, shared with their permission.' } });
  const html = renderEjs(read('views/partials/home/students.ejs'), L(students));
  for (const t of ['Student Artwork', 'Priya S.', 'A lovely first eye.', 'https://img/a.jpg', '/courses/portrait-basics']) assert.ok(html.includes(t), t);
  assert.equal(renderEjs(read('views/partials/home/students.ejs'), L({ works: [], total: 0 })).trim(), '');
  assert.ok(!html.includes('Sharma'), 'the full last name is never shown');
});

test('the section is registered for the Homepage Builder, and its template exists', () => {
  const hc = require('../home-config');
  assert.ok(hc.SECTION_DEFS.some((d) => d.key === 'students'));
  assert.ok(hc.getSections({}).some((s) => s.key === 'students' && s.heading === 'Student Artwork'));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'views/partials/home/students.ejs')));
});

// ================================================================== the pages
test('the learning page shows the tick box and each sketch\'s sharing state', async () => {
  reset();
  await share(0, T1, true); await approve('e1', 0, T1);
  const page = await run('GET /learn/:slug', { params: { slug: 'portrait-basics' }, session: me() });
  const html = draws('learn', Object.assign({}, page.rendered.data, { msg: '' }));
  for (const t of ['name="share_ok"', 'Shown on the website', 'Stop sharing', 'Allow the artist to show this on the website', '/learn/portrait-basics/submissions/share']) assert.ok(html.includes(t), t);
  const msg = draws('learn', Object.assign({}, page.rendered.data, { msg: 'shareoff' }));
  assert.ok(msg.includes('no longer shown on the website'));
});

test('the owner\'s gallery page lists what waits, what shows, and keeps feedback private', async () => {
  reset();
  await share(0, T1, true); await share(0, T1, true, me({ customerId: 'c2' }));
  await fm.db.updateById('course_enrollments', 'e1', { 'submissions.0.feedback': { text: 'Private words', at: T1 } }).catch(() => {});
  const waiting = await run('GET /admin/student-gallery', { session: admin() });
  assert.ok(waiting.rendered.data.rows.every((r) => r.public_note === ''), 'the note box starts empty, so private feedback cannot be published by accident');
  assert.equal(waiting.rendered.view, 'admin/student-gallery');
  assert.deepEqual(waiting.rendered.data.counts, { waiting: 2, live: 0, hidden: 0, all: 2 });
  await approve('e1', 0, T1, 'Public note');
  const live = await run('GET /admin/student-gallery', { query: { filter: 'live' }, session: admin() });
  assert.equal(live.rendered.data.rows.length, 1);
  assert.equal(live.rendered.data.rows[0].public_note, 'Public note');
  const html = draws('admin/student-gallery', live.rendered.data);
  for (const t of ['Student Artwork', 'Priya Sharma', 'Priya S.', 'Public note', 'Take off website', 'Your private feedback']) assert.ok(html.includes(t), t);
});

test('the gallery page and the new template files are well formed, and registered in the admin menu with help', () => {
  for (const f of ['views/admin/student-gallery.ejs', 'views/partials/home/students.ejs', 'views/learn.ejs', 'views/course-detail.ejs']) {
    const s = read(f); assert.deepEqual(ejsProblems(s), [], f); assert.ok(!/\sonclick=/i.test(s), f + ' has an inline click handler');
  }
  assert.ok(read('views/admin/partials/sidebar.ejs').includes("key: 'student-gallery'"));
  assert.ok(read('views/admin/partials/page-help.ejs').includes("'student-gallery'"));
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(read('views/admin/student-gallery.ejs').replace(/<style>[\s\S]*?<\/style>/, '')), 'no fixed colours in the admin page body');
  assert.ok(!/#[0-9a-fA-F]{6}\b/.test(read('views/admin/student-gallery.ejs')), 'the admin page uses the admin colour variables only');
});

test('the new routes are plain app.get / app.post (so the site-wide security-token check wraps them)', () => {
  assert.ok(!/app\.(all|route)\(|Router\(/.test(read('routes/academy.js') + read('routes/academy-extras.js')));
});
