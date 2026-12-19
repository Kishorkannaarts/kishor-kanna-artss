// More reference photos on one order: the main photo plus up to 3 extra ones.
//   * the order form makes each extra photo smaller and sends it as a hidden copy (never as a file, so a stale file handle cannot fail the order)
//   * the shop saves them on the order ("Photo 2", "Photo 3", ...); an extra that cannot be saved never stops the order, the notes say so
//   * a ready-made original takes no photos
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

const H = boot(['routes/orders', 'routes/admin/orders']);
const { mongo, call, uploads } = H;
const extra = require('../services/extra-photos');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const photo = (n, type) => 'data:image/' + (type || 'jpeg') + ';base64,' + Buffer.from('reference-photo-number-' + n + '-................').toString('base64');

// ---------------------------------------------------------------- the rules (pure)
test('pick: a list or a single value, in the order sent, at most three', () => {
  assert.deepEqual(extra.pick([photo(1), photo(2)]), { photos: [photo(1), photo(2)], dropped: 0 });
  assert.deepEqual(extra.pick(photo(1)), { photos: [photo(1)], dropped: 0 });
  assert.deepEqual(extra.pick([photo(1), photo(2), photo(3)]).photos.length, 3);
  const four = extra.pick([photo(1), photo(2), photo(3), photo(4)]);
  assert.deepEqual(four.photos, [photo(1), photo(2), photo(3)]);
  assert.equal(four.dropped, 1, 'the fourth is counted so the shop can be told');
  assert.equal(extra.pick([1, 2, 3, 4, 5, 6].map((n) => photo(n))).dropped, 3);
  assert.equal(extra.MAX_EXTRA, 3);
});

test('pick: nothing, empty boxes and things a form cannot send are ignored without a fuss', () => {
  for (const nothing of [undefined, null, '', '   ', [], [''], ['  ', ''], 5, {}, [5, null, {}, undefined], true, () => 1]) assert.deepEqual(extra.pick(nothing), { photos: [], dropped: 0 }, JSON.stringify(nothing));
});

test('pick: anything that is not a picture is dropped and counted', () => {
  const bad = ['hello', 'data:text/html;base64,PGI+', 'data:image/jpeg;base64,', 'data:image/jpeg;base64,@@@@', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg,abc',
    'https://x.example/a.jpg', 'javascript:alert(1)', 'data:image/jpeg;base64,AAA\nBBB', ' data:image/;base64,AAAA', 'data:image/jpeg;base64,AAAA<script>',
    'junk data:image/jpeg;base64,AAAA', 'xdata:image/jpeg;base64,AAAA', 'data:image/a;base64,AAAA', 'data:image/' + 'a'.repeat(21) + ';base64,AAAA', 'data:image/jpeg;base64,AAAA junk'];
  for (const b of bad) assert.deepEqual(extra.pick([b]), { photos: [], dropped: 1 }, JSON.stringify(b));
  const mixed = extra.pick([photo(1), 'nope', photo(2)]);
  assert.deepEqual(mixed, { photos: [photo(1), photo(2)], dropped: 1 });
});

