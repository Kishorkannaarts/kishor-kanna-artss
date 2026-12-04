const test = require('node:test');
const assert = require('node:assert/strict');
const mp = require('../services/manualpay');

// Minimal in-memory stand-in for a MongoDB database (equality filters, $set/$unset/$push, unique utr_lock).
function fakeDb() {
  const rows = [];
  const match = (r, f) => Object.keys(f).every(k => r[k] === f[k]);
  const col = {
    async insertOne(row) {
      if (row.open_lock && rows.some(r => r.open_lock === row.open_lock)) { const e = new Error('E11000 duplicate key open_lock'); e.code = 11000; throw e; }
      if (row.utr_lock && rows.some(r => r.utr_lock === row.utr_lock)) { const e = new Error('E11000 duplicate key utr_lock'); e.code = 11000; throw e; }
      rows.push(JSON.parse(JSON.stringify(row)));
    },
    async findOne(f) { const r = rows.find(x => match(x, f)); return r ? JSON.parse(JSON.stringify(r)) : null; },
    find(f) { return { toArray: async () => rows.filter(x => match(x, f)).map(r => JSON.parse(JSON.stringify(r))) }; },
    async updateOne(f, u) {
      const r = rows.find(x => match(x, f));
      if (!r) return { modifiedCount: 0 };
      Object.assign(r, u.$set || {});
      Object.keys(u.$unset || {}).forEach(k => delete r[k]);
      Object.keys(u.$push || {}).forEach(k => { (r[k] = r[k] || []).push(u.$push[k]); });
      return { modifiedCount: 1 };
    }
  };
  return { collection: () => col, rows };
}

const base = { orderId: 'o1', orderCode: 'KKA-1', stage: 'advance', dueMinor: 50000, screenshotUrl: 'https://x/y.jpg' };

test('UTR normalisation and validation', () => {
  assert.equal(mp.normalizeUtr(' 4123 4567-8901 '), '412345678901');
  assert.equal(mp.isValidUtr('412345678901'), true);
  assert.equal(mp.isValidUtr('123'), false);
  assert.equal(mp.isValidUtr('12345678<script>'), false);
});

test('advance and balance amounts due', () => {
  assert.equal(mp.amountDueMinor({ stage: 'advance', totalMinor: 100000, verifiedMinor: 0, frozenAdvanceMinor: 50000 }), 50000);
  assert.equal(mp.amountDueMinor({ stage: 'advance', totalMinor: 100000, verifiedMinor: 20000, frozenAdvanceMinor: 50000 }), 30000); // partial paid earlier
  assert.equal(mp.amountDueMinor({ stage: 'balance', totalMinor: 100000, verifiedMinor: 50000 }), 50000);
  assert.equal(mp.amountDueMinor({ stage: 'balance', totalMinor: 100000, verifiedMinor: 130000 }), 0);
  assert.equal(mp.amountDueMinor({ stage: 'advance', totalMinor: 30000, verifiedMinor: 0, frozenAdvanceMinor: 50000 }), 30000); // never above total
});

test('amount classification: exact, partial, overpaid', () => {
  assert.equal(mp.classifyAmount(50000, 50000), 'exact');
  assert.equal(mp.classifyAmount(40000, 50000), 'partial');
  assert.equal(mp.classifyAmount(60000, 50000), 'overpaid');
});

test('submission needs a valid UTR and a screenshot', async () => {
  const db = fakeDb();
  await assert.rejects(mp.createSubmission(Object.assign({}, base, { utr: '12' }), db), { code: 'INVALID_UTR' });
  await assert.rejects(mp.createSubmission(Object.assign({}, base, { utr: '412345678901', screenshotUrl: '' }), db), { code: 'SCREENSHOT_REQUIRED' });
  assert.equal(db.rows.length, 0);
});

test('duplicate UTR is blocked across orders, case and spacing ignored', async () => {
  const db = fakeDb();
  await mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db);
  await assert.rejects(mp.createSubmission(Object.assign({}, base, { orderId: 'o2', orderCode: 'KKA-2', utr: '4123 4567 8901' }), db), { code: 'DUPLICATE_UTR' });
  assert.equal(db.rows.length, 1);
});

