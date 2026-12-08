// The money rules, played through the REAL routes (customer + admin), with the same protection server.js puts in front of them:
//   * UPI is the only way a customer pays (Razorpay is never called for a new order)
//   * production starts only after the advance is VERIFIED; packing, shipping and delivery only after the FULL payment is verified
//   * a partial payment, an unverified UTR or the admin's override can never open those gates
//   * advance, balance, UTR, screenshot and payment history all line up with the money in the ledger
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

const H = boot(['routes/orders', 'routes/payflow', 'routes/admin/payflow', 'routes/admin/orders', 'routes/admin/production']);
const ledger = require('../services/ledger');   // loaded after boot() so it talks to the pretend database
const { mongo, call, ADMIN, flash, razorpay, mail, uploads } = H;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const shot = { buffer: PNG, mimetype: 'image/png', originalname: 'screenshot.png' };
const PHONE = '9876543210';
let utrSeq = 0;
const nextUtr = () => String(412345670000 + (++utrSeq));

function reset() {
  mongo.reset();
  mongo.unique('orders', 'checkout_token'); mongo.unique('orders', 'original_lock');
  mongo.unique('manual_payments', 'utr_lock'); mongo.unique('manual_payments', 'open_lock');
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 2000 }, created_at: '2026-01-01' }]);
  mongo.seed('payment_config', [{ _id: 'upi', value: { upi_id: 'kishor@okaxis', payee_name: 'Kishor Kanna Arts', advance_mode: 'percent', advance_percent: 50, qr_mode: 'dynamic',
    notify_events: { advance_instructions: true, payment_submitted: true, payment_verified: true, payment_rejected: true, production_started: true, balance_request: true, final_payment: true, shipped: true, delivered: true } } }]);
  razorpay.calls.length = 0; razorpay.configured = true;   // Razorpay is switched ON in the shop settings: it must still never be used
  mail.length = 0; uploads.length = 0; utrSeq = 0;
}

// ---------------------------------------------------------------- the actors
async function customerOrders(extra) {
  const r = await call('POST /order', { body: Object.assign({ name: 'Asha', phone: PHONE, email: 'asha@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
    address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', checkout_token: 'story-' + Math.random(), compressed_image_data: 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA' }, extra || {}) });
  assert.ok(r.rendered && r.rendered.data.success, 'the order was placed: ' + JSON.stringify(r.rendered && r.rendered.data.error));
  return mongo.all('orders').find((o) => o.order_code === r.rendered.data.success);
}
const order = () => mongo.all('orders')[0];
const id = () => String(order()._id);
const admin = (key, params, body) => call(key, { params: Object.assign({ id: id() }, params || {}), body: body || {}, session: ADMIN });
const customerPays = (over) => call('POST /pay/submit', { body: Object.assign({ order_code: order().order_code, phone: PHONE, utr: nextUtr() }, over || {}), file: shot });
const lastPaymentId = () => { const rows = mongo.all('manual_payments'); return String(rows[rows.length - 1]._id); };
const verify = (rupees, note) => admin('POST /admin/orders/:id/flow/verify/:pid', { pid: lastPaymentId() }, { verified_amount: String(rupees), note: note || '' });
const total = () => Number(order().estimated_price);
const approveArtwork = () => { const o = mongo.get('orders', id()); o.final_artwork_image = 'https://res.cloudinary.com/x/final.jpg'; o.customer_confirmed = true; };
const paidMinor = async () => (await ledger.totalsForOrder(id())).paid;

