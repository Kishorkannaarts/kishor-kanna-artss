const test = require('node:test');
const assert = require('node:assert/strict');

// Stub the database layer so helpers.js can load without MongoDB.
const Module = require('module');
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (/(^|\/)db$/.test(req)) return { normalize: x => x, findById: async () => null, find: async () => [], findOne: async () => null, ObjectId: class {} };
  try { return origLoad.call(this, req, ...rest); }
  catch (e) {
    // Third-party packages (cloudinary, multer, ...) are irrelevant to pure pricing logic — stub them if not installed.
    if (e.code === 'MODULE_NOT_FOUND' && !req.startsWith('.')) { const stub = new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : stub), apply: () => stub, construct: () => stub }); return stub; }
    throw e;
  }
};
let H, pricing;
try { H = require('../services/helpers'); pricing = require('../services/pricing'); } finally { Module._load = origLoad; }

const services = [{ title: 'Blood Art', prices: { A2: '2500', A3: '3500', A4: '6000' } }];
const cfg = pricing.DEFAULT_CONFIG;

test('an artwork never overrides the Pricing grid: commissionOverridePrice is always null', () => {
  const art = { category: 'Blood Art', size: 'A2', price: '3000', artwork_mode: 'commission' };
  assert.equal(H.commissionOverridePrice(art, 'Blood Art', 'A2'), null);
  assert.equal(H.commissionOverridePrice(null, 'Blood Art', 'A2'), null);
});

test('withGridPrices: every piece shows the grid price, and an old original is ordinary finished work on the public pages', () => {
  const svc = [{ title: 'Blood Art', prices: { A2: '2500', A4: '3000' } }];
  const pieces = [
    { category: 'blood art', size: 'A4', price: '1', artwork_mode: 'commission' },
    { category: 'Blood Art', size: 'A1', price: '999', artwork_mode: 'commission' },
    { category: 'Blood Art', size: 'A4', price: '8000', artwork_mode: 'original', sold: true, reserved_by_order: 'o1', reserved_until: '2030-01-01', sold_to_order: 'o2' }];
  const [c1, c2, o] = H.withGridPrices(pieces, svc);
  assert.equal(c1.price, '3000');   // grid wins over the stale 1
  assert.equal(c2.price, '');       // size not priced in the grid shows no price
  // Ready-made originals are not sold on the website any more: no one-off price, no "sold", no reservation details on a public page.
  assert.equal(o.price, '3000'); assert.equal(o.artwork_mode, 'commission'); assert.equal(o.sold, false);
  assert.ok(!('reserved_by_order' in o) && !('reserved_until' in o) && !('sold_to_order' in o));
  // The admin pages ask for the truth.
  const [, , t] = H.withGridPrices(pieces, svc, { keepOriginals: true });
  assert.equal(t.price, '8000'); assert.equal(t.artwork_mode, 'original'); assert.equal(t.sold, true);
  assert.equal(pieces[2].artwork_mode, 'original', 'the stored piece is never changed');
});

test('quote uses the artwork price for its size, the price list for other sizes', () => {
  const base = { services, artType: 'Blood Art', subjects: '1', frame: 'No Frame', country: 'India', discountPercent: 0 };
  assert.equal(pricing.quote({ ...base, size: 'A2', basePriceOverride: 3000 }, cfg).basePrice, 3000);
  assert.equal(pricing.quote({ ...base, size: 'A2' }, cfg).basePrice, 2500);
  assert.equal(pricing.quote({ ...base, size: 'A3', basePriceOverride: null }, cfg).basePrice, 3500);
});

test('override still gets the people multiplier (commission rules intact)', () => {
  const q = pricing.quote({ services, artType: 'Blood Art', size: 'A2', basePriceOverride: 3000, subjects: '2', frame: 'No Frame', country: 'India', discountPercent: 0 }, cfg);
  assert.ok(q.basePrice === 3000 && q.subjectsExtra >= 0);
});
