// Customer photos are PRIVATE (services/photo-vault.js): the rules of the vault, one by one.
//   * a private photo is stored as Cloudinary "authenticated": its plain address opens nothing; a page makes a SIGNED address when it may show it
//   * only addresses of that exact shape are touched (public pictures, look-alike hosts and already-signed addresses are left alone)
//   * deleting really deletes (from Cloudinary), and a picture that could not be deleted stays on the order so it can be tried again
//   * "Delete my photos": the state of a request (none / can / requested / done)
const test = require('node:test');
const assert = require('node:assert/strict');

const cloudinary = require('cloudinary').v2;
const vault = require('../services/photo-vault');

const CLOUD = 'demo';
const PRIVATE = 'https://res.cloudinary.com/demo/image/authenticated/v1700000000/kishor-kanna-arts/private/orders/abc123.jpg';
const PRIVATE2 = 'https://res.cloudinary.com/demo/image/authenticated/v1700000001/kishor-kanna-arts/private/orders/def456.png';
const PUBLIC = 'https://res.cloudinary.com/demo/image/upload/v1699999999/kishor-kanna-arts/orders/old789.jpg';
const JPEG = { mimetype: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), Buffer.alloc(300, 1)]) };
const TEXT = { mimetype: 'image/jpeg', buffer: Buffer.from('this is not a picture at all, just words '.repeat(20)) };

// A recording stand-in for the three Cloudinary calls the vault makes. The real library is never touched.
const seen = { url: [], upload: [], destroy: [] };
const saved = { url: cloudinary.url, upload: cloudinary.uploader.upload, destroy: cloudinary.uploader.destroy };
let uploadAnswer, destroyAnswer;
function install() {
  seen.url.length = 0; seen.upload.length = 0; seen.destroy.length = 0;
  process.env.CLOUDINARY_CLOUD_NAME = CLOUD;
  uploadAnswer = () => ({ type: 'authenticated', public_id: 'kishor-kanna-arts/private/orders/new1', version: 1700000050, format: 'jpg', secure_url: 'https://res.cloudinary.com/demo/image/authenticated/v1700000050/kishor-kanna-arts/private/orders/new1.jpg' });
  destroyAnswer = () => ({ result: 'ok' });
  cloudinary.url = (id, opts) => { seen.url.push({ id, opts }); return 'https://signed.test/s--SIG--/' + (opts.raw_transformation ? opts.raw_transformation + '/' : '') + 'v' + opts.version + '/' + id + (opts.format ? '.' + opts.format : ''); };
  cloudinary.uploader.upload = async (src, opts) => { seen.upload.push({ src, opts }); return uploadAnswer(); };
  cloudinary.uploader.destroy = async (id, opts) => { seen.destroy.push({ id, opts }); return destroyAnswer(id); };
}
test.afterEach(() => { cloudinary.url = saved.url; cloudinary.uploader.upload = saved.upload; cloudinary.uploader.destroy = saved.destroy; });

// ---------------------------------------------------------------- what counts as a private address
test('isPrivate: only a plain "authenticated" Cloudinary address counts', () => {
  install();
  assert.equal(vault.isPrivate(PRIVATE), true);
  assert.equal(vault.isPrivate(PRIVATE2), true);
  assert.equal(vault.isPrivate('https://res.cloudinary.com/demo/image/authenticated/kishor-kanna-arts/private/orders/noversion.jpg'), true, 'an address with no version number is fine');
  const not = [PUBLIC, '', null, undefined, 5, {}, [], 'http://res.cloudinary.com/demo/image/authenticated/v1/a.jpg', 'https://res.cloudinary.com.evil.test/demo/image/authenticated/v1/a.jpg',
    'https://evil.test/res.cloudinary.com/demo/image/authenticated/v1/a.jpg', 'https://res.cloudinary.com/demo/image/authenticated/s--abcd1234--/v1/a.jpg',
    'https://res.cloudinary.com/demo/image/authenticated/v1/a.jpg?x=1', 'https://res.cloudinary.com/demo/image/authenticated/v1/a.jpg#top', 'https://res.cloudinary.com/demo/image/authenticated/v1/a b.jpg',
    'https://res.cloudinary.com/demo/video/authenticated/v1/a.mp4', 'https://res.cloudinary.com/demo/raw/authenticated/v1/a.pdf', 'javascript:alert(1)', 'https://example.com/a.jpg'];
  for (const n of not) assert.equal(vault.isPrivate(n), false, JSON.stringify(n));
});

