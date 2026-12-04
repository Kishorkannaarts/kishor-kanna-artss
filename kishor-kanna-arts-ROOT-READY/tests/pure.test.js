const test = require('node:test');
const assert = require('node:assert/strict');
const { toMinor, looksLikeImage, dispatchBlocked, computeRefund } = require('../services/pure');

test('toMinor converts rupees to integer paise', () => {
  assert.equal(toMinor('1,299.50'), 129950);
  assert.equal(toMinor(500), 50000);
  assert.equal(toMinor('₹0.07'), 7);
  assert.equal(toMinor(''), 0);
  assert.equal(toMinor(null), 0);
  assert.ok(Number.isInteger(toMinor('19.99')));
});

test('looksLikeImage checks real file signatures', () => {
  const pad = Buffer.alloc(16);
  assert.equal(looksLikeImage(Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF]), pad])), true);          // JPEG
  assert.equal(looksLikeImage(Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47]), pad])), true);    // PNG
  assert.equal(looksLikeImage(Buffer.concat([Buffer.from('GIF89a'), pad])), true);
  assert.equal(looksLikeImage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])), true);
  assert.equal(looksLikeImage(Buffer.from('<script>alert(1)</script>')), false);                       // disguised file
  assert.equal(looksLikeImage(Buffer.from('%PDF-1.7 not an image at all')), false);
  assert.equal(looksLikeImage(Buffer.alloc(4)), false);
  assert.equal(looksLikeImage(null), false);
});

test('dispatchBlocked: commissions need customer approval (no QC step), originals do not', () => {
  assert.equal(dispatchBlocked({ order_type: 'original' }), null);
  assert.equal(dispatchBlocked({ order_type: 'commission' }), null);
  assert.equal(dispatchBlocked({ order_type: 'commission', qc_passed: true }), null);
  assert.match(dispatchBlocked({ order_type: 'commission', qc_passed: true, final_artwork_image: 'x.jpg' }), /approved/);
  assert.equal(dispatchBlocked({ order_type: 'commission', qc_passed: true, final_artwork_image: 'x.jpg', customer_confirmed: true }), null);
});

test('dispatchBlocked: override needs a recorded reason', () => {
  assert.equal(dispatchBlocked({ order_type: 'commission', dispatch_override: { reason: 'Customer approved by phone' } }), null);
  assert.ok(dispatchBlocked({ order_type: 'commission', final_artwork_image: 'x.jpg', dispatch_override: {} }));
});

test('computeRefund works from ledger totals', () => {
  assert.deepEqual(computeRefund({ paidMinor: 100000, refundedMinor: 0, feePercent: 10, feeApplies: true }), { feeMinor: 10000, refundableMinor: 90000 });
  assert.deepEqual(computeRefund({ paidMinor: 100000, refundedMinor: 0, feePercent: 10, feeApplies: false }), { feeMinor: 0, refundableMinor: 100000 });
  assert.deepEqual(computeRefund({ paidMinor: 100000, refundedMinor: 40000, feePercent: 0, feeApplies: true }), { feeMinor: 0, refundableMinor: 60000 });
});

test('computeRefund never goes negative or refunds more than was paid', () => {
  assert.deepEqual(computeRefund({ paidMinor: 5000, refundedMinor: 9000, feePercent: 10, feeApplies: true }), { feeMinor: 0, refundableMinor: 0 });
  assert.deepEqual(computeRefund({ paidMinor: 5000, refundedMinor: 0, feePercent: 500, feeApplies: true }), { feeMinor: 5000, refundableMinor: 0 });
  assert.deepEqual(computeRefund({}), { feeMinor: 0, refundableMinor: 0 });
});
