// Homepage "portfolio strip": where the section sits, and what the home route feeds it.
//  - the section is part of the default homepage order (right after the numbers bar)
//  - an OLDER saved layout that does not know about it gets it inserted in that same spot, not at the very bottom
//  - hidden stays hidden, the admin's own order for everything else is untouched
//  - the strip shows the Portfolio photos (separate from the Shop photos); a tap opens the order form for that photo's
//    art type + size; the price is the Pricing-grid price (same as the Shop); "See all" opens the Portfolio page.
//  - until the first Portfolio photo exists, the strip falls back to the newest Shop artworks (Featured first).
//  - the Portfolio page (/our-portfolio) and the admin page that feeds it.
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

// ---------------- routes: home strip, Portfolio page, admin Portfolio Photos ----------------
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
let uploads = 0;
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload() { uploads++; return { secure_url: 'https://res.cloudinary.com/x/image/upload/kka/portfolio/p' + uploads + '.jpg' }; }, async destroy() {} }, url() {} } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(), mongodb: {}, nodemailer: { createTransport: () => ({}) }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

const art = (i, o) => Object.assign({ _id: 'a' + i, title: 'Piece ' + i, category: 'Pencil Art', size: 'A4', image: 'https://res.cloudinary.com/x/image/upload/p' + i + '.jpg', price: '999999', artwork_mode: 'commission', featured: false, created_at: new Date(2026, 0, 100 - i) }, o || {});
const shot = (i, o) => Object.assign({ _id: 'p' + i, title: '', category: 'Pencil Art', size: 'A4', image_url: 'https://res.cloudinary.com/x/image/upload/shot' + i + '.jpg', created_at: new Date(2026, 5, 100 - i).toISOString() }, o || {});
let artworks = [], portfolio = [], cards = [];
const fakeDb = {
  ObjectId: class { },
  normalize: (d) => Array.isArray(d) ? d.map(x => Object.assign({}, x, { id: String(x._id) })) : (d ? Object.assign({}, d, { id: String(d._id) }) : d),
  async find(col, filter, sort, limit) {
    if (col === 'artworks') {
      let r = artworks.slice().sort((a, b) => b.created_at - a.created_at);
      if (filter && filter.featured === true) r = r.filter(a => a.featured);
      return limit ? r.slice(0, limit) : r;
    }
    if (col === 'portfolio_items') { const r = portfolio.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))); return limit ? r.slice(0, limit) : r; }
    if (col === 'category_cards') return cards;
    if (col === 'services') return [{ _id: 's1', title: 'Pencil Art', prices: { A4: '1500', A3: '2500' }, created_at: new Date() }, { _id: 's2', title: 'Blood Art', prices: { A2: '4000' }, created_at: new Date() }];
    return [];
  },
  async count(col) { return col === 'artworks' ? artworks.length : (col === 'portfolio_items' ? portfolio.length : 0); },
  async insertOne(col, doc) { if (col === 'portfolio_items') portfolio.push(Object.assign({ _id: 'n' + portfolio.length + '_' + Math.random().toString(36).slice(2, 6), created_at: new Date().toISOString() }, doc)); return doc; },
  async updateById(col, id, set) { const d = portfolio.find(x => x._id === id); if (col === 'portfolio_items' && d) Object.assign(d, set); },
  async deleteById(col, id) { if (col === 'portfolio_items') portfolio = portfolio.filter(x => x._id !== id); },
  async getArtTypes() { return ['Pencil Art', 'Colour Art', 'Blood Art']; }, async getSizes() { return ['A5', 'A4', 'A3', 'A2', 'Custom']; },
  async getOccasions() { return []; }, async getHowItWorks() { return []; },
  async findOne() { return null; }, async findById() { return null; }, async setSetting() { }, async getAllSettings() { return {}; }
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const routes = {};
const fakeApp = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() { } };
require('../routes/public')(fakeApp);
require('../routes/admin/content')(fakeApp);

