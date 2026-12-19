// CSRF coverage: loads EVERY route file the same way server.js does, then tries every state-changing route
// (POST / PUT / PATCH / DELETE) without a valid token, as a normal form, as a file-upload form and as a request that
// says it came from another website. A route that lets any of these through fails this test, so a new route that
// forgets the protection is caught the day it is added.
//
// Real services run; only the outside libraries (Express, MongoDB, Cloudinary, multer, mail) are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'csrf-coverage-secret-csrf-coverage-secret-1234';

// ---- stand-ins for the libraries that are not needed to check the wiring ----
// The upload stand-in behaves like multer in the one way that matters here: the form fields only exist AFTER the step ran.
const multerStep = (req, res, cb) => { req.multerRan = true; if (req.__formFields) req.body = Object.assign(Object.create(null), req.__formFields); cb(); };
const multerStub = Object.assign(() => ({ single: () => multerStep, array: () => multerStep, fields: () => multerStep, none: () => multerStep, any: () => multerStep }), { memoryStorage: () => ({}) });
class Oid { constructor(v) { this.v = String(v); } toString() { return this.v; } }
const anyFn = () => new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : anyFn()), apply: () => anyFn() });
const stubs = {
  multer: multerStub,
  cloudinary: { v2: { config() {}, uploader: { upload: async () => ({ secure_url: 'https://x/y.jpg', public_id: 'p' }), destroy: async () => ({}) }, url: () => 'https://x', utils: {} } },
  'express-rate-limit': () => (req, res, next) => next(),
  mongodb: { ObjectId: Oid, MongoClient: class {} },
  nodemailer: { createTransport: () => ({ sendMail: async () => ({}), verify: async () => true }) },
  bcryptjs: { hash: async (s) => 'h:' + s, compare: async (s, h) => h === 'h:' + s, hashSync: (s) => 'h:' + s, compareSync: (s, h) => h === 'h:' + s },
  express: Object.assign(() => ({}), { json: () => (q, s, n) => n(), urlencoded: () => (q, s, n) => n(), static: () => (q, s, n) => n(), Router: () => ({}) })
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : originalLoad.call(this, request, parent, isMain); };

// A database that answers "nothing found" to everything: the chains below stop before any route body runs.
const fakeDb = new Proxy({ ObjectId: Oid, normalize: (d) => d, __esModule: false }, {
  get: (target, key) => (key in target ? target[key] : (key === 'then' ? undefined : async () => null))
});
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const csrf = require('../services/csrf');
const helpers = require('../services/helpers');

