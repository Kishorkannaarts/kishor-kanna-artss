// A photo of the packed parcel.
//   * the owner adds one photo before the courier takes the parcel (Orders > More actions > Add packed parcel photo)
//   * the customer sees it on the "Packed" step of the Track Order page, once that step has been reached, and nobody is emailed
//   * a file that is not a picture is refused with a plain message, nothing is saved when picture storage is not set up,
//     and the photo can be removed
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/admin/orders', 'routes/orders']);
const { mongo, call, mail, uploads, ADMIN } = H;
const { buildJourney } = require('../services/journey');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function ejsProblems(text) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => text.slice(0, i).split('\n').length;
  while ((m = re.exec(text))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}

const NOW = Date.parse('2026-12-18T10:00:00+05:30');
const PHOTO = 'https://res.cloudinary.com/x/image/upload/v1/packed.jpg';
const at = (d) => '2026-12-' + d + 'T10:00:00+05:30';
const hist = (pairs) => pairs.map(([to, when]) => ({ from: null, to, at: when, by: 'admin', note: '' }));
const order = (flow, over) => Object.assign({ order_code: 'KKA-123456-AB3DE', flow_status: flow, size: 'A3', art_type: 'Pencil Art', created_at: at('01'), flow_history: [] }, over || {});
const J = (o) => buildJourney(o, { now: NOW });
const step = (j, key) => j.steps.find((s) => s.key === key);

// ---------------------------------------------------------------- what the customer sees
test('once the order is being packed the Packed step shows the photo, and says what it is', () => {
  const j = J(order('Packing', { packed_photo: PHOTO, flow_history: hist([['Packing', at('17')]]) }));
  const s = step(j, 'packed');
  assert.equal(s.state, 'current');
  assert.deepEqual(s.photo, { url: PHOTO, alt: 'Your artwork, packed safely for its journey' });
});

test('after it has been sent the photo stays on the Packed step', () => {
  const j = J(order('Shipped', { packed_photo: PHOTO, dispatched_at: at('18'), flow_history: hist([['Packing', at('17')], ['Shipped', at('18')]]) }));
  assert.equal(step(j, 'packed').state, 'done');
  assert.equal(step(j, 'packed').photo.url, PHOTO);
  const delivered = J(order('Delivered', { packed_photo: PHOTO, flow_history: hist([['Packing', at('17')], ['Shipped', at('18')], ['Delivered', at('20')]]) }));
  assert.equal(step(delivered, 'packed').photo.url, PHOTO);
});

test('before the order reaches the Packed step nobody sees the photo, even if it was added early', () => {
  ['Order Placed', 'Advance Payment Confirmed', 'Artwork in Production', 'Artwork Completed'].forEach((flow) => {
    const j = J(order(flow, { packed_photo: PHOTO }));
    assert.equal(step(j, 'packed').state, 'todo', flow);
    assert.equal(step(j, 'packed').photo, null, flow);
    assert.equal(JSON.stringify(j).includes(PHOTO), false, flow + ': the address is not anywhere in what the page gets');
  });
});

test('no photo, an empty value, or something that is not a web address gives no photo', () => {
  [undefined, null, '', '   ', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://x/y.jpg', '//x/y.jpg', 'packed.jpg', 5, {}, []].forEach((bad) => {
    assert.equal(step(J(order('Packing', { packed_photo: bad })), 'packed').photo, null, JSON.stringify(bad));
  });
});

test('the other steps keep their own photos and nothing else about the page changes', () => {
  const extra = { reference_image: 'https://x/ref.jpg', progress_image: 'https://x/prog.jpg', final_artwork_image: 'https://x/final.jpg' };
  const without = J(order('Packing', extra)), withPhoto = J(order('Packing', Object.assign({ packed_photo: PHOTO }, extra)));
  assert.equal(step(withPhoto, 'received').photo.url, 'https://x/ref.jpg');
  assert.equal(step(withPhoto, 'progress').photo.url, 'https://x/prog.jpg');
  assert.equal(step(withPhoto, 'ready').photo.url, 'https://x/final.jpg');
  assert.equal(withPhoto.strip.photo, without.strip.photo, 'the small picture at the top is not the packed photo');
  const clean = JSON.parse(JSON.stringify(withPhoto)); clean.steps.find((s) => s.key === 'packed').photo = null;
  assert.deepEqual(clean, JSON.parse(JSON.stringify(without)), 'the packed photo is the only difference');
});

test('a ready-made original gets the packed photo on the Packed step too, and a cancelled order shows nothing', () => {
  assert.equal(step(J(order('Packing', { order_type: 'original', packed_photo: PHOTO })), 'packed').photo.url, PHOTO);
  const cancelled = J(order('Order Cancelled', { packed_photo: PHOTO }));
  assert.equal(JSON.stringify(cancelled).includes(PHOTO), false);
});

