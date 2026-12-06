// A whole customer story through the REAL order and admin routes, against a pretend database:
//   a friend joins through a link, places an order (friend discount, coupon, wallet) -> the order records WHY it was
//   discounted -> the wallet and coupon are taken once -> the admin cancels (they come back) -> re-opens (taken again)
//   -> marks it delivered (the referrer is paid once).
// Also: which discount each kind of customer gets, in every combination of offer / friend discount / coupon.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { createFakeMongo } = require('./fake-mongo');

process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
delete process.env.NOTIFY_EMAIL;
const mail = [];
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload() { return { secure_url: 'https://res.cloudinary.com/x/y.jpg' }; }, async destroy() {} } } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(),
  express: { json: () => (q, r, n) => n() },
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  bcryptjs: { hash: async () => 'hash', compare: async () => false, hashSync: () => 'hash', compareSync: () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

const mongo = createFakeMongo();
const fakeDb = Object.assign({}, mongo.db, { async getArtTypes() { return []; }, async getSizes() { return []; }, async getOccasions() { return []; }, async getHowItWorks() { return []; }, async deleteById() {} });
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const mailerPath = require.resolve('../mailer');
require.cache[mailerPath] = { id: mailerPath, filename: mailerPath, loaded: true, exports: { sendMail: (m) => { mail.push(m); return Promise.resolve({ sent: true }); }, isConfigured: () => true } };
const notifyPath = require.resolve('../notify');
require.cache[notifyPath] = { id: notifyPath, filename: notifyPath, loaded: true, exports: { notifyOrder() {}, isConfigured: () => false } };

const pricing = require('../services/pricing');
const routes = {};
const app = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() {} };
require('../routes/orders')(app);
require('../routes/admin/orders')(app);

async function call(key, { params = {}, body = {}, query = {}, session = {} } = {}) {
  const chain = routes[key];
  assert.ok(chain, 'route registered: ' + key);
  const req = { method: key.split(' ')[0], get: () => 'shop.test', protocol: 'https', params, body: Object.assign({ _csrf: 'tok' }, body), query, file: null, headers: {}, ip: '1.1.1.1',
    originalUrl: key.split(' ')[1], session: Object.assign({ csrfToken: 'tok' }, session) };
  const out = { rendered: null, redirected: null, status: 200, sent: null };
  const res = {
    locals: { siteUrl: 'https://shop.test', csrfToken: 'tok', pricingCfg: pricing.normalizeConfig({}),
      settings: new Proxy({ site_name: 'KKA' }, { get: (t, k) => (k in t ? t[k] : 'Hello {name} {order_code}') }) },
    render(v, d) { out.rendered = { view: v, data: d }; return res; }, redirect(u) { out.redirected = u; return res; }, status(s) { out.status = s; return res; }, send(t) { out.sent = t; return res; }
  };
  for (const step of chain) {
    let nexted = false;
    await new Promise((resolve, reject) => {
      const next = (e) => { nexted = true; e ? reject(e) : resolve(); };
      let r;
      try { r = step(req, res, next); } catch (e) { return reject(e); }
      if (r && r.then) r.then(() => resolve(), reject); else if (!nexted) setImmediate(() => resolve());
    });
    if (out.rendered || out.redirected || out.sent) break;
  }
  return out;
}
const settle = () => new Promise((r) => setTimeout(r, 25));
let token = 0;

function world() {
  mongo.reset(); mail.length = 0; token = 0;
  mongo.settings({ site_name: 'KKA', referral_reward_amount: '200', referral_discount_percent: '10' });
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 1000, A3: 2000 } }]);
  mongo.seed('customers', [
    { _id: 'rita', name: 'Rita', email: 'rita@example.com', wallet_balance: 0, referral_code: 'RITA1111' },
    { _id: 'fay', name: 'Fay', email: 'fay@example.com', wallet_balance: 300, referred_by: 'rita' },
    { _id: 'plain', name: 'Meena', email: 'meena@example.com', wallet_balance: 0 }
  ]);
  mongo.seed('referrals', [{ _id: 'ref1', referrer_id: 'rita', referred_id: 'fay', referred_name: 'Fay', status: 'pending', rewarded_at: null }]);
  mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE20', discount_percent: 20, max_uses: 5, used_count: 1, active: true }]);
  mongo.seed('orders', []);
  mongo.seed('offers', []);
  mongo.seed('wallet_transactions', []);
}
const wallet = (id) => mongo.get('customers', id).wallet_balance;
const addOffer = (pct) => mongo.all('offers').push({ _id: 'off1', title: 'Festive', discount_percent: pct, active: true });

