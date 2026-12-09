// Custom (commission) orders placed at the SAME moment. Several customers press "Place order" together for the same art type and
// size, each with a different reference photo. Through the real POST /order route, with a small random pause added between database
// calls so the requests overlap in many different orders. The same seeds run every time, so a failure can always be repeated.
//
// What must hold, whatever the order of events:
//   - nobody is turned away: every customer gets an order
//   - every order keeps ITS OWN reference photo (never another customer's)
//   - a form pressed twice (same token, same photo) is still ONE order
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./route-harness');

const H = boot(['routes/orders', 'routes/admin/orders']);
const { mongo, call, uploads } = H;
const db = require('../db');   // the pretend database the routes use

// ---- random pauses between database calls (seeded) ----
let seed = 1;
const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pause = async () => { const n = Math.floor(rnd() * 4); for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const slow = (fn) => async (...a) => { await pause(); const r = await fn(...a); await pause(); return r; };
['findOne', 'findById', 'insertOne', 'count', 'updateById'].forEach((k) => { db[k] = slow(db[k].bind(db)); });
{
  const getDB = db.getDB.bind(db);
  db.getDB = async () => {
    const real = await getDB();
    return { collection: (name) => {
      const c = real.collection(name);
      const out = {};
      Object.keys(c).forEach((k) => { out[k] = k === 'find' ? c[k] : slow(c[k]); });
      return out;
    } };
  };
}

const photo = (n) => 'data:image/jpeg;base64,' + Buffer.from('reference-photo-number-' + n + '-................').toString('base64');
const jpegFile = (n) => ({ fieldname: 'reference_image', originalname: 'p' + n + '.jpg', mimetype: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('file-photo-number-' + n + '-................')]) });
let seq = 0;
const form = (over) => Object.assign({
  name: 'Customer ' + (++seq), phone: '98765' + String(10000 + seq), email: 'c' + seq + '@example.com',
  art_type: 'Graphite Pencil Art', size: 'A4', delivery_date: '', country: 'India',
  address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', notes: ''
}, over);

function reset(runSeed) {
  seed = runSeed || 1;
  mongo.reset();
  mongo.unique('orders', 'checkout_token');   // the real database has this unique sparse index
  mongo.unique('orders', 'original_lock');
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A5: 700, A4: 1000, A3: 2000 }, created_at: '2026-01-01' }]);
  uploads.length = 0;
  H.mail.length = 0;
}
const orders = () => mongo.all('orders');
const placed = (r) => r.rendered && r.rendered.view === 'order' && r.rendered.data.success;
const why = (r) => JSON.stringify(r.rendered && r.rendered.data && r.rendered.data.error);
// The Cloudinary address the stand-in handed back for the picture that was sent (so a test can tell WHOSE picture an order kept).
const urlOfUpload = (src) => { const u = uploads.find((x) => x.src === src || (typeof x.src === 'string' && x.src.includes(Buffer.from(src).toString('base64')))); return u && u.url; };
const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

test('two customers order the same size at the same moment, each with a different photo: two orders, each keeps its own photo', async () => {
  for (const s of SEEDS) {
    reset(s);
    const a = form({ checkout_token: 'tok-a', compressed_image_data: photo('mum') });
    const b = form({ checkout_token: 'tok-b', compressed_image_data: photo('dad') });
    const [ra, rb] = await Promise.all([call('POST /order', { body: a }), call('POST /order', { body: b })]);
    assert.ok(placed(ra), 'seed ' + s + ': the first customer got an order: ' + why(ra));
    assert.ok(placed(rb), 'seed ' + s + ': the second customer got an order: ' + why(rb));
    assert.notEqual(placed(ra), placed(rb), 'seed ' + s + ': two different order codes');
    assert.equal(orders().length, 2);
    const mine = orders().find((o) => o.order_code === placed(ra)), his = orders().find((o) => o.order_code === placed(rb));
    assert.equal(mine.reference_image, urlOfUpload(a.compressed_image_data), 'seed ' + s + ': the first customer kept their own photo');
    assert.equal(his.reference_image, urlOfUpload(b.compressed_image_data), 'seed ' + s + ': the second customer kept their own photo');
    assert.notEqual(mine.reference_image, his.reference_image);
    assert.ok(orders().every((o) => o.art_type === 'Graphite Pencil Art' && o.size === 'A4' && o.order_type === 'commission' && !o.original_lock && !o.artwork_id), 'both are plain custom orders of the same size');
    assert.ok(orders().every((o) => Number(o.estimated_price) >= 1000), 'both are priced from the Pricing grid');
  }
});

test('the same, when the photo comes as a real file upload instead of the ready-made picture the form normally sends', async () => {
  for (const s of SEEDS.slice(0, 20)) {
    reset(100 + s);
    const fa = jpegFile('mum'), fb = jpegFile('dad');
    const [ra, rb] = await Promise.all([
      call('POST /order', { body: form({ checkout_token: 'f-a' }), file: fa }),
      call('POST /order', { body: form({ checkout_token: 'f-b' }), file: fb })
    ]);
    assert.ok(placed(ra) && placed(rb), 'seed ' + s + ': both customers got an order: ' + why(ra) + why(rb));
    assert.equal(orders().length, 2);
    assert.equal(uploads.length, 2);
    assert.equal(new Set(orders().map((o) => o.reference_image)).size, 2, 'each order has its own picture');
    const dataOf = (f) => 'data:image/jpeg;base64,' + f.buffer.toString('base64');
    const mine = orders().find((o) => o.order_code === placed(ra)), his = orders().find((o) => o.order_code === placed(rb));
    assert.equal(mine.reference_image, uploads.find((u) => u.src === dataOf(fa)).url, 'the first customer kept their own file');
    assert.equal(his.reference_image, uploads.find((u) => u.src === dataOf(fb)).url, 'the second customer kept their own file');
  }
});

