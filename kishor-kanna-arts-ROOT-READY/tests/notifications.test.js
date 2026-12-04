const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const Module = require('module');
const { collection, dbStub, store } = require('./helpers/fakedb');

// Controllable providers.
const mailerStub = { next: { sent: true, messageId: 'brevo-1' }, calls: [], sendMail: async (m) => { mailerStub.calls.push(m); return mailerStub.next; } };
const waStub = { configured: true, next: null, calls: [], isConfigured: () => waStub.configured,
  sendTemplate: async (m) => { waStub.calls.push(m); if (waStub.next instanceof Error) throw waStub.next; return { id: 'wamid.' + waStub.calls.length }; } };
const stubs = { './db': dbStub, '../db': dbStub, '../mailer': mailerStub, '../whatsapp': waStub };
const origLoad = Module._load;
Module._load = function (req, ...rest) { return Object.prototype.hasOwnProperty.call(stubs, req) ? stubs[req] : origLoad.call(this, req, ...rest); };
const outbox = require('../services/outbox');
const notify = require('../notify');
const wahook = require('../services/wahook');
Module._load = origLoad;

const rows = () => collection('outbox').find({}).toArray();
const reset = async () => { store.outbox = []; collection('outbox'); store.outbox.length = 0; mailerStub.calls.length = 0; waStub.calls.length = 0; mailerStub.next = { sent: true, messageId: 'brevo-1' }; waStub.next = null; waStub.configured = true; };
const order = (extra) => Object.assign({ id: 'o1', order_code: 'KKA-N-1', name: 'Asha', email: 'a@x.com', phone: '9876543210' }, extra);
const data = { name: 'Asha', order_code: 'KKA-N-1', status: 'Packing' };
const mail = { subject: 'Hi', html: '<p>Hi</p>' };
const byChannel = async (ch) => (await rows()).find((r) => r.channel === ch);

test('one event queues email AND WhatsApp as two separate rows sharing an event id', async () => {
  await reset();
  const r = await notify.send({ order: order(), event: 'packing', data, email: mail });
  assert.deepEqual(r.queued.sort(), ['email', 'whatsapp']);
  const all = await rows();
  assert.equal(all.length, 2);
  assert.equal(all[0].event_id, all[1].event_id);
  assert.equal((await byChannel('whatsapp')).to, '+919876543210');
});

test('a WhatsApp failure never stops the email', async () => {
  await reset();
  await notify.send({ order: order(), event: 'packing', data, email: mail });
  waStub.next = Object.assign(new Error('WhatsApp API error (400): template not approved'), { status: 400, code: 132001 });
  await outbox.processOutbox(10);
  const e = await byChannel('email'), w = await byChannel('whatsapp');
  assert.equal(e.status, 'sent'); assert.equal(e.provider_id, 'brevo-1');
  assert.equal(w.status, 'failed'); assert.match(w.last_error, /template not approved/);
  assert.equal(w.attempts, 1, 'a permanent error is not retried');
});

test('unconfigured WhatsApp is logged as skipped, never as sent; Retry sends it once configured', async () => {
  await reset(); waStub.configured = false;
  await notify.send({ order: order(), event: 'packing', data, email: mail });
  await outbox.processOutbox(10);
  let w = await byChannel('whatsapp');
  assert.equal(w.status, 'skipped'); assert.equal(waStub.calls.length, 0);
  assert.equal((await byChannel('email')).status, 'sent');
  waStub.configured = true;
  assert.equal((await outbox.retry(w.id || String(w._id))).ok, true);
  await outbox.processOutbox(10);
  w = await byChannel('whatsapp');
  assert.equal(w.status, 'sent'); assert.ok(w.provider_id.startsWith('wamid.'));
});

test('an email the provider did not accept is never marked sent', async () => {
  await reset();
  await notify.send({ order: order(), event: 'packing', data, email: mail });
  mailerStub.next = { error: 'Brevo API error (401): invalid key', permanent: true };
  await outbox.processOutbox(10);
  const e = await byChannel('email');
  assert.equal(e.status, 'failed'); assert.equal(e.sent_at, undefined);
  mailerStub.next = { skipped: true };
  await reset(); await notify.send({ order: order(), event: 'packing', data, email: mail });
  mailerStub.next = { skipped: true }; await outbox.processOutbox(10);
  assert.equal((await byChannel('email')).status, 'skipped');
});

test('temporary errors are retried with backoff, then fail after the last attempt', async () => {
  await reset();
  await notify.send({ order: order({ email: '' }), event: 'packing', data });
  waStub.next = Object.assign(new Error('WhatsApp API error (503)'), { status: 503 });
  await outbox.processOutbox(10);
  let w = await byChannel('whatsapp');
  assert.equal(w.status, 'pending'); assert.equal(w.attempts, 1);
  assert.ok(new Date(w.next_attempt_at) > new Date(), 'next attempt is in the future');
  for (let i = 0; i < 4; i++) { w.next_attempt_at = new Date(Date.now() - 1000).toISOString(); await outbox.processOutbox(10); w = await byChannel('whatsapp'); }
  assert.equal(w.status, 'failed'); assert.equal(w.attempts, 5);
});

