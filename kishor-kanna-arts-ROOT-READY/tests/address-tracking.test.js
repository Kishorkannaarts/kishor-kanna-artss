// Delivery address and guest order tracking, played through the REAL routes (tests/route-harness.js):
//   * an order cannot be placed without a full delivery address, and the address reaches the admin
//   * a guest finds their order with the order code + the phone number, written any common way
//   * a wrong phone, an unknown code, or a trick form value (a search rule instead of text) all look exactly the same: "not found"
//   * confirming the artwork or asking for changes needs an emailed code when the order has an email
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

const H = boot(['routes/orders', 'routes/admin/payflow']);
const { mongo, call, ADMIN, mail } = H;
const limiters = require('../services/limiters');
const { phoneVariants, orderCodeOf } = require('../services/pure');

const PHONE = '9876543210';
let n = 0;
const address = { address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', country: 'India' };
const form = (over) => Object.assign({ name: 'Asha', phone: PHONE, email: 'asha@example.com', art_type: 'Graphite Pencil Art', size: 'A4', checkout_token: 'addr-' + (++n),
  compressed_image_data: 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA' }, address, over || {});

function reset() {
  mongo.reset();
  mongo.unique('orders', 'checkout_token'); mongo.unique('track_otps', 'order_id');
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 2000 }, created_at: '2026-01-01' }]);
  mail.length = 0;
  delete process.env.NOTIFY_EMAIL;
}
const orders = () => mongo.all('orders');
const place = async (over) => {
  const r = await call('POST /order', { body: form(over) });
  assert.ok(r.rendered && r.rendered.data.success, 'placed: ' + JSON.stringify(r.rendered && r.rendered.data.error));
  return orders().find((o) => o.order_code === r.rendered.data.success);
};
const track = (body, extra) => call('POST /track-order', Object.assign({ body }, extra || {}));
const notFound = (r) => r.rendered.view === 'track-order' && r.rendered.data.searched === true && !r.rendered.data.order;
const found = (r, code) => r.rendered.view === 'track-order' && r.rendered.data.order && r.rendered.data.order.order_code === code;

// ---------------------------------------------------------------- delivery address
test('an order cannot be placed without every part of the delivery address, and nothing is saved', async () => {
  reset();
  for (const missing of ['address_line', 'city', 'state', 'pincode']) {
    const r = await call('POST /order', { body: form({ [missing]: '' }) });
    assert.ok(!r.rendered.data.success, missing + ' missing: not placed');
    assert.match(String(r.rendered.data.error), /delivery address/i, missing);
  }
  const noCountry = await call('POST /order', { body: form({ country: '' }) });
  assert.match(String(noCountry.rendered.data.error), /country/i);
  const noEmail = await call('POST /order', { body: form({ email: 'not-an-email' }) });
  assert.match(String(noEmail.rendered.data.error), /email/i);
  const noPhone = await call('POST /order', { body: form({ phone: '12' }) });
  assert.match(String(noPhone.rendered.data.error), /phone/i);
  assert.equal(orders().length, 0);
});

test('the full address is saved on the order, kept with the order, and sent to the shop owner', async () => {
  reset();
  process.env.NOTIFY_EMAIL = 'owner@shop.test';
  const o = await place({ address_line: '7, MG Road <b>Flat 4</b>' });
  assert.equal(o.address_line, '7, MG Road <b>Flat 4</b>');
  assert.equal(o.city, 'Hyderabad'); assert.equal(o.state, 'Telangana'); assert.equal(o.pincode, '500001'); assert.equal(o.country, 'India');
  const ownerMail = mail.find((m) => m.to === 'owner@shop.test');
  assert.ok(ownerMail, 'the owner is told about the new order');
  assert.match(ownerMail.html, /Hyderabad, Telangana, 500001, India/, 'with the delivery address');
  assert.doesNotMatch(ownerMail.html, /<b>Flat 4<\/b>/, 'and customer-typed markup is shown as text, never run');
  delete process.env.NOTIFY_EMAIL;
});

test('the admin order page shows where to deliver (and warns when there is no address)', async () => {
  reset();
  const o = await place();
  const page = await call('GET /admin/orders/:id/flow', { params: { id: String(o._id) }, session: ADMIN });
  assert.equal(page.rendered.view, 'admin/order-flow');
  const d = page.rendered.data.order;
  assert.deepEqual([d.address_line, d.city, d.state, d.pincode, d.country], ['12 Park Street', 'Hyderabad', 'Telangana', '500001', 'India']);
  const view = fs.readFileSync(path.join(__dirname, '..', 'views/admin/order-flow.ejs'), 'utf8');
  assert.match(view, /Deliver to/);
  for (const f of ['address_line', 'city', 'state', 'pincode', 'country']) assert.match(view, new RegExp('order\\.' + f), 'the page prints order.' + f);
  assert.match(view, /No address on this order/);
});