test('pick: the usual picture kinds are accepted, and a picture too large is not', () => {
  for (const type of ['jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'JPEG']) assert.equal(extra.pick([photo(1, type)]).photos.length, 1, type);
  const huge = 'data:image/jpeg;base64,' + 'A'.repeat(extra.MAX_LENGTH);
  assert.deepEqual(extra.pick([huge]), { photos: [], dropped: 1 });
  assert.deepEqual(extra.pick(['data:image/jpeg;base64,' + 'A'.repeat(21 * 1024 * 1024)]), { photos: [], dropped: 1 }, 'about 21MB of text is too much, whatever the limit is set to');
  assert.equal(extra.pick(['data:image/jpeg;base64,' + 'A'.repeat(19 * 1024 * 1024)]).photos.length, 1, 'about 19MB of text is still fine');
  assert.equal(extra.MAX_LENGTH, 20 * 1024 * 1024);
  const justFits = 'data:image/jpeg;base64,' + 'A'.repeat(1000);
  assert.equal(extra.pick([justFits]).photos.length, 1);
  assert.equal(extra.pick(['data:image/' + 'a'.repeat(20) + ';base64,AAAA']).photos.length, 1, 'a picture kind of 20 letters is accepted');
  assert.equal(extra.pick(['data:image/ab;base64,AAAA']).photos.length, 1, 'a kind of 2 letters is accepted');
});

test('pick: the same picture twice is one picture, and surrounding spaces do not matter', () => {
  assert.deepEqual(extra.pick([photo(1), photo(1), ' ' + photo(1) + ' ']), { photos: [photo(1)], dropped: 0 });
  assert.deepEqual(extra.pick([photo(1), photo(1), photo(2), photo(3), photo(4)]).photos, [photo(1), photo(2), photo(3)]);
});

test('lostNote: nothing to say when everything arrived, else how many came and how many were saved', () => {
  assert.equal(extra.lostNote(3, 0), '');
  assert.equal(extra.lostNote(0, 0), '');
  assert.equal(extra.lostNote(2, 1), 'MORE PHOTOS: the customer sent 3 extra, only 2 could be saved. Please ask for the rest');
  assert.equal(extra.lostNote(0, 2), 'MORE PHOTOS: the customer sent 2 extra, only 0 could be saved. Please ask for the rest');
  assert.equal(extra.lostNote('x', 'y'), '');
  assert.equal(extra.lostNote(-4, 1), 'MORE PHOTOS: the customer sent 1 extra, only 0 could be saved. Please ask for the rest');
});

test('the helper is small and pure', () => {
  const src = read('services/extra-photos.js');
  assert.ok(!/require\(/.test(src) && !/Date\.now|Math\.random|process\.env|fetch\(/.test(src));
  assert.deepEqual(Object.keys(extra).sort(), ['MAX_EXTRA', 'MAX_LENGTH', 'lostNote', 'pick']);
});

// ---------------------------------------------------------------- the real order route
let seq = 0;
const form = (over) => Object.assign({
  name: 'Customer ' + (++seq), phone: '98765' + String(10000 + seq), email: 'c' + seq + '@example.com', art_type: 'Graphite Pencil Art', size: 'A4', delivery_date: '', country: 'India',
  address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', notes: '', checkout_token: 'tok-' + seq
}, over);
function reset() {
  mongo.reset(); mongo.unique('orders', 'checkout_token');
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A5: 700, A4: 1000, A3: 2000 }, created_at: '2026-01-01' }]);
  uploads.length = 0; H.mail.length = 0;
}
const orders = () => mongo.all('orders');
const placed = (r) => r.rendered && r.rendered.view === 'order' && r.rendered.data.success;

test('a main photo and two extra photos are all saved on the order, in order', async () => {
  reset();
  const r = await call('POST /order', { body: form({ compressed_image_data: photo('main'), extra_image_data: [photo('e1'), photo('e2')] }) });
  assert.ok(placed(r), JSON.stringify(r.rendered && r.rendered.data.error));
  const o = orders()[0];
  assert.equal(uploads.length, 3);
  assert.equal(o.reference_image, uploads[0].url, 'the main photo is saved first, as before');
  assert.deepEqual(o.extra_reference_images, [uploads[1].url, uploads[2].url]);
  assert.equal(uploads[1].src, photo('e1')); assert.equal(uploads[2].src, photo('e2'));
  assert.ok(!/MORE PHOTOS/.test(o.notes), 'nothing was lost, so nothing to say');
});

test('one extra photo sent as a single value works the same', async () => {
  reset();
  const r = await call('POST /order', { body: form({ compressed_image_data: photo('main'), extra_image_data: photo('only') }) });
  assert.ok(placed(r));
  assert.equal(orders()[0].extra_reference_images.length, 1);
});

test('an order with no extra photos is exactly as before: no new field, same notes', async () => {
  reset();
  const r = await call('POST /order', { body: form({ compressed_image_data: photo('main') }) });
  assert.ok(placed(r));
  assert.equal('extra_reference_images' in orders()[0], false);
  assert.equal(uploads.length, 1);
  const withEmpty = await call('POST /order', { body: form({ compressed_image_data: photo('main2'), extra_image_data: ['', ''] }) });
  assert.ok(placed(withEmpty));
  assert.equal('extra_reference_images' in orders()[1], false);
  assert.equal(orders()[0].notes.replace(/Delivery to[^—]*/, ''), orders()[1].notes.replace(/Delivery to[^—]*/, ''));
});