// Places an order through the real route and returns the order that was saved.
async function place(who, extra) {
  const before = mongo.all('orders').length;
  const r = await call('POST /order', {
    session: who ? { customerId: who } : {},
    body: Object.assign({ name: 'Customer', phone: '9876543210', email: 'c@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
      address_line: '12 MG Road', city: 'Pune', state: 'Maharashtra', pincode: '411001', frame: 'No Frame', checkout_token: 'tk-' + (++token) }, extra || {})
  });
  assert.ok(r.rendered, 'the page answered');
  assert.equal(r.rendered.data.error, null, 'no error shown: ' + r.rendered.data.error);
  assert.ok(r.rendered.data.success, 'the order was accepted');
  assert.equal(mongo.all('orders').length, before + 1);
  return mongo.all('orders')[mongo.all('orders').length - 1];
}
const adminStatus = (id, status) => call('POST /admin/orders/:id/status', { params: { id }, body: { status }, session: { isAdmin: true, adminUser: 'kishor' } });
// New orders follow the payment workflow, which only lets an order be Delivered after it has been shipped.
// These tests are about the discount and wallet money, so this stands in for "paid, packed and shipped".
const ship = (id) => Object.assign(mongo.get('orders', id), { flow_status: 'Shipped', status: 'Shipped' });

// ---------------------------------------------------------------- the discount an order gets
test('a referred friend\'s first order: 10% friend discount, saved with the reason, price worked out by the server', async () => {
  world();
  const o = await place('fay');
  assert.equal(o.discount_percent_applied, 10);
  assert.equal(o.discount_source, 'friend');
  assert.equal(o.price_breakdown.art_base, 1000);
  assert.equal(o.price_breakdown.discount, 100);
  assert.equal(o.customer_id, 'fay');
  assert.equal(o.coupon_code, null);
  assert.equal(o.price_breakdown.total, 900 + o.price_breakdown.shipping);
});

test('a visitor who is not logged in gets no friend discount', async () => {
  world();
  const o = await place(null);
  assert.equal(o.discount_percent_applied, 0);
  assert.equal(o.discount_source, null);
  assert.equal(o.price_breakdown.discount, 0);
});

test('a customer nobody referred gets no friend discount; the festive offer applies to everyone', async () => {
  world();
  const none = await place('plain');
  assert.equal(none.discount_source, null);
  addOffer(15);
  const festive = await place('plain');
  assert.equal(festive.discount_percent_applied, 15);
  assert.equal(festive.discount_source, 'offer');
  assert.equal(festive.price_breakdown.discount, 150);
});

test('offer and friend discount are never added: the bigger one applies, and a tie is the friend discount', async () => {
  world();
  addOffer(20);
  const big = await place('fay');
  assert.equal(big.discount_percent_applied, 20, '20% offer beats 10% friend');
  assert.equal(big.discount_source, 'offer');
  world();
  addOffer(10);
  const tie = await place('fay');
  assert.equal(tie.discount_percent_applied, 10);
  assert.equal(tie.discount_source, 'friend');
  world();
  addOffer(5);
  const small = await place('fay');
  assert.equal(small.discount_percent_applied, 10, '10% friend beats a 5% offer');
  assert.equal(small.discount_source, 'friend');
});

test('a valid coupon replaces every other discount, and uses up one of its uses', async () => {
  world();
  addOffer(30);
  const o = await place('fay', { coupon_code: 'save20' });
  assert.equal(o.discount_percent_applied, 20, 'the coupon, not the bigger 30% offer');
  assert.equal(o.discount_source, 'coupon');
  assert.equal(o.coupon_code, 'SAVE20');
  assert.equal(o.price_breakdown.discount, 200);
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
});

test('a wrong or used-up coupon is ignored and the normal discount applies', async () => {
  world();
  const wrong = await place('fay', { coupon_code: 'NOPE' });
  assert.equal(wrong.discount_source, 'friend');
  assert.equal(wrong.coupon_code, null);
  world();
  mongo.get('coupons', 'c1').used_count = 5;
  const spent = await place('fay', { coupon_code: 'SAVE20' });
  assert.equal(spent.discount_source, 'friend');
  assert.equal(mongo.get('coupons', 'c1').used_count, 5);
});

