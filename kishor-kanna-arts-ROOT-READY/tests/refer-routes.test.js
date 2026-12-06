// Refer & Earn: the real route code, run against a pretend database (no website, no Cloudinary account needed).
//  - /refer-and-earn: logged out, logged in, old account without a code, deleted account, admin settings and admin picture reach the page
//  - /account/referrals: same words, link and picture
//  - admin picture upload: login and security token required, picture checked, saved / replaced / removed, every failure
//    ends on the admin page with a clear message and leaves the old picture alone
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
const uploadCalls = [];
let cloudinaryFails = false;
let multerError = null;
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload(uri, opts) { if (cloudinaryFails) throw new Error('cloudinary is down'); uploadCalls.push(opts); return { secure_url: 'https://res.cloudinary.com/x/image/upload/v1/kishor-kanna-arts/refer/r' + uploadCalls.length + '.jpg' }; }, async destroy() {} }, url() {} } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(multerError), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(),
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  bcryptjs: { hash: async () => 'hash', compare: async () => false, hashSync: () => 'hash', compareSync: () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

// ---------------------------------------------------------------- the pretend database
let store = {};                 // settings, as saved by the admin
let customers = {};             // id -> customer document
let referralRows = [];
const saved = [];               // every db.setSetting(key, value)
const customerUpdates = [];     // every db.updateById('customers', ...)
const fakeDb = {
  ObjectId: class { constructor(id) { this.id = id; } },
  normalize: (d) => Array.isArray(d) ? d.map((x) => Object.assign({}, x, { id: String(x._id) })) : (d ? Object.assign({}, d, { id: String(d._id) }) : d),
  async getAllSettings() { return Object.assign({}, store); },
  async setSetting(k, v) { saved.push([k, v]); store[k] = v; },
  async findById(col, id) { return col === 'customers' ? (customers[id] || null) : null; },
  async findOne() { return null; },
  async find(col, filter) { return col === 'referrals' ? referralRows.filter((r) => !filter || !filter.referrer_id || r.referrer_id === filter.referrer_id) : []; },
  async updateById(col, id, set) { if (col === 'customers') { customerUpdates.push([id, set]); Object.assign(customers[id], set); } },
  async getDB() { return { collection: () => ({ find: () => ({ toArray: async () => Object.values(customers) }) }) }; },
  async getArtTypes() { return []; }, async getSizes() { return []; }, async getOccasions() { return []; }, async getHowItWorks() { return []; }
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const routes = {};
const fakeApp = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() { } };
require('../routes/public')(fakeApp);
require('../routes/account')(fakeApp);
require('../routes/admin/core')(fakeApp);

function reset() {
  store = {}; saved.length = 0; customerUpdates.length = 0; uploadCalls.length = 0;
  cloudinaryFails = false; multerError = null; process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  customers = { c1: { _id: 'c1', name: 'Priya Sharma', email: 'priya@example.com', referral_code: 'PRIY4821', wallet_balance: 200 } };
  referralRows = [
    { _id: 'r1', referrer_id: 'c1', referred_id: 'x1', status: 'rewarded', created_at: '2026-11-20T10:00:00Z' },
    { _id: 'r2', referrer_id: 'c1', referred_id: 'x2', status: 'pending', created_at: '2026-12-01T10:00:00Z' },
    { _id: 'r3', referrer_id: 'c1', referred_id: 'x3', status: 'pending', created_at: '2026-12-02T10:00:00Z' }
  ];
}

// Runs a whole route (every middleware in order, like the website does) and reports what happened.
async function run(key, { body = {}, query = {}, file, session = {} } = {}) {
  const out = { rendered: null, redirected: null, status: null, sent: null };
  const res = {
    locals: { settings: Object.assign({ site_name: 'Kishor Kanna Arts' }, store), siteUrl: 'https://shop.test' },
    render(view, data) { out.rendered = { view, data }; return res; },
    redirect(a, b) { if (typeof a === 'number') { out.status = a; out.redirected = b; } else { out.redirected = a; } return res; },
    status(c) { out.status = c; return res; },
    send(s) { out.sent = s; return res; }
  };
  const req = { query, params: {}, body, file, headers: {}, session, originalUrl: key.split(' ')[1] };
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
    if (!nexted) break;      // this step answered the visitor itself (redirect, 403 ...)
  }
  return out;
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const png = () => ({ buffer: PNG, mimetype: 'image/png', originalname: 'friends.png' });
const admin = (extra) => Object.assign({ isAdmin: true, csrfToken: 'tok123' }, extra || {});
const post = (body, file, session) => run('POST /admin/referrals/picture', { body: Object.assign({ _csrf: 'tok123' }, body || {}), file, session: session || admin() });

// ---------------------------------------------------------------- the public page
test('/refer-and-earn, logged out: the words use the default amounts, no code, no picture, a way to sign up', async () => {
  reset();
  const o = await run('GET /refer-and-earn');
  assert.equal(o.rendered.view, 'refer');
  const d = o.rendered.data;
  assert.equal(d.customer, null);
  assert.equal(d.share, null);
  assert.equal(d.copy.line, 'Invite your friends: they get 10% OFF their first order and you earn ₹200 wallet credit.');
  assert.equal(d.picture.url, '');
  assert.equal(d.pageTitle, 'Refer & Earn');
  assert.match(d.pageDescription, /^Invite your friends: they get 10% OFF/);
  assert.match(d.pageDescription, /Kishor Kanna Arts/);
  assert.deepEqual(d.stats, { invited: 0, rewarded: 0 });
});

test('/refer-and-earn: whatever the admin sets as reward and discount is what the page says', async () => {
  reset();
  store.referral_reward_amount = '500'; store.referral_discount_percent = '15';
  const d = (await run('GET /refer-and-earn')).rendered.data;
  assert.equal(d.copy.line, 'Invite your friends: they get 15% OFF their first order and you earn ₹500 wallet credit.');
  assert.ok(d.copy.steps.some((s) => s.title === 'You earn ₹500'));
});

test('/refer-and-earn, logged in: their own code, invite link and numbers', async () => {
  reset();
  const o = await run('GET /refer-and-earn', { session: { customerId: 'c1' } });
  const d = o.rendered.data;
  assert.equal(d.customer.referral_code, 'PRIY4821');
  assert.equal(d.share.code, 'PRIY4821');
  assert.equal(d.share.link, 'https://shop.test/account/signup?ref=PRIY4821');
  assert.match(d.share.text, /PRIY4821/);
  assert.deepEqual(d.stats, { invited: 3, rewarded: 1 });
  assert.equal(customerUpdates.length, 0, 'an account that already has a code is not touched');
});

test('/refer-and-earn: an older account without a code gets one, saved for next time', async () => {
  reset();
  customers.c1.referral_code = '';
  const d = (await run('GET /refer-and-earn', { session: { customerId: 'c1' } })).rendered.data;
  assert.match(d.share.code, /^(PRIY\d{4}|FRND\d{6})$/);
  assert.equal(customerUpdates.length, 1);
  assert.equal(customerUpdates[0][1].referral_code, d.share.code, 'the code on the page is the code that was saved');
  assert.equal(d.share.link, 'https://shop.test/account/signup?ref=' + d.share.code);
});

test('/refer-and-earn: a login for an account that no longer exists is treated as logged out (no crash)', async () => {
  reset();
  const o = await run('GET /refer-and-earn', { session: { customerId: 'gone' } });
  assert.equal(o.rendered.view, 'refer');
  assert.equal(o.rendered.data.customer, null);
  assert.equal(o.rendered.data.share, null);
});

test('/refer redirects to /refer-and-earn for good', async () => {
  reset();
  const o = await run('GET /refer');
  assert.equal(o.status, 301);
  assert.equal(o.redirected, '/refer-and-earn');
});

test('the picture from Admin reaches the page; an unsafe link never does', async () => {
  reset();
  store.refer_image_url = 'https://res.cloudinary.com/x/image/upload/v1/kishor-kanna-arts/refer/a.jpg'; store.refer_image_focus = 'center';
  let p = (await run('GET /refer-and-earn')).rendered.data.picture;
  assert.deepEqual(p, { url: 'https://res.cloudinary.com/x/image/upload/v1/kishor-kanna-arts/refer/a.jpg', focus: 'center', pos: '50%' });
  store.refer_image_url = 'javascript:alert(1)';
  p = (await run('GET /refer-and-earn')).rendered.data.picture;
  assert.equal(p.url, '');
});

test('/account/referrals: the same card words, link and picture, plus the table', async () => {
  reset();
  store.refer_image_url = 'https://res.cloudinary.com/x/image/upload/v1/a.jpg';
  const o = await run('GET /account/referrals', { session: { customerId: 'c1' } });
  assert.equal(o.rendered.view, 'account/referrals');
  const d = o.rendered.data;
  assert.equal(d.share.link, 'https://shop.test/account/signup?ref=PRIY4821');
  assert.equal(d.copy.line, 'Invite your friends: they get 10% OFF their first order and you earn ₹200 wallet credit.');
  assert.equal(d.picture.url, 'https://res.cloudinary.com/x/image/upload/v1/a.jpg');
  assert.equal(d.referrals.length, 3);
  assert.equal(d.rewardAmount, 200); assert.equal(d.discountPercent, 10);
});

// ---------------------------------------------------------------- the admin page and the picture upload
test('admin page: shows the picture, a one-time message and whether picture storage is set up', async () => {
  reset();
  store.refer_image_url = 'https://res.cloudinary.com/x/image/upload/v1/a.jpg';
  let d = (await run('GET /admin/referrals', { session: admin(), query: { picture: 'saved' } })).rendered.data;
  assert.equal(d.picture.url, store.refer_image_url);
  assert.equal(d.pictureFlash, 'saved');
  assert.equal(d.cloudinaryReady, true);
  assert.equal(d.rewardAmount, 200);
  d = (await run('GET /admin/referrals', { session: admin(), query: { picture: '<script>' } })).rendered.data;
  assert.equal(d.pictureFlash, '', 'only the three known messages are ever shown');
  delete process.env.CLOUDINARY_CLOUD_NAME;
  d = (await run('GET /admin/referrals', { session: admin() })).rendered.data;
  assert.equal(d.cloudinaryReady, false);
  const anon = await run('GET /admin/referrals', { session: {} });
  assert.equal(anon.redirected, '/admin/login', 'admin only');
  assert.equal(anon.rendered, null);
});

test('admin upload: nobody who is not the admin can change the picture', async () => {
  reset();
  const o = await post({ refer_image_focus: 'center' }, png(), {});
  assert.equal(o.redirected, '/admin/login');
  assert.equal(saved.length, 0); assert.equal(uploadCalls.length, 0);
});

test('admin upload: a missing or wrong security token is refused and nothing changes', async () => {
  reset();
  for (const body of [{}, { _csrf: 'nope' }, { _csrf: ['a', 'b'] }]) {
    const o = await run('POST /admin/referrals/picture', { body: Object.assign({ refer_image_focus: 'center' }, body), file: png(), session: admin() });
    assert.equal(o.status, 403, JSON.stringify(body));
  }
  assert.equal(saved.length, 0); assert.equal(uploadCalls.length, 0);
});

test('admin upload: a real picture is stored in the "refer" folder, saved, and shows on the public page', async () => {
  reset();
  const o = await post({ refer_image_focus: 'center' }, png());
  assert.equal(o.redirected, '/admin/referrals?picture=saved');
  assert.equal(uploadCalls.length, 1);
  assert.equal(uploadCalls[0].folder, 'kishor-kanna-arts/refer');
  assert.deepEqual(saved, [['refer_image_focus', 'center'], ['refer_image_url', 'https://res.cloudinary.com/x/image/upload/v1/kishor-kanna-arts/refer/r1.jpg']]);
  // ...and the visitor sees it
  const p = (await run('GET /refer-and-earn')).rendered.data.picture;
  assert.equal(p.url, 'https://res.cloudinary.com/x/image/upload/v1/kishor-kanna-arts/refer/r1.jpg');
  assert.equal(p.pos, '50%');
  // a second upload replaces the first
  await post({ refer_image_focus: 'bottom' }, png());
  assert.equal((await run('GET /refer-and-earn')).rendered.data.picture.url, 'https://res.cloudinary.com/x/image/upload/v1/kishor-kanna-arts/refer/r2.jpg');
});

test('admin upload: only top / center / bottom are accepted for the visible part', async () => {
  reset();
  await post({ refer_image_focus: 'left; background:red' });
  assert.deepEqual(saved, [['refer_image_focus', 'top']]);
  reset();
  await post({});
  assert.deepEqual(saved, [['refer_image_focus', 'top']]);
});

test('admin upload: changing only the visible part keeps the picture', async () => {
  reset();
  store.refer_image_url = 'https://res.cloudinary.com/x/image/upload/v1/old.jpg';
  const o = await post({ refer_image_focus: 'bottom' });
  assert.equal(o.redirected, '/admin/referrals?picture=saved');
  assert.deepEqual(saved, [['refer_image_focus', 'bottom']]);
  assert.equal(store.refer_image_url, 'https://res.cloudinary.com/x/image/upload/v1/old.jpg');
  assert.equal(uploadCalls.length, 0);
});

test('admin upload: "Remove the picture" brings back the card\'s own drawing and uploads nothing', async () => {
  reset();
  store.refer_image_url = 'https://res.cloudinary.com/x/image/upload/v1/old.jpg';
  const o = await post({ refer_image_focus: 'top', remove_picture: 'on' }, png());
  assert.equal(o.redirected, '/admin/referrals?picture=saved');
  assert.equal(store.refer_image_url, '');
  assert.equal(uploadCalls.length, 0);
  assert.equal((await run('GET /refer-and-earn')).rendered.data.picture.url, '');
});

test('admin upload: a file that is not a picture is turned away and the old picture stays', async () => {
  reset();
  store.refer_image_url = 'https://res.cloudinary.com/x/image/upload/v1/old.jpg';
  const o = await post({ refer_image_focus: 'top' }, { buffer: Buffer.from('<?php echo 1; ?> not an image at all'), mimetype: 'image/png', originalname: 'evil.png' });
  assert.equal(o.redirected, '/admin/referrals?picture=badfile');
  assert.equal(store.refer_image_url, 'https://res.cloudinary.com/x/image/upload/v1/old.jpg');
  assert.equal(uploadCalls.length, 0);
});

test('admin upload: a file the upload step itself rejects (wrong type or over 15 MB) ends on the admin page with a message', async () => {
  reset();
  multerError = new Error('File too large');
  const o = await post({ refer_image_focus: 'top' }, png());
  assert.equal(o.redirected, '/admin/referrals?picture=badfile');
  assert.equal(saved.length, 0);
});

test('admin upload: picture storage not set up or temporarily down -> clear message, old picture stays, no crash', async () => {
  reset();
  store.refer_image_url = 'https://res.cloudinary.com/x/image/upload/v1/old.jpg';
  delete process.env.CLOUDINARY_CLOUD_NAME;
  let o = await post({ refer_image_focus: 'top' }, png());
  assert.equal(o.redirected, '/admin/referrals?picture=failed');
  assert.equal(store.refer_image_url, 'https://res.cloudinary.com/x/image/upload/v1/old.jpg');
  process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  cloudinaryFails = true;
  const quiet = console.error; console.error = () => {};
  try { o = await post({ refer_image_focus: 'top' }, png()); } finally { console.error = quiet; }
  assert.equal(o.redirected, '/admin/referrals?picture=failed');
  assert.equal(store.refer_image_url, 'https://res.cloudinary.com/x/image/upload/v1/old.jpg');
});
