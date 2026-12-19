// Customer photos and delivery details are PRIVATE, played through the REAL routes and the REAL pages.
//   1. every photo the shop keeps of an order is stored as a private ("authenticated") picture, and a replaced or removed one is deleted from the storage
//   2. no email carries a photo address: the buttons open the customer's private Track Order page
//   3. the Track Order page shows the photos and the delivery details only to the customer: the private link, the emailed code, or an order with no email
//   4. "Delete my photos": the customer asks (Track page, or the account), the owner deletes with one button, the customer is told
//   5. every page that shows a photo prints a SIGNED address, never the plain private one; the admin pages and the data export too
//   6. Google Analytics and the Meta Pixel are never loaded on a page with a private link, a code or an account behind it
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./route-harness');
const miniEjs = require('./mini-ejs');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
process.env.CLOUDINARY_CLOUD_NAME = 'demo';
const H = boot(['routes/orders', 'routes/quotes', 'routes/admin/orders', 'routes/privacy']);
const { mongo, call, mail, ADMIN, settle } = H;
const cloudinary = require('cloudinary').v2;
const vault = require('../services/photo-vault');
const imageUrls = require('../services/image-urls');
const trackLink = require('../services/track-link');
const guard = require('../services/analytics-guard');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// The wording of every customer email, as the shop ships it (db.js)
function defaultTemplates() {
  const out = {};
  const re = /^\s*(tmpl_\w+):\s*(`[^`]*`|'(?:[^'\\]|\\.)*')\s*,?/gm;
  let m;
  const src = read('db.js');
  while ((m = re.exec(src))) out[m[1]] = Function('"use strict"; return ' + m[2])();
  return out;
}
const SETTINGS = Object.assign({ site_name: 'KKA' }, defaultTemplates());
// What an admin route put on its redirect: the little message shown at the top of the Orders page
const notice = (r) => decodeURIComponent(String(r.redirected).replace(/\+/g, ' '));

// ---------------------------------------------------------------- a recording Cloudinary
const log = { upload: [], destroy: [] };
let destroyAnswer = () => ({ result: 'ok' });
cloudinary.uploader.upload = async (src, opts) => {
  log.upload.push({ src, opts });
  const n = log.upload.length, kind = opts && opts.type === 'authenticated' ? 'authenticated' : 'upload';
  return { type: (opts && opts.type) || 'upload', public_id: opts.folder + '/pic' + n, version: 1700000000 + n, format: 'jpg', secure_url: 'https://res.cloudinary.com/demo/image/' + kind + '/v' + (1700000000 + n) + '/' + opts.folder + '/pic' + n + '.jpg' };
};
cloudinary.uploader.destroy = async (id, opts) => { log.destroy.push({ id, opts }); return destroyAnswer(id, opts); };
cloudinary.url = (id, opts) => 'https://signed.test/' + (opts.sign_url ? 's--SIG--/' : '') + (opts.raw_transformation ? opts.raw_transformation + '/' : '') + 'v' + opts.version + '/' + id + (opts.format ? '.' + opts.format : '');

// ---------------------------------------------------------------- the orders used below
const P = (n) => 'https://res.cloudinary.com/demo/image/authenticated/v17000000' + n + '/kishor-kanna-arts/private/orders/pic' + n + '.jpg';
const REF = P(10), PROG = P(11), FINAL = P(12), PACK = P(13), EXTRA = P(14);
const CODE = 'KKA-200001-WWWWW';
const W = { _id: 'o1', order_code: CODE, name: 'Meera Rao', phone: '9876500002', email: 'meera@example.com', status: 'Packing', flow_status: 'Packing', size: 'A3', art_type: 'Pencil Art',
  address_line: '12 Rose Garden Road', city: 'Hyderabad', state: 'Telangana', pincode: '500001', country: 'India', notes: 'Please keep my dog in the picture',
  reference_image: REF, extra_reference_images: [EXTRA], progress_image: PROG, packed_photo: PACK, created_at: '2026-12-01T10:00:00.000Z', customer_id: 'c1' };
const NOMAIL = Object.assign({}, W, { _id: 'o2', order_code: 'KKA-200002-NNNNN', phone: '9876500003', email: '', customer_id: 'c9' });
const PLAIN_PRIVATE = /image\/authenticated\/v\d/;     // the plain private address: it must never be written on any page
const tokenOf = (o) => trackLink.tokenFor(Object.assign({ id: String(o._id) }, o));
const orderNow = (id) => mongo.all('orders').find((o) => o._id === (id || 'o1') || o.id === (id || 'o1'));

function reset(rows) {
  mongo.reset();
  mongo.unique('orders', 'checkout_token'); mongo.unique('track_otps', 'order_id');
  mongo.seed('orders', (rows || [W, NOMAIL]).map((r) => Object.assign({}, r)));
  mongo.seed('customers', [{ _id: 'c1', name: 'Meera Rao', email: 'meera@example.com' }, { _id: 'c2', name: 'Other', email: 'other@example.com' }]);
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A5: 700, A4: 1000, A3: 2000 }, created_at: '2026-01-01' }]);
  mail.length = 0; log.upload.length = 0; log.destroy.length = 0; destroyAnswer = () => ({ result: 'ok' });
  delete process.env.NOTIFY_EMAIL;
}

// The real pages, with the shared header, footer and admin sidebar left out (they are not what is being checked).
const VIEWS = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-views-'));
fs.cpSync(path.join(__dirname, '..', 'views'), VIEWS, { recursive: true });
for (const f of ['partials/header.ejs', 'partials/footer.ejs', 'admin/partials/sidebar.ejs', 'admin/partials/page-help.ejs']) fs.writeFileSync(path.join(VIEWS, f), '');
test.after(() => { fs.rmSync(VIEWS, { recursive: true, force: true }); });
const PAGE_LOCALS = { cld: imageUrls.cld, photoUrl: imageUrls.photoUrl, csrfToken: 'tok', siteUrl: 'https://shop.test', currentPath: '/', settings: { site_name: 'KKA' }, inr: (v) => '₹' + v, isCustomer: false };
const page = (view, data) => miniEjs.render(path.join(VIEWS, view + '.ejs'), Object.assign({}, PAGE_LOCALS, data));

const JPEG = (field) => ({ fieldname: field, originalname: 'x.jpg', mimetype: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), Buffer.alloc(300, 1)]) });
const dataUri = (n) => 'data:image/jpeg;base64,' + Buffer.from('reference-photo-number-' + n + '-................').toString('base64');
let seq = 0;
const orderForm = (over) => Object.assign({
  name: 'Customer ' + (++seq), phone: '98765' + String(10000 + seq), email: 'c' + seq + '@example.com', art_type: 'Graphite Pencil Art', size: 'A4', delivery_date: '', country: 'India',
  address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', notes: '', checkout_token: 'tok-' + seq
}, over);

// ================================================================ 1. stored privately
test('the order form: the main photo and every extra photo are stored as private pictures, in the private folder', async () => {
  reset([]);
  const r = await call('POST /order', { body: orderForm({ compressed_image_data: dataUri('main'), extra_image_data: [dataUri('e1'), dataUri('e2')] }) });
  assert.ok(r.rendered && r.rendered.data.success, JSON.stringify(r.rendered && r.rendered.data.error));
  assert.equal(log.upload.length, 3);
  for (const u of log.upload) { assert.equal(u.opts.type, 'authenticated', 'never in the open'); assert.equal(u.opts.folder, 'kishor-kanna-arts/private/orders'); }
  const o = mongo.all('orders')[0];
  assert.equal(vault.isPrivate(o.reference_image), true);
  assert.equal(o.extra_reference_images.length, 2);
  assert.ok(o.extra_reference_images.every(vault.isPrivate));
});

test('the order form: if the private upload fails, the photo is NOT saved in the open instead', async () => {
  reset([]);
  const was = cloudinary.uploader.upload;
  cloudinary.uploader.upload = async () => { throw new Error('cloudinary is down'); };
  const err = console.error; console.error = () => {};
  try {
    const r = await call('POST /order', { body: orderForm({ compressed_image_data: dataUri('main') }) }).catch((e) => ({ threw: e }));
    const placed = r && r.rendered && r.rendered.data && r.rendered.data.success;
    const o = mongo.all('orders')[0];
    assert.ok(!o || !o.reference_image || vault.isPrivate(o.reference_image), 'whatever happened, nothing public was saved');
    assert.ok(!placed || !o || !o.reference_image);
  } finally { cloudinary.uploader.upload = was; console.error = err; }
  assert.equal(log.upload.length, 0);
});

test('the price request photo (Custom Artwork page) is private too', async () => {
  reset([]);
  process.env.NOTIFY_EMAIL = '';
  const r = await call('POST /custom-artwork', { body: { name: 'Meera', phone: '9876543210', email: 'meera@example.com', country: 'India', art_type: 'Graphite Pencil Art', checkout_token: 'cq-1',
    idea: 'A family portrait of eleven people for our parents\' fiftieth anniversary, in charcoal, to hang in the hall.', compressed_image_data: dataUri('idea') } });
  assert.ok(r.rendered, 'the page answered');
  assert.equal(log.upload.length, 1);
  assert.equal(log.upload[0].opts.type, 'authenticated');
  const o = mongo.all('orders')[0];
  assert.ok(o && vault.isPrivate(o.reference_image), 'the enquiry keeps a private address');
});

test('the shop\'s own photos (progress, finished artwork, packed parcel) are private; a replaced one is deleted from the storage', async () => {
  reset();
  await call('POST /admin/orders/:id/progress', { params: { id: 'o1' }, session: ADMIN, file: JPEG('progress_image'), body: { note: 'Shading is done' } });
  assert.equal(log.upload[0].opts.type, 'authenticated');
  assert.equal(log.upload[0].opts.folder, 'kishor-kanna-arts/private/progress');
  assert.ok(vault.isPrivate(orderNow().progress_image));
  assert.equal(log.destroy.length, 1, 'the old progress photo is gone from the storage');
  assert.deepEqual(log.destroy[0], { id: 'kishor-kanna-arts/private/orders/pic11', opts: { type: 'authenticated', resource_type: 'image', invalidate: true } });

  log.destroy.length = 0;
  await call('POST /admin/orders/:id/packed-photo', { params: { id: 'o1' }, session: ADMIN, file: JPEG('packed_photo'), body: {} });
  assert.equal(log.upload[1].opts.folder, 'kishor-kanna-arts/private/packed');
  assert.ok(vault.isPrivate(orderNow().packed_photo));
  assert.equal(log.destroy.length, 1, 'the old packed photo is deleted');

  log.destroy.length = 0;
  mongo.all('orders').find((o) => o._id === 'o1').final_artwork_image = FINAL;
  await call('POST /admin/orders/:id/send-artwork', { params: { id: 'o1' }, session: ADMIN, file: JPEG('artwork_image'), body: { note: 'Hope you love it' } });
  assert.equal(log.upload[2].opts.folder, 'kishor-kanna-arts/private/final-artwork');
  assert.ok(vault.isPrivate(orderNow().final_artwork_image));
  assert.notEqual(orderNow().final_artwork_image, FINAL);
  assert.equal(log.destroy.length, 1, 'the old artwork photo is deleted');
});

test('removing the packed photo deletes the picture from the storage, not only from the page', async () => {
  reset();
  await call('POST /admin/orders/:id/packed-photo/remove', { params: { id: 'o1' }, session: ADMIN, body: {} });
  assert.equal(orderNow().packed_photo, null);
  assert.equal(log.destroy.length, 1);
  assert.equal(log.destroy[0].id, 'kishor-kanna-arts/private/orders/pic13');
});

test('a progress update with no new photo keeps the last one and deletes nothing', async () => {
  reset();
  await call('POST /admin/orders/:id/progress', { params: { id: 'o1' }, session: ADMIN, file: null, body: { note: 'Still going' } });
  assert.equal(orderNow().progress_image, PROG);
  assert.equal(log.destroy.length, 0);
  assert.equal(log.upload.length, 0);
});

// ================================================================ 2. emails
test('the progress and artwork emails carry no photo address: their photo buttons open the private Track Order page', async () => {
  reset();
  await call('POST /admin/orders/:id/progress', { params: { id: 'o1' }, session: ADMIN, file: JPEG('progress_image'), body: { note: 'Shading is done' }, locals: { settings: SETTINGS, siteUrl: 'https://shop.test' } });
  await call('POST /admin/orders/:id/send-artwork', { params: { id: 'o1' }, session: ADMIN, file: JPEG('artwork_image'), body: { note: 'Hope you love it' }, locals: { settings: SETTINGS, siteUrl: 'https://shop.test' } });
  await settle();
  const sent = mail.filter((m) => m.to === 'meera@example.com');
  assert.equal(sent.length, 2, 'both emails went out');
  const trackHref = 'https://shop.test/track/' + CODE + '/' + tokenOf(W);
  for (const m of sent) {
    assert.equal(/res\.cloudinary\.com|authenticated|signed\.test/.test(m.html), false, 'no photo address in: ' + m.subject);
    assert.ok(m.html.includes('href="' + trackHref + '"'), 'the buttons open the private page: ' + m.subject + ' ' + m.html.slice(0, 300));
  }
});

// ================================================================ 3. the Track Order page
const stranger = () => call('POST /track-order', { body: { order_code: CODE, phone: W.phone } });
const photosIn = (o) => JSON.stringify(o).match(/res\.cloudinary\.com/g) || [];

test('Order ID + phone only (the order has an email): the steps are there, the photos and the delivery details are not', async () => {
  reset();
  const r = await stranger();
  const d = r.rendered.data;
  assert.equal(d.privateView, false);
  assert.ok(d.journey && d.journey.steps.length >= 6, 'the whole journey is still shown');
  assert.equal(photosIn(d.journey).length, 0, 'no picture address in the journey');
  const html = page('track-order', d);
  assert.ok(html.includes('Your photos and delivery details are hidden for your privacy'), 'it says why');
  assert.ok(html.includes('/track-order/otp/send') && html.includes('/track-order/otp/verify'), 'and offers the emailed code');
  assert.ok(html.includes('m***@example.com') || /@example\.com/.test(html), 'it says where the code goes (masked)');
  for (const secret of ['Hyderabad', 'Rose Garden', '500001', 'keep my dog', REF, PROG, PACK, EXTRA]) assert.equal(html.includes(secret), false, 'not on the page: ' + secret);
  assert.equal(PLAIN_PRIVATE.test(html), false);
  assert.equal(/photo-delete|Delete my photos/.test(html), false, 'the delete box is for the customer only');
});

test('the same page for the customer (private link, emailed code, or an order with no email): photos and delivery details show, as SIGNED addresses', async () => {
  reset();
  const byLink = await call('GET /track/:code/:token', { params: { code: CODE, token: tokenOf(W) } });
  const byCode = await call('POST /track-order', { session: { trackVerified: { [CODE]: Date.now() + 60000 } }, body: { order_code: CODE, phone: W.phone } });
  const noEmail = await call('POST /track-order', { body: { order_code: NOMAIL.order_code, phone: NOMAIL.phone } });
  for (const [name, r] of [['link', byLink], ['code', byCode], ['no email', noEmail]]) {
    const d = r.rendered.data;
    assert.equal(d.privateView, true, name);
    const html = page('track-order', d);
    assert.ok(html.includes('Hyderabad') && html.includes('keep my dog'), name + ': delivery details are shown');
    assert.ok(html.includes('https://signed.test/s--SIG--/'), name + ': the photos are signed addresses');
    assert.equal(PLAIN_PRIVATE.test(html), false, name + ': the plain private address is not on the page');
    assert.equal(html.includes('hidden for your privacy'), false, name);
  }
});

test('the private link opens the photos for 30 minutes in that browser, for that order only', async () => {
  reset();
  const opened = await call('GET /track/:code/:token', { params: { code: CODE, token: tokenOf(W) } });
  const window = opened.req.session.trackLink[CODE] - Date.now();
  assert.ok(window > 29 * 60000 && window <= 30 * 60000, 'it stays open for 30 minutes, not longer (' + Math.round(window / 60000) + ' min)');
  const later = await call('POST /track-order', { session: Object.assign({}, opened.req.session), body: { order_code: CODE, phone: W.phone } });
  assert.equal(later.rendered.data.privateView, true, 'the same browser, a minute later');
  const other = await call('POST /track-order', { session: Object.assign({}, opened.req.session), body: { order_code: NOMAIL.order_code, phone: NOMAIL.phone } });
  assert.equal(other.rendered.data.privateView, true, 'an order with no email was always open by phone');
  const wrongOrder = await call('POST /track-order', { session: { trackLink: { 'KKA-999999-ZZZZZ': Date.now() + 60000 } }, body: { order_code: CODE, phone: W.phone } });
  assert.equal(wrongOrder.rendered.data.privateView, false, 'a link for another order opens nothing here');
  const old = await call('POST /track-order', { session: { trackLink: { [CODE]: Date.now() - 1000 } }, body: { order_code: CODE, phone: W.phone } });
  assert.equal(old.rendered.data.privateView, false, 'after 30 minutes it is closed again');
  const noSession = await stranger();
  assert.equal(noSession.rendered.data.privateView, false, 'another browser sees nothing');
});

test('the emailed code opens the photos: the right code does, the wrong code does not', async () => {
  reset();
  await call('POST /track-order/otp/send', { body: { order_code: CODE, phone: W.phone } });
  await settle();
  const m = mail.find((x) => x.to === 'meera@example.com');
  assert.ok(m, 'the code was emailed');
  const code = /\b(\d{6})\b/.exec(m.html.replace(/<[^>]*>/g, ' '))[1];
  const wrong = await call('POST /track-order/otp/verify', { body: { order_code: CODE, phone: W.phone, otp: code === '000000' ? '111111' : '000000' } });
  assert.equal(wrong.rendered.data.privateView, false);
  const right = await call('POST /track-order/otp/verify', { body: { order_code: CODE, phone: W.phone, otp: code } });
  assert.equal(right.rendered.data.privateView, true);
  assert.ok(photosIn(right.rendered.data.journey).length > 0);
});

test('a wrong phone number or Order ID shows nothing about any order', async () => {
  reset();
  for (const body of [{ order_code: CODE, phone: '9000000000' }, { order_code: 'KKA-999999-ZZZZZ', phone: W.phone }, { order_code: '', phone: '' }]) {
    const r = await call('POST /track-order', { body });
    const d = r.rendered.data;
    assert.ok(!d.order, 'no order');
    assert.equal(d.privateView === true, false);
    assert.equal(JSON.stringify(d).includes('res.cloudinary.com'), false);
  }
});

test('the Track pages are never kept by the browser, never say where they came from, and are not for search engines', async () => {
  reset();
  for (const r of [await stranger(), await call('GET /track/:code/:token', { params: { code: CODE, token: tokenOf(W) } }), await call('POST /track-order/photos/delete-request', { body: { order_code: CODE, phone: W.phone } })]) {
    assert.match(r.headers['cache-control'], /no-store/);
    assert.match(r.headers['cache-control'], /private/);
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.match(r.headers['x-robots-tag'], /noindex/);
  }
});

test('the artwork the customer is asked to approve: the photo is hidden until the code is entered, then it is a signed address', async () => {
  reset([Object.assign({}, W, { status: 'Artwork Sent - Awaiting Confirmation', flow_status: 'Artwork Completed', final_artwork_image: FINAL, customer_confirmed: false })]);
  const hidden = page('track-order', (await stranger()).rendered.data);
  assert.ok(hidden.includes('Your photo is hidden for your privacy'), 'the review box says the photo is hidden');
  assert.equal(hidden.includes('class="aw-pic"'), false, 'and has no picture in it');
  assert.equal(PLAIN_PRIVATE.test(hidden) || hidden.includes('signed.test'), false);
  const shown = page('track-order', (await call('POST /track-order', { session: { trackVerified: { [CODE]: Date.now() + 60000 } }, body: { order_code: CODE, phone: W.phone } })).rendered.data);
  assert.ok(/<a class="aw-pic" href="https:\/\/signed\.test\/s--SIG--\/[^"]*pic12[^"]*"/.test(shown), 'the full-size link is signed');
  assert.ok(/<img src="https:\/\/signed\.test\/s--SIG--\/f_auto,q_auto,c_limit,w_1400\//.test(shown), 'and so is the picture');
  assert.equal(PLAIN_PRIVATE.test(shown), false);
});

// ================================================================ 4. delete my photos
test('Delete my photos: a stranger cannot ask; the customer can, once; the owner is told', async () => {
  reset();
  process.env.NOTIFY_EMAIL = 'owner@example.com';
  const denied = await call('POST /track-order/photos/delete-request', { body: { order_code: CODE, phone: W.phone } });
  assert.ok(denied.rendered.data.photoNote.error, 'asked to enter the code first');
  assert.equal(orderNow().photo_delete_requested_at, undefined, 'nothing was saved');
  await settle();
  assert.equal(mail.filter((m) => m.to === 'owner@example.com').length, 0);

  const access = { trackVerified: { [CODE]: Date.now() + 60000 } };
  const page1 = await call('POST /track-order/photos/delete-request', { session: access, body: { order_code: CODE, phone: W.phone } });
  assert.match(page1.rendered.data.photoNote.ok, /We have your request/);
  assert.ok(orderNow().photo_delete_requested_at, 'the request is saved');
  await settle();
  const told = mail.filter((m) => m.to === 'owner@example.com');
  assert.equal(told.length, 1);
  assert.match(told[0].subject, new RegExp('Photo deletion requested - ' + CODE));
  assert.equal(/res\.cloudinary\.com|authenticated/.test(told[0].html), false, 'the owner email carries no photo address either');
  assert.equal(log.destroy.length, 0, 'nothing is deleted yet: the owner decides');

  const again = await call('POST /track-order/photos/delete-request', { session: access, body: { order_code: CODE, phone: W.phone } });
  assert.match(again.rendered.data.photoNote.ok, /already have your request/);
  await settle();
  assert.equal(mail.filter((m) => m.to === 'owner@example.com').length, 1, 'asking twice does not email twice');
  const html = page('track-order', again.rendered.data);
  assert.ok(html.includes('We have your request to delete your photos'), 'the page shows the request is with us');
});

test('Delete my photos: a wrong phone number changes nothing, and an order with no photos has nothing to delete', async () => {
  reset();
  await call('POST /track-order/photos/delete-request', { session: { trackVerified: { [CODE]: Date.now() + 60000 } }, body: { order_code: CODE, phone: '9000000000' } });
  assert.equal(orderNow().photo_delete_requested_at, undefined);
  reset([Object.assign({}, W, { reference_image: null, extra_reference_images: [], progress_image: null, packed_photo: null })]);
  const none = await call('POST /track-order/photos/delete-request', { session: { trackVerified: { [CODE]: Date.now() + 60000 } }, body: { order_code: CODE, phone: W.phone } });
  assert.match(none.rendered.data.photoNote.ok, /no photos/);
  assert.equal(orderNow().photo_delete_requested_at, undefined);
});

test('the Delete box on the Track page: a button first, then "we have your request", then "deleted"', async () => {
  reset();
  const access = { trackVerified: { [CODE]: Date.now() + 60000 } };
  const can = page('track-order', (await call('POST /track-order', { session: access, body: { order_code: CODE, phone: W.phone } })).rendered.data);
  assert.ok(can.includes('Ask us to delete my photos') && can.includes('/track-order/photos/delete-request'));
  reset([Object.assign({}, W, { reference_image: null, extra_reference_images: [], progress_image: null, packed_photo: null, photos_deleted_at: '2026-12-10T10:00:00.000Z', photo_delete_requested_at: '2026-12-09T10:00:00.000Z' })]);
  const done = page('track-order', (await call('POST /track-order', { session: access, body: { order_code: CODE, phone: W.phone } })).rendered.data);
  assert.ok(done.includes('Your photos were deleted') && !done.includes('Ask us to delete my photos'));
});

test('the owner sees who asked, and "Delete photos now" deletes every picture and tells the customer', async () => {
  reset([Object.assign({}, W, { photo_delete_requested_at: '2026-12-02T10:00:00.000Z' })]);
  const list = await call('GET /admin/orders', { session: ADMIN });
  assert.equal(list.rendered.data.orders[0]._photoDel.state, 'requested', 'the order shows the request');
  const r = await call('POST /admin/orders/:id/delete-photos', { params: { id: 'o1' }, session: ADMIN, body: {} });
  assert.match(notice(r), /notice=All photos of KKA-200001-WWWWW were deleted\./);
  assert.equal(log.destroy.length, 4, 'the customer photo, the extra photo, the progress photo and the packed photo');
  assert.deepEqual(log.destroy.map((d) => d.opts.type), ['authenticated', 'authenticated', 'authenticated', 'authenticated']);
  const o = orderNow();
  assert.deepEqual([o.reference_image, o.progress_image, o.packed_photo, o.final_artwork_image || null, o.packed_photo_at || null], [null, null, null, null, null]);
  assert.deepEqual(o.extra_reference_images, []);
  assert.ok(o.photos_deleted_at, 'the day is kept');
  await settle();
  const told = mail.filter((m) => m.to === 'meera@example.com');
  assert.equal(told.length, 1);
  assert.match(told[0].subject, /Your photos were deleted - KKA-200001-WWWWW/);
  assert.equal(orderNow().photo_delete_requested_at, '2026-12-02T10:00:00.000Z', 'the request stays on record');
  assert.ok(mongo.all('audit_log').some((a) => a.action === 'order.photos_deleted'), 'and the owner\'s action is in the log');
  const after = await call('GET /admin/orders', { session: ADMIN });
  assert.equal(after.rendered.data.orders[0]._photoDel.state, 'done');
});

test('Delete photos now: one that cannot be deleted stays on the order (and shows), nothing is claimed as done, the customer is not told yet', async () => {
  reset([Object.assign({}, W, { photo_delete_requested_at: '2026-12-02T10:00:00.000Z' })]);
  destroyAnswer = (id) => (id.endsWith('pic13') ? { result: 'error' } : { result: 'ok' });
  const r = await call('POST /admin/orders/:id/delete-photos', { params: { id: 'o1' }, session: ADMIN, body: {} });
  assert.match(notice(r), /notice=3 photo\(s\) were deleted, but 1 could not be\./);
  assert.match(String(r.redirected), /warn=1/);
  const o = orderNow();
  assert.equal(o.packed_photo, PACK, 'the one that is still there is still on the order');
  assert.equal(o.reference_image, null);
  assert.equal(o.photos_deleted_at, undefined, 'not marked as done');
  await settle();
  assert.equal(mail.filter((m) => m.to === 'meera@example.com').length, 0);
  destroyAnswer = () => ({ result: 'ok' });
  await call('POST /admin/orders/:id/delete-photos', { params: { id: 'o1' }, session: ADMIN, body: {} });
  assert.equal(orderNow().packed_photo, null, 'pressing it again finishes the job');
  assert.ok(orderNow().photos_deleted_at);
});

test('Delete photos now: the owner only, and an order with no photos or a missing order says so', async () => {
  reset();
  for (const session of [{}, { customerId: 'c1' }]) {
    const r = await call('POST /admin/orders/:id/delete-photos', { params: { id: 'o1' }, session, body: {} });
    assert.match(String(r.redirected), /\/admin\/login/);
  }
  assert.equal(log.destroy.length, 0);
  assert.equal(orderNow().reference_image, REF);
  const missing = await call('POST /admin/orders/:id/delete-photos', { params: { id: 'nope' }, session: ADMIN, body: {} });
  assert.match(notice(missing), /notice=That order was not found\./);
  reset([Object.assign({}, W, { reference_image: null, extra_reference_images: [], progress_image: null, packed_photo: null })]);
  const none = await call('POST /admin/orders/:id/delete-photos', { params: { id: 'o1' }, session: ADMIN, body: {} });
  assert.match(notice(none), /notice=This order has no photos stored\./);
});

test('Delete photos now: a request without the security token is refused and nothing is deleted', async () => {
  reset();
  const r = await call('POST /admin/orders/:id/delete-photos', { params: { id: 'o1' }, session: ADMIN, body: {}, token: null });
  assert.equal(r.status, 403);
  assert.equal(r.redirected, null);
  assert.equal(log.destroy.length, 0);
  assert.equal(orderNow().reference_image, REF);
});

test('Delete photos now: with no request from the customer nobody is emailed; the owner can still do it', async () => {
  reset();
  await call('POST /admin/orders/:id/delete-photos', { params: { id: 'o1' }, session: ADMIN, body: {} });
  assert.equal(orderNow().reference_image, null);
  await settle();
  assert.equal(mail.filter((m) => m.to === 'meera@example.com').length, 0);
});

test('the Orders page: the badge and the button show only when they should, and the button asks first', () => {
  const v = read('views/admin/orders.ejs');
  const from = v.indexOf("<% var _pd = o._photoDel"), to = v.indexOf('Photos deleted', from);
  assert.ok(from > 0 && to > from, 'the block is in the view');
  const block = v.slice(from, v.indexOf('\n', to) + 1);
  const f = path.join(VIEWS, 'photo-block.ejs'); fs.writeFileSync(f, block);
  const show = (o) => miniEjs.render(f, { o, q: 'meera', status: '', show: '', month: '', sort: 'newest', page: 2 });
  const asked = show({ id: 'o1', status: 'Packing', _photoDel: { state: 'requested' } });
  assert.ok(asked.includes('Customer asked to delete their photos'), 'the badge');
  assert.ok(asked.includes('action="/admin/orders/o1/delete-photos" method="POST"') && asked.includes('Delete photos now'), 'and the button');
  assert.ok(asked.includes('<details class="photo-del" style="margin-top:6px;" open>'), 'open, so it is not missed');
  assert.ok(asked.includes('This order is not finished yet, so you may still need its photos. Delete ALL photos of this order anyway? This cannot be undone.'), 'an unfinished order is warned about');
  assert.ok(asked.includes('name="q" value="meera"') && asked.includes('name="page" value="2"'), 'the page comes back as it was');
  const finished = show({ id: 'o1', status: 'Delivered', _photoDel: { state: 'can' } });
  assert.equal(finished.includes('Customer asked to delete'), false, 'no badge when nobody asked');
  assert.ok(finished.includes('Delete photos now') && !finished.includes(' open>'), 'but the button is there, closed');
  assert.ok(finished.includes('Delete ALL photos of this order from the picture storage? This cannot be undone.') && !finished.includes('not finished yet'), 'a delivered order is not warned');
  assert.ok(show({ id: 'o1', status: 'Cancelled', _photoDel: { state: 'can' } }).includes('Delete ALL photos of this order from the picture storage?'), 'cancelled is finished too');
  const done = show({ id: 'o1', status: 'Delivered', photo_delete_requested_at: 'x', _photoDel: { state: 'done' } });
  assert.ok(done.includes('Photos deleted (the customer asked)') && !done.includes('Delete photos now'));
  const none = show({ id: 'o1', status: 'Delivered', _photoDel: { state: 'none' } });
  assert.equal(/Delete photos now|Photos deleted|Customer asked/.test(none), false, 'an order with no photos has nothing');
  assert.equal(show({ id: 'o1', status: 'Delivered' }).includes('Delete photos now'), false, 'and an order the route did not describe has nothing');
});

// ================================================================ 5. no unsigned address on any page
test('Account: "My photos" lists the customer\'s own orders; asking works for their own order only', async () => {
  reset([Object.assign({}, W), Object.assign({}, NOMAIL, { customer_id: 'c2' })]);
  process.env.NOTIFY_EMAIL = 'owner@example.com';
  const mine = await call('GET /account/privacy', { session: { customerId: 'c1' } });
  const html = String(mine.sent);
  assert.ok(html.includes('My photos') && html.includes(CODE) && html.includes('/account/photos/delete-request'));
  assert.equal(html.includes(NOMAIL.order_code), false, 'not someone else\'s order');
  assert.equal(/res\.cloudinary\.com|authenticated/.test(html), false, 'no photo address on the page');
  assert.match(mine.headers['cache-control'], /no-store/);

  const other = await call('POST /account/photos/delete-request', { session: { customerId: 'c1' }, body: { order_id: 'o2' } });
  assert.match(String(other.redirected), /photos=none/);
  assert.equal(orderNow('o2').photo_delete_requested_at, undefined, 'someone else\'s order is untouched');
  const bad = await call('POST /account/photos/delete-request', { session: { customerId: 'c1' }, body: { order_id: '{"$ne":null}' } });
  assert.match(String(bad.redirected), /photos=none/);

  const ok = await call('POST /account/photos/delete-request', { session: { customerId: 'c1' }, body: { order_id: 'o1' } });
  assert.match(String(ok.redirected), /photos=asked/);
  assert.ok(orderNow().photo_delete_requested_at);
  await settle();
  assert.equal(mail.filter((m) => m.to === 'owner@example.com').length, 1);
  const twice = await call('POST /account/photos/delete-request', { session: { customerId: 'c1' }, body: { order_id: 'o1' } });
  assert.match(String(twice.redirected), /photos=already/);
  const after = String((await call('GET /account/privacy', { session: { customerId: 'c1', }, query: { photos: 'asked' } })).sent);
  assert.ok(after.includes('We have your request. We will email you when the photos are deleted.'));
  assert.ok(after.includes('Thank you. We have your request.'), 'the answer to the button is shown');
  const nobody = await call('POST /account/photos/delete-request', { body: { order_id: 'o1' } });
  assert.match(String(nobody.redirected), /\/account\/login/);
});

test('Account: the data export gives addresses that open for the customer, never the plain private ones', async () => {
  reset();
  const r = await call('GET /account/export', { session: { customerId: 'c1' } });
  const text = String(r.sent);
  assert.ok(text.includes('https://signed.test/s--SIG--/'), 'signed addresses');
  assert.equal(PLAIN_PRIVATE.test(text), false);
  assert.equal(JSON.parse(text).orders[0].order_code, CODE);
});

test('Admin pages: every link to a customer photo is a signed address', () => {
  const o = Object.assign({}, W, { final_artwork_image: FINAL });
  const v = read('views/admin/orders.ejs');
  const a = v.indexOf('<% if (o.reference_image) {'), b = v.indexOf('</p>', v.indexOf('View packed photo'));
  assert.ok(a > 0 && b > a, 'the photo links are in the view');
  const f = path.join(VIEWS, 'snippet.ejs'); fs.writeFileSync(f, v.slice(a, b));
  const out = miniEjs.render(f, { o: Object.assign({ customer_confirmed: false, _waiting: '' }, o), _pu: imageUrls.photoUrl });
  assert.equal((out.match(/https:\/\/signed\.test\/s--SIG--\//g) || []).length, 4, 'customer photo, extra photo, final artwork and packed photo');
  assert.equal(PLAIN_PRIVATE.test(out), false);
  const sendArtwork = page('admin/send-artwork', { order: o, wa: null, ok: '', error: '', active: 'orders' });
  assert.ok(sendArtwork.includes('https://signed.test/s--SIG--/f_auto') === false && sendArtwork.includes('https://signed.test/s--SIG--/c_limit,w_600/'), 'the preview is a signed, smaller picture');
  assert.equal(PLAIN_PRIVATE.test(sendArtwork), false);
  const progress = page('admin/progress-update', { order: o, ok: '', error: '', active: 'orders' });
  assert.ok(progress.includes('https://signed.test/s--SIG--/c_limit,w_600/') && !PLAIN_PRIVATE.test(progress));
  const packed = page('admin/packed-photo', { order: o, ok: '', error: '' });
  assert.ok(packed.includes('https://signed.test/s--SIG--/c_limit,w_600/') && !PLAIN_PRIVATE.test(packed));
});

test('no page prints a customer photo field without turning it into a signed address first', () => {
  const FIELD = /\b(reference_image|progress_image|final_artwork_image|packed_photo|extra_reference_images)\b/;
  const SAFE = /\b(_pu|photoUrl|cld)\(/;
  const bad = [];
  let looked = 0;
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    if (!p.endsWith('.ejs')) return;
    const src = fs.readFileSync(p, 'utf8');
    const re = /<%[=-]([\s\S]*?)%>/g; let m;
    while ((m = re.exec(src))) {
      if (!FIELD.test(m[1])) continue;
      looked += 1;
      // a label chosen by whether there is a photo ("Change" / "Add") writes no address
      const bare = m[1].replace(/'[^']*'|"[^"]*"/g, "''").trim();
      if (/^[!\w.\s]+\?\s*''\s*:\s*''$/.test(bare)) continue;
      if (!SAFE.test(m[1])) bad.push(path.relative(path.join(__dirname, '..'), p) + ': ' + m[0].slice(0, 120));
    }
  });
  walk(path.join(__dirname, '..', 'views'));
  assert.ok(looked >= 8, 'the scan really looked at the photo lines (' + looked + ')');
  assert.deepEqual(bad, [], 'a view writes a photo field without cld(), photoUrl() or _pu()');
});

test('the Track journey signs the full-size picture it links to and falls back to', () => {
  const v = read('views/partials/track-journey.ejs');
  assert.match(v, /var full = function \(u\) \{ return !u \? '' : \(typeof photoUrl === 'function' \? photoUrl\(u\) : u\); \};/);
  assert.equal((v.match(/data-full="<%= full\(/g) || []).length, 3, 'the three small pictures');
  assert.match(v, /<a href="<%= full\(s\.photo\.url\) %>"/);
  assert.equal(/<%= s\.photo\.url %>|<%= J\.strip\.photo %>/.test(v), false, 'no plain address is written anywhere');
});

// ================================================================ 6. analytics
test('analytics guard: private pages are off, ordinary pages are on', () => {
  const off = ['/track/KKA-1/abc', '/Track/KKA-1/abc', '/track-order', '/invoice/o1/abc', '/quote/abc', '/pay', '/pay/open/abc', '/pay/qr/abc', '/gift-vouchers/pay/abc', '/gift-vouchers/redeem', '/order/resume/abc',
    '/account/login', '/account/dashboard', '/account/reset-password/abc', '/unsubscribe', '/admin/orders'];
  for (const p of off) assert.equal(guard.analyticsOff(p, {}), true, p);
  const on = ['/', '/portfolio', '/portfolio/abc', '/order', '/custom-artwork', '/gift-vouchers', '/courses', '/about', '/blog/x', '/tracking-tips', '/payments-info', '/accountants'];
  for (const p of on) assert.equal(guard.analyticsOff(p, {}), false, p);
  for (const q of ['review', 'token', 't', 'e', 'email', 'phone', 'order_code', 'code', 'otp', 'utr', 'razorpay_payment_id', 'razorpay_signature', 'REVIEW']) assert.equal(guard.analyticsOff('/about', { [q]: 'x' }), true, '?' + q);
  assert.equal(guard.analyticsOff('/portfolio', { utm_source: 'instagram', ref: 'FRIEND' }), false, 'campaign and friend links are still counted');
  assert.equal(guard.analyticsOff('/portfolio', null), false);
  assert.equal(guard.analyticsOff(undefined, undefined), false);
});

test('analytics guard: the pages whose address is a secret also send no "came from" address', () => {
  for (const p of ['/track/KKA-1/abc', '/track-order', '/invoice/o1/abc', '/quote/abc', '/pay', '/gift-vouchers/pay/abc', '/order/resume/abc', '/account/reset-password/abc', '/unsubscribe']) assert.equal(guard.secretAddress(p, {}), true, p);
  assert.equal(guard.secretAddress('/account/wishlist', {}), false, 'the wishlist page needs its "came from" address to return to the right page');
  assert.equal(guard.secretAddress('/portfolio', {}), false);
  assert.equal(guard.secretAddress('/about', { review: 'x' }), true);
});

test('the header loads Google Analytics and the Meta Pixel only on pages that are allowed, and switches off Meta\'s automatic events', () => {
  const header = path.join(VIEWS, 'partials', 'header.ejs');
  const real = read('views/partials/header.ejs');
  fs.writeFileSync(header, real);
  try {
    const locals = { settings: { site_name: 'KKA', ga_measurement_id: 'G-TEST123', meta_pixel_id: '99887766' }, siteUrl: 'https://shop.test', currentPath: '/portfolio', pageTitle: 'x', csrfToken: 't', cld: imageUrls.cld, safeJson: (o) => JSON.stringify(o), isCustomer: false, isAdmin: false };
    const show = (extra) => { const all = Object.assign({}, locals, extra); all.locals = all; try { return miniEjs.render(header, all); } catch (e) { return 'ERROR ' + e.message; } };
    const on = show({ analyticsOk: true });
    assert.ok(!on.startsWith('ERROR'), on.slice(0, 200));
    assert.ok(on.includes('googletagmanager.com/gtag/js?id=G-TEST123') && on.includes('connect.facebook.net'), 'both load on an ordinary page');
    assert.ok(on.indexOf("fbq('set', 'autoConfig', 'false', '99887766')") !== -1 && on.indexOf("fbq('set', 'autoConfig'") < on.indexOf("fbq('init'"), 'Meta\'s automatic button-click and page-metadata events are off, before the pixel starts');
    const off = show({ analyticsOk: false, currentPath: '/track/KKA-1/abc' });
    assert.equal(/googletagmanager|connect\.facebook|facebook\.com\/tr|gtag\(|fbq\(/.test(off), false, 'neither is loaded on a private page');
    const unset = show({});
    assert.ok(unset.includes('googletagmanager'), 'a page that does not say is treated as ordinary (the old behaviour)');
  } finally { fs.writeFileSync(header, ''); }
});

test('server: the guard is applied to every page, and the admin pages are never kept by the browser', () => {
  const s = read('server.js');
  assert.match(s, /res\.locals\.analyticsOk = !analyticsGuard\.analyticsOff\(req\.path, req\.query\);/);
  assert.match(s, /if \(analyticsGuard\.secretAddress\(req\.path, req\.query\)\) res\.set\('Referrer-Policy', 'no-referrer'\);/);
  assert.match(s, /app\.use\('\/admin', \(req, res, next\) => \{ res\.set\('Cache-Control', 'private, no-store'\); next\(\); \}\);/);
  assert.match(s, /res\.locals\.cld = imageUrls\.cld;/);
  assert.match(s, /res\.locals\.photoUrl = imageUrls\.photoUrl;/);
});

test('what analytics is told when an order or a price request is placed: only the kind and the value', () => {
  for (const f of ['views/order.ejs', 'views/custom-artwork.ejs']) {
    const v = read(f);
    const block = /<% if \(success && typeof lead !== 'undefined' && lead\) \{ %>\s*<script>([\s\S]*?)<\/script>/.exec(v);
    assert.ok(block, f + ' has the lead script');
    const script = block[1];
    const sent = script.match(/gtag\('event'[^;]*;|fbq\('track'[^;]*;/g) || [];
    assert.equal(sent.length, 2, f + ': one call each');
    assert.ok(sent.includes("gtag('event', 'generate_lead', { currency: 'INR', value: L.value || 0, lead_type: L.type }); } catch (e) {}") || sent.some((x) => /^gtag\('event', 'generate_lead', \{ currency: 'INR', value: L\.value \|\| 0, lead_type: L\.type \}\)/.test(x)), f);
    assert.ok(sent.some((x) => /^fbq\('track', 'Lead', \{ currency: 'INR', value: L\.value \|\| 0, content_category: L\.type \}\)/.test(x)), f);
    for (const personal of ['phone', 'email', 'name', 'order_code', 'L.code', 'utr', 'reference_image', 'address', 'notes']) assert.equal(new RegExp('(gtag|fbq)\\([^;]*' + personal.replace('.', '\\.')).test(script), false, f + ' sends no ' + personal);
  }
  // the routes hand the page only a kind, a code (used only to count an order once per browser) and a value
  assert.match(read('routes/orders.js'), /const lead = \{ type: \(finalPrice \|\| originalArtwork\) \? 'order' : 'quote_request', code: order_code, value: finalPrice \? Math\.round\(finalPrice\) : 0 \};/);
  assert.match(read('routes/quotes.js'), /lead: \{ type: 'quote_request', code: order_code, value: 0 \}/);
});
