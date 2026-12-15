// Gifting: occasion pages (/gifts/<occasion>), clickable occasion cards, the optional gift message, the occasion saved on the order, and the
// "gift orders by occasion" chart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/public', 'routes/orders', 'routes/admin/core', 'routes/admin/content']);
const { mongo, call, mail, ADMIN } = H;
const gifts = require('../services/gifts');
const fakeDb = require('../db');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// The test database answers "no occasions / art types / sizes" by default; give it the shop's real defaults.
const OCCASIONS = [['Birthday', '🎂'], ['Anniversary', '💞'], ['Wedding', '💍'], ['Family', '👨‍👩‍👧‍👦'], ['Baby', '👶'], ['Memorial', '🕊️'], ['Graduation', '🎓'], ['Corporate Gifts', '🎁']]
  .map(([name, emoji]) => ({ name, emoji }));
fakeDb.getOccasions = async () => OCCASIONS;
fakeDb.getArtTypes = async () => ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art', 'Canvas Art', 'Blood Art'];
fakeDb.getSizes = async () => ['A5', 'A4', 'A3', 'A2', 'Custom'];

function ejsProblems(src) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => src.slice(0, i).split('\n').length;
  while ((m = re.exec(src))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}

function seed() {
  mongo.reset(); mail.length = 0;
  mongo.seed('services', [
    { _id: 's1', title: 'Graphite Pencil Art', prices: { A5: '1500', A4: '2500', A3: '4000' }, created_at: new Date() },
    { _id: 's2', title: 'Charcoal Art', prices: { A4: '3000', A3: '4500' }, created_at: new Date() }
  ]);
  mongo.seed('artworks', [
    { _id: 'aaaaaaaaaaaaaaaaaaaaaaa1', title: 'Asha', category: 'Graphite Pencil Art', size: 'A4', image: 'https://img.example/a.jpg', created_at: new Date('2026-01-02') }
  ]);
  mongo.seed('portfolio_items', [
    { _id: 'bbbbbbbbbbbbbbbbbbbbbbb1', title: 'Finished work', category: 'Charcoal Art', size: 'A4', image_url: 'https://img.example/p.jpg', created_at: new Date('2026-02-01') }
  ]);
}

// ---------------------------------------------------------------- the small helpers
test('gift helpers: page label, the line for each occasion, only listed occasions are accepted, the message is one clean line of at most 300 characters', () => {
  assert.equal(gifts.labelFor('Anniversary'), 'Anniversary Gift');
  assert.equal(gifts.labelFor('Corporate Gifts'), 'Corporate Gifts');
  assert.equal(gifts.labelFor('  Baby '), 'Baby Gift');
  OCCASIONS.forEach((o) => assert.ok(gifts.lineFor(o.name).length > 20 && !/\n/.test(gifts.lineFor(o.name)), o.name));
  assert.notEqual(gifts.lineFor('Anniversary'), gifts.lineFor('Birthday'));
  assert.equal(gifts.lineFor('Something new the owner added'), gifts.lineFor('another new one'), 'a new occasion gets the general line');
  assert.equal(gifts.cleanOccasion('anniversary', OCCASIONS), 'Anniversary');
  assert.equal(gifts.cleanOccasion('  WEDDING ', OCCASIONS), 'Wedding');
  assert.equal(gifts.cleanOccasion('Free iPhone, call 999', OCCASIONS), '', 'text that is not one of the cards is dropped');
  assert.equal(gifts.cleanOccasion('', OCCASIONS), '');
  assert.equal(gifts.cleanOccasion('Birthday', []), '');
  assert.equal(gifts.cleanMessage('Happy\n\nanniversary,\t with   love\u0000!'), 'Happy anniversary, with love !');
  assert.equal(gifts.cleanMessage('x'.repeat(500)).length, 300);
  assert.equal(gifts.cleanMessage(null), '');
});