test('a fourth extra photo is not saved and the notes say so', async () => {
  reset();
  const r = await call('POST /order', { body: form({ compressed_image_data: photo('main'), extra_image_data: [photo(1), photo(2), photo(3), photo(4)] }) });
  assert.ok(placed(r));
  const o = orders()[0];
  assert.equal(o.extra_reference_images.length, 3);
  assert.equal(uploads.length, 4, 'main + three');
  assert.ok(o.notes.includes('MORE PHOTOS: the customer sent 4 extra, only 3 could be saved. Please ask for the rest'), o.notes);
});

test('something that is not a picture is dropped, the order still goes through, and the notes say so', async () => {
  reset();
  const r = await call('POST /order', { body: form({ compressed_image_data: photo('main'), extra_image_data: [photo(1), 'data:text/html;base64,PGI+', 'https://x.example/a.jpg'] }) });
  assert.ok(placed(r));
  const o = orders()[0];
  assert.equal(o.extra_reference_images.length, 1);
  assert.ok(o.notes.includes('the customer sent 3 extra, only 1 could be saved'), o.notes);
});

test('a photo that the picture store refuses never stops the order', async () => {
  reset();
  const cloud = require('cloudinary').v2.uploader;
  const real = cloud.upload;
  cloud.upload = async (src, ...rest) => { if (src === photo('bad')) throw new Error('Invalid image file'); return real(src, ...rest); };
  try {
    const r = await call('POST /order', { body: form({ compressed_image_data: photo('main'), extra_image_data: [photo('ok1'), photo('bad'), photo('ok2')] }) });
    assert.ok(placed(r), 'the order was placed');
    const o = orders()[0];
    assert.equal(o.extra_reference_images.length, 2);
    assert.ok(o.reference_image);
    assert.ok(o.notes.includes('the customer sent 3 extra, only 2 could be saved'), o.notes);
  } finally { cloud.upload = real; }
});

test('when the picture store is not set up, the order still goes through and the notes say the extras were lost', async () => {
  reset();
  const keep = process.env.CLOUDINARY_CLOUD_NAME;
  delete process.env.CLOUDINARY_CLOUD_NAME;
  try {
    const r = await call('POST /order', { body: form({ compressed_image_data: photo('main'), extra_image_data: [photo(1), photo(2)] }) });
    assert.ok(placed(r));
    const o = orders()[0];
    assert.equal('extra_reference_images' in o, false);
    assert.ok(o.notes.includes('the customer sent 2 extra, only 0 could be saved'), o.notes);
  } finally { process.env.CLOUDINARY_CLOUD_NAME = keep; }
});

test('a ready-made original takes no extra photos: it cannot be ordered any more, so the form is refused and nothing is saved', async () => {
  reset();
  const ART = 'aaaaaaaaaaaaaaaaaaaaaaa1';
  mongo.seed('artworks', [{ _id: ART, title: 'Sunset', category: 'Graphite Pencil Art', size: 'A4', artwork_mode: 'original', price: '5000', image: 'https://img.example/a.jpg', created_at: new Date() }]);
  const r = await call('POST /order', { body: form({ artwork_id: ART, extra_image_data: [photo(1), photo(2)] }) });
  assert.equal(orders().length, 0, 'no order is created');
  assert.equal(r.status, 400);
  assert.equal(uploads.length, 0, 'nothing was sent to the picture store');
  assert.ok(r.rendered);
});

test('the same form pressed twice is one order, and a different extra photo is a different order', async () => {
  reset();
  const base = form({ compressed_image_data: photo('main'), extra_image_data: [photo('a')], checkout_token: 'same-form' });
  const one = await call('POST /order', { body: base });
  const again = await call('POST /order', { body: Object.assign({}, base) });
  assert.equal(placed(one), placed(again), 'the same order shown again');
  assert.equal(orders().length, 1);
  const changed = await call('POST /order', { body: Object.assign({}, base, { extra_image_data: [photo('b')] }) });
  assert.ok(placed(changed));
  assert.equal(orders().length, 2, 'a different extra photo is a new order');
});

// ---------------------------------------------------------------- the order form's own script, run for real
const page = read('views/order.ejs');
const SCRIPT = page.slice(page.indexOf('// ---- More photos (optional, up to 3) ----'), page.indexOf('// ---- Review Order step ----'));

