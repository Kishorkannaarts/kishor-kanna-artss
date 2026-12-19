// The order form and the friend (referral) discount: what the page is told to show.
// The real route code runs against a pretend database (no website needed). Checked here:
//  - a referred friend with no earlier order is told their discount; everyone else is told 0
//  - a visitor who is not logged in gets the "Log in first" note (with the admin's percentage) and a safe way back
//  - the same facts reach the page when the form is shown again after a mistake (bad email, bad photo, original gone)
//  - the note is optional: a database hiccup while working it out never stops the order page from loading
//  - the page itself: the live price uses the same rule as the server, the note and the price line are in place
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

let multerError = null;
const stubs = {
  cloudinary: { v2: { config() { }, uploader: { async upload() { return { secure_url: 'https://res.cloudinary.com/x/y.jpg' }; } } } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(multerError), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(),
  express: { json: () => (q, r, n) => n() },
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  bcryptjs: { hash: async () => 'hash', compare: async () => false, hashSync: () => 'hash', compareSync: () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

// ---------------------------------------------------------------- the pretend database
let settings = {};
let customers = {};
let priorOrders = {};          // customer id -> number of orders already placed
let offer = null;              // the site-wide offer, if any
let countFails = false;
const fakeDb = {
  ObjectId: class { constructor(id) { this.id = id; } },
  normalize: (d) => Array.isArray(d) ? d.map((x) => Object.assign({}, x, { id: String(x._id) })) : (d ? Object.assign({}, d, { id: String(d._id) }) : d),
  async getAllSettings() { return Object.assign({}, settings); },
  async findById(col, id) { return col === 'customers' ? (customers[id] || null) : null; },
  async findOne(col) { return col === 'offers' ? offer : null; },
  async find() { return []; },
  async count(col, filter) { if (countFails) throw new Error('database is busy'); return col === 'orders' ? (priorOrders[filter.customer_id] || 0) : 0; }
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const pricing = require('../services/pricing');
const routes = {};
const fakeApp = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() { } };
require('../routes/orders')(fakeApp);

function reset() {
  settings = {}; offer = null; countFails = false; multerError = null; priorOrders = {};
  customers = {
    friend: { _id: 'friend', name: 'Asha Rao', email: 'asha@example.com', phone: '9876543210', referred_by: 'c1', wallet_balance: 0 },
    veteran: { _id: 'veteran', name: 'Ravi Kumar', email: 'ravi@example.com', referred_by: 'c1' },
    plain: { _id: 'plain', name: 'Meena Iyer', email: 'meena@example.com' }
  };
  priorOrders = { veteran: 2 };
}

// Runs a whole route (every middleware in order, like the website does) and reports what happened.
async function run(key, { body = {}, query = {}, session = {}, url } = {}) {
  const out = { rendered: null, status: null, sent: null, locals: null };
  const res = {
    locals: { settings: { site_name: 'Kishor Kanna Arts' }, pricingCfg: pricing.normalizeConfig({}) },
    render(view, data) { out.rendered = { view, data }; return res; },
    status(c) { out.status = c; return res; },
    send(s) { out.sent = s; return res; },
    redirect() { return res; }
  };
  out.locals = res.locals;
  const method = key.split(' ')[0];
  const req = { method, query, params: {}, body, headers: {}, session, originalUrl: url || key.split(' ')[1] };
  const chain = routes[key];
  assert.ok(chain, 'route registered: ' + key);
  for (const step of chain) {
    let nexted = false;
    await new Promise((resolve, reject) => {
      const next = (e) => { nexted = true; e ? reject(e) : resolve(); };
      let r;
      try { r = step(req, res, next); } catch (e) { return reject(e); }
      if (r && r.then) r.then(() => resolve(), reject); else if (!nexted) resolve();
    });
    if (!nexted) {           // this step answered the visitor itself (a page, a 403 ...), possibly a moment later (photo errors)
      for (let i = 0; i < 40 && !(out.rendered || out.sent || out.status); i++) await new Promise((r) => setTimeout(r, 5));
      break;
    }
  }
  return out;
}
const asFriend = { customerId: 'friend', csrfToken: 'tok123' };
const quietly = async (fn) => { const e = console.error; const logged = []; console.error = (...a) => logged.push(a.join(' ')); try { return [await fn(), logged]; } finally { console.error = e; } };

// ---------------------------------------------------------------- logged-in customers
test('a referred friend who has not ordered yet is told their first-order discount', async () => {
  reset();
  const o = await run('GET /order', { session: { customerId: 'friend' } });
  assert.equal(o.rendered.view, 'order');
  assert.equal(o.locals.friendDiscount, 10, 'the default discount in Settings');
  assert.equal(o.locals.referralGuestPercent, 0, 'a logged-in customer never sees the log-in note');
});

test('the friend discount is whatever the admin sets in Settings', async () => {
  reset();
  settings.referral_discount_percent = '15';
  assert.equal((await run('GET /order', { session: { customerId: 'friend' } })).locals.friendDiscount, 15);
  settings.referral_discount_percent = '12.5';
  assert.equal((await run('GET /order', { session: { customerId: 'friend' } })).locals.friendDiscount, 12.5);
  settings.referral_discount_percent = '0';
  assert.equal((await run('GET /order', { session: { customerId: 'friend' } })).locals.friendDiscount, 0, 'admin switched the discount off');
});

test('a friend who already ordered, and a customer nobody invited, are told 0', async () => {
  reset();
  assert.equal((await run('GET /order', { session: { customerId: 'veteran' } })).locals.friendDiscount, 0, 'first order only');
  assert.equal((await run('GET /order', { session: { customerId: 'plain' } })).locals.friendDiscount, 0, 'not invited by anyone');
});

test('a login for an account that no longer exists does not crash and shows nothing', async () => {
  reset();
  const o = await run('GET /order', { session: { customerId: 'gone' } });
  assert.equal(o.rendered.view, 'order');
  assert.equal(o.locals.friendDiscount, 0);
  assert.equal(o.locals.referralGuestPercent, 0);
});

test('the customer\'s own details are still pre-filled (nothing else about the form changed)', async () => {
  reset();
  const d = (await run('GET /order', { session: { customerId: 'friend' } })).rendered.data;
  assert.equal(d.old.name, 'Asha Rao');
  assert.equal(d.old.phone, '9876543210');
  assert.equal(d.old.email, 'asha@example.com');
  assert.equal(d.offerDiscount, 0);
});

test('the site-wide offer is passed on as before, next to the friend discount', async () => {
  reset();
  offer = { discount_percent: 15, active: true };
  const o = await run('GET /order', { session: { customerId: 'friend' } });
  assert.equal(o.rendered.data.offerDiscount, 15);
  assert.equal(o.locals.friendDiscount, 10, 'the page decides which is better; both are passed on');
});

// ---------------------------------------------------------------- visitors who are not logged in
test('a visitor who is not logged in gets the log-in note with the admin\'s percentage', async () => {
  reset();
  const o = await run('GET /order');
  assert.equal(o.locals.friendDiscount, 0);
  assert.equal(o.locals.referralGuestPercent, 10);
  assert.equal(o.locals.referralLoginNext, '/order');
  settings.referral_discount_percent = '15';
  assert.equal((await run('GET /order')).locals.referralGuestPercent, 15);
});

test('no log-in note when the admin has switched the friend discount off', async () => {
  reset();
  settings.referral_discount_percent = '0';
  assert.equal((await run('GET /order')).locals.referralGuestPercent, 0);
  settings.referral_discount_percent = '-5';
  assert.equal((await run('GET /order')).locals.referralGuestPercent, 0, 'a negative number is never shown');
});

test('the "Log in first" link brings the visitor back to the same order page (choices kept)', async () => {
  reset();
  const url = '/order?art_type=Watercolor%20Art&size=A3';
  const o = await run('GET /order', { url, query: { art_type: 'Watercolor Art', size: 'A3' } });
  assert.equal(o.locals.referralLoginNext, url);
});

test('the way back is only ever an order page on this website, and never huge', async () => {
  reset();
  for (const url of ['/somewhere-else', '//evil.example/order', '/ordering', 'https://evil.example/order', '/order?x=' + 'a'.repeat(500)]) {
    const o = await run('GET /order', { url });
    assert.equal(o.locals.referralLoginNext, '/order', 'unsafe or odd address replaced by /order: ' + url.slice(0, 40));
  }
});

// ---------------------------------------------------------------- the form shown again after a mistake
test('bad email: the form comes back with the message AND the friend discount (referred friend)', async () => {
  reset();
  const o = await run('POST /order', { session: asFriend, body: { _csrf: 'tok123', name: 'Asha', email: 'nope', phone: '9876543210', art_type: 'Graphite Pencil Art', size: 'A4' } });
  assert.equal(o.rendered.view, 'order');
  assert.match(o.rendered.data.error, /valid email/);
  assert.equal(o.locals.friendDiscount, 10);
  assert.equal(o.locals.referralGuestPercent, 0);
});

test('bad email: the form comes back with the log-in note (visitor not logged in)', async () => {
  reset();
  const o = await run('POST /order', { session: { csrfToken: 'tok123' }, body: { _csrf: 'tok123', name: 'Guest', email: 'nope', phone: '9876543210', art_type: 'Graphite Pencil Art', size: 'A4' } });
  assert.equal(o.rendered.view, 'order');
  assert.match(o.rendered.data.error, /valid email/);
  assert.equal(o.locals.friendDiscount, 0);
  assert.equal(o.locals.referralGuestPercent, 10);
  assert.equal(o.locals.referralLoginNext, '/order', 'a failed form always sends them back to a fresh order page');
});

test('a photo that is not accepted: the form comes back with the friend discount too', async () => {
  reset();
  multerError = new Error('INVALID_FILE_TYPE');
  const o = await run('POST /order', { session: asFriend, body: { _csrf: 'tok123' } });
  assert.equal(o.rendered.view, 'order');
  assert.match(o.rendered.data.error, /JPG or PNG/);
  assert.equal(o.locals.friendDiscount, 10);
});

test('a form for a ready-made original is refused (they are not sold any more): the form comes back with the friend discount too', async () => {
  reset();
  const o = await run('POST /order', { session: asFriend, body: { _csrf: 'tok123', artwork_id: 'a'.repeat(24) } });
  assert.equal(o.rendered.view, 'order');
  assert.equal(o.status, 400);
  assert.match(o.rendered.data.error, /no longer sell ready-made originals/);
  assert.equal(o.locals.friendDiscount, 10);
});

test('a wrong security token still stops the order before anything is worked out', async () => {
  reset();
  const o = await run('POST /order', { session: asFriend, body: { _csrf: 'wrong' } });
  assert.equal(o.status, 403);
  assert.equal(o.rendered, null);
});

// ---------------------------------------------------------------- the note is optional
test('a database problem while working out the note never stops the order page', async () => {
  reset();
  countFails = true;
  const [o, logged] = await quietly(() => run('GET /order', { session: { customerId: 'friend' } }));
  assert.equal(o.rendered.view, 'order', 'the page still loads');
  assert.equal(o.locals.friendDiscount, 0, 'and simply shows no friend note');
  assert.ok(logged.some((l) => /friend discount note failed/.test(l)), 'the problem is written to the log: ' + JSON.stringify(logged));
});

test('the order page shows the same everything else when there is no discount at all', async () => {
  reset();
  const d = (await run('GET /order', { session: { customerId: 'plain' } })).rendered.data;
  assert.deepEqual(Object.keys(d).sort(), ['blockedDates', 'error', 'offerDiscount', 'old', 'presetPrice', 'services', 'success']);
  assert.equal(d.success, null);
  assert.equal(d.error, null);
});

// ---------------------------------------------------------------- the page itself (read as text, like the other page tests)
const root = path.join(__dirname, '..');
const view = fs.readFileSync(path.join(root, 'views', 'order.ejs'), 'utf8');
const routeSrc = fs.readFileSync(path.join(root, 'routes', 'orders.js'), 'utf8');

test('page: it copes when the website sends no friend facts at all (older render calls, success page)', () => {
  assert.match(view, /typeof friendDiscount !== 'undefined'/);
  assert.match(view, /typeof referralGuestPercent !== 'undefined'/);
  assert.match(view, /typeof referralLoginNext !== 'undefined'/);
});

test('page: the live price follows the server rule (coupon replaces; otherwise the better of offer and friend discount)', () => {
  assert.match(view, /const baseDiscount = Math\.max\(offerDiscount, friendDiscount\);/);
  assert.match(view, /discountPercent: couponDiscount \|\| baseDiscount/);
  assert.ok(!/discountPercent: couponDiscount \|\| offerDiscount/.test(view), 'the old rule that ignored the friend discount is gone');
  // the server rule this mirrors: it now lives in one helper (referral.pickDiscount), which the order route calls
  assert.match(routeSrc, /referral\.pickDiscount\(\{ offerDiscount, referralDiscount, coupon: validCoupon \}\)/);
  assert.match(routeSrc, /const discount_percent_applied = pickedDiscount\.percent;/);
  assert.ok(!/Math\.max\(offerDiscount, referralDiscount\)/.test(routeSrc), 'the rule is not written twice');
});

test('page: the price box names the friend discount; the review step uses the same table', () => {
  assert.match(view, /'Friend discount \('/);
  assert.match(view, /renderBreakdown\(pvTable, pvR\)/);
  assert.match(view, /const pvR = calcNow\(\);/);
});

test('page: the notes use website colours, wrap on a phone, and the log-in link keeps the visitor\'s choices', () => {
  assert.match(view, /id="friendDiscountNote"/);
  assert.match(view, /id="friendLoginNote"/);
  assert.match(view, /\/account\/login\?next=<%= encodeURIComponent\(/);
  const css = (view.match(/\.ord-ref \{[^}]*\}/) || [''])[0];
  assert.ok(css, 'note style present');
  assert.match(css, /var\(--gold/);
  assert.match(css, /var\(--text-primary/);
  assert.match(css, /var\(--bg-secondary/);
  assert.ok(!/#[0-9a-f]{3,8}\b(?![^)]*\))/i.test(css.replace(/var\([^)]*\)/g, '')), 'no stray fixed colours outside the website variables with fallbacks');
});

test('page: nothing the website security policy blocks (no inline on...= handlers) and EJS tags are balanced', () => {
  const noteBlock = view.slice(view.indexOf('data-panel="1"'), view.indexOf('const _orig'));
  assert.ok(!/\son[a-z]+\s*=/.test(noteBlock), 'no inline event handlers in the notes');
  const opens = (view.match(/<%(?!%)/g) || []).length;
  const closes = (view.match(/(?<!%)%>/g) || []).length;
  assert.equal(opens, closes, 'every <% has its %>');
});

test('routes: every place that shows the form again works out the friend facts first', () => {
  const renders = routeSrc.split('\n').filter((l) => /render\('order'/.test(l) && !/success: (order_code|dup2?\.order_code)/.test(l));
  assert.equal(renders.length, 5, 'GET form, bad photo, original gone, validation message, original reserved');
  const calls = (routeSrc.match(/referralFormInfo\(req/g) || []).length;
  assert.ok(calls >= 5, 'one call before each of those five (found ' + calls + ')');
});

test('routes: the business rules themselves were not touched', () => {
  assert.match(routeSrc, /referralDiscount = await referral\.getFirstOrderDiscountPercent\(loggedInCustomer\);/);
  assert.match(routeSrc, /customer_id: \(req\.session && req\.session\.customerId\) \|\| null/);
});
