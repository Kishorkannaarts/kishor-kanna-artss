// Homepage "portfolio strip": where the section sits, and what the home route feeds it.
//  - the section is part of the default homepage order (right after the numbers bar)
//  - an OLDER saved layout that does not know about it gets it inserted in that same spot, not at the very bottom
//  - hidden stays hidden, the admin's own order for everything else is untouched
//  - the strip shows the Portfolio photos (separate from the Shop photos); a tap opens the order form for that photo's
//    art type + size; the price is the Pricing-grid price (same as the Shop); "See all" opens the Portfolio page.
//  - until the first Portfolio photo exists, the strip falls back to the newest Shop artworks (Featured first).
//  - the Portfolio page (/our-portfolio) and the admin page that feeds it.
//  - every "Portfolio" link (banner button, menu, footer) opens the Portfolio page; Shop links stay on the Shop.
//  - the homepage Instagram gallery (swiping carousel): newest 12 photos, reel links kept, admin add/delete.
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
let artworks = [], portfolio = [], cards = [], instagram = [];
const settingsLog = [];           // every db.setSetting(key, value) the routes make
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
    if (col === 'instagram_gallery') { const r = instagram.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))); return limit ? r.slice(0, limit) : r; }
    if (col === 'category_cards') return cards;
    if (col === 'services') return [{ _id: 's1', title: 'Pencil Art', prices: { A4: '1500', A3: '2500' }, created_at: new Date() }, { _id: 's2', title: 'Blood Art', prices: { A2: '4000' }, created_at: new Date() }];
    return [];
  },
  async count(col) { return col === 'artworks' ? artworks.length : (col === 'portfolio_items' ? portfolio.length : 0); },
  async insertOne(col, doc) { if (col === 'instagram_gallery') instagram.push(Object.assign({ _id: 'ig' + instagram.length + '_' + Math.random().toString(36).slice(2, 6), created_at: new Date().toISOString() }, doc)); if (col === 'portfolio_items') portfolio.push(Object.assign({ _id: 'n' + portfolio.length + '_' + Math.random().toString(36).slice(2, 6), created_at: new Date().toISOString() }, doc)); return doc; },
  async updateById(col, id, set) { const d = portfolio.find(x => x._id === id); if (col === 'portfolio_items' && d) Object.assign(d, set); },
  async deleteById(col, id) { if (col === 'portfolio_items') portfolio = portfolio.filter(x => x._id !== id); if (col === 'instagram_gallery') instagram = instagram.filter(x => x._id !== id); },
  async getArtTypes() { return ['Pencil Art', 'Colour Art', 'Blood Art']; }, async getSizes() { return ['A5', 'A4', 'A3', 'A2', 'Custom']; },
  async getOccasions() { return []; }, async getHowItWorks() { return []; },
  async findOne() { return null; }, async findById(col, id) { return (col === 'portfolio_items' ? portfolio : (col === 'artworks' ? artworks : [])).find(x => x._id === id) || null; }, async setSetting(k, v) { settingsLog.push([k, v]); }, async getAllSettings() { return {}; }
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const routes = {};
const fakeApp = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() { } };
require('../routes/public')(fakeApp);
require('../routes/admin/content')(fakeApp);