// ---- the same loading order as server.js: guard first, then protectRoutes, then every route file ----
const serverSource = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const routeFiles = [...serverSource.matchAll(/require\('\.\/(routes\/[^']+)'\)\(app\)/g)].map((m) => m[1]);

const recorded = [];                       // { verb, path, handlers }
const recorder = {
  locals: {}, set() {}, enable() {}, disable() {}, use() {}, all() { throw new Error('app.all() is not covered by the CSRF protection'); },
  route() { throw new Error('app.route() is not covered by the CSRF protection'); },
  get() {}
};
['post', 'put', 'patch', 'delete'].forEach((verb) => { recorder[verb] = function (p, ...handlers) { recorded.push({ verb: verb.toUpperCase(), path: p, handlers: handlers.flat(Infinity) }); }; });
csrf.protectRoutes(recorder);
routeFiles.forEach((f) => require('../' + f)(recorder));

// ---- a tiny driver that runs a request through a list of middleware like Express would ----
function drive(handlers, req) {
  const out = { status: 200, body: null, ended: false, reached: false, error: null };
  const res = { locals: {}, headersSent: false };
  let onEnd = () => {};
  const end = () => { out.ended = true; onEnd(); return res; };
  Object.assign(res, {
    status(c) { out.status = c; return res; }, set() { return res; }, setHeader() { return res; }, header() { return res; }, type() { return res; }, cookie() { return res; },
    send(b) { out.body = b; return end(); }, json(b) { out.body = b; return end(); }, end() { return end(); }, sendStatus(c) { out.status = c; return end(); },
    redirect(a, b) { out.status = typeof a === 'number' ? a : 302; out.body = 'redirect ' + (typeof a === 'number' ? b : a); return end(); },
    render(v) { out.body = 'render ' + v; return end(); }
  });
  const step = async (list) => {
    for (const h of list) {
      if (out.ended || out.error) return;
      let next = false;
      await new Promise((resolve) => {
        const finish = () => resolve();
        onEnd = finish;
        const timer = setTimeout(finish, 300);
        const cont = (err) => { next = true; if (err) out.error = err; clearTimeout(timer); finish(); };
        try {
          const r = h(req, res, cont);
          if (r && typeof r.then === 'function') r.then(() => setImmediate(() => { clearTimeout(timer); finish(); }), (e) => { out.error = e; clearTimeout(timer); finish(); });
        } catch (e) { out.error = e; clearTimeout(timer); finish(); }
      });
      if (!next && !out.ended) return;      // a handler that neither continued nor answered: stop here
    }
  };
  return step(handlers).then(() => out);
}

const TOKEN = 'a'.repeat(64);
function makeReq(route, { multipart, token, fetchSite }) {
  const headers = { 'content-type': multipart ? 'multipart/form-data; boundary=x' : 'application/x-www-form-urlencoded' };
  if (fetchSite) headers['sec-fetch-site'] = fetchSite;
  const fields = token ? { _csrf: TOKEN } : {};
  return {
    method: route.verb, path: typeof route.path === 'string' ? route.path : '/', originalUrl: '/', headers, params: {}, query: {},
    // A normal form is already read; a multipart form is only read by the upload step (its fields appear then).
    body: multipart ? {} : fields, __formFields: multipart ? fields : null,
    session: { csrfToken: TOKEN, isAdmin: true, adminUser: 'tester', customerId: 'c1', customerName: 'Tester' },
    get: () => '', ip: '127.0.0.1', file: undefined, files: undefined
  };
}
const spyOf = (state) => (req, res) => { state.reached = true; res.send('REACHED'); };

// Runs the route's own middleware chain, exactly as registered, with the last handler (the route body) swapped for a spy.
async function attempt(route, opts) {
  const state = { reached: false };
  const chain = [csrf.ensureToken, csrf.guard].concat(route.handlers.slice(0, -1), [spyOf(state)]);
  const out = await drive(chain, makeReq(route, opts));
  return Object.assign(out, { reached: state.reached });
}

const exempt = (route) => csrf.EXEMPT_PATHS.includes(route.path);
const label = (route) => route.verb + ' ' + route.path;
const checked = recorded.filter((r) => typeof r.path === 'string' && !exempt(r));
const uploadRoutes = checked.filter((r) => r.handlers.some((h) => h && h.acceptsUploads));

test('every route file in server.js was loaded, and there is a real number of state-changing routes to check', () => {
  assert.ok(routeFiles.length >= 20, 'server.js lists its route files: ' + routeFiles.length);
  assert.ok(recorded.length >= 150, 'state-changing routes found: ' + recorded.length);
  assert.ok(uploadRoutes.length >= 20, 'upload routes found: ' + uploadRoutes.length);
  assert.ok(recorded.every((r) => typeof r.path === 'string'), 'every route path is a plain string (so it can be checked)');
});

test('server.js turns the protection on before the first route file is loaded', () => {
  const guardAt = serverSource.indexOf('app.use(csrf.guard)');
  const tokenAt = serverSource.indexOf('app.use(csrf.ensureToken)');
  const protectAt = serverSource.indexOf('csrf.protectRoutes(app)');
  const firstRoute = serverSource.indexOf("require('./routes/");
  assert.ok(tokenAt > 0 && guardAt > tokenAt, 'the token is given to the session before the check runs');
  assert.ok(protectAt > guardAt, 'route protection comes after the global check');
  assert.ok(protectAt < firstRoute, 'route protection is switched on BEFORE any route is registered');
});

test('no route file registers a state-changing route in a way the protection cannot see', () => {
  const files = ['server.js'].concat(routeFiles.map((f) => f + '.js'));
  const bad = [];
  files.forEach((f) => {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    if (/\bapp\.(route|all)\s*\(/.test(src)) bad.push(f + ': app.route / app.all');
    if (/\bRouter\s*\(/.test(src)) bad.push(f + ': Router()');
    if (/\b(router|r)\.(post|put|patch|delete)\s*\(/.test(src)) bad.push(f + ': router.post(...)');
  });
  assert.deepEqual(bad, []);
});

test('every state-changing route refuses a normal form that has no token', async () => {
  const failures = [];
  for (const r of checked) {
    const out = await attempt(r, { multipart: false, token: false });
    if (out.reached || out.status !== 403) failures.push(label(r) + ' -> ' + (out.reached ? 'REACHED THE ROUTE' : 'status ' + out.status));
  }
  assert.deepEqual(failures, [], 'these routes accepted a form without the token:\n' + failures.join('\n'));
});

test('every state-changing route refuses a file-upload form that has no token', async () => {
  const failures = [];
  for (const r of checked) {
    const out = await attempt(r, { multipart: true, token: false });
    if (out.reached || out.status !== 403) failures.push(label(r) + ' -> ' + (out.reached ? 'REACHED THE ROUTE' : 'status ' + out.status));
  }
  assert.deepEqual(failures, [], 'these routes accepted an upload form without the token:\n' + failures.join('\n'));
});

test('a request that says it came from another website is refused, even with a valid token', async () => {
  const failures = [];
  for (const r of checked) {
    for (const multipart of [false, true]) {
      const out = await attempt(r, { multipart, token: true, fetchSite: 'cross-site' });
      if (out.reached || out.status !== 403) failures.push(label(r) + (multipart ? ' (upload form)' : '') + ' -> ' + (out.reached ? 'REACHED THE ROUTE' : 'status ' + out.status));
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('a wrong token is refused on every route, as a normal form and as an upload form', async () => {
  const failures = [];
  for (const r of checked) {
    for (const multipart of [false, true]) {
      const req = makeReq(r, { multipart, token: true });
      if (multipart) req.__formFields._csrf = 'b'.repeat(64); else req.body._csrf = 'b'.repeat(64);
      const state = { reached: false };
      const out = await drive([csrf.ensureToken, csrf.guard].concat(r.handlers.slice(0, -1), [spyOf(state)]), req);
      if (state.reached || out.status !== 403) failures.push(label(r) + (multipart ? ' (upload form)' : '') + ' -> ' + (state.reached ? 'REACHED THE ROUTE' : 'status ' + out.status));
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('with a valid token every route still works as a normal form (the protection never blocks a real form)', async () => {
  const blocked = [];
  for (const r of checked) {
    const out = await attempt(r, { multipart: false, token: true });
    if (!out.reached) blocked.push(label(r) + ' -> status ' + out.status + ' ' + String(out.body).slice(0, 60));
  }
  assert.deepEqual(blocked, [], 'a real form with the token never reached these routes:\n' + blocked.join('\n'));
});

test('with a valid token every upload route accepts its upload form, and no other route accepts any multipart form', async () => {
  const wrong = [];
  for (const r of checked) {
    const isUpload = uploadRoutes.includes(r);
    const out = await attempt(r, { multipart: true, token: true });
    if (isUpload && !out.reached) wrong.push(label(r) + ' (upload route) was blocked: status ' + out.status);
    if (!isUpload && (out.reached || out.status !== 403)) wrong.push(label(r) + ' (not an upload route) accepted a multipart form');
  }
  assert.deepEqual(wrong, [], wrong.join('\n'));
});

test('the upload step reads the form first and checks the token on what it read', async () => {
  const upload = helpers.memoryUpload.single('photo');
  assert.equal(upload.acceptsUploads, true, 'marked as an upload step');
  const route = { verb: 'POST', path: '/x', handlers: [upload, (q, s) => s.send('ok')] };
  const bad = await drive(route.handlers, makeReq(route, { multipart: true, token: false }));
  assert.equal(bad.status, 403);
  const good = await drive(route.handlers, makeReq(route, { multipart: true, token: true }));
  assert.equal(good.body, 'ok');
});

test('the few exempt paths are real routes, exist for a reason, and none of them is an admin action', () => {
  const byPath = (p) => recorded.filter((r) => r.path === p);
  csrf.EXEMPT_PATHS.forEach((p) => assert.ok(byPath(p).length > 0, p + ' is exempt but there is no such route (stale entry)'));
  csrf.EXEMPT_PATHS.forEach((p) => byPath(p).forEach((r) => {
    assert.ok(!r.handlers.includes(helpers.requireAdmin), p + ' is exempt but needs the admin login: it must be protected');
    assert.ok(!r.handlers.some((h) => h && h.acceptsUploads), p + ' is exempt but takes uploads');
  }));
  assert.deepEqual(csrf.EXEMPT_PATHS.slice().sort(), ['/api/chat', '/coupon/validate', '/order/save-progress', '/webhooks/razorpay', '/webhooks/whatsapp'], 'adding an exemption is a security decision: update this list on purpose');
});

test('every admin action (a route behind the admin login) is among the protected routes', () => {
  const adminRoutes = recorded.filter((r) => r.handlers.includes(helpers.requireAdmin));
  assert.ok(adminRoutes.length >= 80, 'admin actions found: ' + adminRoutes.length);
  assert.ok(adminRoutes.every((r) => !exempt(r)), 'no admin action is exempt');
});

test('the routes the shop depends on for money are all covered: checkout, UTR submission, verification, production, dispatch, cancel, refund', () => {
  const paths = checked.map(label);
  [
    'POST /order', 'POST /pay', 'POST /pay/submit',
    'POST /admin/orders/:id/flow/confirm', 'POST /admin/orders/:id/flow/record-utr', 'POST /admin/orders/:id/flow/verify/:pid', 'POST /admin/orders/:id/flow/reject/:pid',
    'POST /admin/orders/:id/flow/start-production', 'POST /admin/orders/:id/flow/request-balance',
    'POST /admin/orders/:id/production', 'POST /admin/orders/:id/dispatch-override',
    'POST /admin/orders/cancel', 'POST /admin/payments/refund', 'POST /admin/payment-settings/save',
    'POST /track-order', 'POST /track-order/confirm', 'POST /track-order/revision', 'POST /track-order/address',
    // gift vouchers: asking for one, sending the payment reference, using a code, and the owner's buttons
    'POST /gift-vouchers', 'POST /gift-vouchers/pay/:token', 'POST /gift-vouchers/redeem',
    'POST /admin/vouchers/switch', 'POST /admin/vouchers/:id/paid', 'POST /admin/vouchers/:id/resend', 'POST /admin/vouchers/:id/not-received', 'POST /admin/vouchers/:id/void'
  ].forEach((p) => assert.ok(paths.includes(p), p + ' is registered and checked'));
});

// ---- the CSRF service itself ----
test('guard: normal forms need the token, upload forms are left to their upload step, other methods pass', async () => {
  const run = (req) => { let status = null, nexted = false; csrf.guard(Object.assign({ session: { csrfToken: TOKEN }, headers: {}, body: {}, path: '/x' }, req), { status(c) { status = c; return this; }, send() {} }, () => { nexted = true; }); return { status, nexted }; };
  assert.equal(run({ method: 'GET' }).nexted, true, 'reading a page needs no token');
  assert.equal(run({ method: 'POST' }).status, 403, 'a POST without the token');
  assert.equal(run({ method: 'POST', body: { _csrf: TOKEN } }).nexted, true, 'a POST with the token');
  assert.equal(run({ method: 'DELETE' }).status, 403);
  assert.equal(run({ method: 'POST', headers: { 'x-csrf-token': TOKEN } }).nexted, true, 'the header works too');
  assert.equal(run({ method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=q' } }).nexted, true, 'an upload form is checked by its upload step');
  assert.equal(run({ method: 'POST', path: '/webhooks/razorpay' }).nexted, true, 'a webhook is exempt (it checks its own signature)');
  assert.equal(run({ method: 'POST', body: { _csrf: TOKEN }, headers: { 'sec-fetch-site': 'cross-site' } }).status, 403, 'cross-site is refused even with the token');
  assert.equal(run({ method: 'POST', body: { _csrf: TOKEN }, headers: { 'sec-fetch-site': 'same-origin' } }).nexted, true);
  assert.equal(run({ method: 'POST', body: { _csrf: TOKEN }, headers: { 'sec-fetch-site': 'none' } }).nexted, true);
  assert.equal(run({ method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } }).nexted, true, 'following a link from another site is fine');
});

test('protectRoutes: puts the multipart refusal in front of ordinary routes, leaves upload routes alone, and is safe to call twice', () => {
  const seen = [];
  const app = { post(p, ...h) { seen.push(h.flat(Infinity)); }, put(p, ...h) { seen.push(h.flat(Infinity)); }, patch(p, ...h) { seen.push(h.flat(Infinity)); }, delete(p, ...h) { seen.push(h.flat(Infinity)); } };
  csrf.protectRoutes(app); csrf.protectRoutes(app);
  const body = () => {}; const mw = () => {}; const up = csrf.uploadStep((q, s, n) => n());
  app.post('/a', mw, body); app.delete('/b', body); app.put('/c', [mw, [body]]); app.patch('/d', body); app.post('/e', mw, up, body);
  assert.equal(seen[0][0], csrf.refuseMultipart); assert.deepEqual(seen[0].slice(1), [mw, body]);
  assert.equal(seen[1][0], csrf.refuseMultipart);
  assert.equal(seen[2][0], csrf.refuseMultipart); assert.deepEqual(seen[2].slice(1), [mw, body], 'arrays of handlers are flattened');
  assert.equal(seen[3][0], csrf.refuseMultipart);
  assert.deepEqual(seen[4], [mw, up, body], 'an upload route has no refusal in front of it');
  assert.equal(seen.length, 5, 'calling protectRoutes twice did not register anything twice');
});

test('uploadStep: a refused file is reported as before without a token check; a read form must carry the token', () => {
  const failing = csrf.uploadStep((q, s, cb) => cb(new Error('INVALID_FILE_TYPE')));
  let got = null; failing({}, {}, (e) => { got = e; });
  assert.equal(got && got.message, 'INVALID_FILE_TYPE');
  const ok = csrf.uploadStep((q, s, cb) => { q.body = { _csrf: TOKEN }; cb(); });
  let status = null, nexted = false;
  ok({ session: { csrfToken: TOKEN }, headers: {} }, { status(c) { status = c; return this; }, send() {} }, () => { nexted = true; });
  assert.equal(nexted, true);
  const noToken = csrf.uploadStep((q, s, cb) => { q.body = {}; cb(); });
  noToken({ session: { csrfToken: TOKEN }, headers: {} }, { status(c) { status = c; return this; }, send() {} }, () => { nexted = 'wrongly'; });
  assert.equal(status, 403); assert.equal(nexted, true);
});

test('ensureToken: a session keeps one token; a new session gets a long random one', () => {
  const session = {}; const res = { locals: {} };
  csrf.ensureToken({ session }, res, () => {});
  assert.match(session.csrfToken, /^[a-f0-9]{64}$/);
  assert.equal(res.locals.csrfToken, session.csrfToken);
  const first = session.csrfToken; csrf.ensureToken({ session }, res, () => {});
  assert.equal(session.csrfToken, first);
});
