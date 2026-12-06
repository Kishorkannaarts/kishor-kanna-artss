// Signing up with a friend's referral code: the REAL sign-up route against a pretend database.
//  - a code typed in small letters, with spaces or dashes, or a whole pasted invite link, still finds the friend who invited
//  - a code nobody owns is NOT ignored: the page says so and no account is made without the discount
//  - the invite link with a wrong code says so straight away
//  - the welcome line never promises a discount that is switched off
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { createFakeMongo } = require('./fake-mongo');

const stubs = {
  'express-rate-limit': () => (q, r, n) => n(),
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  cloudinary: { v2: { config() {}, uploader: { async upload() { return {}; } } } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  bcryptjs: { hashSync: () => 'hash', compareSync: () => false, hash: async () => 'hash', compare: async () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

const mongo = createFakeMongo();
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: mongo.db };
const mailerPath = require.resolve('../mailer');
require.cache[mailerPath] = { id: mailerPath, filename: mailerPath, loaded: true, exports: { sendMail: () => Promise.resolve({ sent: true }), isConfigured: () => true } };

const referral = require('../referral');
const routes = {};
const app = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() {} };
require('../routes/account')(app);

async function call(key, { body = {}, query = {}, session = {} } = {}) {
  const chain = routes[key];
  assert.ok(chain, 'route registered: ' + key);
  const sess = Object.assign({ regenerate(cb) { cb(); }, save(cb) { cb(); } }, session);
  const req = { method: key.split(' ')[0], get: () => 'shop.test', protocol: 'https', params: {}, body, query, headers: {}, ip: '1.1.1.1', originalUrl: key.split(' ')[1], session: sess };
  const out = { rendered: null, redirected: null, session: sess };
  const res = { locals: { settings: { site_name: 'KKA' } }, render(v, d) { out.rendered = { view: v, data: d }; return res; }, redirect(u) { out.redirected = u; return res; }, status() { return res; }, send() { return res; } };
  for (const step of chain) {
    let nexted = false;
    await new Promise((resolve, reject) => {
      const next = (e) => { nexted = true; e ? reject(e) : resolve(); };
      let r;
      try { r = step(req, res, next); } catch (e) { return reject(e); }
      if (r && r.then) r.then(() => resolve(), reject); else if (!nexted) setImmediate(() => resolve());
    });
    if (out.rendered || out.redirected) break;
  }
  return out;
}

function world() {
  mongo.reset();
  mongo.settings({ site_name: 'KKA', referral_reward_amount: '200', referral_discount_percent: '10' });
  mongo.seed('customers', [{ _id: 'rita', name: 'Rita', email: 'rita@example.com', referral_code: 'RITA1111', wallet_balance: 0 }]);
  mongo.seed('referrals', []);
}
const form = (extra) => Object.assign({ name: 'Fay', email: 'Fay@Example.com', phone: '9876543210', password: 'longenough1' }, extra);
const signup = (extra) => call('POST /account/signup', { body: form(extra) });
const fay = () => mongo.all('customers').find((c) => c.email === 'fay@example.com');

// ---------------------------------------------------------------- reading the code
test('a code is read however it was typed (small letters, spaces, dashes, a whole pasted link)', () => {
  const c = referral.cleanReferralCode;
  assert.equal(c('RITA1111'), 'RITA1111');
  assert.equal(c('  rita1111 '), 'RITA1111');
  assert.equal(c('rita 1111'), 'RITA1111');
  assert.equal(c('RITA-1111'), 'RITA1111');
  assert.equal(c('https://shop.test/account/signup?ref=RITA1111'), 'RITA1111');
  assert.equal(c('https://shop.test/account/signup?next=%2Forder&ref=rita1111&x=1'), 'RITA1111');
  assert.equal(c(''), '');
  assert.equal(c(null), '');
  assert.equal(c(undefined), '');
  assert.equal(c('!!!'), '');
  assert.equal(c('A'.repeat(200)).length, 20, 'never a huge value');
});

// ---------------------------------------------------------------- signing up
test('sign up with the right code: the friend is linked and the referral waits for the first delivered order', async () => {
  world();
  const o = await signup({ ref_code: 'RITA1111' });
  assert.equal(o.redirected, '/account/dashboard');
  assert.equal(fay().referred_by, 'rita');
  const rows = mongo.all('referrals');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].referrer_id, 'rita');
  assert.equal(rows[0].status, 'pending');
});

