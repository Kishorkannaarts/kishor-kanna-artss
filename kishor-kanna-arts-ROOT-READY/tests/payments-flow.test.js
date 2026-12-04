// Drives services/payments.js against a tiny in-memory database (no MongoDB needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const { ObjectId, collection, dbStub, nextId } = require('./helpers/fakedb');
// Ledger stub keeps the same idempotent-by-id behaviour as the real one.
const ledgerStub = {
  recordPayment: async ({ order, amountMinor, providerEventId }) => { try { await collection('payment_transactions').insertOne({ _id: providerEventId, type: 'payment', order_id: order.id, amount_minor: amountMinor }); } catch (e) { if (e.code !== 11000) throw e; } },
  totalsForOrder: async (orderId) => { const rows = await collection('payment_transactions').find({ order_id: orderId }).toArray(); return { paid: rows.filter((r) => r.type === 'payment').reduce((s, r) => s + r.amount_minor, 0), refunded: rows.filter((r) => r.type === 'refund').reduce((s, r) => s + r.amount_minor, 0) }; }
};
const queued = [];
const stubs = {
  '../db': dbStub, './audit': { log: async () => {} }, './ledger': ledgerStub,
  './originals': { claimOriginal: async () => ({ ok: true }), flagConflict: async () => {} },
  '../notify': { send: async (m) => { queued.push(m); return { queued: ['email', 'whatsapp'] }; } },
  './paymentconfig': { getConfig: async () => ({ upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', qr_url: '', advance_mode: 'percent', advance_percent: 50, instructions: 'x' }) },
  'mongodb': { Binary: class { constructor(b) { this.buffer = b; } } }
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return Object.prototype.hasOwnProperty.call(stubs, req) ? stubs[req] : origLoad.call(this, req, ...rest); };
const payments = require('../services/payments');
const M = require('../services/manualpay');
Module._load = origLoad;

const jpeg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(60)]);
async function newOrder(extra) {
  const o = Object.assign({ _id: new ObjectId(), order_code: 'KKA-T-' + nextId(), name: 'Asha', email: 'a@x.com', phone: '9999999999', estimated_price: '6000', status: 'Received', pay_flow: 'manual_upi', advance_paid: false, balance_paid: false }, extra);
  await collection('orders').insertOne(o); return dbStub.normalize(o);
}
const reload = async (o) => dbStub.normalize(await collection('orders').findOne({ _id: o._id }));
const file = () => ({ buffer: jpeg });

test('advance flow: request -> submit -> approve moves the order into production', async () => {
  let o = await newOrder();
  const r = await payments.requestStage(o, 'advance', { amountMinor: 300000 });
  assert.equal(r.ok, true);
  o = await reload(o);
  assert.equal(o.status, 'Confirmed'); assert.equal(o.advance_due_minor, 300000);
  const s = await payments.submit({ order: o, stage: 'advance', utrRaw: '4123 4567 8901', file: file() });
  assert.equal(s.ok, true);
  o = await reload(o);
  assert.equal(o.status, 'Confirmed', 'must NOT enter production on submission alone');
  assert.equal(o.payment_status, 'advance_verification');
  const a = await payments.approve({ id: s.id, verifiedMinor: 300000, note: 'seen in bank' });
  assert.equal(a.ok, true); assert.equal(a.outcome, 'exact');
  o = await reload(o);
  assert.equal(o.advance_paid, true); assert.equal(o.status, 'In Progress'); assert.equal(o.payment_status, 'advance_paid');
});

test('duplicate UTR is blocked across orders; a rejected UTR can be resubmitted', async () => {
  let o1 = await newOrder(), o2 = await newOrder();
  await payments.requestStage(o1, 'advance', { amountMinor: 100000 }); await payments.requestStage(o2, 'advance', { amountMinor: 100000 });
  o1 = await reload(o1); o2 = await reload(o2);
  const s1 = await payments.submit({ order: o1, stage: 'advance', utrRaw: 'UTR99887766', file: file() });
  assert.equal(s1.ok, true);
  const dup = await payments.submit({ order: o2, stage: 'advance', utrRaw: 'utr 9988-7766', file: file() });
  assert.match(dup.error, /already been submitted/);
  assert.equal((await payments.listForOrder(o2.id)).length, 0, 'a blocked submission leaves no record');
  const rej = await payments.reject({ id: s1.id, note: 'not in bank' });
  assert.equal(rej.ok, true);
  const again = await payments.submit({ order: await reload(o1), stage: 'advance', utrRaw: 'UTR99887766', file: file() });
  assert.equal(again.ok, true);
});

test('a second submit while one is awaiting is blocked; bad screenshots and bad UTRs are refused', async () => {
  let o = await newOrder(); await payments.requestStage(o, 'advance', { amountMinor: 100000 }); o = await reload(o);
  assert.match((await payments.submit({ order: o, stage: 'advance', utrRaw: '123', file: file() })).error, /valid UTR/);
  assert.match((await payments.submit({ order: o, stage: 'advance', utrRaw: 'ABCDEFGH12', file: { buffer: Buffer.from('not an image at all, just text here') } })).error, /JPG, PNG or WebP/);
  assert.equal((await payments.submit({ order: o, stage: 'advance', utrRaw: 'ABCDEFGH12', file: file() })).ok, true);
  assert.match((await payments.submit({ order: o, stage: 'advance', utrRaw: 'ZZZZZZZZ12', file: file() })).error, /already waiting/);
});

test('approving twice (double click) only counts once', async () => {
  let o = await newOrder(); await payments.requestStage(o, 'advance', { amountMinor: 100000 }); o = await reload(o);
  const s = await payments.submit({ order: o, stage: 'advance', utrRaw: 'DOUBLE12345', file: file() });
  assert.equal((await payments.approve({ id: s.id, verifiedMinor: 100000 })).ok, true);
  assert.match((await payments.approve({ id: s.id, verifiedMinor: 100000 })).error, /already processed/);
  assert.equal(await payments.netPaidMinor(o.id), 100000);
});

test('partial payment keeps the stage open; the shortfall can be paid with a new UTR', async () => {
  let o = await newOrder(); await payments.requestStage(o, 'advance', { amountMinor: 300000 }); o = await reload(o);
  const s1 = await payments.submit({ order: o, stage: 'advance', utrRaw: 'PART11111111', file: file() });
  const a1 = await payments.approve({ id: s1.id, verifiedMinor: 100000 });
  assert.equal(a1.outcome, 'short');
  o = await reload(o);
  assert.equal(o.advance_paid, false); assert.equal(o.status, 'Confirmed'); assert.equal(o.payment_status, 'partially_paid');
  const s2 = await payments.submit({ order: o, stage: 'advance', utrRaw: 'PART22222222', file: file() });
  assert.equal((await payments.listForOrder(o.id)).find((p) => p.utr === 'PART22222222').expected_minor, 200000, 'asks only for the shortfall');
  await payments.approve({ id: s2.id, verifiedMinor: 200000 });
  assert.equal((await reload(o)).advance_paid, true);
});

test('overpayment is recorded and flagged for refund review, never hidden', async () => {
  let o = await newOrder(); await payments.requestStage(o, 'advance', { amountMinor: 100000 }); o = await reload(o);
  const s = await payments.submit({ order: o, stage: 'advance', utrRaw: 'OVER12345678', file: file() });
  const a = await payments.approve({ id: s.id, verifiedMinor: 130000 });
  assert.equal(a.outcome, 'over');
  o = await reload(o);
  assert.equal(o.overpaid_minor, 30000); assert.equal(o.payment_review, true); assert.equal(o.advance_paid, true);
});

test('balance: requires advance first, is calculated automatically, and gates dispatch until fully verified', async () => {
  let o = await newOrder({ estimated_price: '6000' });
  assert.match((await payments.requestStage(o, 'balance', {})).error, /advance must be fully verified/);
  await payments.requestStage(o, 'advance', { amountMinor: 300000 }); o = await reload(o);
  const sa = await payments.submit({ order: o, stage: 'advance', utrRaw: 'ADV123456789', file: file() });
  await payments.approve({ id: sa.id, verifiedMinor: 300000 });
  o = await reload(o);
  assert.match(M.paymentBlocked(o, await payments.netPaidMinor(o.id)), /3,000 still to be verified/);

  const rb = await payments.requestStage(o, 'balance', { amountMinor: 1 });   // any typed amount is ignored
  assert.equal(rb.amountMinor, 300000);
  o = await reload(o);
  assert.equal(o.status, 'Completed');
  const sb = await payments.submit({ order: o, stage: 'balance', utrRaw: 'BAL123456789', file: file() });
  assert.equal(sb.ok, true);
  assert.match(M.paymentBlocked(o, await payments.netPaidMinor(o.id)), /not verified/, 'submitted but unverified must still block dispatch');
  await payments.approve({ id: sb.id, verifiedMinor: 300000 });
  o = await reload(o);
  assert.equal(o.balance_paid, true); assert.equal(o.payment_status, 'paid');
  assert.equal(M.paymentBlocked(o, await payments.netPaidMinor(o.id)), null);
});

test('rejected payments never count toward money received', async () => {
  let o = await newOrder(); await payments.requestStage(o, 'advance', { amountMinor: 100000 }); o = await reload(o);
  const s = await payments.submit({ order: o, stage: 'advance', utrRaw: 'REJ123456789', file: file() });
  assert.match((await payments.reject({ id: s.id, note: '' })).error, /reason/);
  await payments.reject({ id: s.id, note: 'No credit found' });
  assert.equal(await payments.netPaidMinor(o.id), 0);
  assert.equal((await reload(o)).advance_paid, false);
});

test('payment request messages carry every required field, on BOTH channels', async () => {
  queued.length = 0;
  let o = await newOrder({ order_code: 'KKA-MSG-1', name: 'Meera' });
  const r = await payments.queueInstructions({ order: Object.assign({}, o, { pay_token: 'tok123' }), stage: 'advance', amountMinor: 300000, siteUrl: 'https://kka.test', siteName: 'Kishor Kanna Arts' });
  assert.equal(r.queued, true);
  const m = queued[0];
  assert.equal(m.event, 'pay_request');
  ['KKA-MSG-1', 'Meera', 'Advance payment', '3,000', 'kishor@okhdfcbank', 'Kishor Kanna Arts', 'https://kka.test/pay/KKA-MSG-1?t=tok123'].forEach((needle) => {
    assert.ok(m.email.html.includes(needle), 'email missing ' + needle);
  });
  assert.ok(/UTR/i.test(m.email.html), 'email must say how to submit the UTR');
  const d = m.data;   // WhatsApp template parameters
  assert.deepEqual([d.name, d.order_code, d.stage_label, d.upi_id, d.payee, d.pay_url],
    ['Meera', 'KKA-MSG-1', 'Advance payment', 'kishor@okhdfcbank', 'Kishor Kanna Arts', 'https://kka.test/pay/KKA-MSG-1?t=tok123']);
  assert.match(d.amount_text, /3,000/);
});
