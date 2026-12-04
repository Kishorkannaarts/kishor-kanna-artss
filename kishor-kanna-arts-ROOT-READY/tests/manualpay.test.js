const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../services/manualpay');

const jpeg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(40)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47]), Buffer.alloc(40)]);
const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40)]);

test('normalizeUtr: strips spaces/dashes, uppercases, rejects too short/long/symbols', () => {
  assert.equal(M.normalizeUtr(' 4123 4567-8901 '), '412345678901');
  assert.equal(M.normalizeUtr('abc12345xyz'), 'ABC12345XYZ');
  assert.equal(M.normalizeUtr('1234567'), '');
  assert.equal(M.normalizeUtr('1'.repeat(23)), '');
  assert.equal(M.normalizeUtr('12345678!@'), '');
  assert.equal(M.normalizeUtr(null), '');
});

test('screenshots: real image signature required, 5 MB cap, GIF and fake extensions rejected', () => {
  assert.equal(M.validateScreenshot({ buffer: jpeg }), null);
  assert.equal(M.validateScreenshot({ buffer: png }), null);
  assert.match(M.validateScreenshot({ buffer: gif }), /JPG, PNG or WebP/);
  assert.match(M.validateScreenshot({ buffer: Buffer.from('<?php echo 1; ?> not an image at all') }), /JPG, PNG or WebP/);
  assert.match(M.validateScreenshot(null), /upload a screenshot/);
  assert.match(M.validateScreenshot({ buffer: Buffer.concat([jpeg, Buffer.alloc(5 * 1024 * 1024)]) }), /too large/);
  assert.equal(M.sniffImageType(jpeg), 'image/jpeg');
  assert.equal(M.sniffImageType(gif), null);
});

test('orderTotalMinor: admin total wins, else checkout price', () => {
  assert.equal(M.orderTotalMinor({ estimated_price: '6000' }), 600000);
  assert.equal(M.orderTotalMinor({ estimated_price: '6000', order_total_minor: 650000 }), 650000);
  assert.equal(M.orderTotalMinor({ estimated_price: null }), 0);
  assert.equal(M.orderTotalMinor(null), 0);
});

test('only APPROVED payments count; pending and rejected never do', () => {
  const pays = [
    { stage: 'advance', status: 'approved', verified_minor: 300000 },
    { stage: 'advance', status: 'rejected', verified_minor: 0 },
    { stage: 'balance', status: 'awaiting_verification', verified_minor: 0 }
  ];
  assert.equal(M.verifiedPaidMinor(pays), 300000);
  assert.equal(M.verifiedPaidMinor(pays, 'balance'), 0);
  const adv = M.stageStatus(pays, 'advance', 300000);
  assert.equal(adv.complete, true);
  assert.equal(adv.outstandingMinor, 0);
  const bal = M.stageStatus(pays, 'balance', 300000);
  assert.equal(bal.complete, false);
  assert.equal(bal.awaitingVerification, true);
});

test('partial payment leaves the shortfall outstanding; overpayment is reported, not hidden', () => {
  const partial = M.stageStatus([{ stage: 'advance', status: 'approved', verified_minor: 100000 }], 'advance', 300000);
  assert.equal(partial.complete, false);
  assert.equal(partial.outstandingMinor, 200000);
  const over = M.stageStatus([{ stage: 'advance', status: 'approved', verified_minor: 350000 }], 'advance', 300000);
  assert.equal(over.complete, true);
  assert.equal(over.overpaidMinor, 50000);
  assert.equal(M.classifyAmount(100, 300), 'short');
  assert.equal(M.classifyAmount(300, 300), 'exact');
  assert.equal(M.classifyAmount(400, 300), 'over');
});

test('parseRupeesToMinor accepts normal amounts and rejects junk', () => {
  assert.equal(M.parseRupeesToMinor('₹3,000'), 300000);
  assert.equal(M.parseRupeesToMinor('2999.50'), 299950);
  assert.equal(M.parseRupeesToMinor('0'), 0);
  assert.equal(M.parseRupeesToMinor('-5'), 0);
  assert.equal(M.parseRupeesToMinor('12.345'), 0);
  assert.equal(M.parseRupeesToMinor('abc'), 0);
});

test('openStage: balance once requested, else advance, else nothing', () => {
  assert.equal(M.openStage({ advance_due_minor: 300000, advance_paid: false }), 'advance');
  assert.equal(M.openStage({ advance_due_minor: 300000, advance_paid: true }), null);
  assert.equal(M.openStage({ advance_due_minor: 300000, advance_paid: true, balance_due_minor: 300000, balance_paid: false }), 'balance');
  assert.equal(M.openStage({}), null);
});

test('dispatch is blocked until the FULL total is verified (manual UPI orders only)', () => {
  const order = { pay_flow: 'manual_upi', estimated_price: '6000' };
  assert.match(M.paymentBlocked(order, 0), /full payment is not verified/);
  assert.match(M.paymentBlocked(order, 300000), /3,000 still to be verified/);
  assert.equal(M.paymentBlocked(order, 600000), null);
  assert.equal(M.paymentBlocked(order, 650000), null);
  assert.match(M.paymentBlocked({ pay_flow: 'manual_upi' }, 0), /total has not been set/);
  // Historical orders (before this flow) are never blocked retroactively.
  assert.equal(M.paymentBlocked({ estimated_price: '6000' }, 0), null);
});