test('sign up with the code in small letters, with a space, or as a pasted link: still linked', async () => {
  for (const typed of ['rita1111', 'rita 1111', ' RITA-1111 ', 'https://shop.test/account/signup?ref=RITA1111']) {
    world();
    const o = await signup({ ref_code: typed });
    assert.equal(o.redirected, '/account/dashboard', typed);
    assert.equal(fay().referred_by, 'rita', 'linked for: ' + typed);
  }
});

test('sign up with a code nobody owns: the page says so, the typed code stays in the box, and NO account is made', async () => {
  world();
  const o = await signup({ ref_code: 'RITA9999' });
  assert.equal(o.redirected, null);
  assert.equal(o.rendered.view, 'account/signup');
  assert.match(o.rendered.data.error, /could not find the referral code "RITA9999"/);
  assert.match(o.rendered.data.error, /clear the box to sign up without one/);
  assert.equal(o.rendered.data.refCode, 'RITA9999');
  assert.equal(fay(), undefined, 'nothing was created');
  assert.equal(mongo.all('referrals').length, 0);
  // they fix it and try again
  const again = await signup({ ref_code: 'RITA1111' });
  assert.equal(again.redirected, '/account/dashboard');
  assert.equal(fay().referred_by, 'rita');
});

test('sign up with the box cleared (no code): fine, no link, no fuss', async () => {
  world();
  for (const none of [undefined, '', '   ']) {
    mongo.seed('customers', [{ _id: 'rita', name: 'Rita', email: 'rita@example.com', referral_code: 'RITA1111', wallet_balance: 0 }]);
    const o = await signup({ ref_code: none });
    assert.equal(o.redirected, '/account/dashboard');
    assert.ok(!fay().referred_by);
  }
  assert.equal(mongo.all('referrals').length, 0);
});

test('a name or other mistake still shows its own message first', async () => {
  world();
  const short = await signup({ password: 'short', ref_code: 'RITA1111' });
  assert.match(short.rendered.data.error, /at least 8 characters/);
  assert.equal(short.rendered.data.refCode, 'RITA1111', 'the code is kept');
  const taken = await signup({ email: 'rita@example.com', ref_code: 'RITA1111' });
  assert.match(taken.rendered.data.error, /already exists/);
});

// ---------------------------------------------------------------- the invite link
test('invite link with a good code: no error, and the page knows the friend discount to mention', async () => {
  world();
  const o = await call('GET /account/signup', { query: { ref: 'RITA1111' } });
  assert.equal(o.rendered.data.error, null);
  assert.equal(o.rendered.data.refCode, 'RITA1111');
  assert.equal(o.rendered.data.refDiscount, 10);
});

test('invite link with a wrong code: says so straight away (and the box keeps what the link had)', async () => {
  world();
  const o = await call('GET /account/signup', { query: { ref: 'NOPE0000' } });
  assert.match(o.rendered.data.error, /could not find the referral code "NOPE0000" in your link/);
  assert.equal(o.rendered.data.refCode, 'NOPE0000');
});

test('plain sign-up page (no code): nothing about a friend, no error', async () => {
  world();
  const o = await call('GET /account/signup');
  assert.equal(o.rendered.data.error, null);
  assert.equal(o.rendered.data.refCode, '');
  assert.equal(o.rendered.data.refDiscount, 0);
});

test('if the admin switched the friend discount off, the welcome line does not promise one', async () => {
  world();
  mongo.settings({ site_name: 'KKA', referral_reward_amount: '200', referral_discount_percent: '0' });
  const o = await call('GET /account/signup', { query: { ref: 'RITA1111' } });
  assert.equal(o.rendered.data.refDiscount, 0);
  const view = fs.readFileSync(path.join(__dirname, '..', 'views', 'account', 'signup.ejs'), 'utf8');
  assert.match(view, /refDiscount > 0/);
  assert.match(view, /off your first order!/);
  assert.match(view, /— welcome!/);
  assert.match(view, /refCode && !error/, 'the welcome line never sits next to an error');
});

test('a logged-in customer is sent to their account, not the sign-up page', async () => {
  world();
  const o = await call('GET /account/signup', { session: { customerId: 'rita' }, query: { ref: 'RITA1111' } });
  assert.equal(o.redirected, '/account/dashboard');
});