test('failure classification: rate limits retry, bad requests do not', () => {
  assert.equal(outbox.isPermanentFailure({ status: 400 }), true);
  assert.equal(outbox.isPermanentFailure({ status: 429 }), false);
  assert.equal(outbox.isPermanentFailure({ status: 503 }), false);
  assert.equal(outbox.isPermanentFailure({ status: 400, code: 131056 }), false);
  assert.equal(outbox.isPermanentFailure(new Error('network down')), false);
});

test('delivery receipts only move forward; a failed receipt always wins', async () => {
  await reset();
  await notify.send({ order: order({ email: '' }), event: 'packing', data });
  await outbox.processOutbox(10);
  const id = (await byChannel('whatsapp')).provider_id;
  assert.equal(await outbox.applyWhatsAppStatus('wamid.unknown', 'delivered'), false);
  await outbox.applyWhatsAppStatus(id, 'delivered');
  assert.equal((await byChannel('whatsapp')).status, 'delivered');
  await outbox.applyWhatsAppStatus(id, 'read');
  await outbox.applyWhatsAppStatus(id, 'delivered');               // late, out-of-order receipt
  assert.equal((await byChannel('whatsapp')).status, 'read');
  await outbox.applyWhatsAppStatus(id, 'failed', '131026: undeliverable');
  const w = await byChannel('whatsapp');
  assert.equal(w.status, 'failed'); assert.match(w.last_error, /undeliverable/);
});

test('retry only touches failed/skipped rows; sent messages are never resent', async () => {
  await reset();
  await notify.send({ order: order(), event: 'packing', data, email: mail });
  await outbox.processOutbox(10);
  const sent = await byChannel('email');
  assert.match((await outbox.retry(String(sent._id))).error, /Only failed or skipped/);
  assert.match((await outbox.retry('nonsense')).error, /not found/);
  waStub.next = null;
  const w = await byChannel('whatsapp'); w.status = 'failed';
  assert.equal((await outbox.retryAllFailed()).count, 1);
  assert.equal((await byChannel('whatsapp')).status, 'pending');
});

test('same dedupe key is queued once; missing phone or email just skips that channel', async () => {
  await reset();
  await notify.send({ order: order(), event: 'packing', data, email: mail, dedupeKey: 'k1' });
  const again = await notify.send({ order: order(), event: 'packing', data, email: mail, dedupeKey: 'k1' });
  assert.deepEqual(again.queued, []);
  assert.equal((await rows()).length, 2);
  await reset();
  assert.deepEqual((await notify.send({ order: order({ phone: '' }), event: 'packing', data, email: mail })).queued, ['email']);
  await reset();
  assert.deepEqual((await notify.send({ order: order({ email: '' }), event: 'packing', data })).queued, ['whatsapp']);
});

test('WhatsApp parameters are cleaned of newlines and tabs; grouping pairs the two channels', async () => {
  await reset();
  assert.equal(outbox.cleanParam('a\nb\t  c'), 'a b c');
  assert.equal(outbox.cleanParam(''), '-');
  await notify.send({ order: order(), event: 'packing', data, email: mail });
  const groups = outbox.groupByEvent(await rows());
  assert.equal(groups.length, 1); assert.ok(groups[0].email && groups[0].whatsapp);
});

test('all 9 required notification events have a WhatsApp template, and payment ones carry the required fields', () => {
  const E = notify.EVENTS;
  ['order_received', 'pay_request', 'pay_received', 'advance_paid', 'pay_rejected', 'progress_update', 'status_update', 'artwork_ready', 'balance_paid', 'shipped', 'tracking', 'delivered'].forEach((ev) => assert.ok(E[ev] && E[ev].template, 'missing ' + ev));
  const p = E.pay_request.params({ name: 'N', order_code: 'C', stage_label: 'S', amount_text: 'A', upi_id: 'U', payee: 'P', pay_url: 'L' });
  assert.deepEqual(p, ['N', 'C', 'S', 'A', 'U', 'P', 'L']);
  const docs = notify.templateDocs();
  docs.forEach((d) => assert.equal((d.body.match(/\{\{\d+\}\}/g) || []).length, d.params, `template ${d.template}: body placeholders must match params`));
});

test('webhook: signature check and receipt extraction', () => {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.1', status: 'delivered', timestamp: '1700000000' }, { id: 'wamid.2', status: 'failed', errors: [{ code: 131026, title: 'Undeliverable' }] }] } }] }] });
  const good = 'sha256=' + crypto.createHmac('sha256', 's3cret').update(body).digest('hex');
  assert.equal(wahook.verifySignature(Buffer.from(body), good, 's3cret'), true);
  assert.equal(wahook.verifySignature(Buffer.from(body), good, 'wrong'), false);
  assert.equal(wahook.verifySignature(Buffer.from(body), '', 's3cret'), false);
  assert.equal(wahook.verifySignature(Buffer.from(body), good, ''), false);
  const st = wahook.extractStatuses(JSON.parse(body));
  assert.equal(st.length, 2); assert.equal(st[0].status, 'delivered'); assert.match(st[1].errorText, /131026: Undeliverable/);
});
