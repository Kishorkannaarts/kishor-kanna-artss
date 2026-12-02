const test = require('node:test');
const assert = require('node:assert/strict');
const { maskEmail, isVerified } = require('../services/trackauth');

test('maskEmail hides most of the address', () => {
  assert.equal(maskEmail('priya@example.com'), 'pr***@example.com');
  assert.ok(!maskEmail('priya@example.com').includes('priya'));
  assert.equal(maskEmail(''), '');
  assert.equal(maskEmail(undefined), '');
});

test('isVerified is per order and expires', () => {
  const live = { session: { trackVerified: { KK1: Date.now() + 60000 } } };
  assert.equal(isVerified(live, 'KK1'), true);
  assert.equal(isVerified(live, 'KK2'), false);
  assert.equal(isVerified({ session: { trackVerified: { KK1: Date.now() - 1 } } }, 'KK1'), false);
  assert.equal(isVerified({}, 'KK1'), false);
});
