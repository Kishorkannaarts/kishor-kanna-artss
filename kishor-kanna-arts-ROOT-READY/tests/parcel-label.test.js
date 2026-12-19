// The parcel label: a clean page the shop owner prints and sticks on the parcel.
//   * it holds the customer's name, address, PIN and phone, the shop's own name / address / phone as the sender, the order number,
//     what is inside, and a "Fragile" line
//   * it is for the shop owner only, is never kept by the browser, and shows plain warnings (not printed) when something is missing
//   * it is reached from "More actions" on the Orders page and from the page where tracking details are added
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

const H = boot(['routes/admin/orders']);
const { mongo, call, ADMIN } = H;
const label = require('../services/label');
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

const ORDER = { id: 'o1', order_code: 'KKA-123456-AB3DE', name: 'Meera Rao', phone: '+91 98765 00002', email: 'meera@example.com', address_line: '12, Lake View Road',
  city: 'Coimbatore', state: 'Tamil Nadu', pincode: '641001', country: 'India', art_type: 'Pencil Art', size: 'A3', frame: 'With Frame', order_type: 'commission' };
const SETTINGS = { site_name: 'Kishor Kanna Arts', contact_address: '4, Studio Lane, Chennai 600001', contact_phone: '+91 90000 11111', whatsapp_number: '919000022222' };

// ---------------------------------------------------------------- what is printed
test('the label has the customer, the sender, the order number, what is inside and the fragile line', () => {
  const l = label.build(ORDER, SETTINGS);
  assert.equal(l.toName, 'Meera Rao');
  assert.deepEqual(l.toLines, ['12, Lake View Road', 'Coimbatore, Tamil Nadu']);
  assert.equal(l.pin, '641001');
  assert.equal(l.pinLabel, 'PIN');
  assert.equal(l.country, 'INDIA');
  assert.equal(l.international, false);
  assert.equal(l.phone, '+91 98765 00002');
  assert.equal(l.fromName, 'Kishor Kanna Arts');
  assert.equal(l.fromAddress, '4, Studio Lane, Chennai 600001');
  assert.equal(l.fromPhone, '+91 90000 11111');
  assert.equal(l.code, 'KKA-123456-AB3DE');
  assert.equal(l.contents, 'Pencil Art \u00b7 A3 \u00b7 Framed');
  assert.equal(l.fragile, 'FRAGILE \u00b7 ARTWORK INSIDE \u00b7 DO NOT BEND');
  assert.deepEqual(l.warnings, []);
});

test('an order from another country shows the country clearly and calls the code a postal code', () => {
  const l = label.build(Object.assign({}, ORDER, { country: 'France', pincode: '75001', city: 'Paris', state: 'Ile-de-France' }), SETTINGS);
  assert.equal(l.international, true);
  assert.equal(l.country, 'FRANCE');
  assert.equal(l.pinLabel, 'Postal code');
  [' india ', 'INDIA', 'India'].forEach((c) => assert.equal(label.build(Object.assign({}, ORDER, { country: c }), SETTINGS).international, false, c));
  assert.equal(label.build(Object.assign({}, ORDER, { country: '' }), SETTINGS).international, false, 'older orders have no country: they were sent inside India');
  assert.equal(label.build(Object.assign({}, ORDER, { country: undefined }), SETTINGS).country, '');
});

test('an original artwork shows its title; a commission shows the art type; the frame is only mentioned when there is one', () => {
  const orig = label.build(Object.assign({}, ORDER, { order_type: 'original', artwork_title: 'Morning Light', frame: 'No Frame' }), SETTINGS);
  assert.equal(orig.contents, 'Morning Light \u00b7 A3');
  assert.equal(label.build(Object.assign({}, ORDER, { order_type: 'original', artwork_title: '' }), SETTINGS).contents, 'Pencil Art \u00b7 A3 \u00b7 Framed', 'no title: the art type');
  assert.equal(label.build(Object.assign({}, ORDER, { frame: 'No Frame' }), SETTINGS).contents, 'Pencil Art \u00b7 A3');
  assert.equal(label.build(Object.assign({}, ORDER, { frame: undefined }), SETTINGS).contents, 'Pencil Art \u00b7 A3');
  assert.equal(label.build(Object.assign({}, ORDER, { size: '', art_type: '' }), SETTINGS).contents, 'Framed');
});