test('a second submission for the same stage is blocked while one is awaiting', async () => {
  const db = fakeDb();
  await mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db);
  await assert.rejects(mp.createSubmission(Object.assign({}, base, { utr: '999999999999' }), db), { code: 'ALREADY_SUBMITTED' });
});

test('advance and balance are separate records for the same order', async () => {
  const db = fakeDb();
  const a = await mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db);
  await mp.verifyPayment({ paymentId: a._id, verifiedMinor: 50000, admin: 'admin' }, db);
  const b = await mp.createSubmission(Object.assign({}, base, { stage: 'balance', utr: '555555555555' }), db);
  assert.notEqual(a._id, b._id);
  assert.equal((await mp.listForOrder('o1', db)).length, 2);
});

test('verify records the admin-entered amount, kind and history; cannot be decided twice', async () => {
  const db = fakeDb();
  const s = await mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db);
  await assert.rejects(mp.verifyPayment({ paymentId: s._id, verifiedMinor: 0 }, db), { code: 'AMOUNT_REQUIRED' });
  const v = await mp.verifyPayment({ paymentId: s._id, verifiedMinor: 40000, admin: 'admin', note: 'seen in bank' }, db);
  assert.equal(v.amount_kind, 'partial');
  const row = db.rows[0];
  assert.equal(row.status, 'verified'); assert.equal(row.verified_minor, 40000); assert.equal(row.verified_by, 'admin');
  assert.deepEqual(row.history.map(h => h.action), ['submitted', 'verified']);
  await assert.rejects(mp.verifyPayment({ paymentId: s._id, verifiedMinor: 40000 }, db), { code: 'ALREADY_DECIDED' });
  await assert.rejects(mp.rejectPayment({ paymentId: s._id, note: 'x' }, db), { code: 'ALREADY_DECIDED' });
});

test('reject needs a reason, keeps the record, and frees the UTR for a corrected resubmission', async () => {
  const db = fakeDb();
  const s = await mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db);
  await assert.rejects(mp.rejectPayment({ paymentId: s._id, note: '  ' }, db), { code: 'REASON_REQUIRED' });
  await mp.rejectPayment({ paymentId: s._id, note: 'No credit found', admin: 'admin' }, db);
  assert.equal(db.rows[0].status, 'rejected');
  assert.equal(db.rows[0].utr_lock, undefined);
  const again = await mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db);
  assert.equal(again.status, 'awaiting');
  assert.equal(db.rows.length, 2); // rejected one is kept
});

test('a verified UTR can never be reused', async () => {
  const db = fakeDb();
  const s = await mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db);
  await mp.verifyPayment({ paymentId: s._id, verifiedMinor: 50000 }, db);
  await assert.rejects(mp.createSubmission(Object.assign({}, base, { stage: 'balance', utr: '412345678901' }), db), { code: 'DUPLICATE_UTR' });
});

test('two simultaneous submissions for the same order and stage: only one gets in (DB-level lock)', async () => {
  const db = fakeDb();
  const results = await Promise.allSettled([
    mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db),
    mp.createSubmission(Object.assign({}, base, { utr: '999999999999' }), db)
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(db.rows.length, 1);
});

test('after a decision the open lock is released but a verified UTR stays locked', async () => {
  const db = fakeDb();
  const s = await mp.createSubmission(Object.assign({}, base, { utr: '412345678901' }), db);
  await mp.verifyPayment({ paymentId: s._id, verifiedMinor: 20000 }, db);        // partial, so the stage can be submitted again
  assert.equal(db.rows[0].open_lock, undefined);
  assert.equal(db.rows[0].utr_lock, '412345678901');
  await mp.createSubmission(Object.assign({}, base, { utr: '555555555555' }), db);
  await assert.rejects(mp.createSubmission(Object.assign({}, base, { stage: 'balance', utr: '412345678901' }), db), { code: 'DUPLICATE_UTR' });
});
