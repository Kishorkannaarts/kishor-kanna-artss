// Homepage "portfolio strip": where the section sits, and what the home route feeds it.
//  - the section is part of the default homepage order (right after the numbers bar)
//  - an OLDER saved layout that does not know about it gets it inserted in that same spot, not at the very bottom
//  - hidden stays hidden, the admin's own order for everything else is untouched
//  - the strip data uses the Pricing grid (same price as the Shop), puts Featured first, skips pieces without a photo,
//    and every tile links to the same artwork page the Shop uses.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const homeConfig = require('../home-config');
const keys = (list) => list.map(s => s.key);

test('portfolio strip is registered and sits right after the numbers bar by default', () => {
  const k = keys(homeConfig.getSections({}));
  assert.equal(k[0], 'hero');
  assert.equal(k[1], 'trust');
  assert.equal(k[2], 'portfolio');
  assert.ok(homeConfig.SECTION_DEFS.find(d => d.key === 'portfolio' && d.hasHead && d.hasSub));
  const sec = homeConfig.getSections({}).find(s => s.key === 'portfolio');
  assert.equal(sec.heading, 'Our Portfolio');
  assert.ok(sec.sub.length > 10);
});

test('an older saved layout (made before the strip existed) gets it right after the numbers bar, keeping the admin order and hidden flags', () => {
  // What the Homepage Builder saved before: every section except the strip, in the admin's own order.
  const older = homeConfig.getSections({}).filter(s => s.key !== 'portfolio').map(s => ({ key: s.key, visible: true, heading: s.heading, sub: s.sub, btn: s.btn, btnUrl: s.btnUrl }));
  const faq = older.splice(older.findIndex(s => s.key === 'faq'), 1)[0];
  older.splice(2, 0, faq);                                        // admin moved FAQ up to third place
  older.find(s => s.key === 'styles').visible = false;            // and hid Art styles
  const out = homeConfig.getSections({ home_sections_json: JSON.stringify(older) });
  const k = keys(out);
  assert.deepEqual(k.slice(0, 4), ['hero', 'trust', 'portfolio', 'faq']);   // strip lands right after the numbers bar
  assert.equal(out.find(s => s.key === 'styles').visible, false);            // hidden stays hidden
  assert.equal(out.find(s => s.key === 'portfolio').visible, true);
  assert.equal(new Set(k).size, k.length);                                   // nothing duplicated
  assert.ok(homeConfig.SECTION_DEFS.every(d => k.includes(d.key)));          // nothing lost
  // everything else keeps exactly the order the admin saved
  assert.deepEqual(k.filter(x => x !== 'portfolio'), older.map(s => s.key));
});

test('if the admin had moved the numbers bar elsewhere, the strip follows it', () => {
  const older = homeConfig.getSections({}).filter(s => s.key !== 'portfolio').map(s => ({ key: s.key, visible: true, heading: s.heading, sub: s.sub, btn: s.btn, btnUrl: s.btnUrl }));
  const trust = older.splice(older.findIndex(s => s.key === 'trust'), 1)[0];
  older.splice(6, 0, trust);
  const k = keys(homeConfig.getSections({ home_sections_json: JSON.stringify(older) }));
  assert.equal(k[k.indexOf('trust') + 1], 'portfolio');
});

test('a layout where the admin hid or moved the strip keeps it that way', () => {
  const base = homeConfig.getSections({}).map(s => ({ key: s.key, visible: true, heading: s.heading, sub: s.sub, btn: s.btn, btnUrl: s.btnUrl }));
  const moved = base.filter(s => s.key !== 'portfolio'); moved.splice(5, 0, { key: 'portfolio', visible: false, heading: 'Work', sub: '' });
  const out = homeConfig.getSections({ home_sections_json: JSON.stringify(moved) });
  assert.equal(keys(out).indexOf('portfolio'), 5);
  assert.equal(out.find(s => s.key === 'portfolio').visible, false);
  assert.equal(out.find(s => s.key === 'portfolio').heading, 'Work');
});