test('twelve customers at the same moment: twelve orders, twelve different photos, nobody turned away', async () => {
  for (const s of SEEDS.slice(0, 10)) {
    reset(200 + s);
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => call('POST /order', { body: form({ checkout_token: 'tok-' + i, compressed_image_data: photo('c' + i) }) })));
    results.forEach((r, i) => assert.ok(placed(r), 'seed ' + s + ': customer ' + i + ' got an order: ' + why(r)));
    assert.equal(new Set(results.map(placed)).size, 12, 'twelve different order codes');
    assert.equal(orders().length, 12);
    assert.equal(new Set(orders().map((o) => o.reference_image)).size, 12, 'twelve different pictures');
  }
});

test('one open form sends two different photos at the same moment (same token): both become orders, neither customer is asked to try again', async () => {
  for (const s of SEEDS) {
    reset(300 + s);
    const me = form({ checkout_token: 'one-open-form' });
    const x = Object.assign({}, me, { compressed_image_data: photo('mum') }), y = Object.assign({}, me, { compressed_image_data: photo('dad') });
    const [r1, r2] = await Promise.all([call('POST /order', { body: x }), call('POST /order', { body: y })]);
    assert.ok(placed(r1), 'seed ' + s + ': first photo became an order: ' + why(r1));
    assert.ok(placed(r2), 'seed ' + s + ': second photo became an order: ' + why(r2));
    assert.notEqual(placed(r1), placed(r2), 'two separate orders');
    assert.equal(orders().length, 2);
    const o1 = orders().find((o) => o.order_code === placed(r1)), o2 = orders().find((o) => o.order_code === placed(r2));
    assert.equal(o1.reference_image, urlOfUpload(x.compressed_image_data), 'seed ' + s + ': each order kept its own photo');
    assert.equal(o2.reference_image, urlOfUpload(y.compressed_image_data));
    assert.equal(orders().filter((o) => o.checkout_token === 'one-open-form').length, 1, 'only one order can keep the form token');
  }
});

test('the same form pressed twice at the same moment (same token, same photo) is ONE order and both taps see it', async () => {
  for (const s of SEEDS) {
    reset(400 + s);
    const body = form({ checkout_token: 'double-tap', compressed_image_data: photo('tap') });
    const [r1, r2] = await Promise.all([call('POST /order', { body }), call('POST /order', { body })]);
    assert.ok(placed(r1) && placed(r2), 'seed ' + s + ': both taps show an order: ' + why(r1) + why(r2));
    assert.equal(placed(r1), placed(r2), 'seed ' + s + ': the same order code on both taps');
    assert.equal(orders().length, 1, 'seed ' + s + ': one order, not two');
  }
});

test('two orders saved at the same moment from one open form each keep their own coupon use (nothing is given back twice)', async () => {
  for (const s of SEEDS.slice(0, 20)) {
    reset(500 + s);
    mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE10', discount_percent: 10, max_uses: 5, used_count: 0, active: true }]);
    const me = form({ checkout_token: 'coupon-form', coupon_code: 'SAVE10' });
    const [r1, r2] = await Promise.all([
      call('POST /order', { body: Object.assign({}, me, { compressed_image_data: photo('mum') }) }),
      call('POST /order', { body: Object.assign({}, me, { compressed_image_data: photo('dad') }) })
    ]);
    assert.ok(placed(r1) && placed(r2), 'seed ' + s + ': both orders saved: ' + why(r1) + why(r2));
    assert.equal(orders().length, 2);
    assert.equal(orders().filter((o) => o.coupon_code === 'SAVE10').length, 2, 'both orders carry the coupon');
    assert.equal(mongo.get('coupons', 'c1').used_count, 2, 'seed ' + s + ': the coupon was used exactly twice, once per order');
  }
});

test('a commission placed while an original of the same size is being reserved never touches the original', async () => {
  for (const s of SEEDS.slice(0, 15)) {
    reset(600 + s);
    mongo.seed('artworks', [{ _id: 'a1a1a1a1a1a1a1a1a1a1a1a1', title: 'Lion', artwork_mode: 'original', category: 'Graphite Pencil Art', size: 'A4', price: '9000' }]);
    const before = JSON.stringify(mongo.all('artworks'));
    const results = await Promise.all([1, 2, 3].map((i) => call('POST /order', { body: form({ checkout_token: 'o-' + i, compressed_image_data: photo('o' + i) }) })));
    results.forEach((r, i) => assert.ok(placed(r), 'seed ' + s + ': commission ' + i + ' accepted: ' + why(r)));
    assert.equal(JSON.stringify(mongo.all('artworks')), before, 'the original was not touched');
  }
});
