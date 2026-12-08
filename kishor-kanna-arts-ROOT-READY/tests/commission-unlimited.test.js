// Custom (commission) orders are UNLIMITED. Any number of customers can order the same art type in the same size,
// and one customer can send several different reference photos. Only a ready-made ORIGINAL is one-of-a-kind.
// These tests play real customers through the real POST /order route (tests/route-harness.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./route-harness');

const H = boot(['routes/orders', 'routes/admin/orders']);
const { mongo, call, uploads } = H;

// A tiny stand-in photo. The route only needs "a picture": the bytes differ per customer so each one is a different reference.
const photo = (n) => 'data:image/jpeg;base64,' + Buffer.from('reference-photo-number-' + n + '-................').toString('base64');
let seq = 0;
const form = (over) => Object.assign({
  name: 'Customer ' + (++seq), phone: '98765' + String(10000 + seq), email: 'c' + seq + '@example.com',
  art_type: 'Graphite Pencil Art', size: 'A4', delivery_date: '', country: 'India',
  address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', notes: ''
}, over);

function reset() {
  mongo.reset();
  mongo.unique('orders', 'checkout_token');   // the real database has this unique sparse index
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A5: 700, A4: 1000, A3: 2000 }, created_at: '2026-01-01' }]);
  uploads.length = 0;
  H.mail.length = 0;
}
const orders = () => mongo.all('orders');
const placed = (r) => r.rendered && r.rendered.view === 'order' && r.rendered.data.success;

test('many customers can order the SAME art type and size - nobody is turned away', async () => {
  reset();
  const codes = [];
  for (let i = 0; i < 12; i += 1) {
    const r = await call('POST /order', { body: form({ checkout_token: 'tok-' + i, compressed_image_data: photo(i) }) });
    assert.ok(placed(r), 'customer ' + i + ' got an order, not an error: ' + JSON.stringify(r.rendered && r.rendered.data.error));
    codes.push(r.rendered.data.success);
  }
  assert.equal(new Set(codes).size, 12, 'twelve different order codes');
  assert.equal(orders().length, 12);
  assert.ok(orders().every((o) => o.art_type === 'Graphite Pencil Art' && o.size === 'A4' && o.order_type === 'commission'));
  assert.ok(orders().every((o) => o.estimated_price && Number(o.estimated_price) >= 1000), 'each one is priced from the Pricing grid');
});

test('each customer keeps THEIR OWN reference photo', async () => {
  reset();
  for (let i = 0; i < 4; i += 1) await call('POST /order', { body: form({ checkout_token: 'p-' + i, compressed_image_data: photo(i) }) });
  const urls = orders().map((o) => o.reference_image);
  assert.equal(new Set(urls).size, 4, 'four different pictures were saved, one per order');
  assert.equal(uploads.length, 4);
});

test('one customer can place several orders of the same size with different reference photos, even from one open form', async () => {
  reset();
  // The same form stays open (same checkout token) and the customer swaps the photo each time.
  const me = form({ checkout_token: 'same-open-form' });
  const a = await call('POST /order', { body: Object.assign({}, me, { compressed_image_data: photo('mum') }) });
  const b = await call('POST /order', { body: Object.assign({}, me, { compressed_image_data: photo('dad') }) });
  const c = await call('POST /order', { body: Object.assign({}, me, { compressed_image_data: photo('sis') }) });
  assert.ok(placed(a) && placed(b) && placed(c), 'all three accepted');
  assert.equal(new Set([placed(a), placed(b), placed(c)]).size, 3, 'three separate orders');
  assert.equal(orders().length, 3);
  assert.equal(new Set(orders().map((o) => o.reference_image)).size, 3, 'each has its own picture');
});

test('a double tap of the SAME form (same token, same photo, same answers) is one order, not two', async () => {
  reset();
  const body = form({ checkout_token: 'double-tap', compressed_image_data: photo('tap') });
  const a = await call('POST /order', { body });
  const b = await call('POST /order', { body });
  assert.ok(placed(a) && placed(b), 'the second tap shows the same success page');
  assert.equal(placed(a), placed(b), 'same order code both times');
  assert.equal(orders().length, 1);
  assert.equal(uploads.length, 1, 'the photo was uploaded once');
});

