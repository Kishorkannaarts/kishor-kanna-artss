// The admin screens that move referral, wallet and discount money: the REAL route code, run against a pretend database.
//  - changing an order to Cancelled (the orders list) and the Cancel form on the Fulfilment page give the wallet credit
//    and the coupon use back, once only, and tell the admin
//  - moving a cancelled order back ("it was a mistake") takes them again, or warns when the customer already spent them
//  - marking an order Delivered pays the referrer once, even for two clicks at the same moment, on both Delivered routes
//  - the Referral settings keep a 0 (switch off) instead of silently saving 200 / 10, and nothing goes above 100% or below 0
//  - offers and coupons never save a discount above 100%, and a coupon's "maximum uses" is a whole number or unlimited
//  - the orders list shows the message the status change leaves for the admin
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { createFakeMongo } = require('./fake-mongo');

process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
const mail = [];
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload() { return { secure_url: 'https://res.cloudinary.com/x/image/upload/v1/y.png' }; }, async destroy() {} } } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(),
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  bcryptjs: { hash: async () => 'hash', compare: async () => false, hashSync: () => 'hash', compareSync: () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

const mongo = createFakeMongo();
// the routes also call a few list helpers the pretend database does not need to know about
const fakeDb = Object.assign({}, mongo.db, {
  async find(name, filter) { return mongo.db.find(name, filter); },
  async deleteById() {}, async getArtTypes() { return []; }, async getSizes() { return []; }, async getOccasions() { return []; }, async getHowItWorks() { return []; }
});
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const mailerPath = require.resolve('../mailer');
require.cache[mailerPath] = { id: mailerPath, filename: mailerPath, loaded: true, exports: { sendMail: (m) => { mail.push(m); return Promise.resolve({ sent: true }); }, isConfigured: () => true } };
const notifyPath = require.resolve('../notify');
require.cache[notifyPath] = { id: notifyPath, filename: notifyPath, loaded: true, exports: { notifyOrder() {}, isConfigured: () => false } };

const routes = {};
const app = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() {} };
require('../routes/admin/orders')(app);
require('../routes/admin/fulfilment')(app);
require('../routes/admin/core')(app);

