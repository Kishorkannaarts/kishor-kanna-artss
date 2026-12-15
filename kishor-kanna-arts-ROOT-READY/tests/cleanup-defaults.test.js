// The wording a brand-new website starts with matches the real business (Graphite, Charcoal, Watercolour, Canvas, Blood Art),
// nothing offers pet portraits, and editing an artwork that was already saved as a one-of-a-kind original cannot change it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/admin/catalog']);
const { mongo, call, ADMIN } = H;
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('a new site starts with the real art styles and no pet portraits', () => {
  const db = read('db.js');
  const types = /const DEFAULT_ART_TYPES = \[([^\]]*)\]/.exec(db)[1];
  ['Graphite', 'Charcoal', 'Watercolour', 'Canvas', 'Blood'].forEach((w) => assert.match(types, new RegExp(w), 'default art types name ' + w));
  assert.ok(!/Pen Art|Colour Art/.test(types));
  const occasions = /const DEFAULT_OCCASIONS = \[([\s\S]*?)\];/.exec(db)[1];
  assert.ok(!/Pet/.test(occasions), 'no Pet occasion by default');
  assert.equal((occasions.match(/name:/g) || []).length, 8, 'still eight occasions, in the same places, so saved names keep matching their slot');
  assert.ok(!/Pet Portraits/.test(read('views/partials/footer.ejs')), 'the footer fallback does not list pet portraits');
  assert.match(read('home-config.js'), /Graphite Portraits, Charcoal Portraits, Watercolour Portraits, Canvas Paintings & Blood Art/);
  assert.ok(!/Pen Sketches|Digital Portraits/.test(read('home-config.js') + read('views/admin/site-layout.ejs')));
});

// ---------------------------------------------------------------- editing an artwork
const edit = (over) => Object.assign({ id: 'a1a1a1a1a1a1a1a1a1a1a1a1', title: 'Lion', category: 'Graphite Pencil Art', size: 'A4', description: '', story: '', materials: '', estimated_creation_time: '' }, over);

test('the artwork form keeps an existing original an original (hidden fields), and shows the price box only for originals', () => {
  const v = read('views/admin/artwork-form.ejs');
  assert.match(v, /artwork\.artwork_mode === 'original'[\s\S]{0,400}name="artwork_mode" value="original"/);
  assert.match(v, /artwork\.sold\) \{ %><input type="hidden" name="sold" value="1">/);
  const priceBox = v.indexOf('name="price"');
  assert.ok(priceBox > v.indexOf("artwork.artwork_mode === 'original'"), 'the price box sits inside the originals-only block');
});

test('saving an ordinary artwork still makes a normal (commission) artwork with no price of its own', async () => {
  mongo.reset();
  mongo.seed('artworks', [{ _id: 'a1a1a1a1a1a1a1a1a1a1a1a1', title: 'Old', artwork_mode: 'commission', price: '' }]);
  const r = await call('POST /admin/artworks/save', { session: ADMIN, body: edit({ price: '9999' }) });
  assert.match(r.redirected || '', /\/admin\/artworks/);
  const a = mongo.all('artworks')[0];
  assert.equal(a.artwork_mode, 'commission');
  assert.equal(a.price, '', 'commission prices come from Pricing, never from this form');
});

test('saving an original through the form with its hidden fields keeps it an original, with its price and sold state', async () => {
  mongo.reset();
  mongo.seed('artworks', [{ _id: 'a1a1a1a1a1a1a1a1a1a1a1a1', title: 'Lion', artwork_mode: 'original', price: '9000', sold: true }]);
  await call('POST /admin/artworks/save', { session: ADMIN, body: edit({ artwork_mode: 'original', sold: '1', price: '9000', title: 'Lion (renamed)' }) });
  const a = mongo.all('artworks')[0];
  assert.equal(a.title, 'Lion (renamed)');
  assert.equal(a.artwork_mode, 'original');
  assert.equal(a.price, '9000');
  assert.equal(a.sold, true);
});