test('the friend discount survives a cancelled first order, and ends after a real one', async () => {
  world();
  const first = await place('fay');
  assert.equal(first.discount_source, 'friend');
  await adminStatus(first._id, 'Cancelled');
  const second = await place('fay');
  assert.equal(second.discount_source, 'friend', 'the cancelled order did not use it up');
  const third = await place('fay');
  assert.equal(third.discount_percent_applied, 0, 'now she has a real order');
  assert.equal(third.discount_source, null);
});

test('the admin can switch the friend discount off with 0', async () => {
  world();
  mongo.settings({ site_name: 'KKA', referral_reward_amount: '200', referral_discount_percent: '0' });
  const o = await place('fay');
  assert.equal(o.discount_percent_applied, 0);
  assert.equal(o.discount_source, null);
});

// ---------------------------------------------------------------- the whole story
test('story: friend orders with wallet + coupon, admin cancels, re-opens, delivers: every rupee lands where it should', async () => {
  world();
  mongo.get('customers', 'fay').wallet_balance = 300;
  // 1. The order. A 20% coupon (not the 10% friend discount) on ₹1000 = ₹800 of artwork; the wallet pays up to ₹300 of it.
  const o = await place('fay', { coupon_code: 'SAVE20', use_wallet: '1' });
  const id = o._id;
  assert.equal(o.discount_source, 'coupon');
  assert.equal(o.wallet_used, 300);
  assert.equal(o.price_breakdown.wallet, 300);
  assert.equal(o.price_breakdown.total, 800 + o.price_breakdown.shipping - 300);
  assert.equal(wallet('fay'), 0, 'the wallet was charged once');
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
  assert.equal(mongo.all('wallet_transactions').filter((t) => t.type === 'debit').length, 1);

  // 2. The admin cancels it: wallet and coupon go back (once).
  const c1 = await adminStatus(id, 'Cancelled');
  assert.match(decodeURIComponent(c1.redirected), /₹300 wallet credit was returned/);
  await adminStatus(id, 'Cancelled');
  assert.equal(wallet('fay'), 300);
  assert.equal(mongo.get('coupons', 'c1').used_count, 1);

  // 3. "It was a mistake": re-open (an order on the payment workflow comes back through "Customer Confirmed"). It takes them again.
  const c2 = await adminStatus(id, 'Customer Confirmed');
  assert.match(decodeURIComponent(c2.redirected), /active again\. ₹300 wallet credit was taken back/);
  assert.equal(wallet('fay'), 0);
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);

  // 4. Paid, packed, shipped, then Delivered (two clicks at once): Rita, who invited Fay, is paid ₹200 once.
  ship(id);
  await Promise.all([adminStatus(id, 'Delivered'), adminStatus(id, 'Delivered')]);
  await settle();
  assert.equal(wallet('rita'), 200);
  assert.equal(mongo.get('referrals', 'ref1').status, 'rewarded');
  assert.equal(mongo.get('referrals', 'ref1').reward_amount, 200);
  assert.equal(mongo.all('wallet_transactions').filter((t) => t.reason === 'referral_reward').length, 1);
  assert.equal(mail.filter((m) => m.to === 'rita@example.com' && /earned/.test(m.subject)).length, 1);

  // 5. The price lines the admin and the customer see name the reason.
  const rendered = require('fs').readFileSync(require('path').join(__dirname, '..', 'views', 'partials', 'price-breakdown.ejs'), 'utf8');
  assert.match(rendered, /order\.coupon_code/);
  assert.match(rendered, /discount_source === 'friend'/);
  assert.match(rendered, /discount_source === 'offer'/);
});

test('story: a second order by the same friend pays the referrer nothing more', async () => {
  world();
  const first = await place('fay');
  ship(first._id);
  await adminStatus(first._id, 'Delivered');
  await settle();
  assert.equal(wallet('rita'), 200);
  const second = await place('fay');
  ship(second._id);
  await adminStatus(second._id, 'Delivered');
  await settle();
  assert.equal(wallet('rita'), 200, 'only the first delivered order earns the reward');
});
