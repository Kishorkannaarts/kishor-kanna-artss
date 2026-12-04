const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const docs = [];
const col = {
  async findOne(f) { const d = docs.find(x => Object.keys(f).every(k => x[k] === f[k])); return d ? JSON.parse(JSON.stringify(d)) : null; },
  async updateOne(f, u) { const d = docs.find(x => Object.keys(f).every(k => x[k] === f[k])); if (d) Object.assign(d, u.$set || {}); return {}; }
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { getDB: async () => ({ collection: () => col }) } };
const notifier = require('../services/notifier');
const wahook = require('../services/wahook');
const reset = () => { docs.length = 0; docs.push({ _id: 'r1', channel: 'whatsapp', provider_id: 'wamid.A', status: 'sent' }); };

test('signature check accepts only the correct HMAC of the raw body', () => {
  const body = Buffer.from('{"a":1}');
  const good = 'sha256=' + crypto.createHmac('sha256', 's3').update(body).digest('hex');
  assert.equal(wahook.verifySignature(body, good, 's3'), true);
  assert.equal(wahook.verifySignature(body, good, 'other'), false);
  assert.equal(wahook.verifySignature(body, '', 's3'), false);
});

test('receipts move forward only: sent -> delivered -> read, late receipts are ignored', async () => {
  reset();
  await notifier.applyReceipt('wamid.A', 'delivered', '', '2026-12-04T10:00:00Z');
  assert.equal(docs[0].delivery, 'delivered');
  await notifier.applyReceipt('wamid.A', 'read', '', '2026-12-04T10:05:00Z');
  assert.equal(docs[0].delivery, 'read');
  await notifier.applyReceipt('wamid.A', 'delivered', '', '2026-12-04T10:06:00Z');
  assert.equal(docs[0].delivery, 'read');
});

test('a failed receipt marks the message failed with the reason and stops auto-retry; unknown ids are ignored', async () => {
  reset();
  await notifier.applyReceipt('wamid.A', 'failed', '131026: Undeliverable', null);
  assert.equal(docs[0].status, 'failed');
  assert.match(docs[0].last_error, /Undeliverable/);
  assert.equal(docs[0].next_attempt_at, null);
  await notifier.applyReceipt('wamid.A', 'read', '', null);
  assert.equal(docs[0].status, 'failed');
  assert.deepEqual(await notifier.applyReceipt('nope', 'read'), { ignored: true });
});