// The admin tries every way there is to dispatch this order and reports which ones were refused.
async function tryEveryDispatch() {
  const attempts = {
    packing: await admin('POST /admin/orders/:id/packing'),
    shippedButton: await admin('POST /admin/orders/:id/shipped'),
    tracking: await admin('POST /admin/orders/:id/tracking', {}, { courier_name: 'DTDC', tracking_number: 'D123', tracking_url: '' }),
    delivered: await admin('POST /admin/orders/:id/delivered'),
    dropdownShipped: await admin('POST /admin/orders/:id/status', {}, { status: 'Shipped' }),
    dropdownPacking: await admin('POST /admin/orders/:id/status', {}, { status: 'Packing' }),
    dropdownDelivered: await admin('POST /admin/orders/:id/status', {}, { status: 'Delivered' })
  };
  return attempts;
}
const refused = (r) => /(full payment|cannot move|Use the buttons|cannot be shipped|Cannot dispatch)/i.test(decodeURIComponent(r.redirected || '') + String((r.rendered && r.rendered.data && r.rendered.data.error) || ''));

// ---------------------------------------------------------------- item 5: UPI only
test('Razorpay is never called for a new order, even when Razorpay is switched on', async () => {
  reset();
  await customerOrders();
  assert.equal(razorpay.calls.length, 0, 'placing an order does not create a Razorpay link');
  await admin('POST /admin/orders/:id/flow/confirm');
  assert.equal(order().flow_status, 'Advance Payment Pending');
  assert.equal(razorpay.calls.length, 0, 'confirming does not create a Razorpay link');
  assert.ok(!order().advance_payment_link && !order().advance_payment_link_id, 'no payment link is stored on the order');
  const pay = await call('POST /pay', { body: { order_code: order().order_code, phone: PHONE } });
  assert.equal(pay.rendered.data.pay.upi_id, 'kishor@okaxis', 'the customer is shown the UPI details');
  assert.match(pay.rendered.data.pay.qrSvg, /<svg/, 'with a QR code');
});

test('the old Razorpay buttons cannot be used on a UPI order, and they do not call Razorpay', async () => {
  reset();
  await customerOrders();
  for (const [key, body] of [['POST /admin/orders/:id/advance', { amount: '1000' }], ['POST /admin/orders/:id/balance', { amount: '1000' }], ['POST /admin/orders/:id/advance-paid', {}], ['POST /admin/orders/:id/balance-paid', {}], ['GET /admin/orders/:id/advance', {}], ['GET /admin/orders/:id/balance', {}]]) {
    const r = await admin(key, {}, body);
    assert.match(String(r.redirected), /\/flow\?err=/, key + ' is sent back to the UPI page');
  }
  assert.equal(razorpay.calls.length, 0);
  assert.equal(mongo.all('payment_transactions').length, 0, 'no money was recorded by those buttons');
  assert.ok(!order().advance_paid && !order().balance_paid);
});

test('the pages a customer sees never offer Razorpay, cards or net banking for an art order', () => {
  for (const f of ['views/order.ejs', 'views/pay.ejs', 'views/track-order.ejs', 'views/quote.ejs']) {
    const p = path.join(__dirname, '..', f);
    if (!fs.existsSync(p)) continue;
    assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /razorpay|net ?banking|credit card|debit card/i, f);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'chatbot.js'), 'utf8'), /pay through Razorpay/i, 'the chat assistant does not promise Razorpay');
});