// Runs a route's final handler (the earlier ones are login/upload/security checks, covered elsewhere).
async function call(key, { body = {}, files, file, params = {}, query = {} } = {}) {
  const out = { rendered: null, redirected: null };
  const res = { locals: { sizes: ['A5', 'A4', 'A3', 'A2', 'Custom'], artTypes: ['Pencil Art', 'Colour Art', 'Blood Art'], siteUrl: 'https://shop.test' }, render(view, data) { out.rendered = { view, data }; }, redirect(u) { out.redirected = u; }, status(c) { out.status = c; return res; } };
  const chain = routes[key]; assert.ok(chain, 'route registered: ' + key);
  await new Promise((resolve, reject) => { const r = chain[chain.length - 1]({ query, params, body, files, file, session: { isAdmin: true } }, res, (e) => e ? reject(e) : resolve()); if (r && r.then) r.then(resolve, reject); else resolve(); });
  return out;
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const png = () => ({ buffer: PNG, mimetype: 'image/png', originalname: 'x.png' });

test('home strip with Portfolio photos: their own photos, tap = that photo\'s own page (Order button there), grid price, See all = Portfolio page', async () => {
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
  assert.equal(by('p1').href, '/our-portfolio/p1');                          // opens that photo's own page (it has the Order button)
  assert.equal(by('p2').title, 'Blood Art');                                 // no title -> art type
  assert.equal(by('p2').price, '4000');
  assert.equal(by('p2').href, '/our-portfolio/p2');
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
  assert.equal(by('a1').price, '1500'); assert.equal(by('a5').price, '2500'); assert.equal(by('a6').price, '');
  // Ready-made originals are not sold on the website any more: an old one is ordinary finished work, at the price-list price (none for a size that is not on the list), never "Sold".
  assert.equal(by('a7').price, ''); assert.equal(by('a8').price, '1500');
  assert.ok(!by('a8').sold && !by('a8').artwork_mode, 'no sold mark and no original mark reach the home strip');
  assert.equal(by('a1').href, '/portfolio/a1');                               // tap = the Shop artwork page (Order button there), as before
  assert.equal(by('a7').href, '/portfolio/a7');
  assert.ok(Array.isArray(r.data.featured) && r.data.featured.length === 1);
});

test('home strip with nothing at all: empty (the section hides itself)', async () => {
  artworks = []; portfolio = [];
  const r = (await call('GET /')).rendered;
  assert.deepEqual(r.data.portfolioStrip, []); assert.equal(r.data.portfolioTotal, 0);
});

test('Portfolio page: every photo at once (newest first), grid price, tap = that photo\'s own page, no photo = skipped', async () => {
  artworks = [art(1)];
  portfolio = [shot(1, { category: 'Blood Art', size: 'A2' }), shot(2, { category: 'Pencil Art', size: 'A4', title: 'Little Krishna' }), shot(3, { category: 'Pencil Art', size: 'A3' }), shot(4, { image_url: '' }), shot(5, { category: 'Old Removed Type', size: 'A4' })];
  const r = (await call('GET /our-portfolio')).rendered;
  assert.equal(r.view, 'our-portfolio');
  const { items } = r.data;
  assert.deepEqual(items.map(i => i.id), ['p1', 'p2', 'p3', 'p5']);               // all of them, newest first, the one without a photo skipped
  const pencil = items.find(i => i.id === 'p2');
  assert.equal(pencil.price, '1500'); assert.equal(pencil.href, '/our-portfolio/p2');
  assert.equal(items.find(i => i.id === 'p3').price, '2500');
  assert.equal(items.find(i => i.id === 'p1').price, '4000');
  assert.equal(r.data.types, undefined); assert.equal(r.data.activeType, undefined);   // no categories on this page
  // nothing from the Shop artworks leaks onto the Portfolio page
  assert.ok(items.every(i => i.image_url.indexOf('/shot') !== -1));
  portfolio = []; artworks = [];
  assert.deepEqual((await call('GET /our-portfolio')).rendered.data.items, []);
});

test('Portfolio page before any Portfolio photo exists: shows the Shop artworks (Featured first), tap = the Shop artwork page; own photos replace them', async () => {
  portfolio = [];
  artworks = [art(1), art(2, { category: 'Blood Art', size: 'A2', featured: true }), art(3, { image: '' }), art(4, { artwork_mode: 'original', price: '12000', size: '30x40 cm' })];
  let d = (await call('GET /our-portfolio')).rendered.data;
  assert.deepEqual(d.items.map(i => i.id), ['a2', 'a1', 'a4']);                 // Featured first, then newest; no photo = skipped
  assert.equal(d.items[0].href, '/portfolio/a2'); assert.equal(d.items[0].price, '4000');
  assert.equal(d.items[0].image_url, artworks[1].image);
  assert.equal(d.items[2].href, '/portfolio/a4'); assert.equal(d.items[2].price, '');   // an old original: no price of its own any more, and 30x40 cm is not on the price list
  portfolio = [shot(1, { category: 'Colour Art', size: 'A4' })];                 // the first Portfolio photo takes over completely
  d = (await call('GET /our-portfolio')).rendered.data;
  assert.deepEqual(d.items.map(i => i.id), ['p1']);
  artworks = [];
});

test('homepage art-type cards work exactly as before: Shop link by default, the admin\'s own link when typed', async () => {
  artworks = []; portfolio = [];
  cards = [
    { _id: 'c1', art_type: 'Pencil Art', button_text: 'Explore Pencil Art', button_link: '' },
    { _id: 'c3', art_type: 'Blood Art', button_text: 'Explore Blood Art', button_link: '/custom-page' }
  ];
  const r = (await call('GET /')).rendered;
  const link = (n) => r.data.categoryPreviews.find(c => c.name === n).button_link;
  assert.equal(link('Pencil Art'), '/portfolio?category=Pencil%20Art');      // the Shop page for the art type, as before
  assert.equal(link('Colour Art'), '/portfolio?category=Colour%20Art');      // no card saved yet: same default
  assert.equal(link('Blood Art'), '/custom-page');
  cards = [];
});

test('a Portfolio photo\'s own page: big photo, grid price, Order button link; other photos below; missing = 404', async () => {
  artworks = [];
  portfolio = [shot(1, { category: 'Blood Art', size: 'A2', title: 'Warrior' }), shot(2, { category: 'Pencil Art', size: 'A4' }), shot(3, { category: 'Pencil Art', size: 'A5' }), shot(4, { image_url: '' })];
  for (let i = 5; i <= 9; i++) portfolio.push(shot(i));
  let o = await call('GET /our-portfolio/:id', { params: { id: 'p1' } });
  assert.equal(o.rendered.view, 'our-portfolio-item');
  const d = o.rendered.data;
  assert.equal(d.item.id, 'p1'); assert.equal(d.item.price, '4000');                                  // Pricing grid: Blood Art A2
  assert.equal(d.orderHref, '/order?art_type=Blood%20Art&size=A2');                                  // the Order button
  assert.equal(d.more.length, 4); assert.ok(!d.more.some(m => m.id === 'p1' || m.id === 'p4'));       // others, never itself, never one without a photo
  assert.ok(d.more.every(m => m.href === '/our-portfolio/' + m.id));
  o = await call('GET /our-portfolio/:id', { params: { id: 'p3' } });
  assert.equal(o.rendered.data.item.price, ''); assert.equal(o.rendered.data.orderHref, '/order?art_type=Pencil%20Art&size=A5');   // no grid price: no invented number
  o = await call('GET /our-portfolio/:id', { params: { id: 'p4' } });                                  // a photo-less record
  assert.equal(o.rendered.view, '404'); assert.equal(o.status, 404);
  o = await call('GET /our-portfolio/:id', { params: { id: 'nope' } });
  assert.equal(o.rendered.view, '404'); assert.equal(o.status, 404);
  portfolio = [];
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

// ---------------- "Portfolio" links open the Portfolio page; Shop links stay on the Shop ----------------
const fs = require('fs'), path = require('path');
const siteLayout = require('../layout-config');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const label = (nav) => nav.map(i => i.label);

test('menu: a saved menu without a Portfolio link gets one right before the Shop item; Courses and the rest keep their places', () => {
  const saved = [
    { type: 'link', label: 'Home', url: '/' }, { type: 'link', label: 'Meet the Artist', url: '/about' },
    { type: 'shop', label: 'Shop', url: '/portfolio' },
    { type: 'dropdown', label: 'More', children: [{ label: 'Contact', url: '/contact' }, { label: 'Gift Finder', url: '/portfolio' }] }
  ];
  const nav = siteLayout.getNav({ nav_items_json: JSON.stringify(saved), courses_enabled: 'on' });
  assert.deepEqual(label(nav), ['Home', 'Meet the Artist', 'Portfolio', 'Shop', 'Courses', 'More']);
  assert.equal(nav.find(i => i.label === 'Portfolio').url, '/our-portfolio');
  assert.equal(nav.find(i => i.type === 'shop').url, '/portfolio');                                         // the Shop menu still opens the Shop
  assert.equal(nav.find(i => i.type === 'dropdown').children.find(c => c.label === 'Gift Finder').url, '/portfolio');
  assert.equal(JSON.parse(JSON.stringify(saved)).length, 4);                                                // the saved list itself is never changed
  assert.deepEqual(label(siteLayout.getNav({ nav_items_json: JSON.stringify(saved) })), ['Home', 'Meet the Artist', 'Portfolio', 'Shop', 'More']);   // courses off
});

test('menu: no saved menu = the default one with the Portfolio link; no Shop item = before the first dropdown', () => {
  assert.deepEqual(label(siteLayout.getNav({})), ['Home', 'Portfolio', 'Portraits', 'Gallery', 'More']);
  const noShop = [{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'Contact', url: '/contact' }] }];
  assert.deepEqual(label(siteLayout.getNav({ nav_items_json: JSON.stringify(noShop) })), ['Home', 'Portfolio', 'More']);
  assert.deepEqual(label(siteLayout.getNav({ nav_items_json: JSON.stringify([{ type: 'link', label: 'Home', url: '/' }]) })), ['Home', 'Portfolio']);
});

test('menu: never a second Portfolio link when the menu already has one (any label, top level or inside a dropdown, relative or full address)', () => {
  const base = [{ type: 'link', label: 'Home', url: '/' }, { type: 'shop', label: 'Shop', url: '/portfolio' }];
  const count = (nav) => nav.filter(i => /our-portfolio/.test(i.url) || (i.children || []).some(c => /our-portfolio/.test(c.url))).length;
  const cases = [
    base.concat([{ type: 'link', label: 'Our Work', url: '/our-portfolio' }]),
    base.concat([{ type: 'dropdown', label: 'More', children: [{ label: 'Portfolio', url: '/our-portfolio/' }] }]),
    base.concat([{ type: 'link', label: 'Work', url: 'https://kishor-kanna-artss.onrender.com/our-portfolio?x=1' }])
  ];
  cases.forEach(c => { const n = siteLayout.getNav({ nav_items_json: JSON.stringify(c) }); assert.equal(count(n), 1); assert.equal(n.length, c.length); });
});

test('menu: once the admin has saved the menu, it is used exactly as saved (the Portfolio link can be deleted for good)', () => {
  const saved = [{ type: 'link', label: 'Home', url: '/' }, { type: 'shop', label: 'Shop', url: '/portfolio' }];
  const nav = siteLayout.getNav({ nav_items_json: JSON.stringify(saved), nav_portfolio_decided: '1' });
  assert.deepEqual(label(nav), ['Home', 'Shop']);
  assert.deepEqual(label(siteLayout.getNav({ nav_portfolio_decided: '1' })), ['Home', 'Portraits', 'Gallery', 'More']);
});

test('admin Site Layout: saving the menu marks it as the admin\'s own (so a deleted Portfolio link stays deleted); reset puts the automatic link back', async () => {
  settingsLog.length = 0;
  const navJson = JSON.stringify([{ type: 'link', label: 'Home', url: '/' }, { type: 'link', label: 'Portfolio', url: '/our-portfolio' }, { type: 'shop', label: 'Shop', url: '/portfolio' }]);
  let o = await call('POST /admin/site-layout/save', { body: { nav_json: navJson, stats_json: '[]', promises_json: '[]', footer_json: '{}' } });
  assert.equal(o.redirected, '/admin/site-layout?saved=1');
  const last = (k) => { const r = settingsLog.filter(x => x[0] === k); return r.length ? r[r.length - 1][1] : undefined; };
  assert.equal(last('nav_portfolio_decided'), '1');
  assert.deepEqual(JSON.parse(last('nav_items_json')).map(i => i.label), ['Home', 'Portfolio', 'Shop']);   // saved exactly as sent
  settingsLog.length = 0;
  o = await call('POST /admin/site-layout/reset');
  assert.equal(o.redirected, '/admin/site-layout?reset=1');
  assert.equal(last('nav_portfolio_decided'), '');                                                           // cleared: the default menu gets its Portfolio link again
  assert.equal(last('nav_items_json'), '');
});

test('banner button and footer "Portfolio" link open the Portfolio page; the Shop menu stays on the Shop', () => {
  // The banner's buttons are drawn from the Homepage Builder's hero settings (tests/home-hero.test.js renders the banner and
  // checks the finished links); here: the standard links are the Portfolio page and the order form, never the Shop.
  const hero = read('views/partials/home/hero.ejs');
  const standard = require('../home-config').defaultHero();
  assert.equal(standard.btn2Url, '/our-portfolio');
  assert.equal(standard.btn1Url, '/order');
  assert.ok(/<a class="kkh-btn kkh-btn-line" href="<%= _hv\.btn2\.url %>">/.test(hero));
  assert.ok(/<a class="kkh-btn kkh-btn-gold" href="<%= _hv\.btn1\.url %>">/.test(hero));
  assert.ok(!/href="\/portfolio"/.test(hero));                                                      // nothing in the banner still opens the Shop
  const footer = read('views/partials/footer.ejs');
  assert.ok(footer.includes('<a href="/our-portfolio">Portfolio</a>'));
  assert.ok(!footer.includes('<a href="/portfolio">Portfolio</a>'));
  assert.ok(footer.includes('<a href="/art/<%= String(cat)'));                                       // "Our Services" art-type links open that style's own page (tests/seo-style-pages.test.js)...
  assert.ok(read('views/art-style.ejs').includes('href="/portfolio?category=<%= encodeURIComponent(_name) %>">See in the Shop'));  // ...which has a "See in the Shop" link
  const nav = read('views/partials/main-nav-links.ejs');
  assert.ok(nav.includes('href="/portfolio?category='));                                             // Shop menu: art types -> Shop
  assert.ok(nav.includes("item.url || '/portfolio'"));                                               // ...and "View All Portraits" -> Shop
});

// ---------------- Instagram gallery (homepage carousel) ----------------
const ig = (i, o) => Object.assign({ _id: 'g' + i, image_url: 'https://res.cloudinary.com/x/image/upload/ig' + i + '.jpg', caption: 'Reel ' + i, link_url: 'https://www.instagram.com/reel/R' + i + '/', created_at: new Date(2026, 5, i).toISOString() }, o || {});

test('home page feeds the Instagram carousel the 12 newest photos, with the fields the page reads', async () => {
  artworks = []; portfolio = []; instagram = [];
  for (let i = 1; i <= 15; i++) instagram.push(ig(i));
  const r = (await call('GET /')).rendered;
  const list = r.data.instagramPhotos;
  assert.equal(list.length, 12);                                              // a carousel of 12 is plenty; more would only make the dots long
  assert.equal(list[0].id, 'g15');                                            // newest first
  assert.equal(list[11].id, 'g4');
  assert.ok(list.every(x => x.image_url && x.link_url && x.caption));        // image_url / link_url / caption = what Admin saves
  instagram = [];
  assert.deepEqual((await call('GET /')).rendered.data.instagramPhotos, []);  // none: the section hides itself
});

test('admin Instagram Gallery: add a photo with its reel link, list it, delete it', async () => {
  instagram = []; uploads = 0;
  let r = await call('POST /admin/instagram-gallery/save', { body: { caption: 'Baby Krishna reel', link_url: 'https://www.instagram.com/reel/ABC123/' }, file: png() });
  assert.equal(r.redirected, '/admin/instagram-gallery');
  assert.equal(instagram.length, 1);
  assert.equal(instagram[0].caption, 'Baby Krishna reel');
  assert.equal(instagram[0].link_url, 'https://www.instagram.com/reel/ABC123/');
  assert.match(instagram[0].image_url, /^https:\/\/res\.cloudinary\.com/);
  await call('POST /admin/instagram-gallery/save', { body: { caption: '', link_url: '' }, file: png() });          // no link typed = profile (decided by the page)
  assert.equal(instagram.length, 2); assert.equal(instagram[1].link_url, '');
  await call('POST /admin/instagram-gallery/save', { body: { caption: 'x' } });                                    // no picture: nothing stored
  assert.equal(instagram.length, 2);
  const list = (await call('GET /admin/instagram-gallery')).rendered;
  assert.equal(list.view, 'admin/instagram-gallery'); assert.equal(list.data.photos.length, 2);
  await call('POST /admin/instagram-gallery/:id/delete', { params: { id: instagram[0]._id } });
  assert.equal(instagram.length, 1);
  instagram = [];
});

test('Instagram carousel page: reads the saved field names, only opens http(s) links, never crops, keeps working without JavaScript', () => {
  const v = read('views/partials/home/instagram.ejs');
  assert.ok(v.includes('p.image_url || p.image'));                           // the old section read p.image, which Admin never saves = blank pictures
  assert.ok(v.includes('/^https?:\\/\\//i.test(link)'));                     // a saved link that is not http(s) is never used as an address
  assert.ok(v.includes('target="_blank" rel="noopener noreferrer"'));       // the reel opens in a new tab, safely
  assert.ok(v.includes('object-fit: contain'));                              // the picture is shown whole
  assert.ok(v.includes('.igc:not(.is-js)'));                                 // no-JavaScript fallback: a swipeable row
  assert.ok(v.includes('prefers-reduced-motion'));                           // no auto-scroll for people who asked for less motion
  assert.ok(!/igc-pause/.test(v));                                           // dots only: no pause button
  assert.ok(v.includes('igc-kb'));                                           // the focus ring shows only for keyboard users (never left behind by a tap or click)
  assert.ok(!/instagramPhotos\.forEach/.test(v));                            // old markup is gone
  assert.ok(read('views/admin/instagram-gallery.ejs').includes('Copy link'));  // admin explains how to get the reel link
});
