// Invoices: the artist can see an order's invoice and send it to the customer, and the customer can open it from the link.
//  - the private link (made and checked here, no login), the money lines, the WhatsApp chat link
//  - the invoice email (wording, escaping, every payment state) and what the artist is told after pressing "Email invoice"
//  - the REAL route code (admin invoice page, email button, public link, customer's own invoice) against a pretend database
//  - the invoice page in its three forms: customer, private link, artist (with the "send" box)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.SESSION_SECRET = 'a-long-test-secret-for-invoice-links-0123456789';
delete process.env.BREVO_API_KEY; delete process.env.SMTP_HOST;

// ---- stand-in libraries that are not installed in the test sandbox ----
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload() { return { secure_url: 'https://x/y.jpg' }; }, async destroy() {} }, url() {} } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(),
  express: { json: () => (q, r, n) => n() },
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  bcryptjs: { hash: async () => 'h', compare: async () => false, hashSync: () => 'h', compareSync: () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

// ---- a pretend database ----
class OID { constructor(v) { this.v = String(v); } toString() { return this.v; } }
const same = (a, b) => a === b || (a != null && b != null && (a instanceof OID || b instanceof OID) && String(a) === String(b));
const clone = (x) => JSON.parse(JSON.stringify(x));
const matches = (doc, f) => Object.keys(f).every((k) => {
  if (k === '$or') return f.$or.some((s) => matches(doc, s));
  const v = f[k];
  if (v && typeof v === 'object' && !(v instanceof OID)) {
    if ('$exists' in v) return (doc[k] !== undefined) === v.$exists;
    if ('$lte' in v) return doc[k] != null && String(doc[k]) <= String(v.$lte);
    if ('$in' in v) return v.$in.indexOf(doc[k]) !== -1;
    return false;
  }
  return same(doc[k], v);
});
const makeCol = (uniq) => { const docs = []; return { docs,
  async insertOne(r) { if (r._id === undefined) r._id = new OID('auto' + Math.random().toString(36).slice(2)); for (const d of docs) { if (same(d._id, r._id)) { const e = new Error('dup'); e.code = 11000; throw e; } for (const u of (uniq || [])) if (r[u] !== undefined && d[u] === r[u]) { const e = new Error('dup ' + u); e.code = 11000; throw e; } } docs.push(Object.assign({}, r)); return { insertedId: r._id }; },
  async findOne(f) { const d = docs.find((x) => matches(x, f)); return d ? clone(d) : null; },
  find(f) { return { toArray: async () => docs.filter((x) => matches(x, f || {})).map(clone) }; },
  async updateOne(f, u) { const d = docs.find((x) => matches(x, f)); if (!d) return { matchedCount: 0, modifiedCount: 0 }; Object.assign(d, u.$set || {}); return { matchedCount: 1, modifiedCount: 1 }; },
  async countDocuments(f) { return docs.filter((x) => matches(x, f || {})).length; },
  async updateMany() { return {}; } }; };
const cols = {};
const col = (n) => cols[n] || (cols[n] = makeCol(n === 'notification_log' ? ['dedupe_key'] : []));
const fakeDb = {
  ObjectId: OID,
  getDB: async () => ({ collection: col }),
  async findById(c, id) { const d = col(c).docs.find((x) => same(x._id, id)); return d ? clone(d) : null; },
  async findOne(c, f) { const d = col(c).docs.find((x) => matches(x, f)); return d ? clone(d) : null; },
  async find(c, f) { return col(c).docs.filter((x) => matches(x, f || {})).map(clone); },
  async updateById(c, id, set) { const d = col(c).docs.find((x) => same(x._id, id)); if (d) Object.assign(d, set); },
  async insertOne(c, doc) { const row = Object.assign({ _id: 'n' + col(c).docs.length }, doc, { created_at: new Date().toISOString() }); col(c).docs.push(row); return Object.assign({}, row, { id: row._id }); },
  async count(c, f) { return col(c).docs.filter((x) => matches(x, f || {})).length; },
  async getAllSettings() { return {}; },
  normalize(d) { return Array.isArray(d) ? d.map((x) => fakeDb.normalize(x)) : (d ? Object.assign({}, d, { id: String(d._id) }) : d); }
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const notifier = require('../services/notifier');
const messages = require('../services/messages');
const inv = require('../services/invoice');

// The mail and WhatsApp services: record what was asked, and let each test decide what happens.
const sentMail = []; const waCalls = [];
let mailMode = 'ok';                       // ok | not_configured | fail
notifier.setDeps({
  mailer: { isConfigured: () => mailMode !== 'not_configured', async sendMail(m) { if (mailMode === 'fail') return { error: 'Brevo API error (401): key rejected' }; sentMail.push(m); return { sent: true }; } },
  whatsapp: { isConfigured: () => true, async sendTemplate(m) { waCalls.push(m); return { messages: [{ id: 'w' }] }; } },
  toE164: (p) => '+91' + p
});

// ---- the real route files, on a tiny Express stand-in ----
const routes = {};
const app = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() {} };
require('../routes/admin/orders')(app);
require('../routes/orders')(app);
require('../routes/account')(app);

const SITE = { site_name: 'Test Arts', contact_email: 'hello@test.example', contact_phone: '+91 98000 00000' };
async function call(key, { params = {}, body = {}, query = {}, admin = false, customerId = null } = {}) {
  const chain = routes[key]; assert.ok(chain, 'route not registered: ' + key);
  const req = { get: () => 'shop.test', protocol: 'https', params, body: Object.assign({ _csrf: 'tok' }, body), query, session: { isAdmin: admin, adminUser: 'kishor', customerId, csrfToken: 'tok' }, ip: '1.1.1.1', headers: {}, originalUrl: key };
  const out = { rendered: null, redirected: null, status: 200, headers: {} };
  const res = { locals: { siteUrl: 'https://shop.test', csrfToken: 'tok', settings: SITE },
    render(v, d) { out.rendered = { view: v, data: d }; return res; }, redirect(u) { out.redirected = u; return res; },
    status(s) { out.status = s; return res; }, send(t) { out.sent = t; return res; }, set(h) { Object.assign(out.headers, h); return res; } };
  for (const h of chain) {
    let called = false;
    await new Promise((resolve, reject) => { const r = h(req, res, (e) => { called = true; e ? reject(e) : resolve(); }); if (r && typeof r.then === 'function') r.then(() => resolve(), reject); else setImmediate(() => { if (!called) resolve(); }); });
    if (out.rendered || out.redirected || out.sent) break;
  }
  return out;
}

const FIXED_NOW = Date.parse('2026-12-07T09:00:00Z');
const realNow = Date.now;
function reset() {
  Object.keys(cols).forEach((k) => delete cols[k]);
  sentMail.length = 0; waCalls.length = 0; mailMode = 'ok'; Date.now = () => FIXED_NOW;
  delete process.env.BREVO_API_KEY;
  col('payment_config').docs.push({ _id: 'upi', value: { notify_events: { advance_instructions: true, payment_verified: true }, upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts' } });
  col('orders').docs.push(
    { _id: 'o1', order_code: 'KKA-840217-ZH91E', name: 'Asha <b>Rao</b>', email: 'asha@example.com', phone: '98765 43210', created_at: '2026-12-01T10:00:00Z', status: 'Customer Confirmed', art_type: 'Graphite Pencil Art', size: 'A3', estimated_price: '2500', customer_id: 'c1', address_line: '12 MG Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', country: 'India' },
    { _id: 'o2', order_code: 'KKA-111111-AAAAA', name: 'Guest Buyer', phone: '', created_at: '2026-12-02T10:00:00Z', status: 'Received', art_type: 'Colour Portrait', size: 'A4', estimated_price: '1800' });
  col('payment_transactions').docs.push({ _id: 't1', type: 'payment', order_id: 'o1', amount_minor: 125000, created_at: '2026-12-03T10:00:00Z' });
}
test.afterEach(() => { Date.now = realNow; });

// ============================================================ the private link
test('the invoice link: same order, same link; another order, another link; any change breaks it', () => {
  const a = { id: 'o1', order_code: 'KKA-1' }, b = { id: 'o2', order_code: 'KKA-2' };
  const t = inv.tokenFor(a);
  assert.match(t, /^[0-9a-f]{32}$/);
  assert.equal(inv.tokenFor(a), t, 'stable');
  assert.notEqual(inv.tokenFor(b), t);
  assert.notEqual(inv.tokenFor({ id: 'o1', order_code: 'KKA-9' }), t, 'the order code is part of it');
  assert.ok(inv.isValidToken(a, t));
  for (const bad of ['', null, undefined, t.slice(1), t + '0', t.toUpperCase(), 'é'.repeat(32), '0'.repeat(32), inv.tokenFor(b), '../etc/passwd']) assert.equal(inv.isValidToken(a, bad), false, JSON.stringify(bad));
  assert.equal(inv.isValidToken({}, t), false); assert.equal(inv.isValidToken(null, t), false);
  // An order with no id or no code has no link at all, and an empty link must never open anything.
  assert.equal(inv.tokenFor({ id: 'o1' }), ''); assert.equal(inv.tokenFor({ order_code: 'K' }), ''); assert.equal(inv.tokenFor(null), '');
  for (const none of [{}, { id: 'o1' }, { order_code: 'K' }, null]) assert.equal(inv.isValidToken(none, ''), false, JSON.stringify(none));
  const old = process.env.SESSION_SECRET; process.env.SESSION_SECRET = 'another-secret-another-secret-another-secret!!';
  try { assert.notEqual(inv.tokenFor(a), t, 'changing the secret changes every link'); assert.equal(inv.isValidToken(a, t), false); } finally { process.env.SESSION_SECRET = old; }
});

test('the invoice link address', () => {
  const o = { id: 'o1', order_code: 'KKA-840217-ZH91E' };
  assert.equal(inv.publicPath(o), '/invoice/KKA-840217-ZH91E/' + inv.tokenFor(o));
  assert.equal(inv.publicUrl(o, 'https://shop.test/'), 'https://shop.test/invoice/KKA-840217-ZH91E/' + inv.tokenFor(o));
  assert.equal(inv.publicUrl(o, 'https://shop.test'), inv.publicUrl(o, 'https://shop.test///'));
  assert.ok(inv.publicPath({ id: 'x', order_code: 'A B/C' }).startsWith('/invoice/A%20B%2FC/'), 'odd characters are encoded');
});

// ============================================================ money and sending helpers
test('money: received, still due, cancelled, and the same rule as the Orders page', () => {
  assert.deepEqual(inv.money({ estimated_price: '2500', status: 'Received' }, { paid: 125000, refunded: 0 }), { total: 2500, received: 1250, due: 1250, cancelled: false });
  assert.deepEqual(inv.money({ estimated_price: '2500', status: 'Delivered' }, { paid: 250000, refunded: 0 }), { total: 2500, received: 2500, due: 0, cancelled: false });
  assert.equal(inv.money({ estimated_price: '2500', status: 'Delivered' }, { paid: 300000, refunded: 0 }).due, 0, 'overpaid is not "due"');
  assert.deepEqual(inv.money({ estimated_price: '2500', status: 'Cancelled' }, null), { total: 2500, received: 0, due: 0, cancelled: true });
  assert.equal(inv.money({ estimated_price: '2500', status: 'Cancelled' }, { paid: 100000, refunded: 100000 }).received, 0, 'a refund is taken off');
  // Older orders only have the "advance paid / balance paid" ticks and no ledger rows.
  assert.equal(inv.money({ estimated_price: '2000', status: 'In Progress', advance_amount: '1000', advance_paid: true }, null).received, 1000);
  assert.deepEqual(inv.money({ status: 'Received' }, null), { total: 0, received: 0, due: 0, cancelled: false });
  assert.deepEqual(inv.money(null, null), { total: 0, received: 0, due: 0, cancelled: false });
  const dash = require('../services/dashboard'); const o = { estimated_price: '999.5', status: 'Received', advance_amount: '400', advance_paid: true };
  assert.equal(inv.money(o, { paid: 10000, refunded: 0 }).due, dash.moneyOf(o, { paid: 10000, refunded: 0 }).toCollect);
  assert.equal(inv.toMinor(2499.5), 249950); assert.equal(inv.toMinor('abc'), 0); assert.equal(inv.toMinor(0.1 + 0.2), 30);
});

test('the WhatsApp chat link: right number, ready-written message that holds the invoice link', () => {
  const o = { phone: '98765 43210', name: 'Asha Rao', order_code: 'KKA-1' };
  const link = inv.whatsappLink(o, 'https://shop.test/invoice/KKA-1/abc', 'Test Arts');
  assert.ok(link.startsWith('https://wa.me/919876543210?text='), link);
  const text = decodeURIComponent(link.split('?text=')[1]);
  assert.equal(text, 'Hi Asha, here is your invoice for order KKA-1 from Test Arts: https://shop.test/invoice/KKA-1/abc');
  assert.ok(inv.whatsappLink({ phone: '+44 7911 123456', name: 'Tom' , order_code: 'K'}, 'u', 's').startsWith('https://wa.me/447911123456?text='), 'other countries keep their own code');
  assert.ok(inv.whatsappLink({ phone: '919876543210', name: '', order_code: 'K' }, 'u', '').includes(encodeURIComponent('Hi there,')), 'no name: "Hi there"');
  for (const none of ['', '   ', null, undefined, 'abc']) assert.equal(inv.whatsappLink({ phone: none, name: 'A', order_code: 'K' }, 'u', 's'), '', JSON.stringify(none));
  assert.equal(inv.whatsappLink(null, 'u', 's'), '');
  assert.ok(!/[ \n]/.test(link), 'one clean address');
});

test('the list of sent invoices: newest first, only invoice emails, at most five, with the reason when it did not go', () => {
  const rows = [{ event: 'invoice', channel: 'email', status: 'sent', to: 'a@b.c', created_at: '2026-12-05T10:00:00Z' },
    { event: 'shipped', channel: 'email', status: 'sent', to: 'other-message@b.c', created_at: '2026-12-06T10:00:00Z' },
    { event: 'invoice', channel: 'email', status: 'failed', to: 'a@b.c', last_error: 'Brevo said no', created_at: '2026-12-06T12:00:00Z' },
    { event: 'invoice', channel: 'whatsapp', status: 'sent', to: '+91', created_at: '2026-12-07T10:00:00Z' }];
  for (let i = 0; i < 6; i++) rows.push({ event: 'invoice', channel: 'email', status: 'sent', to: 'x@y.z', created_at: '2026-11-0' + (i + 1) + 'T10:00:00Z' });
  const h = inv.historyOf(rows);
  assert.equal(h.length, 5);
  assert.deepEqual([h[0].status, h[0].label, h[0].error], ['failed', 'Failed', 'Brevo said no']);
  assert.equal(h[1].status, 'sent'); assert.equal(h[1].error, '');
  assert.ok(!h.some((x) => x.to === 'other-message@b.c'), 'a "shipped" email is not an invoice');
  assert.equal(h[1].when, '05 Dec 2026, 3:30 pm', 'the second line is the earlier invoice, not the "shipped" email');
  assert.match(h[0].when, /^06 Dec 2026, 5:30 pm$/, 'shown in India time');
  assert.deepEqual(inv.historyOf(null), []);
});

test('what the invoice email is given: the same figures as the invoice page, the date in India time, no loose ends', () => {
  const o = { id: 'o1', order_code: 'KKA-1', name: 'Asha', art_type: 'Graphite', size: 'A3', created_at: '2026-12-01T20:00:00Z', estimated_price: '2500', status: 'Received' };
  const c = inv.emailContext(o, { money: inv.money(o, { paid: 100000, refunded: 0 }), url: 'https://shop.test/i', siteName: 'Test Arts', contactEmail: 'hello@test.example', contactPhone: '+91 98' });
  assert.deepEqual([c.totalMinor, c.receivedMinor, c.dueMinor, c.cancelled], [250000, 100000, 150000, false], 'total, received and still due are three different things');
  assert.equal(c.orderDate, '02 Dec 2026', 'after midnight in India it is already the next day');
  assert.deepEqual([c.orderCode, c.name, c.siteName, c.invoiceUrl, c.item, c.contact], ['KKA-1', 'Asha', 'Test Arts', 'https://shop.test/i', 'Graphite · A3', '+91 98 · hello@test.example']);
  assert.equal(inv.emailContext(Object.assign({}, o, { status: 'Cancelled' }), { url: 'u' }).cancelled, true);
  const bare = inv.emailContext({ id: 'o2', order_code: 'K2', name: 'B', created_at: '2026-12-01T10:00:00Z', estimated_price: '1800', status: 'Received' }, { url: 'u' });
  assert.deepEqual([bare.item, bare.contact, bare.totalMinor, bare.receivedMinor, bare.dueMinor], ['', '', 180000, 0, 180000], 'no payments yet: all of it is still due');
});

test('what the artist is told after pressing "Email invoice"', () => {
  assert.deepEqual(inv.emailOutcome('sent', 'a@b.c'), { ok: true, text: 'Invoice emailed to a@b.c.' });
  assert.equal(inv.emailOutcome('duplicate', 'a@b.c').ok, true);
  for (const bad of ['not_configured', 'no_recipient', 'failed', undefined, 'weird']) { const o = inv.emailOutcome(bad, 'a@b.c'); assert.equal(o.ok, false, String(bad)); assert.ok(o.text.length > 20); }
  assert.match(inv.emailOutcome('not_configured').text, /not set up/);
  assert.match(inv.emailOutcome('failed').text, /customer has not received it/);
});

// ============================================================ the email
const ctxFor = (extra) => Object.assign({ orderCode: 'KKA-1', name: 'Asha', siteName: 'Test Arts', invoiceUrl: 'https://shop.test/invoice/KKA-1/abc', orderDate: '01 Dec 2026', item: 'Graphite · A3', totalMinor: 250000, receivedMinor: 125000, dueMinor: 125000, cancelled: false, contact: '+91 98000 00000 · hello@test.example' }, extra || {});

test('the invoice email: subject, link, amounts, and no WhatsApp message', () => {
  const m = messages.buildMessage('invoice', ctxFor());
  assert.equal(m.email.subject, 'Your invoice for order KKA-1');
  assert.equal(m.whatsapp, null);
  const h = m.email.html;
  for (const t of ['Hi Asha', 'KKA-1', '01 Dec 2026', 'Graphite · A3', '₹2,500.00', '₹1,250.00', 'Balance due', 'View your invoice', 'href="https://shop.test/invoice/KKA-1/abc"', 'Questions? +91 98000 00000 · hello@test.example', 'Test Arts']) assert.ok(h.includes(t), t);
  assert.ok(!messages.EVENTS.includes('invoice'), 'not one of the automatic messages that can be switched on or off');
});

test('the invoice email in every payment state', () => {
  const html = (x) => messages.buildMessage('invoice', ctxFor(x)).email.html;
  const paid = html({ receivedMinor: 250000, dueMinor: 0 });
  assert.ok(paid.includes('Paid in full') && !paid.includes('Balance due'));
  const cancelled = html({ cancelled: true, receivedMinor: 0, dueMinor: 0 });
  assert.ok(cancelled.includes('Order cancelled') && !cancelled.includes('Paid in full') && !cancelled.includes('Balance due'));
  const quote = html({ totalMinor: 0, receivedMinor: 0, dueMinor: 0 });
  assert.ok(quote.includes('To be confirmed') && !quote.includes('Received so far') && !quote.includes('Paid in full'));
  const noLink = html({ invoiceUrl: '', contact: '' });
  assert.ok(!noLink.includes('View your invoice') && !noLink.includes('Questions?'));
});

test('the invoice email cannot be used to inject HTML (names and addresses come from customers)', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const h = messages.buildMessage('invoice', ctxFor({ name: evil, item: evil, orderCode: evil, orderDate: evil, contact: evil, siteName: evil, invoiceUrl: 'https://shop.test/x?a="><script>' })).email.html;
  assert.ok(!/<img|<script/i.test(h), h);
  assert.ok(h.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

// ============================================================ the real routes
const hasRow = (event, channel) => col('notification_log').docs.filter((d) => d.event === event && d.channel === channel);

test('admin invoice page: needs the admin login, shows the invoice with the send tools', async () => {
  reset();
  let r = await call('GET /admin/orders/:id/invoice', { params: { id: 'o1' }, admin: false });
  assert.match(r.redirected, /\/admin\/login/); assert.equal(r.rendered, null);

  r = await call('GET /admin/orders/:id/invoice', { params: { id: 'o1' }, admin: true });
  assert.equal(r.rendered.view, 'account/invoice');
  const d = r.rendered.data; const url = inv.publicUrl({ id: 'o1', order_code: 'KKA-840217-ZH91E' }, 'https://shop.test');
  assert.equal(d.mode, 'admin'); assert.equal(d.order.order_code, 'KKA-840217-ZH91E');
  assert.deepEqual(d.money, { total: 2500, received: 1250, due: 1250, cancelled: false });
  assert.equal(d.adminTools.email, 'asha@example.com'); assert.equal(d.adminTools.linkUrl, url);
  assert.equal(d.adminTools.csrfToken, 'tok'); assert.equal(d.adminTools.emailReady, false);
  assert.ok(d.adminTools.waUrl.startsWith('https://wa.me/919876543210?text='));
  assert.ok(decodeURIComponent(d.adminTools.waUrl).includes(url), 'the WhatsApp message holds the same private link');
  assert.deepEqual(d.adminTools.history, []);

  // An order with no email and no phone: the tools say so instead of showing dead buttons.
  r = await call('GET /admin/orders/:id/invoice', { params: { id: 'o2' }, admin: true });
  assert.equal(r.rendered.data.adminTools.email, ''); assert.equal(r.rendered.data.adminTools.waUrl, '');
  assert.ok(r.rendered.data.adminTools.linkUrl.startsWith('https://shop.test/invoice/KKA-111111-AAAAA/'), 'the link still works');

  // Unknown or broken order ids go back to the list; messages from the redirect are shown but cut short.
  r = await call('GET /admin/orders/:id/invoice', { params: { id: 'nope' }, admin: true }); assert.equal(r.redirected, '/admin/orders');
  r = await call('GET /admin/orders/:id/invoice', { params: { id: 'o1' }, query: { ok: 'x'.repeat(900), err: 'bad' }, admin: true });
  assert.equal(r.rendered.data.adminTools.ok.length, 300); assert.equal(r.rendered.data.adminTools.err, 'bad');
  process.env.BREVO_API_KEY = 'k';
  r = await call('GET /admin/orders/:id/invoice', { params: { id: 'o1' }, admin: true });
  assert.equal(r.rendered.data.adminTools.emailReady, true);
});

test('the artist\'s invoice page still opens when the list of sent invoices cannot be read', async () => {
  reset();
  const realList = notifier.listForOrder, realErr = console.error, logged = [];
  notifier.listForOrder = async () => { throw new Error('database is down'); };
  console.error = (...a) => { logged.push(a.join(' ')); };
  try {
    const r = await call('GET /admin/orders/:id/invoice', { params: { id: 'o1' }, admin: true });
    assert.equal(r.rendered.view, 'account/invoice'); assert.deepEqual(r.rendered.data.adminTools.history, []);
    assert.ok(logged.some((l) => /could not read the list of sent invoices/.test(l)), 'the reason goes to the server log');
  } finally { notifier.listForOrder = realList; console.error = realErr; }
});

test('"Email invoice": sends one email to the customer, records it, and tells the artist', async () => {
  reset();
  const r = await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o1' }, admin: true });
  assert.equal(r.redirected, '/admin/orders/o1/invoice?ok=' + encodeURIComponent('Invoice emailed to asha@example.com.'));
  assert.equal(sentMail.length, 1);
  const mail = sentMail[0];
  assert.equal(mail.to, 'asha@example.com'); assert.equal(mail.subject, 'Your invoice for order KKA-840217-ZH91E');
  const url = inv.publicUrl({ id: 'o1', order_code: 'KKA-840217-ZH91E' }, 'https://shop.test');
  assert.ok(mail.html.includes('href="' + url + '"'), 'the email holds the private link');
  const cell = (label) => { const m = new RegExp(label + '</td><td[^>]*><b>([^<]*)</b>').exec(mail.html); return m && m[1]; };
  assert.deepEqual([cell('Order total'), cell('Received so far'), cell('Balance due')], ['₹2,500.00', '₹1,250.00', '₹1,250.00'], 'the same figures as the invoice page');
  for (const t of ['Test Arts', 'Hi Asha &lt;b&gt;Rao&lt;/b&gt;']) assert.ok(mail.html.includes(t), t);
  assert.ok(!mail.html.includes('<b>Rao</b>'), 'the customer name is escaped');
  // Recorded in Message Delivery as "Invoice emailed", email only.
  const rows = hasRow('invoice', 'email'); assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'sent'); assert.equal(rows[0].to, 'asha@example.com'); assert.equal(rows[0].order_code, 'KKA-840217-ZH91E');
  assert.equal(hasRow('invoice', 'whatsapp').length, 0, 'no WhatsApp row, so nothing shows as failed');
  assert.equal(waCalls.length, 0, 'the WhatsApp service was never asked');
  // Activity log and the customer's own notification list.
  assert.ok(col('audit_log').docs.some((a) => a.action === 'order.invoice_emailed' && a.entity_id === 'o1' && a.details.result === 'sent'));
  const note = col('notifications').docs.find((n) => n.customer_id === 'c1');
  assert.ok(note && note.link === '/account/invoice/o1' && /KKA-840217-ZH91E/.test(note.message) && note.read === false);
  // The page now lists it.
  const page = await call('GET /admin/orders/:id/invoice', { params: { id: 'o1' }, admin: true });
  assert.equal(page.rendered.data.adminTools.history.length, 1); assert.equal(page.rendered.data.adminTools.history[0].label, 'Sent');
});

test('"Email invoice" works even when the automatic messages are switched off, and a guest order gets no account notification', async () => {
  reset();
  col('payment_config').docs[0].value.notify_events = { advance_instructions: false, payment_verified: false, shipped: false, delivered: false };
  col('orders').docs.push({ _id: 'o3', order_code: 'KKA-333333-CCCCC', name: 'Guest', email: 'guest@example.com', phone: '9000000000', created_at: '2026-12-02T10:00:00Z', status: 'Received', art_type: 'Pencil', size: 'A4', estimated_price: '1000' });
  const r = await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o3' }, admin: true });
  assert.match(r.redirected, /\?ok=/); assert.equal(sentMail.length, 1);
  assert.equal(col('notifications').docs.length, 0, 'no account, no notification');
});

test('"Email invoice": every way it can go wrong is said plainly, and nothing is shown as sent', async () => {
  reset();
  const errOf = (r) => decodeURIComponent((/\?err=(.*)$/.exec(r.redirected) || [])[1] || '');
  // Email not set up.
  mailMode = 'not_configured';
  let r = await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o1' }, admin: true });
  assert.match(errOf(r), /email is not set up/); assert.equal(sentMail.length, 0);
  assert.equal(hasRow('invoice', 'email')[0].status, 'not_configured');
  // The email service refuses it.
  reset(); mailMode = 'fail';
  r = await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o1' }, admin: true });
  assert.match(errOf(r), /customer has not received it/);
  assert.equal(hasRow('invoice', 'email')[0].status, 'failed');
  assert.equal(col('notifications').docs.length, 0, 'the customer is not told it was sent');
  assert.equal(col('audit_log').docs.find((a) => a.action === 'order.invoice_emailed').details.result, 'failed');
  const page = await call('GET /admin/orders/:id/invoice', { params: { id: 'o1' }, admin: true });
  assert.equal(page.rendered.data.adminTools.history[0].label, 'Failed'); assert.match(page.rendered.data.adminTools.history[0].error, /key rejected/);
  // No email address on the order: nothing is attempted.
  reset();
  r = await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o2' }, admin: true });
  assert.match(errOf(r), /no email address/); assert.equal(sentMail.length, 0); assert.equal(hasRow('invoice', 'email').length, 0);
  // An order that does not exist, and a visitor who is not the admin.
  r = await call('POST /admin/orders/:id/invoice/email', { params: { id: 'zzz' }, admin: true }); assert.equal(r.redirected, '/admin/orders');
  r = await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o1' }, admin: false });
  assert.match(r.redirected, /\/admin\/login/); assert.equal(sentMail.length, 0);
});

test('"Email invoice": a double-click sends it once; pressing it again later sends it again', async () => {
  reset();
  await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o1' }, admin: true });
  const second = await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o1' }, admin: true });
  assert.equal(sentMail.length, 1, 'one email');
  assert.match(decodeURIComponent(second.redirected), /\?ok=This invoice was just emailed/);
  assert.equal(hasRow('invoice', 'email').length, 1);
  Date.now = () => FIXED_NOW + 5 * 60 * 1000;   // five minutes later: the artist chose to send it again
  await call('POST /admin/orders/:id/invoice/email', { params: { id: 'o1' }, admin: true });
  assert.equal(sentMail.length, 2); assert.equal(hasRow('invoice', 'email').length, 2);
});

test('the customer\'s private link: opens the invoice with no login, and nothing else opens it', async () => {
  reset();
  const good = inv.tokenFor({ id: 'o1', order_code: 'KKA-840217-ZH91E' });
  let r = await call('GET /invoice/:code/:token', { params: { code: 'KKA-840217-ZH91E', token: good } });
  assert.equal(r.status, 200); assert.equal(r.rendered.view, 'account/invoice');
  assert.equal(r.rendered.data.mode, 'public'); assert.equal(r.rendered.data.order.name, 'Asha <b>Rao</b>');
  assert.deepEqual(r.rendered.data.money, { total: 2500, received: 1250, due: 1250, cancelled: false });
  assert.equal(r.rendered.data.adminTools, undefined, 'the customer never gets the send tools');
  assert.equal(r.headers['Cache-Control'], 'private, no-store'); assert.match(r.headers['X-Robots-Tag'], /noindex/);
  const wrong = [['KKA-840217-ZH91E', 'a'.repeat(32)], ['KKA-840217-ZH91E', ''], ['KKA-840217-ZH91E', good.slice(0, 31)], ['KKA-840217-ZH91E', 'é'.repeat(32)],
    ['KKA-111111-AAAAA', good], ['KKA-NOPE', good], ['', good], ['x'.repeat(500), good]];
  for (const [code, token] of wrong) {
    r = await call('GET /invoice/:code/:token', { params: { code, token } });
    assert.equal(r.status, 404, code + ' / ' + token); assert.equal(r.rendered.view, '404'); assert.equal(r.rendered.data, undefined);
  }
});

test('the customer\'s own invoice (logged in) keeps working, with the money lines, and still only for their own orders', async () => {
  reset();
  let r = await call('GET /account/invoice/:id', { params: { id: 'o1' }, customerId: 'c1' });
  assert.equal(r.rendered.view, 'account/invoice'); assert.equal(r.rendered.data.mode, 'customer');
  assert.equal(r.rendered.data.money.due, 1250);
  r = await call('GET /account/invoice/:id', { params: { id: 'o1' }, customerId: 'c2' });
  assert.equal(r.status, 404); assert.equal(r.rendered, null);
  r = await call('GET /account/invoice/:id', { params: { id: 'o1' }, customerId: null });
  assert.match(r.redirected, /\/account\/login/);
});

// ============================================================ the invoice page itself
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const INVOICE = read('views/account/invoice.ejs');
function renderEjs(src, locals) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let code = 'let __o="";'; let last = 0; let m;
  const re = /<%([-=_#]?)([\s\S]*?)([-_]?)%>/g;
  while ((m = re.exec(src))) {
    code += '__o+=' + JSON.stringify(src.slice(last, m.index)) + ';';
    if (m[1] === '=') code += '__o+=__esc(' + m[2] + ');'; else if (m[1] === '-') code += '__o+=(' + m[2] + ');'; else if (m[1] !== '#') code += m[2] + '\n';
    last = re.lastIndex;
  }
  code += '__o+=' + JSON.stringify(src.slice(last)) + ';return __o;';
  return new Function('__esc', 'with(this){' + code + '}').call(locals, esc);
}
const include = (locals) => (file, data) => renderEjs(read('views/partials/' + path.basename(file) + '.ejs'), Object.assign({}, locals, data, { include: include(locals) }));
const ORDER = { id: 'o1', order_code: 'KKA-840217-ZH91E', created_at: '2026-12-01T10:00:00Z', name: 'Asha Rao', address_line: '12 MG Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', country: 'India', phone: '9876543210', status: 'Customer Confirmed', art_type: 'Graphite Pencil Art', size: 'A3', estimated_price: 2500, order_type: 'commission' };
const TOOLS = { email: 'asha@example.com', phone: '9876543210', waUrl: 'https://wa.me/919876543210?text=Hi', linkUrl: 'https://shop.test/invoice/KKA-840217-ZH91E/abc', emailReady: true, history: [], ok: '', err: '', csrfToken: 'tok123' };
const page = (extra) => { const l = Object.assign({ settings: SITE, order: ORDER, artwork: null }, extra); return renderEjs(INVOICE, Object.assign({ include: include(l) }, l)); };
const MONEY = { total: 2500, received: 1250, due: 1250, cancelled: false };

test('the invoice page for a logged-in customer is as before: Back to Orders, no send tools, no admin links', () => {
  const h = page({ mode: 'customer', money: MONEY });
  assert.ok(h.includes('href="/account/dashboard"') && h.includes('Back to Orders'));
  assert.ok(!h.includes('class="send-box"') && !h.includes('emailInvoiceForm') && !h.includes('copyLinkBtn') && !h.includes('/admin/'));
  assert.equal(page({}), page({ mode: 'customer' }), 'no mode means the customer\'s own invoice');
});

test('the invoice page behind the private link: no login links, no send tools, no admin links, still printable', () => {
  const h = page({ mode: 'public', money: MONEY, adminTools: TOOLS });
  assert.ok(!h.includes('Back to Orders') && !h.includes('/account/') && !h.includes('/admin/'));
  assert.ok(!h.includes('class="send-box"') && !h.includes('emailInvoiceForm') && !h.includes('Copy invoice link'), 'even if the send tools were passed by mistake');
  for (const t of ['KKA-840217-ZH91E', 'Asha Rao', 'Graphite Pencil Art', 'id="printBtn"', 'Print / Save as PDF']) assert.ok(h.includes(t), t);
});

test('the invoice page for the artist: the send box with Email, WhatsApp and Copy link, then the invoice', () => {
  const h = page({ mode: 'admin', money: MONEY, adminTools: TOOLS });
  assert.ok(h.includes('href="/admin/orders"') && h.includes('Back to Orders'));
  assert.ok(h.indexOf('class="send-box"') > h.indexOf('id="printBtn"') && h.indexOf('class="send-box"') < h.indexOf('class="invoice-head"'), 'the send box sits above the invoice');
  assert.match(h, /<form method="POST" action="\/admin\/orders\/o1\/invoice\/email" id="emailInvoiceForm" data-msg="Email this invoice to asha@example\.com\?">/);
  assert.ok(h.includes('<input type="hidden" name="_csrf" value="tok123">'), 'the security token travels with the form');
  assert.ok(h.includes('✉ Email invoice') && h.includes('💬 Send on WhatsApp') && h.includes('🔗 Copy invoice link'));
  assert.ok(h.includes('href="https://wa.me/919876543210?text=Hi"') && h.includes('target="_blank"') && h.includes('rel="noopener"'));
  assert.ok(h.includes('data-link="https://shop.test/invoice/KKA-840217-ZH91E/abc"'));
  assert.ok(h.includes('The email goes to <strong>asha@example.com</strong>') && h.includes('<strong>9876543210</strong>'));
  assert.ok(/@media print\s*\{[^}]*\.send-box[^}]*display:\s*none/.test(h), 'the send box is never printed');
  assert.ok(!h.includes('Sent so far') && !h.includes('class="flash'), 'no history and no messages yet');
});

test('the artist\'s send box: no email, no phone, email not set up, messages and history', () => {
  let h = page({ mode: 'admin', money: MONEY, adminTools: Object.assign({}, TOOLS, { email: '', waUrl: '', phone: '' }) });
  assert.ok(h.includes('✉ No email on this order') && h.includes('💬 No phone number') && !h.includes('emailInvoiceForm"') && !h.includes('id="waInvoiceLink"'));
  assert.ok(h.includes('Copy invoice link'), 'the link can always be copied');
  h = page({ mode: 'admin', money: MONEY, adminTools: Object.assign({}, TOOLS, { emailReady: false }) });
  assert.match(h, /Email is not set up on your website yet/);
  h = page({ mode: 'admin', money: MONEY, adminTools: Object.assign({}, TOOLS, { ok: 'Invoice emailed to asha@example.com.', err: 'Something <b>bad</b>', history: [{ when: '06 Dec 2026, 5:30 pm', to: 'asha@example.com', label: 'Failed', error: 'Brevo said no' }, { when: '05 Dec 2026, 9:00 am', to: 'asha@example.com', label: 'Sent', error: '' }] }) });
  assert.ok(h.includes('<div class="flash ok">✔ Invoice emailed to asha@example.com.</div>'));
  assert.ok(h.includes('<div class="flash warn">⚠ Something &lt;b&gt;bad&lt;/b&gt;</div>'), 'messages are escaped');
  assert.ok(h.includes('Sent so far') && h.includes('06 Dec 2026, 5:30 pm · asha@example.com · Failed (Brevo said no)') && h.includes('05 Dec 2026, 9:00 am · asha@example.com · Sent</li>'));
});

test('a customer name cannot break out of the artist\'s send box or the invoice', () => {
  const evil = '"><script>alert(1)</script>';
  const h = page({ mode: 'admin', money: MONEY, order: Object.assign({}, ORDER, { name: evil }), adminTools: Object.assign({}, TOOLS, { email: evil, phone: evil }) });
  assert.ok(!h.includes('<script>alert(1)'), 'nothing from the customer becomes a tag');
});

// ---- what the small script on the page does, run against a stand-in browser (no real browser needed) ----
function fakeBrowser(html, o) {
  o = o || {};
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const attr = (re) => (re.exec(html) || [])[1];
  const data = { emailInvoiceForm: { 'data-msg': attr(/id="emailInvoiceForm" data-msg="([^"]*)"/) }, copyLinkBtn: { 'data-link': attr(/data-link="([^"]*)"/) } };
  const b = { handlers: {}, asked: [], printed: 0, confirms: [], prompts: [], copied: [], timers: [], execCalls: 0 };
  const sendButton = { disabled: false, textContent: '✉ Email invoice' };
  const el = (id) => ({ id, textContent: id === 'copyLinkBtn' ? '🔗 Copy invoice link' : '',
    addEventListener(ev, fn) { b.handlers[id + ':' + ev] = fn; },
    getAttribute(n) { return (data[id] && data[id][n]) || null; },
    querySelector(sel) { return sel === 'button' ? sendButton : null; } });
  const els = {}; ['printBtn', 'emailInvoiceForm', 'copyLinkBtn'].forEach((id) => { if (html.includes('id="' + id + '"')) els[id] = el(id); });
  const document = { getElementById(id) { b.asked.push(id); return els[id] || null; }, createElement() { return { style: {}, setAttribute() {}, select() {} }; },
    body: { appendChild() {}, removeChild() {} }, execCommand() { b.execCalls++; return o.execOk !== false; } };
  const window = { print() { b.printed++; }, confirm(m) { b.confirms.push(m); return o.confirm !== false; }, prompt(m, v) { b.prompts.push([m, v]); } };
  const navigator = o.noClipboard ? {} : { clipboard: { writeText(t) { b.copied.push(t); return Promise.resolve(); } } };
  new Function('window', 'document', 'navigator', 'setTimeout', script)(window, document, navigator, (fn) => { b.timers.push(fn); });
  b.els = els; b.sendButton = sendButton;
  return b;
}
const submitEvent = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

test('the artist\'s page: "Email invoice" asks first and cannot be pressed twice, Print works', () => {
  const html = page({ mode: 'admin', money: MONEY, adminTools: TOOLS });
  // Answer "Cancel": nothing is sent and the button stays usable.
  let b = fakeBrowser(html, { confirm: false });
  b.handlers['printBtn:click'](); assert.equal(b.printed, 1);
  let e = submitEvent(); b.handlers['emailInvoiceForm:submit'](e);
  assert.deepEqual(b.confirms, ['Email this invoice to asha@example.com?']);
  assert.equal(e.prevented, true); assert.equal(b.sendButton.disabled, false); assert.equal(b.sendButton.textContent, '✉ Email invoice');
  // Answer "OK": the form goes, and the button is switched off so a second tap cannot send another email.
  b = fakeBrowser(html, { confirm: true });
  e = submitEvent(); b.handlers['emailInvoiceForm:submit'](e);
  assert.equal(e.prevented, false); assert.equal(b.sendButton.disabled, true); assert.equal(b.sendButton.textContent, 'Sending…');
});

test('the artist\'s page: "Copy invoice link" copies the customer\'s private link and says so', async () => {
  const html = page({ mode: 'admin', money: MONEY, adminTools: TOOLS });
  const link = 'https://shop.test/invoice/KKA-840217-ZH91E/abc';
  let b = fakeBrowser(html);
  b.handlers['copyLinkBtn:click']();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(b.copied, [link]); assert.equal(b.els.copyLinkBtn.textContent, '✔ Link copied');
  b.timers.forEach((fn) => fn()); assert.equal(b.els.copyLinkBtn.textContent, '🔗 Copy invoice link', 'the button words come back after a moment');
  // A phone without the clipboard feature: the older copy method, and as a last resort a box to copy from by hand.
  b = fakeBrowser(html, { noClipboard: true });
  b.handlers['copyLinkBtn:click'](); assert.equal(b.execCalls, 1); assert.equal(b.els.copyLinkBtn.textContent, '✔ Link copied'); assert.deepEqual(b.prompts, []);
  b = fakeBrowser(html, { noClipboard: true, execOk: false });
  b.handlers['copyLinkBtn:click'](); assert.deepEqual(b.prompts, [['Copy this link:', link]]);
});

test('the customer\'s pages only wire the Print button; the artist\'s page also wires the send tools', () => {
  for (const mode of ['customer', 'public']) {
    const b = fakeBrowser(page({ mode, money: MONEY, adminTools: TOOLS }));
    assert.deepEqual(b.asked, ['printBtn'], mode);
    b.handlers['printBtn:click'](); assert.equal(b.printed, 1, mode);
  }
  assert.deepEqual(fakeBrowser(page({ mode: 'admin', money: MONEY, adminTools: TOOLS })).asked, ['printBtn', 'emailInvoiceForm', 'copyLinkBtn']);
});

test('the money lines on the invoice: received and still due, paid in full, cancelled, price not set', () => {
  const lines = (m) => page({ mode: 'public', money: m });
  let h = lines(MONEY);
  assert.ok(h.includes('<td>Received</td><td style="text-align:right;">₹1,250</td>') && h.includes('<td>Balance due</td><td style="text-align:right;">₹1,250</td>'));
  h = lines({ total: 2500, received: 2500, due: 0, cancelled: false });
  assert.ok(h.includes('Paid in full') && h.includes('₹2,500') && !h.includes('Balance due'));
  h = lines({ total: 2500, received: 0, due: 0, cancelled: true });
  assert.ok(h.includes('This order was cancelled.') && !h.includes('Paid in full') && !h.includes('Balance due'));
  h = lines({ total: 0, received: 0, due: 0, cancelled: false });
  assert.ok(!h.includes('Received') && !h.includes('Paid in full') && !h.includes('Balance due'));
  h = lines({ total: 1999.5, received: 500.25, due: 1499.25, cancelled: false });
  assert.ok(h.includes('₹500.25') && h.includes('₹1,499.25'));
  assert.ok(!page({ mode: 'public' }).includes('Balance due'), 'no money figures passed: the old totals only');
});

test('the artist can reach the invoice from every order, and from the payment page of an order', () => {
  const orders = read('views/admin/orders.ejs'), flow = read('views/admin/order-flow.ejs');
  assert.equal(orders.split('href="/admin/orders/<%= o.id %>/invoice"').length - 1, 2, 'a visible "Invoice" button and a line in "More actions"');
  assert.ok(orders.includes('🧾 Invoice</a>') && orders.includes('🧾 View &amp; send invoice</a>'));
  assert.ok(flow.includes('href="/admin/orders/<%= order.id %>/invoice"'));
  assert.ok(routes['GET /admin/orders/:id/invoice'] && routes['POST /admin/orders/:id/invoice/email'] && routes['GET /invoice/:code/:token']);
});

test('Message Delivery names the invoice email', () => {
  const src = read('routes/admin/notifications.js');
  assert.match(src, /invoice: 'Invoice emailed'/);
});

test('sending an invoice does not change the automatic messages: the settings list and the WhatsApp templates are untouched', () => {
  assert.deepEqual(messages.EVENTS, ['advance_instructions', 'payment_submitted', 'payment_verified', 'payment_rejected', 'production_started', 'balance_request', 'final_payment', 'shipped', 'delivered']);
  assert.ok(!Object.keys(messages.WHATSAPP_TEMPLATE_TEXT).some((k) => /invoice/.test(k)));
  assert.equal(messages.eventEnabled({}, 'invoice'), false, 'it is only ever sent by the artist pressing the button');
});