test('gift orders by occasion: counted by occasion, cancelled ones left out, messages counted separately', () => {
  const s = gifts.summarize([
    { occasion: 'Anniversary', gift_message: 'Love you' }, { occasion: 'Anniversary' }, { occasion: 'Birthday', gift_message: 'Happy birthday' },
    { occasion: 'Birthday', status: 'Cancelled', gift_message: 'x' }, { status: 'Received' }, null, { gift_message: 'a message with no occasion' }
  ], 8);
  assert.deepEqual(s.rows.map((r) => [r.label, r.count, r.percent]), [['Anniversary', 2, 67], ['Birthday', 1, 33]]);
  assert.equal(s.giftOrders, 3);
  assert.equal(s.messages, 3);
  assert.equal(s.max, 2);
  assert.deepEqual(gifts.summarize([], 8).rows, []);
});

// ---------------------------------------------------------------- the occasion pages
test('an occasion page: its own label and line, the "from" price of every art style, our own work in whole rows, and an Order link that carries the occasion', async () => {
  seed();
  const r = await call('GET /gifts/:slug', { params: { slug: 'anniversary' } });
  assert.equal(r.rendered.view, 'gift-occasion');
  const d = r.rendered.data;
  assert.equal(d.occasion.label, 'Anniversary Gift');
  assert.equal(d.occasion.slug, 'anniversary');
  assert.equal(d.occasion.line, gifts.lineFor('Anniversary'));
  assert.equal(d.orderHref, '/order?occasion=Anniversary');
  assert.deepEqual(d.styles.map((s) => [s.name, s.from]), [['Graphite Pencil Art', 1500], ['Charcoal Art', 3000], ['Watercolour Art', 0], ['Canvas Art', 0], ['Blood Art', 0]]);
  assert.equal(d.fromPrice, 1500);
  assert.deepEqual(d.cards.map((c) => c.title), ['Finished work', 'Asha']);
  assert.ok(!d.others.some((o) => o.name === 'Anniversary'));
  assert.equal(d.others.length, 7);
  assert.ok(d.others.some((o) => o.slug === 'corporate-gifts'));
  const corp = (await call('GET /gifts/:slug', { params: { slug: 'corporate-gifts' } })).rendered.data;
  assert.equal(corp.occasion.label, 'Corporate Gifts');
  assert.equal(corp.orderHref, '/order?occasion=Corporate%20Gifts');
});

test('an occasion page shows whole rows of photos (4 across), 8 at most, and an unknown address is a 404', async () => {
  seed();
  for (let i = 0; i < 4; i += 1) mongo.all('artworks').push({ _id: 'cccccccccccccccccccccc' + String(10 + i), title: 'P' + i, category: 'Canvas Art', size: 'A4', image: 'https://img.example/' + i + '.jpg', created_at: new Date(2026, 1, 1 + i) });
  let d = (await call('GET /gifts/:slug', { params: { slug: 'birthday' } })).rendered.data;
  assert.equal(d.totalCards, 6);
  assert.equal(d.cards.length, 4, 'no lonely fifth and sixth photo on a second row');
  for (let i = 4; i < 14; i += 1) mongo.all('artworks').push({ _id: 'cccccccccccccccccccccc' + String(10 + i), title: 'P' + i, category: 'Canvas Art', size: 'A4', image: 'https://img.example/' + i + '.jpg', created_at: new Date(2026, 1, 1 + i) });
  d = (await call('GET /gifts/:slug', { params: { slug: 'birthday' } })).rendered.data;
  assert.equal(d.cards.length, 8);
  const bad = await call('GET /gifts/:slug', { params: { slug: 'not-an-occasion' } });
  assert.equal(bad.status, 404);
  assert.equal(bad.rendered.view, '404');
  assert.equal((await call('GET /gifts/:slug', { params: { slug: '<script>' } })).status, 404);
  const idx = await call('GET /gifts', {});
  assert.equal(idx.redirected, '/#occasions');
});

test('a renamed occasion gets its own page by itself (the list is Admin > Homepage Content)', async () => {
  seed();
  const saved = fakeDb.getOccasions;
  fakeDb.getOccasions = async () => OCCASIONS.map((o) => (o.name === 'Memorial' ? { name: 'Pongal', emoji: '🌾' } : o));
  try {
    const r = await call('GET /gifts/:slug', { params: { slug: 'pongal' } });
    assert.equal(r.rendered.view, 'gift-occasion');
    assert.equal(r.rendered.data.occasion.label, 'Pongal Gift');
    assert.equal(r.rendered.data.occasion.line, gifts.lineFor('whatever'));
    assert.equal((await call('GET /gifts/:slug', { params: { slug: 'memorial' } })).status, 404);
  } finally { fakeDb.getOccasions = saved; }
});

