// The payment history shown to the admin on an order: built only from the ledger, oldest first, money in paise.
const test = require('node:test');
const assert = require('node:assert/strict');
const ledger = require('../services/ledger');

const pay = (id, at, minor, extra) => Object.assign({ _id: id, type: 'payment', stage: 'advance', provider: 'upi_manual', amount_minor: minor, created_at: at }, extra || {});

test('lines come oldest first, each with the total received so far', () => {
  const h = ledger.historyOf([
    pay('b', '2026-12-03T10:00:00Z', 50000, { stage: 'balance', provider_ref: '412345670002' }),
    pay('a', '2026-12-01T10:00:00Z', 100000, { provider_ref: '412345670001' })
  ]);
  assert.deepEqual(h.lines.map((l) => l.id), ['a', 'b']);
  assert.deepEqual(h.lines.map((l) => l.runningMinor), [100000, 150000]);
  assert.deepEqual(h.lines.map((l) => l.stage), ['advance', 'balance']);
  assert.deepEqual(h.lines.map((l) => l.ref), ['412345670001', '412345670002']);
  assert.deepEqual([h.paidMinor, h.refundedMinor, h.netMinor], [150000, 0, 150000]);
});

test('a refund takes money off the running total and the net', () => {
  const h = ledger.historyOf([
    pay('a', '2026-12-01T10:00:00Z', 100000),
    { _id: 'r', type: 'refund', provider: 'upi_manual', amount_minor: 30000, reason: 'Customer cancelled', created_by: 'kishor', created_at: '2026-12-02T10:00:00Z' }
  ]);
  assert.deepEqual(h.lines.map((l) => [l.kind, l.amountMinor, l.runningMinor]), [['payment', 100000, 100000], ['refund', 30000, 70000]]);
  assert.equal(h.lines[1].reason, 'Customer cancelled');
  assert.equal(h.lines[1].by, 'kishor');
  assert.deepEqual([h.paidMinor, h.refundedMinor, h.netMinor], [100000, 30000, 70000]);
});

test('a payment that differs from what was asked is marked, with the amount that was expected', () => {
  const h = ledger.historyOf([pay('a', '2026-12-01T10:00:00Z', 90000, { amount_mismatch: true, expected_minor: 100000 })]);
  assert.equal(h.lines[0].mismatch, true);
  assert.equal(h.lines[0].expectedMinor, 100000);
  assert.equal(ledger.historyOf([pay('b', '2026-12-01T10:00:00Z', 100000, { expected_minor: 100000 })]).lines[0].mismatch, false);
});

test('each way of paying has a plain name, and an unknown one is shown as it is', () => {
  const h = ledger.historyOf([
    pay('a', '2026-12-01T10:00:00Z', 1, { provider: 'upi_manual' }), pay('b', '2026-12-01T11:00:00Z', 1, { provider: 'razorpay' }),
    pay('c', '2026-12-01T12:00:00Z', 1, { provider: 'manual' }), pay('d', '2026-12-01T13:00:00Z', 1, { provider: 'cash-box' })
  ]);
  assert.deepEqual(h.lines.map((l) => l.providerLabel), ['UPI (checked in the bank)', 'Razorpay (older online payment)', 'Recorded by admin', 'cash-box']);
});

test('rows that are not payments or refunds, empty input and bad numbers never break the history', () => {
  assert.deepEqual(ledger.historyOf(null), { lines: [], paidMinor: 0, refundedMinor: 0, netMinor: 0 });
  assert.deepEqual(ledger.historyOf([]).lines, []);
  const h = ledger.historyOf([{ _id: 'x', type: 'note', amount_minor: 5 }, null, pay('a', '2026-12-01T10:00:00Z', 'abc'), pay('b', '2026-12-01T11:00:00Z', -50), pay('c', '2026-12-01T12:00:00Z', 12.4)]);
  assert.deepEqual(h.lines.map((l) => l.amountMinor), [0, 0, 12]);
  assert.equal(h.paidMinor, 12);
});
