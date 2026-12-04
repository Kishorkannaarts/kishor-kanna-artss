const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../services/workflow');

test('every status has a transition entry and only targets known statuses', () => {
  w.STATUSES.forEach(s => assert.ok(Array.isArray(w.TRANSITIONS[s]), s));
  Object.values(w.TRANSITIONS).flat().forEach(t => assert.ok(w.STATUSES.includes(t), t));
});

test('happy path moves forward one valid step at a time', () => {
  const ctx = { totalMinor: 100000, verifiedMinor: 0 };
  assert.ok(w.canTransition('Awaiting Admin Confirmation', 'Advance Payment Pending', ctx).ok);
  assert.ok(w.canTransition('Advance Payment Pending', 'Advance Payment Verification', ctx).ok);
  assert.ok(w.canTransition('Advance Payment Verification', 'Advance Payment Confirmed', ctx).ok);
  assert.ok(w.canTransition('Advance Payment Confirmed', 'Artwork in Production', { totalMinor: 100000, verifiedMinor: 50000 }).ok);
  assert.ok(w.canTransition('Balance Payment Verification', 'Fully Paid', { totalMinor: 100000, verifiedMinor: 100000 }).ok);
});

test('production is blocked until an advance is verified', () => {
  const r = w.canTransition('Advance Payment Confirmed', 'Artwork in Production', { totalMinor: 100000, verifiedMinor: 0 });
  assert.equal(r.ok, false);
});

test('dispatch and packing are blocked unless fully paid', () => {
  assert.equal(w.canTransition('Fully Paid', 'Packing', { totalMinor: 100000, verifiedMinor: 50000 }).ok, false);
  assert.equal(w.canTransition('Packing', 'Shipped', { totalMinor: 100000, verifiedMinor: 99999 }).ok, false);
  assert.equal(w.canTransition('Packing', 'Shipped', { totalMinor: 100000, verifiedMinor: 100000 }).ok, true);
  assert.equal(w.canTransition('Fully Paid', 'Packing', { totalMinor: 0, verifiedMinor: 0 }).ok, false);
});

test('cannot skip steps or jump to Shipped', () => {
  const full = { totalMinor: 100000, verifiedMinor: 100000 };
  ['Artwork in Production', 'Artwork Completed', 'Advance Payment Pending'].forEach(from =>
    assert.equal(w.canTransition(from, 'Shipped', full).ok, false, from));
  assert.equal(w.canTransition('Delivered', 'Packing', full).ok, false);
  assert.equal(w.canTransition('Refund Completed', 'Delivered', full).ok, false);
});

test('Fully Paid needs the whole total verified (partial and zero rejected)', () => {
  assert.equal(w.canTransition('Balance Payment Verification', 'Fully Paid', { totalMinor: 100000, verifiedMinor: 99999 }).ok, false);
  assert.equal(w.canTransition('Balance Payment Verification', 'Fully Paid', { totalMinor: 100000, verifiedMinor: 100001 }).ok, true); // overpayment still fully paid
});

test('advance covering the full total can skip straight to Fully Paid', () => {
  assert.equal(w.canTransition('Advance Payment Confirmed', 'Fully Paid', { totalMinor: 50000, verifiedMinor: 50000 }).ok, true);
  assert.equal(w.canTransition('Advance Payment Confirmed', 'Fully Paid', { totalMinor: 50000, verifiedMinor: 20000 }).ok, false);
});

test('no balance request when nothing is outstanding', () => {
  assert.equal(w.canTransition('Artwork Completed', 'Balance Payment Pending', { totalMinor: 50000, verifiedMinor: 50000 }).ok, false);
  assert.equal(w.canTransition('Artwork Completed', 'Balance Payment Pending', { totalMinor: 50000, verifiedMinor: 25000 }).ok, true);
});

test('rejected payments can be resubmitted for the right stage only', () => {
  assert.equal(w.canSubmitPayment('Payment Rejected', 'advance', 'advance'), true);
  assert.equal(w.canSubmitPayment('Payment Rejected', 'balance', 'advance'), false);
  assert.equal(w.canSubmitPayment('Advance Payment Pending', 'advance'), true);
  assert.equal(w.canSubmitPayment('Advance Payment Verification', 'advance'), false); // already submitted
  assert.equal(w.canSubmitPayment('Artwork in Production', 'balance'), false);
});

test('legacy status stays in step and never clobbers customer approval', () => {
  assert.equal(w.legacyStatusFor('Advance Payment Confirmed', 'Confirmed'), 'In Progress');
  assert.equal(w.legacyStatusFor('Artwork Completed', 'In Progress'), 'Completed');
  assert.equal(w.legacyStatusFor('Fully Paid', 'Customer Confirmed'), 'Customer Confirmed');
  assert.equal(w.legacyStatusFor('Fully Paid', 'In Progress'), 'Completed');
  assert.equal(w.legacyStatusFor('Order Cancelled', 'In Progress'), 'Cancelled');
});

test('old orders without flow_status get a sensible starting point', () => {
  assert.equal(w.deriveFlowStatus({ status: 'Received' }), 'Awaiting Admin Confirmation');
  assert.equal(w.deriveFlowStatus({ status: 'In Progress' }), 'Artwork in Production');
  assert.equal(w.deriveFlowStatus({ status: 'Completed', balance_paid: false }), 'Artwork Completed');
  assert.equal(w.deriveFlowStatus({ flow_status: 'Packing', status: 'Packing' }), 'Packing');
});

test('after verification: exact, partial and over payments decide the next status', () => {
  const adv = { stage: 'advance', totalMinor: 100000, advanceDueMinor: 50000 };
  assert.equal(w.decideAfterVerification(Object.assign({}, adv, { verifiedMinor: 50000 })), 'Advance Payment Confirmed');
  assert.equal(w.decideAfterVerification(Object.assign({}, adv, { verifiedMinor: 60000 })), 'Advance Payment Confirmed');
  assert.equal(w.decideAfterVerification(Object.assign({}, adv, { verifiedMinor: 30000 })), 'Advance Payment Pending');
  assert.equal(w.decideAfterVerification(Object.assign({}, adv, { verifiedMinor: 100000 })), 'Fully Paid');
  const bal = { stage: 'balance', totalMinor: 100000, advanceDueMinor: 50000 };
  assert.equal(w.decideAfterVerification(Object.assign({}, bal, { verifiedMinor: 100000 })), 'Fully Paid');
  assert.equal(w.decideAfterVerification(Object.assign({}, bal, { verifiedMinor: 90000 })), 'Balance Payment Pending');
  assert.equal(w.decideAfterVerification(Object.assign({}, bal, { verifiedMinor: 120000 })), 'Fully Paid');
  assert.equal(w.overpaidMinor(100000, 120000), 20000);
  assert.equal(w.overpaidMinor(100000, 90000), 0);
});

test('partial payments loop back to Pending; every verification outcome is a legal transition', () => {
  assert.ok(w.canTransition('Advance Payment Verification', 'Advance Payment Pending', { totalMinor: 100000, verifiedMinor: 30000 }).ok);
  assert.ok(w.canTransition('Balance Payment Verification', 'Balance Payment Pending', { totalMinor: 100000, verifiedMinor: 90000 }).ok);
});