async function call(key, { params = {}, body = {}, query = {}, admin = true } = {}) {
  const chain = routes[key];
  assert.ok(chain, 'route registered: ' + key);
  const req = { get: () => 'shop.test', protocol: 'https', params, body: Object.assign({ _csrf: 'tok' }, body), query, file: null, headers: {}, ip: '1.1.1.1', originalUrl: key.split(' ')[1],
    session: { isAdmin: admin, adminUser: 'kishor', csrfToken: 'tok' } };
  const out = { rendered: null, redirected: null, status: 200, sent: null };
  const res = {
    locals: { siteUrl: 'https://shop.test', csrfToken: 'tok', settings: new Proxy({ site_name: 'KKA' }, { get: (t, k) => (k in t ? t[k] : 'Hello {name} {order_code}') }) },
    render(v, d) { out.rendered = { view: v, data: d }; }, redirect(u) { out.redirected = u; }, status(s) { out.status = s; return res; }, send(t) { out.sent = t; }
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
const settle = () => new Promise((r) => setTimeout(r, 25));   // the "Delivered" reward is paid in the background

function world() {
  mongo.reset(); mail.length = 0;
  mongo.settings({ site_name: 'KKA', referral_reward_amount: '200', referral_discount_percent: '10' });
  mongo.seed('customers', [
    { _id: 'rita', name: 'Rita', email: 'rita@example.com', wallet_balance: 500, referral_code: 'RITA1111' },
    { _id: 'fay', name: 'Fay', email: 'fay@example.com', wallet_balance: 0, referred_by: 'rita' }
  ]);
  mongo.seed('referrals', [{ _id: 'ref1', referrer_id: 'rita', referred_id: 'fay', referred_name: 'Fay', status: 'pending', rewarded_at: null }]);
  mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE10', discount_percent: 10, max_uses: 5, used_count: 3, active: true }]);
  mongo.seed('orders', [
    { _id: 'o1', order_code: 'KKA-1', name: 'Rita', email: 'rita@example.com', customer_id: 'rita', status: 'Received', wallet_used: 150, coupon_code: 'SAVE10', estimated_price: '1000' },
    { _id: 'o2', order_code: 'KKA-2', name: 'Fay', email: 'fay@example.com', customer_id: 'fay', status: 'Shipped', estimated_price: '900' }
  ]);
}
const wallet = (id) => mongo.get('customers', id).wallet_balance;
const status = (id) => call('POST /admin/orders/:id/status', { params: { id: 'o1' }, body: { status: id } });
const noticeOf = (url) => { const m = /[?&]notice=([^&]*)/.exec(url || ''); return m ? decodeURIComponent(m[1]) : ''; };

// ---------------------------------------------------------------- cancel from the orders list
test('orders list: Cancelled gives the wallet credit and coupon use back, and tells the admin', async () => {
  world();
  const r = await status('Cancelled');
  assert.equal(mongo.get('orders', 'o1').status, 'Cancelled');
  assert.equal(wallet('rita'), 650);
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
  assert.match(r.redirected, /^\/admin\/orders\?notice=/);
  assert.match(noticeOf(r.redirected), /KKA-1 cancelled\. ₹150 wallet credit was returned to the customer\./);
  assert.ok(!/warn=1/.test(r.redirected), 'good news is not a warning');
});

test('orders list: pressing Cancelled again (or two at once) changes nothing the second time', async () => {
  world();
  await Promise.all([status('Cancelled'), status('Cancelled')]);
  assert.equal(wallet('rita'), 650, 'returned once');
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
  const third = await status('Cancelled');
  assert.equal(wallet('rita'), 650);
  assert.equal(third.redirected, '/admin/orders', 'nothing to report the third time');
});

test('orders list: an order that used no wallet or coupon cancels quietly', async () => {
  world();
  const r = await call('POST /admin/orders/:id/status', { params: { id: 'o2' }, body: { status: 'Cancelled' } });
  assert.equal(mongo.get('orders', 'o2').status, 'Cancelled');
  assert.equal(r.redirected, '/admin/orders');
  assert.equal(wallet('fay'), 0);
});

test('orders list: an ordinary status change (not cancel, not from cancelled) never touches the wallet or coupon', async () => {
  world();
  const r = await status('In Progress');
  assert.equal(r.redirected, '/admin/orders');
  assert.equal(wallet('rita'), 500);
  assert.equal(mongo.get('coupons', 'c1').used_count, 3);
  assert.equal(mongo.get('orders', 'o1').wallet_restored, undefined);
});

test('orders list: if the wallet cannot be credited the order is still cancelled, the admin is warned, and Cancelled can be pressed again', async () => {
  world();
  mongo.failNext('customers', 'updateOne');
  const r = await status('Cancelled');
  assert.equal(mongo.get('orders', 'o1').status, 'Cancelled');
  assert.match(r.redirected, /warn=1/);
  assert.match(noticeOf(r.redirected), /could not be returned automatically/);
  assert.equal(wallet('rita'), 500);
  const again = await status('Cancelled');
  assert.equal(wallet('rita'), 650, 'the second press returns it');
  assert.ok(!/warn=1/.test(again.redirected));
});

// ---------------------------------------------------------------- re-open ("it was a mistake")
test('orders list: moving a cancelled order back takes the wallet credit and coupon use again', async () => {
  world();
  await status('Cancelled');
  const r = await status('In Progress');
  assert.equal(mongo.get('orders', 'o1').status, 'In Progress');
  assert.equal(wallet('rita'), 500);
  assert.equal(mongo.get('coupons', 'c1').used_count, 3);
  assert.match(noticeOf(r.redirected), /KKA-1 is active again\. ₹150 wallet credit was taken back/);
  assert.ok(!/warn=1/.test(r.redirected));
  // cancel once more: it works the same way again
  await status('Cancelled');
  assert.equal(wallet('rita'), 650);
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
});

test('orders list: moving a cancelled order back when the customer already spent the credit warns the admin and takes nothing', async () => {
  world();
  await status('Cancelled');
  mongo.get('customers', 'rita').wallet_balance = 30;
  const r = await status('Received');
  assert.equal(mongo.get('orders', 'o1').status, 'Received');
  assert.equal(wallet('rita'), 30, 'never goes negative');
  assert.match(r.redirected, /warn=1/);
  assert.match(noticeOf(r.redirected), /already spent the ₹150/);
  const cancelAgain = await status('Cancelled');
  assert.equal(wallet('rita'), 30, 'cancelling again does not hand it back a second time');
  assert.equal(cancelAgain.redirected, '/admin/orders');
});

// ---------------------------------------------------------------- the Cancel form on the Fulfilment page
test('fulfilment page: Cancel gives the wallet credit and coupon use back, once, and says so', async () => {
  world();
  const r = await call('POST /admin/orders/cancel', { body: { order_code: 'KKA-1', reason: 'customer changed their mind' } });
  assert.equal(mongo.get('orders', 'o1').status, 'Cancelled');
  assert.equal(wallet('rita'), 650);
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
  assert.match(decodeURIComponent(r.redirected), /KKA-1 cancelled\./);
  assert.match(decodeURIComponent(r.redirected), /Wallet credit of ₹150 returned to the customer\./);
  const audit = mongo.all('audit_log').find((a) => a.action === 'order.cancel');
  assert.equal(audit.details.wallet_returned, 150);
  const again = await call('POST /admin/orders/cancel', { body: { order_code: 'KKA-1' } });
  assert.match(decodeURIComponent(again.redirected), /already cancelled/);
  assert.equal(wallet('rita'), 650, 'a second cancel cannot return it again');
});

test('fulfilment page: if the wallet cannot be credited the admin is told to check the customer, and the cancel still happens', async () => {
  world();
  mongo.failNext('customers', 'updateOne');
  const r = await call('POST /admin/orders/cancel', { body: { order_code: 'KKA-1' } });
  assert.equal(mongo.get('orders', 'o1').status, 'Cancelled');
  assert.match(decodeURIComponent(r.redirected), /could not be returned automatically: please check this customer/);
});

test('cancelling here, then the other way, still returns the credit only once', async () => {
  world();
  await call('POST /admin/orders/cancel', { body: { order_code: 'KKA-1' } });
  await status('Cancelled');
  assert.equal(wallet('rita'), 650);
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
});

// ---------------------------------------------------------------- Delivered pays the referrer
test('Delivered (orders list): the referrer is paid once, even for two clicks at the same moment', async () => {
  world();
  await Promise.all([
    call('POST /admin/orders/:id/status', { params: { id: 'o2' }, body: { status: 'Delivered' } }),
    call('POST /admin/orders/:id/status', { params: { id: 'o2' }, body: { status: 'Delivered' } })
  ]);
  await settle();
  assert.equal(wallet('rita'), 700);
  assert.equal(mongo.get('referrals', 'ref1').status, 'rewarded');
  assert.equal(mongo.all('wallet_transactions').filter((t) => t.reason === 'referral_reward').length, 1);
  assert.equal(mail.filter((m) => /wallet credit/.test(m.subject)).length, 1);
  await call('POST /admin/orders/:id/status', { params: { id: 'o2' }, body: { status: 'Delivered' } });
  await settle();
  assert.equal(wallet('rita'), 700, 'a later click pays nothing more');
});

test('Delivered (the Mark as delivered button): same, paid once', async () => {
  world();
  await Promise.all([
    call('POST /admin/orders/:id/delivered', { params: { id: 'o2' } }),
    call('POST /admin/orders/:id/delivered', { params: { id: 'o2' } })
  ]);
  await settle();
  assert.equal(mongo.get('orders', 'o2').status, 'Delivered');
  assert.equal(wallet('rita'), 700);
  assert.equal(mongo.all('wallet_transactions').filter((t) => t.reason === 'referral_reward').length, 1);
});

test('Delivered: an order from a customer nobody referred pays no reward', async () => {
  world();
  const r = await call('POST /admin/orders/:id/status', { params: { id: 'o1' }, body: { status: 'Delivered' } });
  await settle();
  assert.equal(r.redirected, '/admin/orders');
  assert.equal(wallet('rita'), 500);
  assert.equal(mongo.get('referrals', 'ref1').status, 'pending');
});

// ---------------------------------------------------------------- the orders list shows the message
test('orders list page: shows the message (and only as plain text), red when it is a warning', async () => {
  world();
  const r = await call('GET /admin/orders', { query: { notice: '<b>KKA-1</b> cancelled.', warn: '1' } });
  assert.equal(r.rendered.view, 'admin/orders');
  assert.equal(r.rendered.data.notice, '<b>KKA-1</b> cancelled.');
  assert.equal(r.rendered.data.noticeWarn, true);
  const calm = await call('GET /admin/orders', { query: {} });
  assert.equal(calm.rendered.data.notice, '');
  assert.equal(calm.rendered.data.noticeWarn, false);
  const long = await call('GET /admin/orders', { query: { notice: 'x'.repeat(900) } });
  assert.equal(long.rendered.data.notice.length, 300, 'a long message is cut short');
});

// ---------------------------------------------------------------- Referral settings
const saveSettings = (body) => call('POST /admin/referrals/settings', { body });
const saved = () => mongo.db.getAllSettings();

test('referral settings: 0 is saved as 0 (it switches that part off), it is not turned back into 200 / 10', async () => {
  world();
  await saveSettings({ reward_amount: '0', discount_percent: '0' });
  const s = await saved();
  assert.equal(s.referral_reward_amount, '0');
  assert.equal(s.referral_discount_percent, '0');
  const live = await require('../referral').getReferralSettings();
  assert.deepEqual(live, { rewardAmount: 0, discountPercent: 0 });
});

test('referral settings: normal numbers are saved as typed', async () => {
  world();
  await saveSettings({ reward_amount: '250', discount_percent: '7.5' });
  const s = await saved();
  assert.equal(s.referral_reward_amount, '250');
  assert.equal(s.referral_discount_percent, '7.5');
});

test('referral settings: a blank or unreadable box keeps what was saved before', async () => {
  world();
  mongo.settings({ referral_reward_amount: '300', referral_discount_percent: '12' });
  await saveSettings({ reward_amount: '', discount_percent: 'abc' });
  const s = await saved();
  assert.equal(s.referral_reward_amount, '300');
  assert.equal(s.referral_discount_percent, '12');
});

test('referral settings: never above 100%, never negative', async () => {
  world();
  await saveSettings({ reward_amount: '-50', discount_percent: '250' });
  const s = await saved();
  assert.equal(s.referral_reward_amount, '0');
  assert.equal(s.referral_discount_percent, '100');
});

// ---------------------------------------------------------------- offers and coupons
test('offers: a discount above 100% is saved as 100%, below 0 as 0, blank as 0 (a notice-only offer)', async () => {
  world();
  mongo.seed('offers', []);
  const save = async (v) => { await call('POST /admin/offers/save', { body: { title: 'Diwali', message: 'x', discount_percent: v } }); const all = mongo.all('offers'); return all[all.length - 1].discount_percent; };
  assert.equal(await save('150'), 100);
  assert.equal(await save('-20'), 0);
  assert.equal(await save(''), 0);
  assert.equal(await save('15'), 15);
});

test('coupons: the discount is held to 1-100%, an empty or zero one is not saved, and "maximum uses" is a whole number or unlimited', async () => {
  world();
  mongo.seed('coupons', []);
  const save = (b) => call('POST /admin/coupons/save', { body: b });
  await save({ code: 'big', discount_percent: '500', max_uses: '20' });
  await save({ code: 'zero', discount_percent: '0' });
  await save({ code: 'none', discount_percent: '' });
  await save({ code: 'neg', discount_percent: '-10' });
  await save({ code: 'frac', discount_percent: '15', max_uses: '7.9' });
  await save({ code: 'bad', discount_percent: '15', max_uses: 'many' });
  await save({ code: 'minus', discount_percent: '15', max_uses: '-3' });
  await save({ code: 'nolimit', discount_percent: '15', max_uses: '' });
  const by = (c) => mongo.all('coupons').find((x) => x.code === c);
  assert.equal(by('BIG').discount_percent, 100);
  assert.equal(by('BIG').max_uses, 20);
  assert.equal(by('ZERO'), undefined);
  assert.equal(by('NONE'), undefined);
  assert.equal(by('NEG'), undefined);
  assert.equal(by('FRAC').max_uses, 8, 'a whole number');
  assert.equal(by('BAD').max_uses, null, 'unlimited');
  assert.equal(by('MINUS').max_uses, null, 'unlimited');
  assert.equal(by('NOLIMIT').max_uses, null);
  assert.ok(mongo.all('coupons').every((c) => c.used_count === 0 && c.active === true));
});
