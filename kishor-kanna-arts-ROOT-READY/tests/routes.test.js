// Route-level smoke test: loads the REAL route files (customer /pay, admin workflow, verification queue, notifications)
// with stand-ins for Express, MongoDB, Cloudinary and the mail/WhatsApp services, then plays the journey through the
// handlers. It catches wiring mistakes (wrong variable, missing argument, unregistered route) that unit tests cannot.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';   // the upload code refuses to run (by design) when storage is not configured

// ---- stand-in third-party libraries (not installed in the test sandbox) ----
const uploaded = []; const destroyed = [];
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload() { const id = 'kka/payment-screenshots/pic' + uploaded.length; uploaded.push(id); return { public_id: id, secure_url: 'https://public/' + id }; }, async destroy(id) { destroyed.push(id); } }, url: (id, o) => `https://signed.example/${id}?sig=1&exp=${o.expires_at}` } },
  multer: Object.assign(() => ({ single: () => (req, res, cb) => cb() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (req, res, next) => next(),
  mongodb: {}, nodemailer: { createTransport: () => ({}) }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

// ---- in-memory database ----
class OID { constructor(v) { this.v = String(v); } toString() { return this.v; } }
const same = (a, b) => a === b || (a != null && b != null && (a instanceof OID || b instanceof OID) && String(a) === String(b));
const clone = (x) => JSON.parse(JSON.stringify(x));
const matches = (doc, f) => Object.keys(f).every(k => {
  if (k === '$or') return f.$or.some(s => matches(doc, s));
  const v = f[k];
  if (v && typeof v === 'object' && !(v instanceof OID)) {
    if ('$exists' in v) return (doc[k] !== undefined) === v.$exists;
    if ('$lte' in v) return doc[k] != null && String(doc[k]) <= String(v.$lte);
    if ('$lt' in v) return doc[k] != null && String(doc[k]) < String(v.$lt);
    if ('$in' in v) return v.$in.indexOf(doc[k]) !== -1;
    return false;
  }
  return same(doc[k], v);
});
const makeCol = (uniq) => { const docs = []; return { docs,
  async insertOne(r) { if (r._id === undefined) r._id = new OID('auto' + Math.random().toString(36).slice(2)); for (const d of docs) { if (same(d._id, r._id)) { const e = new Error('dup'); e.code = 11000; throw e; } for (const u of uniq) if (r[u] !== undefined && d[u] === r[u]) { const e = new Error('dup ' + u); e.code = 11000; throw e; } } docs.push(Object.assign({}, r)); },
  async findOne(f) { const d = docs.find(x => matches(x, f)); return d ? clone(d) : null; },
  find(f) { return { toArray: async () => docs.filter(x => matches(x, f || {})).map(clone) }; },
  async updateOne(f, u) { const d = docs.find(x => matches(x, f)); if (!d) return { matchedCount: 0, modifiedCount: 0 }; Object.assign(d, u.$set || {}); Object.keys(u.$unset || {}).forEach(k => delete d[k]); Object.keys(u.$push || {}).forEach(k => { (d[k] = d[k] || []).push(u.$push[k]); }); return { matchedCount: 1, modifiedCount: 1 }; },
  async countDocuments(f) { return docs.filter(x => matches(x, f || {})).length; },
  async updateMany() { return {}; } }; };
const cols = { orders: makeCol([]), payment_transactions: makeCol([]), manual_payments: makeCol(['open_lock', 'utr_lock']), payment_config: makeCol([]), notification_log: makeCol(['dedupe_key']), audit_log: makeCol([]) };
const fakeDb = { ObjectId: OID, getDB: async () => ({ collection: (n) => cols[n] || (cols[n] = makeCol([])) }),
  async findById(c, id) { const d = cols[c].docs.find(x => same(x._id, id)); return d ? clone(d) : null; },
  async findOne(c, f) { const d = (cols[c] || makeCol([])).docs.find(x => matches(x, f)); return d ? clone(d) : null; },
  async updateById(c, id, set) { const d = cols[c].docs.find(x => same(x._id, id)); if (d) Object.assign(d, set); },
  async count(c, f) { return (cols[c] || makeCol([])).docs.filter(x => matches(x, f || {})).length; },
  normalize(d) { return d ? Object.assign({}, d, { id: String(d._id) }) : d; } };
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const notifier = require('../services/notifier');
let waDown = false;
notifier.setDeps({ mailer: { isConfigured: () => true, async sendMail() { return { sent: true }; } },
  whatsapp: { isConfigured: () => true, async sendTemplate() { if (waDown) throw new Error('down'); return { messages: [{ id: 'w1' }] }; } }, toE164: p => '+91' + p });

// ---- tiny Express stand-in ----
const routes = {};
const app = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() {} };
require('../routes/payflow')(app);
require('../routes/admin/payflow')(app);
require('../routes/admin/payment-verification')(app);
require('../routes/admin/notifications')(app);
require('../routes/admin/fulfilment')(app);
require('../routes/admin/orders')(app);

async function call(key, { params = {}, body = {}, query = {}, file = null, admin = true } = {}) {
  const chain = routes[key]; assert.ok(chain, 'route not registered: ' + key);
  const req = { get: () => 'shop.test', protocol: 'https', params, body, query, file, session: { isAdmin: admin, adminUser: 'kishor', csrfToken: 'tok' }, ip: '1.1.1.1', headers: {} };
  if (!('_csrf' in body)) req.body = Object.assign({ _csrf: 'tok' }, body);
  const out = { rendered: null, redirected: null, status: 200 };
  const res = { locals: { siteUrl: 'https://shop.test', csrfToken: 'tok', settings: new Proxy({ site_name: 'KKA' }, { get: (t, k) => (k in t ? t[k] : 'Hello {name} {order_code}') }) }, render(v, d) { out.rendered = { view: v, data: d }; }, redirect(u) { out.redirected = u; }, status(s) { out.status = s; return this; }, send(t) { out.sent = t; } };
  for (const h of chain) { let called = false; await new Promise((resolve, reject) => { const r = h(req, res, (e) => { called = true; e ? reject(e) : resolve(); }); if (r && r.then) r.then(() => resolve(), reject); else if (!r) setImmediate(() => { if (!called) resolve(); }); }); if (out.rendered || out.redirected || out.sent) break; }
  return out;
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const shot = { buffer: PNG, mimetype: 'image/png', originalname: 's.png' };
const getOrder = async (id = 'o1') => fakeDb.normalize(await fakeDb.findById('orders', id));
const reset = () => { Object.values(cols).forEach(c => { c.docs.length = 0; }); uploaded.length = 0; destroyed.length = 0; waDown = false;
  cols.payment_config.docs.push({ _id: 'upi', value: { notify_events: { advance_instructions: true, payment_submitted: true, payment_verified: true, payment_rejected: true, production_started: true, balance_request: true, final_payment: true, shipped: true, delivered: true }, upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', qr_url: 'https://img/qr.png', advance_mode: 'percent', advance_percent: 50, instructions: 'Pay exactly.' } });
  cols.orders.docs.push({ _id: 'o1', order_code: 'KKA-1', name: 'Asha', email: 'asha@example.com', phone: '9999999999', estimated_price: '2000', status: 'Received', flow_status: 'Awaiting Admin Confirmation' }); };

test('the whole journey through the real routes, with the page data the customer and admin would see', async () => {
  reset();
  // Customer cannot pay before the admin confirms: no payment details are shown.
  let r = await call('POST /pay', { body: { order_code: 'KKA-1', phone: '9999999999' }, admin: false });
  assert.equal(r.rendered.view, 'pay'); assert.equal(r.rendered.data.pay, null);
  assert.equal(r.rendered.data.flow, 'Awaiting Admin Confirmation');

  // Admin confirms.
  r = await call('POST /admin/orders/:id/flow/confirm', { params: { id: 'o1' } });
  assert.match(r.redirected, /ok=Order%20confirmed/);
  assert.equal((await getOrder()).flow_status, 'Advance Payment Pending');
  assert.equal(cols.notification_log.docs.filter(d => d.event === 'advance_instructions').length, 2);

  // Customer sees the exact amount, the UPI ID and the QR code; wrong phone sees nothing.
  r = await call('POST /pay', { body: { order_code: 'KKA-1', phone: '9999999999' }, admin: false });
  assert.equal(r.rendered.data.pay.dueMinor, 100000);
  assert.equal(r.rendered.data.pay.upi_id, 'kishor@okhdfcbank');
  assert.match(r.rendered.data.pay.upiUri, /am=1000\.00/);
  r = await call('POST /pay', { body: { order_code: 'KKA-1', phone: '1111111111' }, admin: false });
  assert.equal(r.rendered.data.order, null);

  // Bad submissions are refused with a clear message and nothing is stored.
  const submit = (extra) => call('POST /pay/submit', Object.assign({ body: { order_code: 'KKA-1', phone: '9999999999', utr: '412345678901' }, file: shot, admin: false }, extra));
  r = await submit({ file: null }); assert.match(r.rendered.data.error, /attach/i);
  r = await submit({ file: { buffer: Buffer.from('not an image'), mimetype: 'image/png' } }); assert.match(r.rendered.data.error, /JPG, PNG or WebP/);
  r = await submit({ file: { buffer: Buffer.alloc(6 * 1024 * 1024, 1), mimetype: 'image/png' } }); assert.match(r.rendered.data.error, /too large/);
  r = await submit({ body: { order_code: 'KKA-1', phone: '9999999999', utr: '12' } }); assert.match(r.rendered.data.error, /UTR/);
  assert.equal(cols.manual_payments.docs.length, 0); assert.equal(uploaded.length, 0);

  // Valid submission.
  r = await submit(); assert.ok(r.rendered.data.success);
  assert.equal((await getOrder()).flow_status, 'Advance Payment Verification');
  assert.equal(uploaded.length, 1);
  assert.equal(cols.manual_payments.docs[0].screenshot_url.startsWith('kka/payment-screenshots/'), true);   // private id, not a public URL

  // Second order with the same UTR is blocked and its orphan upload is deleted.
  cols.orders.docs.push({ _id: 'o2', order_code: 'KKA-2', name: 'B', phone: '8888888888', estimated_price: '500', status: 'Received', flow_status: 'Awaiting Admin Confirmation' });
  await call('POST /admin/orders/:id/flow/confirm', { params: { id: 'o2' } });
  r = await call('POST /pay/submit', { body: { order_code: 'KKA-2', phone: '8888888888', utr: '4123 4567 8901' }, file: shot, admin: false });
  assert.match(r.rendered.data.error, /already been used/);
  assert.equal(destroyed.length, 1);
  assert.equal((await getOrder('o2')).flow_status, 'Advance Payment Pending');

  // Admin queue shows it with a private, signed screenshot link and the customer's details.
  r = await call('GET /admin/payment-verification');
  assert.equal(r.rendered.data.items.length, 1);
  assert.match(r.rendered.data.items[0].screenshot_link, /^https:\/\/signed\.example\//);
  assert.equal(r.rendered.data.items[0].order.name, 'Asha');

  // Not logged in: the whole admin chain is protected (requireAdmin redirects).
  r = await call('GET /admin/payment-verification', { admin: false });
  assert.match(r.redirected || '', /\/admin\/login/);

  // Approve from the queue: amount typed by the admin, identity recorded, redirected back to the queue.
  const pid = cols.manual_payments.docs[0]._id;
  r = await call('POST /admin/orders/:id/flow/verify/:pid', { params: { id: 'o1', pid }, body: { verified_amount: '1000', note: 'seen', back: '/admin/payment-verification' } });
  assert.match(r.redirected, /^\/admin\/payment-verification\?ok=/);
  assert.equal(cols.manual_payments.docs[0].verified_by, 'kishor');
  assert.equal((await getOrder()).flow_status, 'Advance Payment Confirmed');
  // An open redirect target outside /admin/ is ignored.
  r = await call('POST /admin/orders/:id/flow/start-production', { params: { id: 'o1' }, body: { back: 'https://evil.example' } });
  assert.match(r.redirected, /^\/admin\/orders\/o1\/flow\?/);
  assert.equal((await getOrder()).flow_status, 'Artwork in Production');

  r = await call('POST /admin/orders/:id/flow/artwork-completed', { params: { id: 'o1' } });
  assert.equal((await getOrder()).flow_status, 'Artwork Completed');
  r = await call('POST /admin/orders/:id/flow/request-balance', { params: { id: 'o1' } });
  assert.match(r.redirected, /err=/);                       // customer has not approved the artwork yet
  assert.equal((await getOrder()).flow_status, 'Artwork Completed');
  await fakeDb.updateById('orders', 'o1', { final_artwork_image: 'https://x.test/art.jpg', customer_confirmed: true });
  r = await call('POST /admin/orders/:id/flow/request-balance', { params: { id: 'o1' } });
  assert.equal((await getOrder()).flow_status, 'Balance Payment Pending');

  // Customer pays the balance; WhatsApp is down but nothing breaks.
  waDown = true;
  r = await call('POST /pay', { body: { order_code: 'KKA-1', phone: '9999999999' }, admin: false });
  assert.equal(r.rendered.data.pay.dueMinor, 100000); assert.equal(r.rendered.data.pay.stage, 'balance');
  r = await call('POST /pay/submit', { body: { order_code: 'KKA-1', phone: '9999999999', utr: '999999999999' }, file: shot, admin: false });
  assert.ok(r.rendered.data.success);
  const pid2 = cols.manual_payments.docs.find(p => p.stage === 'balance')._id;
  r = await call('POST /admin/orders/:id/flow/verify/:pid', { params: { id: 'o1', pid: pid2 }, body: { verified_amount: '1000' } });
  assert.equal((await getOrder()).flow_status, 'Fully Paid');

  // Notifications page: failed WhatsApp visible, email sent; retry works after recovery.
  r = await call('GET /admin/notifications', { query: { show: 'problems' } });
  assert.ok(r.rendered.data.groups.length >= 1);
  assert.ok(r.rendered.data.groups.every(g => g.email && g.email.status === 'sent' && g.whatsapp.status === 'failed'));
  waDown = false;
  const failedId = r.rendered.data.groups[0].whatsapp._id;
  r = await call('POST /admin/notifications/:id/retry', { params: { id: failedId }, body: { back: '/admin/notifications' } });
  assert.match(r.redirected, /ok=Message%20sent/);
  assert.equal(cols.notification_log.docs.find(d => d._id === failedId).status, 'sent');
  r = await call('POST /admin/notifications/:id/retry', { params: { id: failedId }, body: { back: 'https://evil.example' } });
  assert.match(r.redirected, /^\/admin\/notifications\?err=/);
});

test('admin cannot cancel or ship through the workflow routes out of order', async () => {
  reset();
  let r = await call('POST /admin/orders/:id/flow/start-production', { params: { id: 'o1' } });
  assert.match(r.redirected, /err=/);
  assert.equal((await getOrder()).flow_status, 'Awaiting Admin Confirmation');
  r = await call('POST /admin/orders/:id/flow/request-balance', { params: { id: 'o1' } });
  assert.match(r.redirected, /err=/);
});

test('reject from the queue tells the customer why and lets them resubmit', async () => {
  reset();
  await call('POST /admin/orders/:id/flow/confirm', { params: { id: 'o1' } });
  await call('POST /pay/submit', { body: { order_code: 'KKA-1', phone: '9999999999', utr: '412345678901' }, file: shot, admin: false });
  const pid = cols.manual_payments.docs[0]._id;
  let r = await call('POST /admin/orders/:id/flow/reject/:pid', { params: { id: 'o1', pid }, body: { note: '  ' } });
  assert.match(r.redirected, /err=Please%20write%20a%20reason/);
  r = await call('POST /admin/orders/:id/flow/reject/:pid', { params: { id: 'o1', pid }, body: { note: 'No credit found' } });
  assert.match(r.redirected, /ok=Payment%20rejected/);
  r = await call('POST /pay', { body: { order_code: 'KKA-1', phone: '9999999999' }, admin: false });
  assert.equal(r.rendered.data.flow, 'Payment Rejected');
  assert.equal(r.rendered.data.rejectNote, 'No credit found');
  assert.ok(r.rendered.data.pay);                      // payment details are shown again for resubmission
  r = await call('POST /pay/submit', { body: { order_code: 'KKA-1', phone: '9999999999', utr: '412345678901' }, file: shot, admin: false });
  assert.ok(r.rendered.data.success);
});

test('public pages never receive UPI configuration unless the order is waiting for payment', async () => {
  reset();
  const r = await call('POST /pay', { body: { order_code: 'KKA-1', phone: '9999999999' }, admin: false });
  assert.ok(!JSON.stringify(r.rendered.data).includes('kishor@okhdfcbank'));
});

test('cancel then refund moves the order through Order Cancelled -> Refund Initiated -> Refund Completed, using the ledger', async () => {
  reset();
  await call('POST /admin/orders/:id/flow/confirm', { params: { id: 'o1' } });
  await call('POST /pay/submit', { body: { order_code: 'KKA-1', phone: '9999999999', utr: '412345678901' }, file: shot, admin: false });
  await call('POST /admin/orders/:id/flow/verify/:pid', { params: { id: 'o1', pid: cols.manual_payments.docs[0]._id }, body: { verified_amount: '1000' } });
  assert.equal((await getOrder()).flow_status, 'Advance Payment Confirmed');

  let r = await call('POST /admin/orders/cancel', { body: { order_code: 'KKA-1', reason: 'Customer changed mind' } });
  assert.match(r.redirected, /cancelled/i);
  assert.equal((await getOrder()).flow_status, 'Order Cancelled');
  const rr = cols.refund_requests.docs[0];
  assert.ok(rr.amount_minor > 0 && rr.amount_minor <= 100000);

  await call('POST /admin/refund-requests/:id/approve', { params: { id: String(rr._id) } });
  assert.equal((await getOrder()).flow_status, 'Refund Initiated');
  r = await call('POST /admin/refund-requests/:id/processed', { params: { id: String(rr._id) }, body: { provider_refund_id: 'UTR998877665544' } });
  assert.equal((await getOrder()).flow_status, 'Refund Completed');
  const refunds = cols.payment_transactions.docs.filter(d => d.type === 'refund');
  assert.equal(refunds.length, 1); assert.equal(refunds[0].provider, 'upi_manual');
  // the original payment record is untouched
  assert.equal(cols.payment_transactions.docs.filter(d => d.type === 'payment').length, 1);
});

test('an order that is already packed cannot be cancelled through the workflow (it is a claim, not a cancellation)', async () => {
  reset();
  cols.orders.docs[0].flow_status = 'Packing';
  const r = await call('POST /admin/orders/cancel', { body: { order_code: 'KKA-1', reason: 'x' } });
  assert.match(decodeURIComponent(r.redirected), /cannot move from "Packing"/);
  assert.equal((await getOrder()).flow_status, 'Packing');
  assert.equal((cols.refund_requests || { docs: [] }).docs.length, 0);
});

const addLedger = (minor) => cols.payment_transactions.docs.push({ _id: 'txn_' + Math.random(), type: 'payment', provider: 'upi_manual', stage: 'advance', order_id: 'o1', order_code: 'KKA-1', amount_minor: minor });

test('dispatch: packing/shipping are blocked until the full amount is verified, then work and notify both channels', async () => {
  reset();
  Object.assign(cols.orders.docs[0], { flow_status: 'Fully Paid', status: 'Completed', qc_passed: true });
  addLedger(100000);                                                   // only half of the 2,000 order is verified

  let r = await call('POST /admin/orders/:id/packing', { params: { id: 'o1' } });
  assert.match(decodeURIComponent(r.redirected), /full payment/i);
  assert.equal((await getOrder()).flow_status, 'Fully Paid');          // unchanged
  assert.notEqual((await getOrder()).status, 'Packing');

  addLedger(100000);                                                   // now fully verified
  r = await call('POST /admin/orders/:id/packing', { params: { id: 'o1' } });
  assert.equal((await getOrder()).flow_status, 'Packing');

  r = await call('POST /admin/orders/:id/tracking', { params: { id: 'o1' }, body: { courier_name: 'DTDC', tracking_number: 'D123', tracking_url: '' } });
  let o = await getOrder();
  assert.equal(o.flow_status, 'Shipped'); assert.equal(o.status, 'Shipped'); assert.equal(o.courier_name, 'DTDC');
  const shipped = cols.notification_log.docs.filter(d => d.event === 'shipped');
  assert.deepEqual(shipped.map(d => d.channel).sort(), ['email', 'whatsapp']);
  assert.ok(shipped.every(d => d.status === 'sent'));
  assert.ok(shipped.find(d => d.channel === 'email').payload.html.includes('D123'));

  r = await call('POST /admin/orders/:id/delivered', { params: { id: 'o1' } });
  o = await getOrder();
  assert.equal(o.flow_status, 'Delivered'); assert.equal(o.status, 'Delivered');
  assert.equal(cols.notification_log.docs.filter(d => d.event === 'delivered').length, 2);
  // no duplicate generic "status update" messages were created for workflow orders
  assert.equal(cols.notification_log.docs.filter(d => d.event === 'status_update').length, 0);
});

test('the Orders-page status dropdown cannot skip the workflow for UPI orders', async () => {
  reset();
  Object.assign(cols.orders.docs[0], { flow_status: 'Artwork in Production', status: 'In Progress', qc_passed: true });
  addLedger(100000);
  let r = await call('POST /admin/orders/:id/status', { params: { id: 'o1' }, body: { status: 'Shipped' } });
  assert.match(decodeURIComponent(r.redirected), /cannot move from "Artwork in Production" to "Shipped"/);
  r = await call('POST /admin/orders/:id/status', { params: { id: 'o1' }, body: { status: 'Completed' } });
  assert.match(decodeURIComponent(r.redirected), /Use the buttons/);
  assert.equal((await getOrder()).flow_status, 'Artwork in Production');
  assert.equal((await getOrder()).status, 'In Progress');
});

test('the old Razorpay request/mark-paid buttons are blocked for UPI orders', async () => {
  reset();
  for (const key of ['GET /admin/orders/:id/advance', 'POST /admin/orders/:id/advance', 'POST /admin/orders/:id/advance-paid', 'GET /admin/orders/:id/balance', 'POST /admin/orders/:id/balance', 'POST /admin/orders/:id/balance-paid']) {
    const r = await call(key, { params: { id: 'o1' }, body: { amount: '100', payment_link: 'https://x' } });
    assert.match(r.redirected || '', /\/admin\/orders\/o1\/flow\?err=/, key);
  }
  assert.equal((await getOrder()).flow_status, 'Awaiting Admin Confirmation');
  assert.ok(!(await getOrder()).advance_paid);
});

test('orders created before this workflow keep their old behaviour', async () => {
  reset();
  Object.assign(cols.orders.docs[0], { status: 'Packing', qc_passed: true }); delete cols.orders.docs[0].flow_status;
  await call('POST /admin/orders/:id/shipped', { params: { id: 'o1' } });
  assert.equal((await getOrder()).status, 'Shipped');
  assert.equal(cols.notification_log.docs.length, 0);                  // legacy path sends its own email, not the new log
});