function makeDom() {
  const el = (tag) => {
    const e = { tag, children: [], style: {}, attrs: {}, listeners: {}, className: '', _text: '', value: '', type: '', name: '', src: '', alt: '', clicked: 0,
      appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, click() { this.clicked += 1; }, fire(t) { return Promise.all((this.listeners[t] || []).map((f) => f())); } };
    Object.defineProperty(e, 'textContent', { get() { return this._text; }, set(v) { this._text = v; if (v === '') this.children = []; } });
    return e;
  };
  const ids = {};
  ['extraPhotosPicker', 'addExtraPhotosBtn', 'extraThumbs', 'extraHidden', 'extraError'].forEach((id) => { ids[id] = el('x'); });
  ids.extraPhotosPicker.files = [];
  const doc = { getElementById: (id) => ids[id] || null, createElement: el };
  const calls = [];
  const compress = async (file, maxDim, quality) => { calls.push({ file, maxDim, quality }); return { file: Object.assign({}, file, { name: 'small-' + file.name }) }; };
  const toData = async (file) => { if (file.unreadable) throw new Error('read-failed'); return photo(file.name); };
  const api = new Function('document', 'compressImage', 'fileToDataUrl', SCRIPT + '\nreturn { extraPhotos, addExtraPhotos, renderExtraPhotos };')(doc, compress, toData);
  return { ids, api, calls };
}
const file = (name, over) => Object.assign({ name, type: 'image/jpeg', size: 200000 }, over || {});
const hiddenOf = (ids) => ids.extraHidden.children;
const small = (n) => photo('small-' + n);   // what the form keeps: the photo after it was made smaller

test('form script: choosing photos shows thumbnails and keeps one hidden copy of each, under the name the shop reads', async () => {
  const { ids, api } = makeDom();
  await api.addExtraPhotos([file('a'), file('b')]);
  assert.equal(api.extraPhotos.length, 2);
  assert.equal(hiddenOf(ids).length, 2);
  assert.ok(hiddenOf(ids).every((h) => h.type === 'hidden' && h.name === 'extra_image_data'));
  assert.deepEqual(hiddenOf(ids).map((h) => h.value), [small('a'), small('b')]);
  assert.equal(ids.extraThumbs.children.length, 2);
  const thumb = ids.extraThumbs.children[0];
  assert.equal(thumb.className, 'extra-thumb');
  assert.equal(thumb.children[0].src, small('a')); assert.equal(thumb.children[0].alt, 'Extra photo 1');
  assert.equal(thumb.children[1].attrs['aria-label'], 'Remove extra photo 1'); assert.equal(thumb.children[1].type, 'button');
  assert.equal(ids.extraError.style.display, 'none');
});

test('form script: each photo is made smaller first, with the same settings as the main photo', async () => {
  const { api, calls } = makeDom();
  const f = file('big-one', { size: 9 * 1024 * 1024 });
  await api.addExtraPhotos([f]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, f); assert.equal(calls[0].maxDim, 1900); assert.equal(calls[0].quality, 0.82);
  assert.deepEqual(api.extraPhotos, [small('big-one')], 'the smaller copy is the one kept');
  assert.ok(/await compressImage\(rawFile, 1900, 0\.82\)/.test(page.slice(0, page.indexOf('// ---- More photos (optional, up to 3) ----'))), 'the main photo uses the same settings');
});

test('form script: at most three, the rest are refused with a message, and the add button hides', async () => {
  const { ids, api } = makeDom();
  await api.addExtraPhotos([1, 2, 3, 4, 5].map((n) => file('p' + n)));
  assert.equal(api.extraPhotos.length, 3);
  assert.equal(ids.extraError.style.display, 'block');
  assert.equal(ids.extraError.textContent, 'You can add up to 3 more photos. The others were not added.');
  assert.equal(ids.addExtraPhotosBtn.style.display, 'none');
  assert.equal(hiddenOf(ids).length, 3);
});

test('form script: removing a photo takes its hidden copy away and brings the button back', async () => {
  const { ids, api } = makeDom();
  await api.addExtraPhotos([file('a'), file('b'), file('c')]);
  assert.equal(ids.addExtraPhotosBtn.style.display, 'none');
  ids.extraThumbs.children[1].children[1].listeners.click[0]();
  assert.deepEqual(api.extraPhotos, [small('a'), small('c')]);
  assert.deepEqual(hiddenOf(ids).map((h) => h.value), [small('a'), small('c')]);
  assert.equal(ids.addExtraPhotosBtn.style.display, '');
  assert.equal(ids.extraThumbs.children[1].children[0].alt, 'Extra photo 2', 'the numbers close up');
  await api.addExtraPhotos([file('d')]);
  assert.equal(api.extraPhotos.length, 3);
});