test('the sender phone is the shop phone, else the WhatsApp number; nothing is invented when Settings are empty', () => {
  assert.equal(label.build(ORDER, { contact_phone: '', whatsapp_number: '919000022222' }).fromPhone, '919000022222');
  const bare = label.build(ORDER, {});
  assert.deepEqual([bare.fromName, bare.fromAddress, bare.fromPhone], ['', '', '']);
  assert.deepEqual(label.build(ORDER, null).warnings, bare.warnings);
  assert.deepEqual(label.build(ORDER, undefined).warnings, bare.warnings);
});

test('plain warnings for what is missing; a complete order has none', () => {
  assert.deepEqual(label.build(ORDER, SETTINGS).warnings, []);
  const none = label.build({ order_code: 'X' }, {});
  assert.equal(none.warnings.length, 3);
  assert.match(none.warnings[0], /no delivery address/);
  assert.match(none.warnings[1], /no phone number/);
  assert.match(none.warnings[2], /Contact Address/);
  assert.equal(label.build(Object.assign({}, ORDER, { phone: '' }), SETTINGS).warnings.length, 1);
  assert.equal(label.build(Object.assign({}, ORDER, { address_line: '', city: '', state: '', pincode: '' }), SETTINGS).warnings.length, 1);
  assert.equal(label.build(Object.assign({}, ORDER, { address_line: '', city: '', state: '' }), SETTINGS).warnings.length, 0, 'a PIN alone is still an address of a kind: the owner can see it');
  assert.equal(label.build(ORDER, Object.assign({}, SETTINGS, { contact_address: '   ' })).warnings.length, 1);
});

test('text is kept to one tidy line each and cut to a sensible length; odd values never throw', () => {
  const l = label.build(Object.assign({}, ORDER, { name: '  Meera\n\tRao  ', address_line: '12,\r\nLake   View\nRoad', city: 'x'.repeat(500), phone: '9'.repeat(100), order_code: 'K'.repeat(100) }), SETTINGS);
  assert.equal(l.toName, 'Meera Rao');
  assert.equal(l.toLines[0], '12, Lake View Road');
  assert.equal(l.toLines[1], 'x'.repeat(80) + ', Tamil Nadu', 'the city is cut at 80 characters');
  assert.equal(l.phone.length, 30);
  assert.equal(l.code.length, 40);
  [null, undefined, 0, 'x', [], 5].forEach((bad) => assert.doesNotThrow(() => label.build(bad, bad), JSON.stringify(bad)));
  const odd = label.build({ name: { a: 1 }, phone: ['1'], address_line: 5, city: true, pincode: 641001, size: () => 1 }, { site_name: { x: 1 } });
  assert.equal(odd.toName, '');
  assert.equal(odd.phone, '');
  assert.equal(odd.pin, '641001', 'a number typed as a PIN is still shown');
  assert.equal(odd.fromName, '');
});

test('the label is only ever built from the order and the settings it is given (no hidden extras such as the email or the price)', () => {
  const l = JSON.stringify(label.build(Object.assign({}, ORDER, { estimated_price: '4999', email: 'secret@example.com', notes: 'private note' }), SETTINGS));
  ['secret@example.com', '4999', 'private note'].forEach((x) => assert.equal(l.includes(x), false, x));
});

