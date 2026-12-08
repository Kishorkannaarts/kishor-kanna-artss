// Admin Payment Settings, played through the real route: what is saved, what is refused, and what happens
// when no UPI ID has been entered yet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./route-harness');

const H = boot(['routes/admin/payment-settings', 'routes/admin/payflow', 'routes/orders']);
const { mongo, call, ADMIN, flash } = H;
const paymentConfig = require('../services/paymentconfig');

const good = { upi_id: 'Kishor@OkAxis', payee_name: 'Kishor Kanna Arts', advance_mode: 'percent', advance_percent: '40', qr_mode: 'static', original_hold_hours: '72', instructions: 'Pay the exact amount, then send the UTR.' };
const save = (over) => call('POST /admin/payment-settings/save', { body: Object.assign({}, good, over || {}), session: ADMIN });
const reset = () => { mongo.reset(); mongo.unique('orders', 'checkout_token'); };

test('valid settings are saved: UPI ID in lower case, QR style, advance percent and the original hold time', async () => {
  reset();
  const r = await save();
  assert.match(r.redirected, /saved=1/);
  const cfg = await paymentConfig.getConfig();
  assert.equal(cfg.upi_id, 'kishor@okaxis');
  assert.equal(cfg.qr_mode, 'static');
  assert.equal(cfg.advance_mode, 'percent'); assert.equal(cfg.advance_percent, 40);
  assert.equal(cfg.original_hold_hours, 72);
  assert.equal(cfg.payee_name, 'Kishor Kanna Arts');
});

test('a QR style other than "static" is always the safe "dynamic" one; a blank hold time keeps the default', async () => {
  reset();
  await save({ qr_mode: 'something-else', original_hold_hours: '' });
  const cfg = await paymentConfig.getConfig();
  assert.equal(cfg.qr_mode, 'dynamic');
  assert.equal(cfg.original_hold_hours, 48);
});

test('wrong settings are refused with a plain message and nothing is saved', async () => {
  reset();
  await save();                                                         // a good config is already saved
  const before = JSON.stringify(await paymentConfig.getConfig());
  const bad = [
    [{ upi_id: 'not a upi id' }, /UPI ID looks wrong/],
    [{ advance_percent: '0' }, /Advance percentage/],
    [{ advance_percent: '150' }, /Advance percentage/],
    [{ original_hold_hours: '0' }, /Reservation time/],
    [{ original_hold_hours: '721' }, /Reservation time/],
    [{ original_hold_hours: '2.5' }, /Reservation time/],
    [{ original_hold_hours: 'many' }, /Reservation time/],
    [{ instructions: 'Send money to account 123456789012 IFSC HDFC0001234' }, /bank account details/],
    [{ advance_mode: 'fixed', advance_fixed: '0' }, /Fixed advance/]
  ];
  for (const [over, message] of bad) {
    const r = await save(over);
    assert.equal(r.rendered.view, 'admin/payment-settings', JSON.stringify(over) + ' shows the form again');
    assert.match(r.rendered.data.errors.join(' '), message);
  }
  assert.equal(JSON.stringify(await paymentConfig.getConfig()), before, 'the saved settings never changed');
});

test('with no UPI ID saved yet, the shop cannot confirm an order and is told where to enter it', async () => {
  reset();
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 2000 }, created_at: '2026-01-01' }]);
  const placed = await call('POST /order', { body: { name: 'Asha', phone: '9876543210', email: 'a@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
    address_line: '1 Road', city: 'Hyderabad', state: 'Telangana', pincode: '500001', checkout_token: 't1', compressed_image_data: 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA' } });
  assert.ok(placed.rendered.data.success);
  const id = String(mongo.all('orders')[0]._id);
  const r = await call('POST /admin/orders/:id/flow/confirm', { params: { id }, session: ADMIN });
  assert.match(flash(r), /Enter your UPI ID in Payment Settings/);
  assert.equal(mongo.all('orders')[0].flow_status, 'Awaiting Admin Confirmation', 'the order did not move on');
  await save();
  const r2 = await call('POST /admin/orders/:id/flow/confirm', { params: { id }, session: ADMIN });
  assert.match(flash(r2, 'ok'), /Order confirmed/);
  assert.equal(mongo.all('orders')[0].flow_status, 'Advance Payment Pending');
});

test('only a signed-in admin can open or change Payment Settings', async () => {
  reset();
  const view = await call('GET /admin/payment-settings', { session: {} });
  assert.match(String(view.redirected), /\/admin\/login/);
  const r = await call('POST /admin/payment-settings/save', { body: good, session: {} });
  assert.match(String(r.redirected), /\/admin\/login/);
  assert.equal((await paymentConfig.getConfig()).upi_id, '', 'nothing was saved');
});