test('form script: a file that is not a picture, a file over 15MB, and the same picture twice', async () => {
  const { ids, api } = makeDom();
  await api.addExtraPhotos([file('doc', { type: 'application/pdf' })]);
  assert.equal(api.extraPhotos.length, 0); assert.equal(ids.extraError.textContent, 'Please choose image files (JPG or PNG).');
  await api.addExtraPhotos([file('big', { size: 16 * 1024 * 1024 })]);
  assert.equal(api.extraPhotos.length, 0); assert.equal(ids.extraError.textContent, 'A photo larger than 15MB was not added. Please choose a smaller one.');
  await api.addExtraPhotos([file('x', { type: '' })]);
  assert.equal(api.extraPhotos.length, 0, 'a file with no type is not trusted');
  await api.addExtraPhotos([file('same'), file('same')]);
  assert.equal(api.extraPhotos.length, 1);
  await api.addExtraPhotos([file('exactly15', { size: 15 * 1024 * 1024 })]);
  assert.equal(api.extraPhotos.length, 2, 'exactly 15MB is allowed');
});

test('form script: a photo that cannot be read is skipped, the others are kept, and a new choice clears the old message', async () => {
  const { ids, api } = makeDom();
  await api.addExtraPhotos([file('good1'), file('broken', { unreadable: true }), file('good2')]);
  assert.deepEqual(api.extraPhotos, [small('good1'), small('good2')]);
  assert.equal(ids.extraError.textContent, 'One photo could not be read. Please try another.');
  await api.addExtraPhotos([]);
  assert.equal(ids.extraError.style.display, 'none');
});

test('form script: the button opens the chooser, and a chosen set is added then the chooser is emptied', async () => {
  const { ids, api } = makeDom();
  ids.addExtraPhotosBtn.listeners.click[0]();
  assert.equal(ids.extraPhotosPicker.clicked, 1);
  ids.extraPhotosPicker.files = [file('one'), file('two')];
  ids.extraPhotosPicker.value = 'C:\\fakepath\\one.jpg';
  await ids.extraPhotosPicker.fire('change');
  assert.equal(api.extraPhotos.length, 2);
  assert.equal(ids.extraPhotosPicker.value, '', 'the same photo can be chosen again later');
});

test('form script: if the page has no such box (a ready-made original), nothing breaks', () => {
  const doc = { getElementById: () => null, createElement: () => ({}) };
  assert.doesNotThrow(() => new Function('document', 'compressImage', 'fileToDataUrl', SCRIPT + '\nreturn 1;')(doc, async () => ({}), async () => ''));
});

// ---------------------------------------------------------------- the page and the shop's list
test('the order page: the chooser has no name (nothing is sent as a file), the hidden copies go in their own box, the review shows the count', () => {
  const picker = /<input type="file"[^>]*id="extraPhotosPicker"[^>]*>/.exec(page);
  assert.ok(picker && !/\sname=/.test(picker[0]) && /multiple/.test(picker[0]) && /accept="image\/\*"/.test(picker[0]));
  assert.ok(/id="extraHidden"/.test(page) && /id="extraThumbs"/.test(page) && /id="addExtraPhotosBtn"/.test(page) && /id="extraError"/.test(page));
  assert.ok(page.indexOf('id="extraPhotos"') > page.indexOf('id="uploadError"') && page.indexOf('id="extraPhotos"') < page.indexOf('STEP 3'), 'on the photo step, under the main photo');
  assert.ok(/id="pv_more_row"/.test(page) && /show\('pv_more_row', !IS_ORIGINAL && extraPhotos\.length > 0\)/.test(page));
  assert.ok(page.indexOf('id="pv_more_row"') > page.indexOf('id="pv_photo_row"') && page.indexOf('id="pv_more_row"') < page.indexOf('id="pv_notes_row"'));
  assert.ok(!/\sonclick=|\sonchange=/.test(SCRIPT), 'no inline handlers');
  assert.ok(/id="refImageInput"/.test(page) && /name="reference_image"/.test(page) && /id="compressedImageData"/.test(page), 'the main photo is untouched');
});