// ---------------------------------------------------------------- guest tracking
test('a guest finds their order with the order code and the phone number', async () => {
  reset();
  const o = await place();
  const r = await track({ order_code: o.order_code, phone: PHONE });
  assert.ok(found(r, o.order_code));
  assert.equal(r.rendered.data.searched, true);
  assert.equal(r.rendered.data.otpNeeded, true, 'the order has an email, so confirming needs the emailed code');
  assert.match(r.rendered.data.maskedEmail, /^as\*+@example\.com$/, 'the email is shown hidden, never in full');
});

test('the phone number can be typed any usual way', async () => {
  reset();
  const o = await place({ phone: '9876543210' });
  for (const typed of ['9876543210', '+91 98765 43210', '09876543210', '919876543210', '98765-43210', '+919876543210', ' 98765 43210 ']) {
    assert.ok(found(await track({ order_code: o.order_code, phone: typed }), o.order_code), 'found with ' + JSON.stringify(typed));
  }
  // an order saved with a country code is found without it too
  const o2 = await place({ phone: '+919123456780', email: 'b@example.com' });
  assert.ok(found(await track({ order_code: o2.order_code, phone: '9123456780' }), o2.order_code));
  assert.ok(found(await track({ order_code: o2.order_code, phone: '+91 91234 56780' }), o2.order_code));
});

test('a wrong phone, a wrong code, or nothing at all look exactly the same: not found', async () => {
  reset();
  const o = await place();
  const results = [
    await track({ order_code: o.order_code, phone: '9000000000' }),
    await track({ order_code: 'KKA-000000-NOPE1', phone: PHONE }),
    await track({ order_code: o.order_code, phone: '' }),
    await track({ order_code: '', phone: PHONE }),
    await track({}),
    await track({ order_code: o.order_code, phone: '12345' })
  ];
  for (const r of results) assert.ok(notFound(r));
  const shapes = new Set(results.map((r) => JSON.stringify({ v: r.rendered.view, s: r.rendered.data.searched, otp: r.rendered.data.otpNeeded, m: r.rendered.data.maskedEmail })));
  assert.equal(shapes.size, 1, 'nothing in the answer tells a guesser which part was wrong');
});

test('a form value that is a search rule instead of text cannot be used to read someone else order', async () => {
  reset();
  const o = await place();
  mail.length = 0;                                          // (placing the order sent its own "order received" email)
  const tricks = [
    { order_code: { $gt: '' }, phone: PHONE },
    { order_code: { $ne: 'x' }, phone: { $ne: '' } },
    { order_code: o.order_code, phone: { $regex: '.*' } },
    { order_code: o.order_code, phone: { $gt: '' } },
    { order_code: { $regex: '^KKA' }, phone: PHONE },
    { order_code: [o.order_code], phone: PHONE },
    { order_code: o.order_code, phone: [PHONE, '1'] }
  ];
  for (const body of tricks) assert.ok(notFound(await track(body)), 'refused: ' + JSON.stringify(body));
  // the same on every other route that takes an order code + phone
  for (const key of ['POST /track-order/otp/send', 'POST /track-order/otp/verify', 'POST /track-order/confirm', 'POST /track-order/revision', 'POST /track-order/address']) {
    const r = await call(key, { body: { order_code: { $gt: '' }, phone: { $gt: '' }, otp: '000000', revision_message: 'x' } });
    assert.ok(notFound(r), key + ' finds nothing');
  }
  assert.equal(mail.length, 0, 'no code was emailed to anyone');
  assert.ok(!orders()[0].customer_confirmed);
});

test('the lookups are rate limited', () => {
  for (const key of ['POST /track-order', 'POST /track-order/otp/send', 'POST /track-order/otp/verify', 'POST /track-order/confirm', 'POST /track-order/revision', 'POST /track-order/address']) {
    assert.ok(H.routes[key].includes(limiters.trackLimiter), key + ' has the lookup limiter');
  }
  assert.ok(H.routes['POST /order'].includes(limiters.uploadLimiter), 'placing an order has the upload limiter');
});

// ---------------------------------------------------------------- confirming the finished artwork
const sendArtwork = (id) => { const o = mongo.get('orders', id); o.final_artwork_image = 'https://res.cloudinary.com/x/final.jpg'; };