// ---------------------------------------------------------------- item 7: production needs the verified advance
test('production cannot start until the advance is VERIFIED: not before payment, not while it is being checked, not on a part payment', async () => {
  reset();
  await customerOrders();
  const start = () => admin('POST /admin/orders/:id/flow/start-production');
  let r = await start();                                     // still waiting for the shop to confirm
  assert.match(flash(r), /cannot move|advance payment/i);
  await admin('POST /admin/orders/:id/flow/confirm');
  const advanceMinor = order().advance_due_minor;
  assert.equal(advanceMinor, Math.round(total() * 100 * 0.5), 'the advance is half of the price');

  r = await start();                                         // confirmed but nothing paid
  assert.match(flash(r), /cannot move|advance payment/i);
  assert.equal(order().flow_status, 'Advance Payment Pending');

  // The old admin buttons cannot be used to jump over the check.
  r = await admin('POST /admin/orders/:id/status', {}, { status: 'In Progress' });
  assert.match(flash(r), /Use the buttons/);
  r = await admin('POST /admin/orders/:id/advance-paid');
  assert.match(String(r.redirected), /\/flow\?err=/);
  assert.ok(!order().advance_paid);

  // The customer says they paid (UTR + screenshot): still not verified money.
  r = await customerPays();
  assert.ok(r.rendered.data.success, 'the payment details were accepted for checking');
  assert.equal(order().flow_status, 'Advance Payment Verification');
  r = await start();
  assert.match(flash(r), /cannot move|advance payment/i);
  assert.equal(await paidMinor(), 0, 'nothing is on record until the admin verifies it in the bank');

  // The bank shows only part of the advance: the order goes back to waiting, production is still locked.
  r = await verify('300');
  assert.match(flash(r, 'ok'), /Payment verified/);
  assert.equal(order().flow_status, 'Advance Payment Pending');
  assert.equal(await paidMinor(), 30000);
  r = await start();
  assert.match(flash(r), /cannot move|advance payment/i);
  assert.ok(!order().advance_paid, 'the production queue does not list it');

  // The customer pays the rest of the advance; once the bank shows the whole advance, production can start.
  r = await customerPays();
  assert.ok(r.rendered.data.success);
  r = await verify(String((advanceMinor - 30000) / 100));
  assert.equal(order().flow_status, 'Advance Payment Confirmed');
  assert.equal(order().advance_paid, true);
  r = await start();
  assert.match(flash(r, 'ok'), /in production/i);
  assert.equal(order().flow_status, 'Artwork in Production');
  assert.equal(order().status, 'In Progress');
});

test('a rejected payment, or one that nobody verified, never starts production', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await customerPays();
  const r = await admin('POST /admin/orders/:id/flow/reject/:pid', { pid: lastPaymentId() }, { note: 'We could not find this payment' });
  assert.match(flash(r, 'ok'), /rejected/i);
  assert.equal(order().flow_status, 'Payment Rejected');
  const s = await admin('POST /admin/orders/:id/flow/start-production');
  assert.match(flash(s), /cannot move|advance payment/i);
  assert.equal(await paidMinor(), 0);
});

test('the Production Queue only takes work for an order whose advance is verified', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  let r = await admin('POST /admin/orders/:id/production', {}, { production_stage: 'Painting' });
  assert.match(decodeURIComponent(r.redirected), /advance payment is verified/);
  assert.equal(order().production_stage, undefined);
  await customerPays(); await verify(String(order().advance_due_minor / 100));
  r = await admin('POST /admin/orders/:id/production', {}, { production_stage: 'Painting' });
  assert.equal(order().production_stage, 'Painting');
});

