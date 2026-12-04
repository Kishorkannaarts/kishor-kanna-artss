const test = require('node:test');
const assert = require('node:assert/strict');

const clone = (x) => JSON.parse(JSON.stringify(x));
function matches(doc, f) {
  return Object.keys(f).every(k => {
    const v = f[k];
    if (v && typeof v === 'object') {
      const d = doc[k];
      if ('$lte' in v) return d != null && String(d) <= String(v.$lte);
      if ('$lt' in v) return d != null && String(d) < String(v.$lt);
      return false;
    }
    return doc[k] === v;
  });
}
const docs = [];
const col = {
  async insertOne(row) {
    if (row.dedupe_key && docs.some(d => d.dedupe_key === row.dedupe_key)) { const e = new Error('dup'); e.code = 11000; throw e; }
    docs.push(clone(row));
  },
  async findOne(f) { const d = docs.find(x => matches(x, f)); return d ? clone(d) : null; },
  find(f) { return { toArray: async () => docs.filter(x => matches(x, f || {})).map(clone) }; },
  async updateOne(f, u) { const d = docs.find(x => matches(x, f)); if (!d) return { modifiedCount: 0 }; Object.assign(d, u.$set || {}); return { modifiedCount: 1 }; },
  async updateMany(f, u) { docs.filter(x => matches(x, f)).forEach(d => Object.assign(d, u.$set || {})); return {}; }
};
let dbBroken = false;
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { getDB: async () => { if (dbBroken) throw new Error('db down'); return { collection: () => col }; } } };

// These tests exercise delivery mechanics for every event, so switch every message on.
const pcPath = require.resolve('../services/paymentconfig');
require.cache[pcPath] = { id: pcPath, filename: pcPath, loaded: true, exports: { getConfig: async () => ({ notify_events: { advance_instructions: true, payment_submitted: true, payment_verified: true, payment_rejected: true, production_started: true, balance_request: true, final_payment: true, shipped: true, delivered: true } }) } };
const notifier = require('../services/notifier');
const order = { id: 'o1', order_code: 'KKA-1', name: 'Asha', email: 'asha@example.com', phone: '9999999999' };
const ctx = { payUrl: 'https://x.test/pay', trackUrl: 'https://x.test/track', stage: 'advance', amountMinor: 400000, pay: { upi_id: 'k@ybl', payee_name: 'Kishor Kanna Arts' } };

let mail, wa;
const setup = (m, w) => {
  mail = Object.assign({ isConfigured: () => true, calls: 0, async sendMail() { this.calls++; return { sent: true }; } }, m);
  wa = Object.assign({ isConfigured: () => true, calls: 0, async sendTemplate() { this.calls++; return { messages: [{ id: 'wamid.1' }] }; } }, w);
  notifier.setDeps({ mailer: mail, whatsapp: wa, toE164: (p) => '+91' + p });
  docs.length = 0; dbBroken = false;
};

test('both channels confirmed: each is logged separately as sent, WhatsApp keeps the message id', async () => {
  setup();
  const r = await notifier.sendEvent(order, 'advance_instructions', ctx, { key: 'k1' });
  assert.deepEqual(r, { email: 'sent', whatsapp: 'sent' });
  assert.equal(docs.length, 2);
  assert.equal(docs.find(d => d.channel === 'whatsapp').provider_id, 'wamid.1');
  assert.equal(docs.find(d => d.channel === 'whatsapp').payload.template, 'kka_advance_instructions');
});

test('a WhatsApp failure does not stop the email', async () => {
  setup({}, { async sendTemplate() { throw new Error('WhatsApp API error (131047)'); } });
  const r = await notifier.sendEvent(order, 'payment_submitted', ctx, { key: 'k2' });
  assert.equal(r.email, 'sent');
  assert.equal(r.whatsapp, 'failed');
  const row = docs.find(d => d.channel === 'whatsapp');
  assert.match(row.last_error, /131047/);
  assert.ok(row.next_attempt_at);
});

test('WhatsApp not configured is shown as not_configured, never as sent', async () => {
  setup({}, { isConfigured: () => false });
  const r = await notifier.sendEvent(order, 'delivered', ctx, { key: 'k3' });
  assert.equal(r.whatsapp, 'not_configured');
  assert.equal(r.email, 'sent');
});

test('a WhatsApp reply without a message id is NOT treated as sent', async () => {
  setup({}, { async sendTemplate() { return { something: 'else' }; } });
  assert.equal((await notifier.sendEvent(order, 'delivered', ctx, { key: 'k4' })).whatsapp, 'failed');
});

test('email failure is logged as failed while WhatsApp still goes out', async () => {
  setup({ async sendMail() { return { error: 'Brevo API error (401)' }; } });
  const r = await notifier.sendEvent(order, 'production_started', ctx, { key: 'k5' });
  assert.equal(r.email, 'failed'); assert.equal(r.whatsapp, 'sent');
});

test('missing email or phone is recorded as no_recipient, not sent', async () => {
  setup();
  const r = await notifier.sendEvent(Object.assign({}, order, { email: '' }), 'delivered', ctx, { key: 'k6' });
  assert.equal(r.email, 'no_recipient'); assert.equal(r.whatsapp, 'sent');
  assert.equal(mail.calls, 0);
});

test('same key is idempotent: a repeated call sends nothing twice', async () => {
  setup();
  await notifier.sendEvent(order, 'final_payment', ctx, { key: 'k7' });
  const again = await notifier.sendEvent(order, 'final_payment', ctx, { key: 'k7' });
  assert.deepEqual(again, { email: 'duplicate', whatsapp: 'duplicate' });
  assert.equal(mail.calls, 1); assert.equal(wa.calls, 1);
});

test('admin retry sends a failed message once the provider recovers, and refuses to resend a sent one', async () => {
  setup({}, { async sendTemplate() { throw new Error('boom'); } });
  await notifier.sendEvent(order, 'shipped', Object.assign({ courier: 'DTDC', trackingNumber: 'T1' }, ctx), { key: 'k8' });
  const failed = docs.find(d => d.channel === 'whatsapp');
  assert.equal(failed.status, 'failed');
  wa.sendTemplate = async () => ({ messages: [{ id: 'wamid.2' }] });
  const r = await notifier.retry(failed._id);
  assert.equal(r.status, 'sent');
  assert.equal(docs.find(d => d._id === failed._id).provider_id, 'wamid.2');
  assert.match((await notifier.retry(failed._id)).error, /already sent/);
  assert.match((await notifier.retry('missing')).error, /not found/);
});

test('automatic retry picks up due failures and gives up after the maximum attempts', async () => {
  setup({}, { async sendTemplate() { throw new Error('still down'); } });
  await notifier.sendEvent(order, 'delivered', ctx, { key: 'k9' });
  const row = docs.find(d => d.channel === 'whatsapp');
  assert.equal(await notifier.processDue(10), 0);               // not due yet (back-off)
  row.next_attempt_at = new Date(Date.now() - 1000).toISOString();
  assert.equal(await notifier.processDue(10), 1);
  assert.equal(row.attempts, 2);
  row.attempts = notifier.MAX_ATTEMPTS - 1; row.status = 'failed'; row.next_attempt_at = new Date(Date.now() - 1000).toISOString();
  await notifier.processDue(10);
  assert.equal(row.status, 'failed'); assert.equal(row.next_attempt_at, null); // stops auto-retrying; admin can still retry
});

test('sendEvent never throws, even if the database is down', async () => {
  setup(); dbBroken = true;
  const r = await notifier.sendEvent(order, 'delivered', ctx, { key: 'k10' });
  assert.deepEqual(r, {});
});