test('with an email on the order, confirming or asking for changes needs the emailed code first', async () => {
  reset();
  const o = await place();
  const id = String(o._id);
  sendArtwork(id);
  const who = { order_code: o.order_code, phone: PHONE };

  // Without the code nothing happens.
  await call('POST /track-order/confirm', { body: who });
  await call('POST /track-order/revision', { body: Object.assign({ revision_message: 'Make the eyes darker' }, who) });
  assert.ok(!mongo.get('orders', id).customer_confirmed);
  assert.ok(!mongo.get('orders', id).revision_requests);

  // A wrong code is refused; the right code (from the email) unlocks it for this browser.
  let r = await call('POST /track-order/otp/send', { body: who });
  assert.match(r.rendered.data.otpMessage.ok, /6-digit code/);
  const code = (mail.find((m) => /verification code/i.test(m.subject)).html.match(/>(\d{6})</) || [])[1];
  assert.ok(code, 'the customer received a 6-digit code by email');
  r = await call('POST /track-order/otp/verify', { body: Object.assign({ otp: '000000' }, who) });
  assert.match(r.rendered.data.otpMessage.error, /not correct/i);
  r = await call('POST /track-order/otp/verify', { body: Object.assign({ otp: code }, who) });
  assert.match(r.rendered.data.otpMessage.ok, /Verified/);
  const browser = r.req.session;                                   // the same browser keeps its verified state

  // Changes can now be asked for (at most 3 times), then the artwork is confirmed.
  for (let i = 1; i <= 4; i += 1) {
    r = await call('POST /track-order/revision', { body: Object.assign({ revision_message: 'Change number ' + i }, who), session: browser });
    if (i <= 3) assert.ok(!r.rendered.data.revisionError, 'request ' + i + ' accepted');
    else assert.match(r.rendered.data.revisionError, /all 3/);
  }
  assert.equal(mongo.get('orders', id).revision_requests.length, 3);
  await call('POST /track-order/confirm', { body: who, session: browser });
  assert.equal(mongo.get('orders', id).customer_confirmed, true);
  assert.equal(mongo.get('orders', id).status, 'Customer Confirmed');
});

test('a code for one order cannot unlock another order', async () => {
  reset();
  const a = await place({ phone: '9876543210', email: 'a@example.com' });
  const b = await place({ phone: '9123456780', email: 'b@example.com' });
  sendArtwork(String(b._id));
  await call('POST /track-order/otp/send', { body: { order_code: a.order_code, phone: '9876543210' } });
  const code = (mail.find((m) => /verification code/i.test(m.subject)).html.match(/>(\d{6})</) || [])[1];
  let r = await call('POST /track-order/otp/verify', { body: { order_code: a.order_code, phone: '9876543210', otp: code } });
  const browser = r.req.session;
  await call('POST /track-order/confirm', { body: { order_code: b.order_code, phone: '9123456780' }, session: browser });
  assert.ok(!mongo.get('orders', String(b._id)).customer_confirmed, 'order B stays unconfirmed');
});

test('an order with no email keeps the simple rule: the phone number is enough to confirm', async () => {
  reset();
  const o = await place({ email: '' }).catch(() => null);
  // An email is required at checkout today, so an old order without one is made directly.
  mongo.seed('orders', [{ _id: 'old1', order_code: 'KKA-OLD-1', name: 'Meena', email: '', phone: '9000011111', status: 'Completed', final_artwork_image: 'https://x/final.jpg' }]);
  const r = await call('POST /track-order/confirm', { body: { order_code: 'KKA-OLD-1', phone: '9000011111' } });
  assert.equal(mongo.get('orders', 'old1').customer_confirmed, true);
  assert.equal(r.rendered.data.otpNeeded, false);
  void o;
});

// ---------------------------------------------------------------- the small helpers
test('phoneVariants and orderCodeOf accept only text', () => {
  assert.deepEqual(phoneVariants({ $gt: '' }), []);
  assert.deepEqual(phoneVariants(['9876543210']), []);
  assert.deepEqual(phoneVariants(null), []);
  assert.deepEqual(phoneVariants('12'), []);
  assert.ok(phoneVariants('+91 98765 43210').includes('9876543210'));
  assert.ok(phoneVariants('9876543210').includes('+919876543210'));
  assert.ok(phoneVariants('12345678').includes('12345678'), 'a number from another country is kept as typed');
  assert.equal(orderCodeOf({ $gt: '' }), '');
  assert.equal(orderCodeOf(['KKA-1']), '');
  assert.equal(orderCodeOf('  KKA-1  '), 'KKA-1');
  assert.equal(orderCodeOf('x'.repeat(200)).length, 60);
});