// ---------------------------------------------------------------- the signed address
test('sign: a page gets a SIGNED authenticated address, with the version and the format', () => {
  install();
  const out = vault.sign(PRIVATE);
  assert.match(out, /^https:\/\/signed\.test\/s--SIG--\//);
  assert.equal(seen.url.length, 1);
  const { id, opts } = seen.url[0];
  assert.equal(id, 'kishor-kanna-arts/private/orders/abc123', 'the public id has no ".jpg"');
  assert.equal(opts.type, 'authenticated');
  assert.equal(opts.resource_type, 'image');
  assert.equal(opts.sign_url, true, 'it is signed: only the website, which holds the secret, can make it');
  assert.equal(opts.secure, true);
  assert.equal(opts.version, '1700000000');
  assert.equal(opts.format, 'jpg');
  assert.equal(opts.raw_transformation, undefined);
});

test('sign: a size (Cloudinary letters) is part of what is signed', () => {
  install();
  vault.sign(PRIVATE, 'f_auto,q_auto,c_limit,w_1400');
  const { opts } = seen.url[0];
  assert.equal(opts.raw_transformation, 'f_auto,q_auto,c_limit,w_1400');
  assert.equal(opts.format, undefined, 'with a size, Cloudinary picks the format (f_auto)');
  assert.equal(opts.sign_url, true);
});

test('sign: anything that is not plain size letters is dropped, so a page cannot be made to sign something else', () => {
  install();
  for (const bad of ['w_100/../../x', 'w_100 h_100', 'w_100;drop', '<script>', 'a'.repeat(200), 'w_100\nx', 'https://evil.test/x.jpg', '$(x)', 'w_100?x']) {
    seen.url.length = 0;
    vault.sign(PRIVATE, bad);
    assert.equal(seen.url[0].opts.raw_transformation, undefined, JSON.stringify(bad));
    assert.equal(seen.url[0].opts.format, 'jpg', 'it falls back to the picture as it was uploaded');
  }
  for (const odd of [null, undefined, 5, {}, []]) { seen.url.length = 0; vault.sign(PRIVATE, odd); assert.equal(seen.url[0].opts.raw_transformation, undefined); }
});

test('sign: everything that is not a private address comes back exactly as it was', () => {
  install();
  for (const same of [PUBLIC, 'https://example.com/a.jpg', '', null, undefined, 7, {}, 'https://res.cloudinary.com/demo/image/authenticated/s--abcd1234--/v1/a.jpg']) assert.deepEqual(vault.sign(same, 'w_100'), same);
  assert.equal(seen.url.length, 0, 'Cloudinary was never asked');
});

// ---------------------------------------------------------------- where a picture lives (to delete it)
test('locate: private and old public pictures can be found; nothing else', () => {
  assert.deepEqual(vault.locate(PRIVATE), { publicId: 'kishor-kanna-arts/private/orders/abc123', type: 'authenticated' });
  assert.deepEqual(vault.locate(PUBLIC), { publicId: 'kishor-kanna-arts/orders/old789', type: 'upload' });
  for (const none of ['https://example.com/a.jpg', '', null, undefined, 5, {}, 'https://res.cloudinary.com/demo/video/upload/v1/a.mp4']) assert.equal(vault.locate(none), null, JSON.stringify(none));
});

// ---------------------------------------------------------------- deleting
test('remove: a private picture is deleted as "authenticated", an old public one as "upload", and the cached copy is dropped', async () => {
  install();
  assert.equal(await vault.remove(PRIVATE), true);
  assert.deepEqual(seen.destroy[0], { id: 'kishor-kanna-arts/private/orders/abc123', opts: { type: 'authenticated', resource_type: 'image', invalidate: true } });
  assert.equal(await vault.remove(PUBLIC), true);
  assert.deepEqual(seen.destroy[1], { id: 'kishor-kanna-arts/orders/old789', opts: { type: 'upload', resource_type: 'image', invalidate: true } });
});

test('remove: "not found" counts as gone; a refusal or a crash does not, so it can be tried again', async () => {
  install();
  destroyAnswer = () => ({ result: 'not found' });
  assert.equal(await vault.remove(PRIVATE), true);
  destroyAnswer = () => ({ result: 'error' });
  assert.equal(await vault.remove(PRIVATE), false);
  destroyAnswer = () => { throw new Error('network down'); };
  const log = console.error; console.error = () => {};
  try { assert.equal(await vault.remove(PRIVATE), false); } finally { console.error = log; }
});

test('remove: an address that is not a Cloudinary picture is nothing to delete; with no storage set up a real picture cannot be deleted', async () => {
  install();
  assert.equal(await vault.remove('https://example.com/a.jpg'), true);
  assert.equal(await vault.remove(null), true);
  assert.equal(seen.destroy.length, 0);
  delete process.env.CLOUDINARY_CLOUD_NAME;
  assert.equal(await vault.remove(PRIVATE), false, 'not reported as deleted when it could not be reached');
  assert.equal(seen.destroy.length, 0);
});

test('removeAll: every picture of the order is deleted, and only the ones that are really gone are cleared', async () => {
  install();
  const order = { reference_image: PRIVATE, extra_reference_images: [PRIVATE2, PUBLIC], progress_image: null, final_artwork_image: 'https://res.cloudinary.com/demo/image/authenticated/v5/kishor-kanna-arts/private/final/zzz.jpg',
    packed_photo: 'https://res.cloudinary.com/demo/image/authenticated/v6/kishor-kanna-arts/private/packed/ppp.jpg', packed_photo_at: '2026-12-01' };
  destroyAnswer = (id) => (id.endsWith('final/zzz') ? { result: 'error' } : { result: 'ok' });
  const r = await vault.removeAll(order);
  assert.equal(seen.destroy.length, 5, 'five pictures were tried');
  assert.equal(r.removed.length, 4);
  assert.deepEqual(r.failed, [order.final_artwork_image]);
  assert.deepEqual(r.patch, { reference_image: null, packed_photo: null, packed_photo_at: null, extra_reference_images: [] });
  assert.equal('final_artwork_image' in r.patch, false, 'the picture that is still there stays on the order');
});

test('removeAll: an order with no pictures does nothing', async () => {
  install();
  const r = await vault.removeAll({ reference_image: null, extra_reference_images: [] });
  assert.deepEqual(r, { removed: [], failed: [], patch: {} });
  assert.equal(seen.destroy.length, 0);
});

// ---------------------------------------------------------------- the list of pictures
test('photosOf / hasPhotos: every field, no empties, no repeats', () => {
  const o = { reference_image: PRIVATE, extra_reference_images: [PRIVATE2, PRIVATE, '', null, 5], progress_image: '', final_artwork_image: PUBLIC, packed_photo: null };
  assert.deepEqual(vault.photosOf(o), [PRIVATE, PUBLIC, PRIVATE2]);
  assert.equal(vault.hasPhotos(o), true);
  assert.equal(vault.hasPhotos({ reference_image: '', extra_reference_images: [] }), false);
  assert.equal(vault.hasPhotos({}), false);
  assert.equal(vault.hasPhotos(null), false);
  assert.deepEqual(vault.photosOf({ extra_reference_images: 'x' }), []);
});

// ---------------------------------------------------------------- "Delete my photos"
test('deleteState: none, can, requested, done', () => {
  assert.deepEqual(vault.deleteState(null), { state: 'none' });
  assert.deepEqual(vault.deleteState({}), { state: 'none' });
  assert.deepEqual(vault.deleteState({ reference_image: PRIVATE }), { state: 'can' });
  assert.deepEqual(vault.deleteState({ reference_image: PRIVATE, photo_delete_requested_at: '2026-12-02T10:00:00.000Z' }), { state: 'requested', at: '2026-12-02T10:00:00.000Z' });
  assert.deepEqual(vault.deleteState({ reference_image: null, photos_deleted_at: '2026-12-03T10:00:00.000Z', photo_delete_requested_at: '2026-12-02T10:00:00.000Z' }), { state: 'done', at: '2026-12-03T10:00:00.000Z' });
  assert.deepEqual(vault.deleteState({ photo_delete_requested_at: '2026-12-02T10:00:00.000Z' }), { state: 'none' }, 'a request for an order that has no photos left is nothing to do');
  assert.equal(vault.deleteState({ reference_image: PRIVATE, photos_deleted_at: '2026-12-03' }).state, 'can', 'new photos after a deletion can be deleted again');
});

// ---------------------------------------------------------------- copies for people who may not see the photos
test('withoutPhotos: a copy with no picture and no address of one; the original is untouched', () => {
  const o = { order_code: 'K1', reference_image: PRIVATE, extra_reference_images: [PRIVATE2], progress_image: PRIVATE, final_artwork_image: PRIVATE, packed_photo: PRIVATE, name: 'A' };
  const c = vault.withoutPhotos(o);
  assert.equal(JSON.stringify(c).includes('cloudinary'), false);
  assert.deepEqual([c.reference_image, c.progress_image, c.final_artwork_image, c.packed_photo, c.extra_reference_images, c.name, c.order_code], [null, null, null, null, [], 'A', 'K1']);
  assert.equal(o.reference_image, PRIVATE);
  assert.equal(vault.withoutPhotos(null), null);
});

test('hideOwnPhotos: the customer\'s own pictures leave the journey, the shop\'s own artwork picture stays', () => {
  const order = { reference_image: PRIVATE, final_artwork_image: PRIVATE2 };
  const shop = 'https://res.cloudinary.com/demo/image/upload/v1/kishor-kanna-arts/portfolio/shop.jpg';
  const journey = { strip: { code: 'K1', photo: PRIVATE2 }, steps: [{ key: 'received', photo: { url: PRIVATE, alt: 'a' } }, { key: 'progress', photo: { url: shop, alt: 'b' } }, { key: 'ready', photo: { url: PRIVATE2, alt: 'c' } }, { key: 'x', photo: null }] };
  const h = vault.hideOwnPhotos(journey, order);
  assert.equal(h.strip.photo, null);
  assert.equal(h.strip.code, 'K1');
  assert.deepEqual(h.steps.map((s) => s.photo && s.photo.url), [null, shop, null, null]);
  assert.equal(h.steps.length, 4, 'every step is still there');
  assert.equal(journey.steps[0].photo.url, PRIVATE, 'the original journey is untouched');
  assert.equal(vault.hideOwnPhotos(null, order), null);
  const onlyShop = vault.hideOwnPhotos({ strip: { photo: shop }, steps: [] }, order);
  assert.equal(onlyShop.strip.photo, shop);
});

test('withSignedPhotos: an export gets addresses that open; other fields are left alone', () => {
  install();
  const o = { order_code: 'K1', reference_image: PRIVATE, extra_reference_images: [PRIVATE2, PUBLIC], progress_image: null, packed_photo: undefined, name: 'A' };
  const c = vault.withSignedPhotos(o);
  assert.match(c.reference_image, /^https:\/\/signed\.test\/s--SIG--\//);
  assert.match(c.extra_reference_images[0], /^https:\/\/signed\.test\//);
  assert.equal(c.extra_reference_images[1], PUBLIC, 'an old public picture is as it was');
  assert.equal(c.progress_image, null);
  assert.equal(c.name, 'A');
  assert.equal(o.reference_image, PRIVATE, 'the original is untouched');
  assert.equal(vault.withSignedPhotos(null), null);
});

// ---------------------------------------------------------------- saving a photo
test('store: the photo is uploaded as "authenticated", in the private folder, smaller and without location data, and the plain private address is kept', async () => {
  install();
  const url = await vault.store(JPEG, 'orders');
  assert.equal(url, 'https://res.cloudinary.com/demo/image/authenticated/v1700000050/kishor-kanna-arts/private/orders/new1.jpg');
  assert.equal(vault.isPrivate(url), true);
  const { src, opts } = seen.upload[0];
  assert.match(src, /^data:image\/jpeg;base64,/);
  assert.equal(opts.type, 'authenticated');
  assert.equal(opts.folder, 'kishor-kanna-arts/private/orders');
  assert.equal(opts.resource_type, 'image');
  assert.deepEqual(opts.transformation, [{ width: 4000, height: 4000, crop: 'limit' }, { flags: 'strip_profile' }]);
});

test('store: the address is built from its parts when Cloudinary answers in another shape', async () => {
  install();
  uploadAnswer = () => ({ type: 'authenticated', public_id: 'kishor-kanna-arts/private/progress/p1', version: 1700000099, format: 'png', secure_url: 'https://res.cloudinary.com/demo/image/upload/v1700000099/kishor-kanna-arts/private/progress/p1.png' });
  const url = await vault.store(JPEG, 'progress');
  assert.equal(url, 'https://res.cloudinary.com/demo/image/authenticated/v1700000099/kishor-kanna-arts/private/progress/p1.png');
});

test('store: if Cloudinary ever keeps the photo PUBLIC the owner is told in the log, and the photo is not quietly trusted', async () => {
  install();
  uploadAnswer = () => ({ type: 'upload', public_id: 'x/y', version: 1, format: 'jpg', secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/x/y.jpg' });
  const logged = []; const log = console.error; console.error = (m) => logged.push(String(m));
  let url;
  try { url = await vault.store(JPEG, 'orders'); } finally { console.error = log; }
  assert.ok(logged.some((m) => /kept a customer photo PUBLIC/.test(m)), 'it says so');
  assert.equal(vault.isPrivate(url), false, 'and the address is not passed off as private');
});

test('store: no file gives nothing; a file that is not a picture is refused; no picture storage saves nothing', async () => {
  install();
  assert.equal(await vault.store(null, 'orders'), null);
  assert.equal(await vault.store(undefined, 'orders'), null);
  await assert.rejects(vault.store(TEXT, 'orders'), /INVALID_FILE_TYPE/);
  assert.equal(seen.upload.length, 0, 'nothing was sent');
  delete process.env.CLOUDINARY_CLOUD_NAME;
  const log = console.log; console.log = () => {};
  try { assert.equal(await vault.store(JPEG, 'orders'), null); } finally { console.log = log; }
  assert.equal(seen.upload.length, 0);
});

test('store: a Cloudinary failure goes up to the page (never saved in the open instead)', async () => {
  install();
  cloudinary.uploader.upload = async () => { throw new Error('cloudinary is down'); };
  await assert.rejects(vault.store(JPEG, 'orders'), /cloudinary is down/);
});

test('storeDataUri: the order form\'s own copy of the photo is stored the same private way', async () => {
  install();
  const data = 'data:image/jpeg;base64,' + Buffer.from('reference-photo-.................').toString('base64');
  const url = await vault.storeDataUri(data, 'orders');
  assert.equal(vault.isPrivate(url), true);
  assert.equal(seen.upload[0].opts.type, 'authenticated');
  assert.equal(seen.upload[0].opts.folder, 'kishor-kanna-arts/private/orders');
  for (const nothing of [null, undefined, '', 'hello', 'data:text/html;base64,AAAA', 5]) assert.equal(await vault.storeDataUri(nothing, 'orders'), null, JSON.stringify(nothing));
  assert.equal(seen.upload.length, 1);
});