test('the review step: says how many more photos go with the order, and nothing for a ready-made original', () => {
  const m = /show\('pv_more_row'[^\n]*\n\s*set\('pv_more'[^\n]*\n/.exec(page);
  assert.ok(m, 'the two review lines are in the page');
  const run = (count, original) => {
    const log = [];
    new Function('show', 'set', 'IS_ORIGINAL', 'extraPhotos', m[0])((id, on) => log.push(['show', id, on]), (id, text) => log.push(['set', id, text]), original, new Array(count).fill('x'));
    return log;
  };
  assert.deepEqual(run(0, false)[0], ['show', 'pv_more_row', false]);
  assert.deepEqual(run(1, false), [['show', 'pv_more_row', true], ['set', 'pv_more', '1 more photo will be sent with your order.']]);
  assert.deepEqual(run(2, false), [['show', 'pv_more_row', true], ['set', 'pv_more', '2 more photos will be sent with your order.']]);
  assert.deepEqual(run(3, false)[1], ['set', 'pv_more', '3 more photos will be sent with your order.']);
  assert.deepEqual(run(3, true)[0], ['show', 'pv_more_row', false], 'a ready-made original shows no extra photos');
});

test('the shop sees the extra photos next to "View customer photo"', () => {
  const v = read('views/admin/orders.ejs');
  // the photos are private, so each link goes through _pu(): the signed address (tests/photo-vault.test.js)
  assert.ok(/forEach\(function \(u, i\) \{ %> · <a href="<%= _pu\(u\) %>" target="_blank" rel="noopener">Photo <%= i \+ 2 %><\/a>/.test(v));
  assert.ok(v.indexOf('View customer photo') < v.indexOf('extra_reference_images'));
  assert.ok(/Photo 2/.test(read('views/admin/partials/page-help.ejs')));
});

test('the Orders page links: "View customer photo", then "Photo 2", "Photo 3", "Photo 4"; an order without extras is unchanged', () => {
  const { render } = require('./mini-ejs');
  const v = read('views/admin/orders.ejs');
  const line = v.split('\n').find((l) => l.includes('View customer photo'));
  assert.ok(line, 'the line is in the view');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kka-orders-snippet-'));
  const f = path.join(dir, 'snippet.ejs'); fs.writeFileSync(f, line);
  const show = (o) => render(f, { o, _pu: (u) => u });      // _pu makes the signed address of a private photo (services/photo-vault.js); here every address is already open
  const three = show({ reference_image: 'https://img.example/1.jpg', extra_reference_images: ['https://img.example/2.jpg', 'https://img.example/3.jpg', 'https://img.example/4.jpg'] });
  assert.ok(three.includes('<a href="https://img.example/1.jpg" target="_blank" rel="noopener">View customer photo</a>'));
  assert.ok(three.includes('<a href="https://img.example/2.jpg" target="_blank" rel="noopener">Photo 2</a>'));
  assert.ok(three.includes('<a href="https://img.example/3.jpg" target="_blank" rel="noopener">Photo 3</a>'));
  assert.ok(three.includes('<a href="https://img.example/4.jpg" target="_blank" rel="noopener">Photo 4</a>'));
  assert.ok(three.indexOf('View customer photo') < three.indexOf('Photo 2') && three.indexOf('Photo 2') < three.indexOf('Photo 3'));
  const none = show({ reference_image: 'https://img.example/1.jpg' });
  assert.ok(none.includes('View customer photo') && !/Photo \d/.test(none), 'an older order (no extra field) shows just the main photo');
  for (const odd of [null, '', 'https://img.example/x.jpg', 7, {}, [] ]) assert.ok(!/Photo \d/.test(show({ reference_image: 'https://img.example/1.jpg', extra_reference_images: odd })), 'odd value: ' + JSON.stringify(odd));
  assert.ok(show({ extra_reference_images: ['https://img.example/2.jpg'] }).includes('No photo uploaded'));
  const tricky = show({ reference_image: 'https://img.example/1.jpg', extra_reference_images: ['https://x.example/a"><script>alert(1)</script>'] });
  assert.ok(!tricky.includes('<script>'), 'a link is written safely');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the Orders page lists the extra photos of an order', async () => {
  reset();
  await call('POST /order', { body: form({ compressed_image_data: photo('main'), extra_image_data: [photo('e1'), photo('e2')] }) });
  const list = await call('GET /admin/orders', { session: H.ADMIN });
  const o = list.rendered.data.orders[0];
  assert.equal(o.extra_reference_images.length, 2);
  assert.equal(o.reference_image, uploads[0].url);
});