// ---------------------------------------------------------------- the real route
test('the owner opens the label of an order: the page, the data, and a "do not keep" header', async () => {
  mongo.reset(); mongo.seed('orders', [Object.assign({ _id: 'o1' }, ORDER)]);
  const r = await call('GET /admin/orders/:id/label', { params: { id: 'o1' }, session: ADMIN, locals: { settings: SETTINGS } });
  assert.equal(r.rendered.view, 'print/parcel-label');
  assert.deepEqual(r.rendered.data.label, label.build(ORDER, SETTINGS));
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('an order that does not exist goes back to the Orders list, and a visitor who is not the owner never sees a label', async () => {
  mongo.reset(); mongo.seed('orders', [Object.assign({ _id: 'o1' }, ORDER)]);
  const gone = await call('GET /admin/orders/:id/label', { params: { id: 'nope' }, session: ADMIN, locals: { settings: SETTINGS } });
  assert.equal(gone.redirected, '/admin/orders');
  const nobody = await call('GET /admin/orders/:id/label', { params: { id: 'o1' }, locals: { settings: SETTINGS } });
  assert.ok(!nobody.rendered, 'no page');
  assert.match(String(nobody.redirected), /\/admin\/login/);
  const customer = await call('GET /admin/orders/:id/label', { params: { id: 'o1' }, session: { customerId: 'c1' }, locals: { settings: SETTINGS } });
  assert.ok(!customer.rendered, 'a signed-in customer is not the owner');
});

test('the label uses whatever the shop Settings say today', async () => {
  mongo.reset(); mongo.seed('orders', [Object.assign({ _id: 'o1' }, ORDER)]);
  const r = await call('GET /admin/orders/:id/label', { params: { id: 'o1' }, session: ADMIN, locals: { settings: { site_name: 'Other Name', contact_address: 'New address' } } });
  assert.equal(r.rendered.data.label.fromName, 'Other Name');
  assert.equal(r.rendered.data.label.fromAddress, 'New address');
});

// ---------------------------------------------------------------- the page itself and the links to it
test('the page prints only the label: the buttons and notes are hidden on paper, the print button works under the security settings, nothing is unescaped', () => {
  const v = read('views/print/parcel-label.ejs');
  assert.deepEqual(ejsProblems(v), []);
  assert.equal(/<%-/.test(v), false, 'every value is escaped');
  assert.equal(/\bon[a-z]+\s*=\s*["']/i.test(v), false, 'no onclick-style attributes (the security header blocks them)');
  assert.match(v, /getElementById\('printBtn'\)[\s\S]*addEventListener\('click', function \(\) \{ window\.print\(\); \}\)/);
  assert.match(v, /@media print \{[\s\S]*\.bar, \.note, \.warn \{ display: none !important; \}/);
  assert.match(v, /@page \{ size: auto; margin: 6mm; \}/);
  assert.match(v, /name="robots" content="noindex, nofollow"/);
  ['label.toName', 'label.pin', 'label.country', 'label.phone', 'label.fromName', 'label.fromAddress', 'label.fromPhone', 'label.code', 'label.contents', 'label.fragile'].forEach((k) => assert.ok(v.includes('<%= ' + k) || v.includes(k + ' %>') || v.includes(k), k));
  assert.match(v, /label\.warnings\.forEach/);
  assert.match(v, /Back to Orders/);
});

test('the label is one tap away: Orders > More actions, and the page where tracking details are added', () => {
  const orders = read('views/admin/orders.ejs'), tracking = read('views/admin/tracking.ejs');
  assert.match(orders, /<a href="\/admin\/orders\/<%= o\.id %>\/label" target="_blank" rel="noopener">🏷️ Print parcel label<\/a>/);
  assert.match(tracking, /href="\/admin\/orders\/<%= order\.id %>\/label" target="_blank" rel="noopener"[^>]*>🏷️ Print parcel label<\/a>/);
  assert.ok(orders.indexOf('Print parcel label') < orders.indexOf('Add tracking details &amp; ship'), 'the label comes before shipping in "Packing & delivery"');
  assert.match(read('views/admin/partials/page-help.ejs'), /choose "Print parcel label" to print the customer\\?'s name, address and phone with your own address to stick on the parcel/);
  [orders, tracking, read('views/admin/partials/page-help.ejs')].forEach((v) => assert.deepEqual(ejsProblems(v), []));
});

test('the route sits with the other order routes and asks for the owner first', () => {
  const src = read('routes/admin/orders.js');
  assert.match(src, /app\.get\('\/admin\/orders\/:id\/label', requireAdmin, ah\(async \(req, res\) => \{/);
  assert.match(src, /res\.set\('Cache-Control', 'no-store'\);\n    res\.render\('print\/parcel-label', \{ label: parcelLabel\.build\(order, res\.locals\.settings\) \}\);/);
});