// ---------------------------------------------------------------- item 7 + 6: dispatch needs the FULL verified payment
test('packing, shipping and delivery stay locked until the FULL payment is verified, whatever the admin tries', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await customerPays(); await verify(String(order().advance_due_minor / 100));
  await admin('POST /admin/orders/:id/flow/start-production');

  // Producing: nothing can be dispatched.
  let tries = await tryEveryDispatch();
  for (const [name, r] of Object.entries(tries)) assert.ok(refused(r), name + ' was refused while in production');
  assert.equal(order().flow_status, 'Artwork in Production');

  await admin('POST /admin/orders/:id/flow/artwork-completed');
  assert.equal(order().flow_status, 'Artwork Completed');

  // The balance cannot be requested until the customer has seen and approved the finished artwork.
  let r = await admin('POST /admin/orders/:id/flow/request-balance');
  assert.match(flash(r), /finished artwork|approved/i);
  approveArtwork();
  r = await admin('POST /admin/orders/:id/flow/request-balance');
  assert.match(flash(r, 'ok'), /Balance requested/);
  assert.equal(order().flow_status, 'Balance Payment Pending');
  assert.equal(order().balance_due_minor, Math.round(total() * 100) - order().advance_due_minor, 'the balance is what is left');

  // An authorised override skips QC / approval only. It does NOT open the payment gate.
  r = await admin('POST /admin/orders/:id/dispatch-override', {}, { override_reason: 'Customer approved by phone' });
  assert.ok(order().dispatch_override && order().dispatch_override.reason);
  tries = await tryEveryDispatch();
  for (const [name, x] of Object.entries(tries)) assert.ok(refused(x), name + ' was refused while the balance is unpaid, even with an override');
  assert.equal(order().flow_status, 'Balance Payment Pending');

  // The customer submits the balance: still locked while it is only "submitted".
  r = await customerPays();
  assert.ok(r.rendered.data.success);
  assert.equal(order().flow_status, 'Balance Payment Verification');
  tries = await tryEveryDispatch();
  for (const [name, x] of Object.entries(tries)) assert.ok(refused(x), name + ' was refused while the balance is only being checked');

  // The bank shows only part of the balance: still locked.
  const balanceRupees = order().balance_due_minor / 100;
  await verify(String(balanceRupees - 500));
  assert.equal(order().flow_status, 'Balance Payment Pending');
  tries = await tryEveryDispatch();
  for (const [name, x] of Object.entries(tries)) assert.ok(refused(x), name + ' was refused on a part payment');

  // The customer pays the last 500 and the admin verifies it: now the whole price is on record.
  await customerPays();
  await verify('500');
  assert.equal(order().flow_status, 'Fully Paid');
  assert.equal(order().balance_paid, true);
  assert.equal(await paidMinor(), Math.round(total() * 100), 'the ledger holds exactly the price');

  r = await admin('POST /admin/orders/:id/packing');
  assert.equal(order().flow_status, 'Packing');
  r = await admin('POST /admin/orders/:id/tracking', {}, { courier_name: 'DTDC', tracking_number: 'D123', tracking_url: '' });
  assert.equal(order().flow_status, 'Shipped');
  assert.equal(order().tracking_number, 'D123');
  r = await admin('POST /admin/orders/:id/delivered');
  assert.equal(order().flow_status, 'Delivered');
  assert.equal(razorpay.calls.length, 0, 'Razorpay was never used in the whole journey');
});

test('a customer who pays MORE than asked is flagged for a refund, and never "unlocks" anything early', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await customerPays();
  const r = await verify('5000');                          // the order costs about 2,150: the bank shows 5,000
  assert.match(flash(r, 'ok'), /too much/i);
  assert.equal(order().flow_status, 'Fully Paid');
  assert.equal(order().overpaid_minor, 500000 - Math.round(total() * 100), 'the extra is exactly what was paid above the price');
  assert.equal(order().payment_review, true, 'the admin is told to refund or credit the extra');
});

// ---------------------------------------------------------------- item 6: UTR, screenshot, history
test('UTR and screenshot: bad ones are refused, a repeated UTR is refused, the screenshot is kept private, and nobody can pay for another customer', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  const code = order().order_code;
  let r = await call('POST /pay/submit', { body: { order_code: code, phone: PHONE, utr: '12' }, file: shot });
  assert.match(r.rendered.data.error, /UTR/);
  r = await call('POST /pay/submit', { body: { order_code: code, phone: PHONE, utr: nextUtr() }, file: null });
  assert.match(r.rendered.data.error, /attach/i);
  r = await call('POST /pay/submit', { body: { order_code: code, phone: PHONE, utr: nextUtr() }, file: { buffer: Buffer.from('not a picture at all'), mimetype: 'image/png' } });
  assert.match(r.rendered.data.error, /JPG, PNG or WebP/);
  r = await call('POST /pay/submit', { body: { order_code: code, phone: '9000000000', utr: nextUtr() }, file: shot });
  assert.match(r.rendered.data.error, /could not find/i, 'a wrong phone number cannot submit a payment');
  assert.equal(mongo.all('manual_payments').length, 0, 'none of those left a payment record');

  const utr = nextUtr();
  r = await call('POST /pay/submit', { body: { order_code: code, phone: PHONE, utr }, file: shot });
  assert.ok(r.rendered.data.success);
  const rec = mongo.all('manual_payments')[0];
  assert.equal(rec.status, 'awaiting');
  assert.ok(rec.screenshot_url && !/^https?:/.test(rec.screenshot_url), 'only a private picture id is stored, not a public web address');
  assert.equal(rec.amount_due_minor, order().advance_due_minor);

  // The same payment cannot be sent twice, and the same UTR cannot be used on a second order.
  r = await call('POST /pay/submit', { body: { order_code: code, phone: PHONE, utr: nextUtr() }, file: shot });
  assert.match(r.rendered.data.error, /already submitted|not waiting/i);
  const second = await customerOrders({ name: 'Ravi', phone: '9123456780', email: 'ravi@example.com' });
  await admin('POST /admin/orders/:id/flow/confirm', { id: String(second._id) });
  r = await call('POST /pay/submit', { body: { order_code: second.order_code, phone: '9123456780', utr }, file: shot });
  assert.match(r.rendered.data.error, /already been used/i);
  assert.equal(mongo.all('manual_payments').length, 1);
});