test('every occasion is in the sitemap and every home card links to its own page', async () => {
  seed();
  const xml = String((await call('GET /sitemap.xml', {})).sent || '');
  OCCASIONS.forEach((o) => assert.match(xml, new RegExp('/gifts/' + o.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '</loc>'), o.name));
  const card = read('views/partials/home/occasions.ejs');
  assert.match(card, /href="\/gifts\/<%= String\(o\.name\)\.toLowerCase\(\)/);
  assert.doesNotMatch(card, /class="occasion-card reveal" href="\/order"/);
});

test('the occasion page view: well-formed, one h1, an Order button, breadcrumbs, no nested links, only site theme colours', () => {
  const v = read('views/gift-occasion.ejs');
  assert.deepEqual(ejsProblems(v), []);
  assert.equal((v.match(/<h1\b/g) || []).length, 1);
  assert.match(v, /href="<%= orderHref %>">Order your <%= occasion\.label %>/);
  assert.match(v, /orderHref %>&amp;art_type=<%= encodeURIComponent\(st\.name\) %>/);
  assert.match(v, /partials\/breadcrumbs/);
  assert.match(v, /partials\/portfolio-grid/);
  assert.doesNotMatch(v.replace(/var\([^)]*\)/g, ''), /#[0-9a-fA-F]{3,8}\b/, 'colours come from the site theme');
  const li = v.match(/<li>[\s\S]*?<\/li>/g) || [];
  li.forEach((x) => assert.ok(!/<a [^>]*>[^<]*<a /.test(x), 'a link inside a link'));
});

// ---------------------------------------------------------------- the order form and the order
let seq = 0;
const photo = () => 'data:image/jpeg;base64,' + Buffer.from('photo-' + (++seq) + '-................').toString('base64');
async function placeOrder(extra) {
  seed();
  mongo.unique('orders', 'checkout_token');
  process.env.NOTIFY_EMAIL = 'owner@example.com';
  const body = Object.assign({ name: 'Asha', phone: '9876510' + String(100 + seq), email: 'a' + seq + '@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
    address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', checkout_token: 'tok-' + seq, compressed_image_data: photo() }, extra || {});
  const r = await call('POST /order', { body });
  assert.ok(r.rendered && r.rendered.data && r.rendered.data.success, 'order placed: ' + JSON.stringify(r.rendered && r.rendered.data && r.rendered.data.error));
  return { order: mongo.all('orders')[mongo.all('orders').length - 1], result: r };
}
test('/order opens with the occasion chosen when it is one of the cards, and ignores any other text', async () => {
  seed();
  const ok = await call('GET /order', { query: { occasion: 'anniversary', art_type: 'Graphite Pencil Art' } });
  assert.equal(ok.rendered.data.old.occasion, 'Anniversary');
  const bad = await call('GET /order', { query: { occasion: '<b>Free money</b>' } });
  assert.ok(!bad.rendered.data.old.occasion);
  const none = await call('GET /order', { query: {} });
  assert.ok(!none.rendered.data.old.occasion);
});

test('the order form has an optional gift message box (300 characters) and shows the occasion', () => {
  const v = read('views/order.ejs');
  assert.match(v, /<textarea name="gift_message" rows="2" maxlength="300"/);
  assert.match(v, /Gift for: <b><%= old\.occasion %><\/b>/);
  assert.match(v, /We write your message on a small card and send it with the artwork/);
  assert.deepEqual(ejsProblems(v).filter((p) => /gift/i.test(p)), []);
});

test('placing an order saves the occasion and the gift message as their own fields, and both show in the notes the artist reads', async () => {
  const placed = await placeOrder({ occasion: 'wedding', gift_message: 'Congratulations\non your wedding!\u0000', notes: 'Soft background' });
  assert.equal(placed.order.occasion, 'Wedding');
  assert.equal(placed.order.gift_message, 'Congratulations on your wedding!');
  assert.match(placed.order.notes, /Occasion: Wedding/);
  assert.match(placed.order.notes, /GIFT MESSAGE — write it on a card: "Congratulations on your wedding!"/);
  assert.match(placed.order.notes, /Soft background/);
  assert.ok(mail.some((m) => /GIFT MESSAGE/.test(m.html)), 'the owner\'s new-order email carries the message too');
});

test('an order with no occasion or a made-up one saves none, and an order with no message has no message line', async () => {
  const a = await placeOrder({ occasion: 'Free iPhone', notes: 'x' });
  assert.equal(a.order.occasion, null);
  assert.equal(a.order.gift_message, null);
  assert.doesNotMatch(a.order.notes, /Occasion:|GIFT MESSAGE/);
});

test('the order still goes through when the occasion list cannot be read', async () => {
  const saved = fakeDb.getOccasions;
  fakeDb.getOccasions = async () => { throw new Error('database hiccup'); };
  try {
    const a = await placeOrder({ occasion: 'Wedding', gift_message: 'Best wishes' });
    assert.equal(a.order.occasion, null, 'no occasion saved');
    assert.equal(a.order.gift_message, 'Best wishes', 'the message is still kept');
    const page = await call('GET /order', { query: { occasion: 'wedding' } });
    assert.ok(!page.rendered.data.old.occasion);
  } finally { fakeDb.getOccasions = saved; }
  delete fakeDb.getOccasions;
  try {
    const b = await placeOrder({ occasion: 'Wedding' });
    assert.equal(b.order.occasion, null);
  } finally { fakeDb.getOccasions = saved; }
});

// ---------------------------------------------------------------- analytics
test('Analytics shows gift orders by occasion next to where orders come from', async () => {
  seed();
  mongo.seed('orders', [
    { _id: 'f00000000000000000000001', order_code: 'A', status: 'Received', occasion: 'Anniversary', gift_message: 'Love', created_at: new Date() },
    { _id: 'f00000000000000000000002', order_code: 'B', status: 'Received', occasion: 'Anniversary', created_at: new Date() },
    { _id: 'f00000000000000000000003', order_code: 'C', status: 'Received', occasion: 'Birthday', created_at: new Date() }
  ]);
  const r = await call('GET /admin/analytics', { session: ADMIN });
  assert.equal(r.rendered.view, 'admin/analytics');
  const g = r.rendered.data.giftStats;
  assert.deepEqual(g.rows.map((x) => [x.label, x.count]), [['Anniversary', 2], ['Birthday', 1]]);
  assert.equal(g.messages, 1);
  const v = read('views/admin/analytics.ejs');
  assert.match(v, /id="gift-orders"/);
  assert.doesNotMatch(v, /id="order-sources" style="grid-column/, 'the two cards sit side by side, no empty half');
  assert.deepEqual(ejsProblems(v), []);
});

// ---------------------------------------------------------------- photos ticked for an occasion (Admin > Portfolio Photos)
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const png = () => ({ buffer: PNG, mimetype: 'image/png', originalname: 'x.png' });
const LOCALS = { artTypes: ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art'], sizes: ['A4', 'A3'] };

test('ticked occasions: only names on the homepage list are kept, once each, in homepage order; a plain text value works too', () => {
  assert.deepEqual(gifts.cleanTags(['wedding', 'Anniversary', 'Free iPhone', 'WEDDING'], OCCASIONS), ['Anniversary', 'Wedding']);
  assert.deepEqual(gifts.cleanTags('baby', OCCASIONS), ['Baby']);
  assert.deepEqual(gifts.cleanTags(undefined, OCCASIONS), []);
  assert.deepEqual(gifts.cleanTags(['<script>'], OCCASIONS), []);
  assert.equal(gifts.hasTag({ occasion_tags: ['Wedding'] }, 'wedding'), true);
  assert.equal(gifts.hasTag({ occasion_tags: ['Wedding'] }, 'Baby'), false);
  assert.equal(gifts.hasTag({}, 'Baby'), false);
  assert.equal(gifts.hasTag(null, 'Baby'), false);
  assert.equal(gifts.hasTag({ occasion_tags: ['Wedding'] }, ''), false);
});

test('own text for an occasion page: one clean line of at most 160 characters; blank uses our line', () => {
  assert.equal(gifts.pickLine('Anniversary', ''), gifts.lineFor('Anniversary'));
  assert.equal(gifts.pickLine('Anniversary', '   '), gifts.lineFor('Anniversary'));
  assert.equal(gifts.pickLine('Anniversary', 'Our  own\ntext'), 'Our own text');
  assert.equal(gifts.pickLine('Anniversary', 'x'.repeat(400)).length, 160);
});

test('home card picture: the newest photo ticked for an occasion; none ticked = no picture (the emoji stays)', () => {
  const photos = [
    { image_url: 'new-wedding.jpg', occasion_tags: ['Wedding'] },
    { image_url: 'old-wedding.jpg', occasion_tags: ['Wedding', 'Anniversary'] },
    { image_url: '', occasion_tags: ['Baby'] },
    { image_url: 'plain.jpg' }
  ];
  assert.deepEqual(gifts.coversFor(OCCASIONS, photos), { Anniversary: 'old-wedding.jpg', Wedding: 'new-wedding.jpg' });
  assert.deepEqual(gifts.coversFor(OCCASIONS, []), {});
});

function tagPhoto(n, cat, tags) { return { _id: 'dddddddddddddddddddddd' + String(10 + n), title: 'Ph' + n, category: cat, size: 'A4', image_url: 'https://img.example/ph' + n + '.jpg', occasion_tags: tags, created_at: new Date(2026, 2, 1 + n) }; }

test('an occasion page with a whole row of ticked photos shows only those, with a heading that says so', async () => {
  seed(); mongo.all('portfolio_items').length = 0;
  for (let i = 0; i < 5; i += 1) mongo.all('portfolio_items').push(tagPhoto(i, 'Charcoal Art', ['Anniversary']));
  mongo.all('portfolio_items').push(tagPhoto(9, 'Graphite Pencil Art', ['Graduation']));
  const d = (await call('GET /gifts/:slug', { params: { slug: 'anniversary' } })).rendered.data;
  assert.equal(d.taggedOnly, true);
  assert.equal(d.cards.length, 4, 'whole row');
  assert.ok(d.cards.every(c => /^Ph[0-4]$/.test(c.title)), 'only the ticked ones: ' + d.cards.map(c => c.title));
  assert.equal(d.totalCards, 5);
  const grad = (await call('GET /gifts/:slug', { params: { slug: 'graduation' } })).rendered.data;
  assert.equal(grad.taggedOnly, false, 'one ticked photo is not a whole row');
  assert.equal(grad.cards[0].title, 'Ph9', 'it leads');
  assert.ok(grad.cards.length >= 1);
});

test('with only a few ticked photos they lead and the rest of our work fills the row', async () => {
  seed(); mongo.all('portfolio_items').length = 0;
  mongo.all('portfolio_items').push(tagPhoto(1, 'Graphite Pencil Art', ['Wedding']), tagPhoto(2, 'Charcoal Art', []), tagPhoto(3, 'Charcoal Art', undefined), tagPhoto(4, 'Charcoal Art', ['Baby']));
  const d = (await call('GET /gifts/:slug', { params: { slug: 'wedding' } })).rendered.data;
  assert.equal(d.taggedOnly, false);
  assert.equal(d.cards[0].title, 'Ph1');
  assert.ok(d.cards.length >= 4 && d.cards.length % 4 === 0);
});

test('art styles that have a photo ticked for the occasion are listed first; the rest keep their order', async () => {
  seed(); mongo.all('portfolio_items').length = 0;
  mongo.all('portfolio_items').push(tagPhoto(1, 'Blood Art', ['Baby']), tagPhoto(2, 'canvas art', ['Baby']));
  const d = (await call('GET /gifts/:slug', { params: { slug: 'baby' } })).rendered.data;
  assert.deepEqual(d.styles.map(s => s.name), ['Canvas Art', 'Blood Art', 'Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art']);
  const plain = (await call('GET /gifts/:slug', { params: { slug: 'wedding' } })).rendered.data;
  assert.deepEqual(plain.styles.map(s => s.name), ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art', 'Canvas Art', 'Blood Art']);
});

test('the owner\'s own text replaces our line on that page', async () => {
  seed();
  const saved = fakeDb.getOccasions;
  fakeDb.getOccasions = async () => OCCASIONS.map((o) => (o.name === 'Wedding' ? Object.assign({ line: 'Our own wedding words.' }, o) : o));
  try {
    assert.equal((await call('GET /gifts/:slug', { params: { slug: 'wedding' } })).rendered.data.occasion.line, 'Our own wedding words.');
    assert.equal((await call('GET /gifts/:slug', { params: { slug: 'birthday' } })).rendered.data.occasion.line, gifts.lineFor('Birthday'));
  } finally { fakeDb.getOccasions = saved; }
});

test('admin: tick occasions when adding photos; an edit changes them; an old open page without the tick boxes leaves them alone', async () => {
  seed(); mongo.all('portfolio_items').length = 0;
  let r = await call('POST /admin/portfolio-photos/add', { session: ADMIN, locals: LOCALS, files: [png(), png()], body: { category: 'Charcoal Art', size: 'A4', occasion_tags: ['wedding', 'Anniversary', 'Free iPhone'] } });
  assert.match(r.redirected, /msg=2%20photos%20added/);
  assert.deepEqual(mongo.all('portfolio_items').map(p => p.occasion_tags), [['Anniversary', 'Wedding'], ['Anniversary', 'Wedding']]);
  r = await call('POST /admin/portfolio-photos/add', { session: ADMIN, locals: LOCALS, files: [png()], body: { category: 'Charcoal Art', size: 'A4' } });
  assert.deepEqual(mongo.all('portfolio_items')[2].occasion_tags, [], 'none ticked = an empty list');
  const id = mongo.all('portfolio_items')[0]._id;
  r = await call('POST /admin/portfolio-photos/:id/update', { session: ADMIN, locals: LOCALS, params: { id }, body: { title: 'New', category: 'Charcoal Art', size: 'A4', occasion_form: '1', occasion_tags: 'baby' } });
  assert.match(r.redirected, /msg=Saved/);
  assert.deepEqual(mongo.all('portfolio_items')[0].occasion_tags, ['Baby']);
  r = await call('POST /admin/portfolio-photos/:id/update', { session: ADMIN, locals: LOCALS, params: { id }, body: { title: 'Newer', category: 'Charcoal Art', size: 'A4' } });
  assert.equal(mongo.all('portfolio_items')[0].title, 'Newer');
  assert.deepEqual(mongo.all('portfolio_items')[0].occasion_tags, ['Baby'], 'an old page without the tick boxes must not clear them');
  r = await call('POST /admin/portfolio-photos/:id/update', { session: ADMIN, locals: LOCALS, params: { id }, body: { title: 'Newer', category: 'Charcoal Art', size: 'A4', occasion_form: '1' } });
  assert.deepEqual(mongo.all('portfolio_items')[0].occasion_tags, [], 'form sent with nothing ticked = cleared');
  const list = (await call('GET /admin/portfolio-photos', { session: ADMIN, locals: LOCALS })).rendered;
  assert.deepEqual(list.data.occasions.map(o => o.name), OCCASIONS.map(o => o.name));
});

test('the admin photo page has tick boxes (add and each photo) and the home card shows a ticked photo as its picture', () => {
  const v = read('views/admin/portfolio-photos.ejs');
  assert.equal((v.match(/name="occasion_tags"/g) || []).length, 2);
  assert.match(v, /name="occasion_form" value="1"/);
  assert.deepEqual(ejsProblems(v), []);
  const card = read('views/partials/home/occasions.ejs');
  assert.match(card, /if \(o\.cover\)/);
  assert.match(card, /<span class="ic"><%= o\.emoji %><\/span>/, 'the emoji stays when no photo is ticked');
  assert.deepEqual(ejsProblems(card), []);
  const hc = read('views/admin/homepage-content.ejs');
  assert.match(hc, /name="occ<%= i %>_line" maxlength="160"/);
  assert.deepEqual(ejsProblems(hc), []);
  assert.match(read('views/gift-occasion.ejs'), /href="\/our-portfolio">Explore our full portfolio/);
  assert.doesNotMatch(read('views/gift-occasion.ejs'), /in the Shop/);
});