test('the same token with the same photo but a different size is a NEW order (not swallowed)', async () => {
  reset();
  const first = form({ checkout_token: 'reuse', compressed_image_data: photo('same') });
  await call('POST /order', { body: first });
  const second = await call('POST /order', { body: Object.assign({}, first, { size: 'A3' }) });
  assert.ok(placed(second));
  assert.equal(orders().length, 2);
  assert.deepEqual(orders().map((o) => o.size).sort(), ['A3', 'A4']);
});

test('orders sent WITHOUT a checkout token are unlimited too (no empty-token clash in the database)', async () => {
  reset();
  for (let i = 0; i < 6; i += 1) {
    const r = await call('POST /order', { body: form({ compressed_image_data: photo('n' + i) }) });
    assert.ok(placed(r), 'order ' + i + ' accepted: ' + JSON.stringify(r.rendered && r.rendered.data.error));
  }
  assert.equal(orders().length, 6);
  assert.ok(orders().every((o) => !('checkout_token' in o) || o.checkout_token), 'no order stores an empty checkout_token');
});

test('a customer with NO photo can still order (the shop is told to ask for it)', async () => {
  reset();
  const r = await call('POST /order', { body: form({ checkout_token: 'nophoto' }) });
  assert.ok(placed(r));
  assert.match(orders()[0].notes, /NO REFERENCE PHOTO/);
  assert.equal(orders()[0].reference_image, null);
});

test('a sold or reserved ORIGINAL never blocks a commission of the same art type and size, and a commission never locks an artwork', async () => {
  reset();
  mongo.unique('orders', 'original_lock');
  mongo.seed('artworks', [
    { _id: 'a1', title: 'Sold Original', artwork_mode: 'original', category: 'Graphite Pencil Art', size: 'A4', price: '5000', sold: true, sold_to_order: 'x' },
    { _id: 'a2', title: 'Reserved Original', artwork_mode: 'original', category: 'Graphite Pencil Art', size: 'A4', price: '6000', reserved_by_order: 'y', reserved_until: new Date(Date.now() + 3600e3).toISOString() }
  ]);
  const before = JSON.stringify(mongo.all('artworks'));
  for (let i = 0; i < 3; i += 1) {
    const r = await call('POST /order', { body: form({ checkout_token: 'c' + i, compressed_image_data: photo('orig' + i) }) });
    assert.ok(placed(r), 'commission ' + i + ' accepted');
  }
  assert.equal(orders().length, 3);
  assert.ok(orders().every((o) => o.order_type === 'commission' && !o.original_lock && !o.artwork_id), 'no commission carries an artwork lock');
  assert.equal(JSON.stringify(mongo.all('artworks')), before, 'the originals were not touched by commission orders');
});

test('a commission based on a shop artwork (reference picture) is unlimited as well', async () => {
  reset();
  mongo.seed('artworks', [{ _id: 'aaaaaaaaaaaaaaaaaaaaaaaa', title: 'Sunset Portrait', artwork_mode: 'commission', category: 'Graphite Pencil Art', size: 'A4' }]);
  for (let i = 0; i < 4; i += 1) {
    const r = await call('POST /order', { body: form({ checkout_token: 'ref' + i, ref_artwork_id: 'aaaaaaaaaaaaaaaaaaaaaaaa', compressed_image_data: photo('ref' + i) }) });
    assert.ok(placed(r), 'order ' + i + ' accepted');
  }
  assert.equal(orders().length, 4);
  assert.ok(orders().every((o) => o.source_artwork_id === 'aaaaaaaaaaaaaaaaaaaaaaaa' && o.order_type === 'commission'));
});

test('a customer who leaves out the delivery address is asked for it and no order is saved', async () => {
  reset();
  const r = await call('POST /order', { body: form({ checkout_token: 'addr', city: '', compressed_image_data: photo('addr') }) });
  assert.ok(!placed(r));
  assert.match(String(r.rendered.data.error), /delivery address/i);
  assert.equal(orders().length, 0);
});
