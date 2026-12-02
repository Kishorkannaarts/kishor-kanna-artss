const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../public/js/pricing-core');

const cfg = {
  subjects: { '1': 1, '2': 1.5, '3': 2 },
  frame: { enabled: true, price: 800 },
  customFee: 500, expressFee: 1000,
  countryMap: { india: { zone: 'India', charge: 150 }, 'united states': { zone: 'International', charge: 2500 } }
};

test('basic commission price: base x people + frame + shipping', () => {
  const r = P.calculate({ basePrice: 2000, subjects: '2', frame: 'With Frame', country: 'India', discountPercent: 0 }, cfg);
  assert.equal(r.total, 3000 + 800 + 150);
});

test('discount applies to items but not shipping', () => {
  const r = P.calculate({ basePrice: 2000, subjects: '1', frame: 'No Frame', country: 'India', discountPercent: 10 }, cfg);
  assert.equal(r.total, 1800 + 150);
});

test('original artwork ignores people multiplier, custom fee and express', () => {
  const r = P.calculate({ basePrice: 5000, isOriginal: true, subjects: '3', customRequirements: true, express: true, frame: 'No Frame', country: 'India' }, cfg);
  assert.equal(r.total, 5000 + 150);
});

test('custom size with no fixed price returns null total (manual quote)', () => {
  const r = P.calculate({ basePrice: 0, subjects: '1', country: 'India' }, cfg);
  assert.equal(r.total, null);
});

test('discount is clamped between 0 and 100', () => {
  assert.equal(P.calculate({ basePrice: 1000, country: 'India', discountPercent: 250 }, cfg).total, 150);
  assert.equal(P.calculate({ basePrice: 1000, country: 'India', discountPercent: -50 }, cfg).total, 1150);
});

test('servicePrice reads new and legacy price fields', () => {
  assert.equal(P.servicePrice({ prices: { A4: '1,500' } }, 'A4'), 1500);
  assert.equal(P.servicePrice({ price_a3: '2500' }, 'a3'), 2500);
  assert.equal(P.servicePrice(null, 'A4'), 0);
});