test('the admin can decide a payment only once, and verification needs the real amount from the bank', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await customerPays();
  let r = await verify('');
  assert.match(flash(r), /amount you actually received/i);
  assert.equal(await paidMinor(), 0);
  r = await verify(String(order().advance_due_minor / 100));
  assert.match(flash(r, 'ok'), /Payment verified/);
  r = await verify(String(order().advance_due_minor / 100));       // a second click on the same payment
  assert.match(flash(r), /already decided/i);
  assert.equal(await paidMinor(), order().advance_due_minor, 'the money was counted once');
  assert.equal(mongo.all('payment_transactions').length, 1);
});

test('payment history lists every verified payment with the running total, in order', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await customerPays(); await verify('400');
  await customerPays(); await verify(String((order().advance_due_minor - 40000) / 100));
  const page = await admin('GET /admin/orders/:id/flow');
  const h = page.rendered.data.history;
  assert.equal(h.lines.length, 2);
  assert.deepEqual(h.lines.map((l) => l.kind), ['payment', 'payment']);
  assert.deepEqual(h.lines.map((l) => l.stage), ['advance', 'advance']);
  assert.equal(h.lines[0].amountMinor, 40000);
  assert.equal(h.lines[1].runningMinor, order().advance_due_minor, 'the running total ends at the verified advance');
  assert.equal(h.paidMinor, order().advance_due_minor);
  assert.equal(h.netMinor, order().advance_due_minor);
  assert.ok(h.lines.every((l) => /UPI/.test(l.providerLabel)));
});

// ---------------------------------------------------------------- older orders (placed before the UPI workflow)
test('an older order that was never paid cannot be shipped; one paid the old way can', async () => {
  reset();
  mongo.seed('orders', [{ _id: 'old1', order_code: 'KKA-OLD-1', name: 'Meena', email: 'm@example.com', phone: '9000011111', estimated_price: '1500', status: 'Packing', qc_passed: true, advance_paid: true, advance_amount: '750' }]);
  const old = (key, body) => call(key, { params: { id: 'old1' }, body: body || {}, session: ADMIN });
  for (const r of [await old('POST /admin/orders/:id/shipped'), await old('POST /admin/orders/:id/tracking', { courier_name: 'DTDC', tracking_number: 'D9', tracking_url: '' }), await old('POST /admin/orders/:id/status', { status: 'Shipped' })]) {
    assert.ok(refused(r), 'refused: ' + decodeURIComponent(r.redirected || '') + ((r.rendered && r.rendered.data.error) || ''));
  }
  assert.equal(mongo.get('orders', 'old1').status, 'Packing');
  mongo.get('orders', 'old1').balance_paid = true;           // the balance was marked paid the old way
  await old('POST /admin/orders/:id/shipped');
  assert.equal(mongo.get('orders', 'old1').status, 'Shipped');
});