// ---------------------------------------------------------------- the owner adds, replaces and removes it
const JPEG = { fieldname: 'packed_photo', originalname: 'parcel.jpg', mimetype: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), Buffer.alloc(300, 1)]) };
const TEXT = { fieldname: 'packed_photo', originalname: 'parcel.jpg', mimetype: 'image/jpeg', buffer: Buffer.from('this is not a picture at all, just words '.repeat(20)) };
const seed = (over) => { mongo.reset(); mongo.seed('orders', [Object.assign({ _id: 'o1', order_code: 'KKA-123456-AB3DE', name: 'Meera Rao', email: 'meera@example.com', status: 'Packing', flow_status: 'Packing' }, over || {})]); uploads.length = 0; mail.length = 0; };
const orderNow = () => mongo.all('orders').find((o) => o._id === 'o1' || o.id === 'o1');

test('the owner opens the page for an order; an order that is not there goes back to the list', async () => {
  seed();
  const r = await call('GET /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN });
  assert.equal(r.rendered.view, 'admin/packed-photo');
  assert.equal(r.rendered.data.order.order_code, 'KKA-123456-AB3DE');
  assert.equal(r.rendered.data.ok, '');
  assert.equal(r.rendered.data.error, '');
  const shown = await call('GET /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN, query: { ok: 'Saved', err: 'x'.repeat(500) } });
  assert.equal(shown.rendered.data.ok, 'Saved');
  assert.equal(shown.rendered.data.error.length, 200, 'a message in the address is cut to a short length');
  const gone = await call('GET /admin/orders/:id/packed-photo', { params: { id: 'nope' }, session: ADMIN });
  assert.equal(gone.redirected, '/admin/orders');
});

test('saving a photo stores it and the time, sends nobody an email, and tells the owner where the customer sees it', async () => {
  seed();
  const r = await call('POST /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN, file: JPEG, body: {} });
  assert.equal(uploads.length, 1);
  assert.match(String(r.redirected), /^\/admin\/orders\/o1\/packed-photo\?ok=/);
  assert.match(decodeURIComponent(String(r.redirected)), /Saved\. Your customer can see it on the Track Order page, on the Packed step\./);
  const o = orderNow();
  assert.equal(o.packed_photo, uploads[0].url);
  assert.ok(Number.isFinite(Date.parse(o.packed_photo_at)));
  assert.equal(mail.length, 0, 'no email goes to the customer');
});

test('a second photo replaces the first', async () => {
  seed({ packed_photo: 'https://res.cloudinary.com/x/old.jpg' });
  await call('POST /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN, file: JPEG, body: {} });
  assert.equal(orderNow().packed_photo, uploads[0].url);
});

test('no file, a file that is not a picture, or picture storage that is not set up: a plain message and nothing is saved', async () => {
  seed();
  const none = await call('POST /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN, file: null, body: {} });
  assert.match(decodeURIComponent(String(none.redirected)), /\?err=Choose a photo first\./);
  const text = await call('POST /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN, file: TEXT, body: {} });
  assert.match(decodeURIComponent(String(text.redirected)), /\?err=That file is not a picture\. Please choose a JPG or PNG photo\./);
  assert.equal(uploads.length, 0);
  assert.equal(orderNow().packed_photo, undefined);
  const keep = process.env.CLOUDINARY_CLOUD_NAME;
  delete process.env.CLOUDINARY_CLOUD_NAME;
  const log = console.log; console.log = () => {};
  try {
    const off = await call('POST /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN, file: JPEG, body: {} });
    assert.match(decodeURIComponent(String(off.redirected)), /\?err=The photo could not be saved because picture storage \(Cloudinary\) is not set up\./);
  } finally { console.log = log; process.env.CLOUDINARY_CLOUD_NAME = keep; }
  assert.equal(orderNow().packed_photo, undefined, 'nothing was saved');
});

test('an unexpected failure is not hidden as "not a picture"', async () => {
  seed();
  const real = H.uploads; // the shared Cloudinary stand-in; make it fail once
  const cloud = require('cloudinary').v2, old = cloud.uploader.upload;
  cloud.uploader.upload = async () => { throw new Error('cloudinary is down'); };
  try {
    await assert.rejects(call('POST /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN, file: JPEG, body: {} }), /cloudinary is down/);
  } finally { cloud.uploader.upload = old; }
  assert.equal(orderNow().packed_photo, undefined);
  assert.ok(real);
});

test('removing the photo clears it and the time; a missing order goes back to the list', async () => {
  seed({ packed_photo: PHOTO, packed_photo_at: at('17') });
  const r = await call('POST /admin/orders/:id/packed-photo/remove', { params: { id: 'o1' }, session: ADMIN, body: {} });
  assert.match(decodeURIComponent(String(r.redirected)), /\?ok=The photo was removed\./);
  assert.equal(orderNow().packed_photo, null);
  assert.equal(orderNow().packed_photo_at, null);
  const gone = await call('POST /admin/orders/:id/packed-photo/remove', { params: { id: 'nope' }, session: ADMIN, body: {} });
  assert.equal(gone.redirected, '/admin/orders');
});

test('only the owner can add, see or remove it', async () => {
  seed({ packed_photo: PHOTO });
  for (const [key, extra] of [['GET /admin/orders/:id/packed-photo', {}], ['POST /admin/orders/:id/packed-photo', { file: JPEG }], ['POST /admin/orders/:id/packed-photo/remove', {}]]) {
    const nobody = await call(key, Object.assign({ params: { id: 'o1' }, body: {} }, extra));
    assert.ok(!nobody.rendered, key);
    assert.match(String(nobody.redirected), /\/admin\/login/, key);
    const customer = await call(key, Object.assign({ params: { id: 'o1' }, body: {}, session: { customerId: 'c1' } }, extra));
    assert.match(String(customer.redirected), /\/admin\/login/, key + ' (a customer)');
  }
  assert.equal(orderNow().packed_photo, PHOTO, 'nothing changed');
  assert.equal(uploads.length, 0);
});

test('the real Track Order page gets the photo for the customer who asks for it', async () => {
  mongo.reset();
  mongo.seed('orders', [{ _id: 'o1', order_code: 'KKA-123456-AB3DE', name: 'Meera Rao', phone: '9876500002', email: 'meera@example.com', status: 'Packing', flow_status: 'Packing',
    packed_photo: PHOTO, flow_history: hist([['Packing', at('17')]]), created_at: at('01') }]);
  // The photo is private (services/photo-vault.js): it shows once the customer has entered the code we emailed them (or opened their private link).
  const r = await call('POST /track-order', { session: { trackVerified: { 'KKA-123456-AB3DE': Date.now() + 60000 } }, body: { order_code: 'KKA-123456-AB3DE', phone: '9876500002' } });
  assert.ok(r.rendered, 'the page opens');
  assert.equal(r.rendered.data.privateView, true);
  const j = r.rendered.data.journey;
  assert.equal(step(j, 'packed').photo.url, PHOTO);
  // someone who only knows the Order ID and the phone number sees the steps but not the photo
  const stranger = await call('POST /track-order', { body: { order_code: 'KKA-123456-AB3DE', phone: '9876500002' } });
  assert.equal(stranger.rendered.data.privateView, false);
  assert.equal(step(stranger.rendered.data.journey, 'packed').photo, null, 'no photo without the code');
  assert.equal(step(stranger.rendered.data.journey, 'packed').label.length > 0, true, 'the step itself is still there');
});

// ---------------------------------------------------------------- the page and the links
test('the owner page is a normal admin page: stylesheet and theme in the head, no inline handlers, remove asks first', () => {
  const v = read('views/admin/packed-photo.ejs');
  assert.deepEqual(ejsProblems(v), []);
  assert.match(v, /<link rel="stylesheet" href="\/public\/css\/admin\.css\?v=5"><script src="\/public\/js\/admin-theme\.js\?v=1"><\/script><\/head>/);
  assert.equal(/\bon[a-z]+\s*=\s*["']/i.test(v), false);
  assert.equal(/<%-\s*(order|ok|error)/.test(v), false, 'values are escaped');
  assert.match(v, /name="packed_photo" accept="image\/\*" required/);
  assert.match(v, /enctype="multipart\/form-data"/);
  assert.match(v, /action="\/admin\/orders\/<%= order\.id %>\/packed-photo\/remove" method="POST" data-confirm="Remove this photo\? Your customer will no longer see it\."/);
  assert.match(v, /Nobody is emailed\./);
});

test('the links: More actions (Add or Change), and a link on the order card once there is a photo', () => {
  const v = read('views/admin/orders.ejs');
  assert.match(v, /<a href="\/admin\/orders\/<%= o\.id %>\/packed-photo">📸 <%= o\.packed_photo \? 'Change' : 'Add' %> packed parcel photo<\/a>/);
  assert.match(v, /<% if \(o\.packed_photo\) \{ %><br><a href="<%= _pu\(o\.packed_photo\) %>" target="_blank" rel="noopener">View packed photo<\/a><% \} %>/);   // _pu: the signed address of a private photo
  assert.ok(v.indexOf('Print parcel label') < v.indexOf('packed parcel photo') && v.indexOf('packed parcel photo') < v.indexOf('Add tracking details &amp; ship'));
  assert.deepEqual(ejsProblems(v), []);
  assert.match(read('views/admin/partials/page-help.ejs'), /Choose "Add packed parcel photo" before you send: the customer sees it on the Packed step of their Track Order page\./);
});

test('the routes check the owner first and the upload goes through the safe upload step before the token check', () => {
  const src = read('routes/admin/orders.js');
  assert.match(src, /app\.get\('\/admin\/orders\/:id\/packed-photo', requireAdmin,/);
  assert.match(src, /app\.post\('\/admin\/orders\/:id\/packed-photo', requireAdmin, memoryUpload\.single\('packed_photo'\), csrfCheck,/);
  assert.match(src, /app\.post\('\/admin\/orders\/:id\/packed-photo\/remove', requireAdmin, csrfCheck,/);
  assert.match(src, /audit\.log\(req, 'order\.packed_photo', 'order', order\.id\)/);
  assert.match(src, /audit\.log\(req, 'order\.packed_photo_removed', 'order', order\.id\)/);
  assert.match(read('services/journey.js'), /if \(def\.key === 'packed' && \(state === 'current' \|\| state === 'done'\) && packedPhoto\) \{/);
});