// ---------------- the home route's strip data ----------------
const stubs = { cloudinary: { v2: { config() {}, uploader: {}, url() {} } }, multer: Object.assign(() => ({ single: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }), 'express-rate-limit': () => (q, r, n) => n(), mongodb: {}, nodemailer: { createTransport: () => ({}) } };
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

const art = (i, o) => Object.assign({ _id: 'a' + i, title: 'Piece ' + i, category: 'Pencil Art', size: 'A4', image: 'https://res.cloudinary.com/x/image/upload/p' + i + '.jpg', price: '999999', artwork_mode: 'commission', featured: false, created_at: new Date(2026, 0, 100 - i) }, o || {});
let artworks = [];
const fakeDb = {
  ObjectId: class { },
  normalize: (d) => Array.isArray(d) ? d.map(x => Object.assign({}, x, { id: String(x._id) })) : (d ? Object.assign({}, d, { id: String(d._id) }) : d),
  async find(col, filter, sort, limit) {
    if (col === 'artworks') {
      let r = artworks.slice().sort((a, b) => b.created_at - a.created_at);
      if (filter && filter.featured === true) r = r.filter(a => a.featured);
      return limit ? r.slice(0, limit) : r;
    }
    if (col === 'services') return [{ _id: 's1', title: 'Pencil Art', prices: { A4: '1500', A3: '2500' }, created_at: new Date() }];
    return [];
  },
  async count(col) { return col === 'artworks' ? artworks.length : 0; },
  async getArtTypes() { return ['Pencil Art']; }, async getOccasions() { return []; }, async getHowItWorks() { return []; },
  async findOne() { return null; }, async findById() { return null; }, async insertOne() { }, async setSetting() { }, async getAllSettings() { return {}; }
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const routes = {};
require('../routes/public')({ get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() { } });

async function home() {
  let rendered = null;
  const res = { locals: { sizes: ['A5', 'A4', 'A3', 'A2', 'Custom'], siteUrl: 'https://shop.test' }, render(view, data) { rendered = { view, data }; } };
  const chain = routes['GET /']; assert.ok(chain, 'home route registered');
  await new Promise((resolve, reject) => { const r = chain[chain.length - 1]({ query: {}, session: {} }, res, (e) => e ? reject(e) : resolve()); if (r && r.then) r.then(resolve, reject); });
  return rendered;
}

test('strip data: Featured first, grid prices (not the artwork\'s own), no photo = skipped, capped at 16, real total', async () => {
  artworks = [];
  for (let i = 1; i <= 20; i++) artworks.push(art(i));
  artworks[9].featured = true;                                   // an older piece marked Featured jumps to the front
  artworks[2].image = '';                                        // no photo -> cannot be shown
  artworks[4].size = 'A3';
  artworks[5].size = 'A2';                                       // not in the grid -> no price, never the stored 999999
  artworks[6] = art(7, { artwork_mode: 'original', price: '12000', size: '30x40 cm' });
  artworks[7] = art(8, { artwork_mode: 'original', price: '8000', sold: true });
  const r = await home();
  assert.equal(r.view, 'index');
  const strip = r.data.portfolioStrip;
  assert.equal(strip.length, 16);
  assert.equal(r.data.portfolioTotal, 20);
  assert.equal(strip[0].id, 'a10');                              // Featured first
  assert.ok(!strip.some(s => s.id === 'a3'));                    // photo-less piece skipped
  const by = (id) => strip.find(s => s.id === id);
  assert.equal(by('a1').price, '1500');                          // Pricing grid, A4
  assert.equal(by('a5').price, '2500');                          // Pricing grid, A3
  assert.equal(by('a6').price, '');                              // size without a grid price: no invented number
  assert.equal(by('a7').price, '12000');                         // originals keep their own price
  assert.equal(by('a8').sold, true);
  assert.ok(strip.every(s => s.id && s.title && s.image));
  // the rest of the page data is still passed
  assert.ok(Array.isArray(r.data.featured) && r.data.featured.length === 1);
});

test('strip data: a shop with no artworks yet gives an empty strip (the section hides itself)', async () => {
  artworks = [];
  const r = await home();
  assert.deepEqual(r.data.portfolioStrip, []);
  assert.equal(r.data.portfolioTotal, 0);
});