// Runs a route's final handler (the earlier ones are login/upload/security checks, covered elsewhere).
async function call(key, { body = {}, files, params = {}, query = {} } = {}) {
  const out = { rendered: null, redirected: null };
  const res = { locals: { sizes: ['A5', 'A4', 'A3', 'A2', 'Custom'], artTypes: ['Pencil Art', 'Colour Art', 'Blood Art'], siteUrl: 'https://shop.test' }, render(view, data) { out.rendered = { view, data }; }, redirect(u) { out.redirected = u; } };
  const chain = routes[key]; assert.ok(chain, 'route registered: ' + key);
  await new Promise((resolve, reject) => { const r = chain[chain.length - 1]({ query, params, body, files, session: { isAdmin: true } }, res, (e) => e ? reject(e) : resolve()); if (r && r.then) r.then(resolve, reject); else resolve(); });
  return out;
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const png = () => ({ buffer: PNG, mimetype: 'image/png', originalname: 'x.png' });

test('home strip with Portfolio photos: their own photos, tap = order form for that art type + size, grid price, See all = Portfolio page', async () => {
  artworks = [art(1)]; portfolio = [];
  for (let i = 1; i <= 20; i++) portfolio.push(shot(i));
  portfolio[0] = shot(1, { title: 'Baby Krishna', category: 'Pencil Art', size: 'A3' });
  portfolio[1] = shot(2, { category: 'Blood Art', size: 'A2' });
  portfolio[2] = shot(3, { category: 'Pencil Art', size: 'A5' });          // size without a grid price: no invented number
  portfolio[3] = shot(4, { image_url: '' });                                 // no photo -> skipped
  const r = (await call('GET /')).rendered;
  assert.equal(r.view, 'index');
  const strip = r.data.portfolioStrip;
  assert.equal(strip.length, 16);
  assert.equal(r.data.portfolioTotal, 20);
  assert.equal(r.data.portfolioLink, '/our-portfolio');
  assert.ok(strip.every(s => s.image.indexOf('/shot') !== -1), 'uses the Portfolio photos, not the Shop artwork photos');
  const by = (id) => strip.find(s => s.id === id);
  assert.equal(by('p1').title, 'Baby Krishna');
  assert.equal(by('p1').price, '2500');                                      // Pricing grid: Pencil Art A3
  assert.equal(by('p1').href, '/order?art_type=Pencil%20Art&size=A3');       // opens the order form, art type + size preselected
  assert.equal(by('p2').title, 'Blood Art');                                 // no title -> art type
  assert.equal(by('p2').price, '4000');
  assert.equal(by('p2').href, '/order?art_type=Blood%20Art&size=A2');
  assert.equal(by('p3').price, '');
  assert.ok(!strip.some(s => s.id === 'p4'));
});

test('home strip before any Portfolio photo exists: newest Shop artworks, Featured first, as before', async () => {
  portfolio = [];
  artworks = [];
  for (let i = 1; i <= 20; i++) artworks.push(art(i));
  artworks[9].featured = true; artworks[2].image = ''; artworks[4].size = 'A3'; artworks[5].size = 'A2';
  artworks[6] = art(7, { artwork_mode: 'original', price: '12000', size: '30x40 cm' });
  artworks[7] = art(8, { artwork_mode: 'original', price: '8000', sold: true });
  const r = (await call('GET /')).rendered;
  const strip = r.data.portfolioStrip;
  assert.equal(strip.length, 16); assert.equal(r.data.portfolioTotal, 20); assert.equal(r.data.portfolioLink, '/our-portfolio');   // "See all" opens the Portfolio page, not the Shop
  assert.equal(strip[0].id, 'a10');
  assert.ok(!strip.some(s => s.id === 'a3'));
  const by = (id) => strip.find(s => s.id === id);
  assert.equal(by('a1').price, '1500'); assert.equal(by('a5').price, '2500'); assert.equal(by('a6').price, ''); assert.equal(by('a7').price, '12000');
  assert.equal(by('a8').sold, true);
  assert.equal(by('a1').href, '/order?art_type=Pencil%20Art&size=A4');      // tap = order form for the art type + size
  assert.equal(by('a7').href, '/portfolio/a7');                               // a one-off original opens its own page
  assert.ok(Array.isArray(r.data.featured) && r.data.featured.length === 1);
});

test('home strip with nothing at all: empty (the section hides itself)', async () => {
  artworks = []; portfolio = [];
  const r = (await call('GET /')).rendered;
  assert.deepEqual(r.data.portfolioStrip, []); assert.equal(r.data.portfolioTotal, 0);
});

test('Portfolio page: photos with grid price + order link, filter chips in shop order, no photo = skipped', async () => {
  artworks = [art(1)];
  portfolio = [shot(1, { category: 'Blood Art', size: 'A2' }), shot(2, { category: 'Pencil Art', size: 'A4', title: 'Little Krishna' }), shot(3, { category: 'Pencil Art', size: 'A3' }), shot(4, { image_url: '' }), shot(5, { category: 'Old Removed Type', size: 'A4' })];
  const r = (await call('GET /our-portfolio')).rendered;
  assert.equal(r.view, 'our-portfolio');
  const { items, types } = r.data;
  assert.equal(items.length, 4);
  const pencil = items.find(i => i.id === 'p2');
  assert.equal(pencil.price, '1500'); assert.equal(pencil.href, '/order?art_type=Pencil%20Art&size=A4');
  assert.equal(items.find(i => i.id === 'p3').price, '2500');
  assert.equal(items.find(i => i.id === 'p1').price, '4000');
  assert.deepEqual(types.map(t => t.name + ':' + t.count), ['Pencil Art:2', 'Blood Art:1', 'Old Removed Type:1']);
  // nothing from the Shop artworks leaks onto the Portfolio page
  assert.ok(items.every(i => i.image_url.indexOf('/shot') !== -1));
  portfolio = []; artworks = [];
  assert.deepEqual((await call('GET /our-portfolio')).rendered.data.items, []);
});

test('Portfolio page before any Portfolio photo exists: shows the Shop artworks (Featured first), tap = order form; own photos replace them', async () => {
  portfolio = [];
  artworks = [art(1), art(2, { category: 'Blood Art', size: 'A2', featured: true }), art(3, { image: '' }), art(4, { artwork_mode: 'original', price: '12000', size: '30x40 cm' })];
  let d = (await call('GET /our-portfolio')).rendered.data;
  assert.deepEqual(d.items.map(i => i.id), ['a2', 'a1', 'a4']);                 // Featured first, then newest; no photo = skipped
  assert.equal(d.items[0].href, '/order?art_type=Blood%20Art&size=A2'); assert.equal(d.items[0].price, '4000');
  assert.equal(d.items[0].image_url, artworks[1].image);
  assert.equal(d.items[2].href, '/portfolio/a4'); assert.equal(d.items[2].price, '12000');
  assert.deepEqual(d.types.map(t => t.name + ':' + t.count), ['Pencil Art:2', 'Blood Art:1']);
  d = (await call('GET /our-portfolio', { query: { type: 'Blood Art' } })).rendered.data;
  assert.equal(d.activeType, 'Blood Art'); assert.equal(d.items.length, 1);
  portfolio = [shot(1, { category: 'Colour Art', size: 'A4' })];                 // the first Portfolio photo takes over completely
  d = (await call('GET /our-portfolio')).rendered.data;
  assert.deepEqual(d.items.map(i => i.id), ['p1']);
  artworks = [];
});

test('homepage art-type cards open the Portfolio page for that art type (old Shop default replaced, custom links kept)', async () => {
  artworks = []; portfolio = [];
  cards = [
    { _id: 'c1', art_type: 'Pencil Art', button_text: 'Explore Pencil Art', button_link: '/portfolio?category=Pencil%20Art' },   // old default saved by the admin form
    { _id: 'c2', art_type: 'Colour Art', button_text: 'View Collection', button_link: '' },                                          // nothing typed
    { _id: 'c3', art_type: 'Blood Art', button_text: 'Explore Blood Art', button_link: '/custom-page' }                                  // the admin's own link
  ];
  const r = (await call('GET /')).rendered;
  const link = (n) => r.data.categoryPreviews.find(c => c.name === n).button_link;
  assert.equal(link('Pencil Art'), '/our-portfolio?type=Pencil%20Art');
  assert.equal(link('Colour Art'), '/our-portfolio?type=Colour%20Art');
  assert.equal(link('Blood Art'), '/custom-page');
  cards = [];
  assert.equal((await call('GET /')).rendered.data.categoryPreviews.find(c => c.name === 'Blood Art').button_link, '/our-portfolio?type=Blood%20Art');
});

test('Portfolio page with ?type=: only that art type; unknown type = everything + note; nothing odd gets through', async () => {
  artworks = [];
  portfolio = [shot(1, { category: 'Blood Art', size: 'A2' }), shot(2, { category: 'Pencil Art', size: 'A4' }), shot(3, { category: 'Pencil Art', size: 'A3' }), shot(4, { category: 'Colour Art', size: 'A4' })];
  let d = (await call('GET /our-portfolio', { query: { type: 'pencil ART' } })).rendered.data;
  assert.equal(d.activeType, 'Pencil Art'); assert.equal(d.missingType, ''); assert.equal(d.allCount, 4);
  assert.deepEqual(d.items.map(i => i.id).sort(), ['p2', 'p3']);
  assert.equal(d.items.find(i => i.id === 'p2').href, '/order?art_type=Pencil%20Art&size=A4');   // still opens the order form
  d = (await call('GET /our-portfolio', { query: { category: 'Blood Art' } })).rendered.data;      // the old ?category= name works too
  assert.equal(d.activeType, 'Blood Art'); assert.equal(d.items.length, 1);
  d = (await call('GET /our-portfolio', { query: { type: 'Acrylic Canvas Art' } })).rendered.data;  // an art type with no photos
  assert.equal(d.activeType, ''); assert.equal(d.missingType, 'Acrylic Canvas Art'); assert.equal(d.items.length, 4);
  d = (await call('GET /our-portfolio', { query: { type: { $ne: 'x' } } })).rendered.data;           // injection-style value is ignored
  assert.equal(d.activeType, ''); assert.equal(d.missingType, ''); assert.equal(d.items.length, 4);
  d = (await call('GET /our-portfolio')).rendered.data;
  assert.equal(d.activeType, ''); assert.equal(d.items.length, 4);
});

test('admin: add many photos at once, art type + size checked, price never typed; edit; delete', async () => {
  portfolio = []; uploads = 0;
  let r = await call('POST /admin/portfolio-photos/add', { body: { category: 'pencil art', size: 'a3', title: ' Baby Krishna ' }, files: [png(), png(), png()] });
  assert.match(r.redirected, /msg=3%20photos%20added/);
  assert.equal(portfolio.length, 3);
  assert.ok(portfolio.every(p => p.category === 'Pencil Art' && p.size === 'A3' && p.title === 'Baby Krishna' && /^https:\/\/res\.cloudinary\.com/.test(p.image_url)));
  assert.ok(portfolio.every(p => !('price' in p)));
  // bad submissions store nothing
  r = await call('POST /admin/portfolio-photos/add', { body: { category: 'Nonsense', size: 'A3' }, files: [png()] }); assert.match(r.redirected, /err=Choose%20an%20art%20type/);
  r = await call('POST /admin/portfolio-photos/add', { body: { category: 'Pencil Art', size: 'Huge' }, files: [png()] }); assert.match(r.redirected, /err=Choose%20a%20size/);
  r = await call('POST /admin/portfolio-photos/add', { body: { category: 'Pencil Art', size: 'A3' }, files: [] }); assert.match(r.redirected, /err=Choose%20at%20least%20one/);
  r = await call('POST /admin/portfolio-photos/add', { body: { category: 'Pencil Art', size: 'A3' }, files: [{ buffer: Buffer.from('not an image'), mimetype: 'image/png' }] }); assert.match(r.redirected, /err=/);
  assert.equal(portfolio.length, 3);
  // edit
  const id = portfolio[0]._id;
  r = await call('POST /admin/portfolio-photos/:id/update', { params: { id }, body: { title: 'Radha', category: 'blood art', size: 'A2' } });
  assert.match(r.redirected, /msg=Saved/);
  assert.deepEqual([portfolio[0].title, portfolio[0].category, portfolio[0].size], ['Radha', 'Blood Art', 'A2']);
  r = await call('POST /admin/portfolio-photos/:id/update', { params: { id }, body: { title: 'x', category: 'Nope', size: 'A2' } });
  assert.match(r.redirected, /err=/); assert.equal(portfolio[0].title, 'Radha');
  // list shows the grid price, not anything stored
  const list = (await call('GET /admin/portfolio-photos')).rendered;
  assert.equal(list.view, 'admin/portfolio-photos');
  assert.equal(list.data.items.find(i => i._id === id).price, '4000');
  // delete
  r = await call('POST /admin/portfolio-photos/:id/delete', { params: { id } });
  assert.match(r.redirected, /msg=/); assert.equal(portfolio.length, 2);
});
