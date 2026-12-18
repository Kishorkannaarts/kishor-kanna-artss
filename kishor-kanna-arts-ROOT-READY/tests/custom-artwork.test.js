// Custom Artwork enquiry (/custom-artwork): its own page and form, saved into the existing quote flow (Admin > Custom Quotes), and the menu link.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/quotes', 'routes/public']);
const { mongo, call, mail, ADMIN, uploads } = H;
const fakeDb = require('../db');
const layout = require('../layout-config');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

fakeDb.getArtTypes = async () => ['Graphite Pencil Art', 'Charcoal Art', 'Custom Art'];
fakeDb.getSizes = async () => ['A4', 'A3'];
fakeDb.getOccasions = async () => [];
process.env.NOTIFY_EMAIL = 'owner@example.com';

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

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const pngFile = () => ({ buffer: PNG, mimetype: 'image/png', originalname: 'x.png' });
let seq = 0;
const IDEA = 'A family portrait of eleven people for our parents\' fiftieth anniversary, in charcoal, to hang in the hall.';
const form = (extra) => Object.assign({ name: 'Meera', phone: '9876543210', email: 'meera@example.com', country: 'India', idea: IDEA, checkout_token: 'tok-' + (++seq) }, extra || {});
function reset() { mongo.reset(); mongo.unique('orders', 'checkout_token'); mail.length = 0; uploads.length = 0; mongo.seed('services', [{ _id: 's1', title: 'Charcoal Art', prices: { A4: 3000 }, created_at: new Date() }]); }
const orders = () => mongo.all('orders');

// ---------------------------------------------------------------- the page
test('the page opens with a fresh form token, India chosen, and the shop art styles; only a real art style is pre-chosen from the address', async () => {
  reset();
  const r = await call('GET /custom-artwork', { query: { art_type: 'charcoal art' } });
  assert.equal(r.rendered.view, 'custom-artwork');
  const d = r.rendered.data;
  assert.equal(d.success, null);
  assert.equal(d.old.country, 'India');
  assert.ok(d.old.checkout_token && d.old.checkout_token.length >= 20);
  assert.equal(d.old.art_type, 'Charcoal Art');
  assert.deepEqual(d.artTypes, ['Graphite Pencil Art', 'Charcoal Art', 'Custom Art']);
  const bad = (await call('GET /custom-artwork', { query: { art_type: '<script>', country: 'Nowhere' } })).rendered.data;
  assert.ok(!bad.old.art_type);
  assert.equal(bad.old.country, 'India');
  assert.notEqual((await call('GET /custom-artwork', {})).rendered.data.old.checkout_token, d.old.checkout_token, 'a new token every time');
});

// ---------------------------------------------------------------- sending a request
test('a request is saved as a price request: quote_requested, nothing charged, the idea and the choices in the notes, the photo kept', async () => {
  reset();
  const r = await call('POST /custom-artwork', { body: form({ art_type: 'charcoal art', size_wanted: 'A1', people: '11', budget: '₹15,000', needed_by: '2027-02-10', city: 'Chennai' }), file: pngFile() });
  assert.equal(r.status, 200);
  const d = r.rendered.data;
  assert.match(d.success, /^KKA-/);
  assert.deepEqual(d.lead, { type: 'quote_request', code: d.success, value: 0 });
  assert.equal(orders().length, 1);
  const o = orders()[0];
  assert.equal(o.order_code, d.success);
  assert.equal(o.quote_status, 'quote_requested');
  assert.equal(o.enquiry, 'custom_artwork');
  assert.equal(o.status, 'Received');
  assert.equal(o.flow_status, 'Awaiting Admin Confirmation');
  assert.equal(o.payment_status, 'unpaid');
  assert.equal(o.estimated_price, null, 'no price is invented');
  assert.equal(o.art_type, 'Charcoal Art');
  assert.equal(o.size, 'Custom');
  assert.equal(o.country, 'India');
  assert.equal(o.city, 'Chennai');
  assert.equal(o.delivery_date, '2027-02-10');
  assert.equal(o.address_line, '');
  assert.equal(o.advance_paid, false);
  assert.match(o.reference_image, /^https:\/\/res\.cloudinary\.com/);
  assert.equal(uploads.length, 1);
  assert.match(o.notes, /^CUSTOM ARTWORK ENQUIRY — needs your price/);
  assert.match(o.notes, /Style wanted: Charcoal Art/);
  assert.match(o.notes, /Size wanted: A1/);
  assert.match(o.notes, /People: 11/);
  assert.match(o.notes, /Budget: ₹15,000/);
  assert.match(o.notes, /Needed by: 2027-02-10/);
  assert.match(o.notes, /NO DELIVERY ADDRESS YET — ask when the quote is accepted/);
  assert.doesNotMatch(o.notes, /NO REFERENCE PHOTO/);
  assert.ok(o.notes.endsWith(' — ' + IDEA));
  assert.ok(o.traffic_source !== undefined);
});

test('the owner gets an email with everything, and the customer a short confirmation with the code', async () => {
  reset();
  const r = await call('POST /custom-artwork', { body: form(), file: pngFile() });
  const code = r.rendered.data.success;
  const owner = mail.find(m => m.to === 'owner@example.com');
  assert.ok(owner, 'owner email');
  assert.match(owner.subject, new RegExp('New custom artwork request - ' + code));
  assert.match(owner.html, /fiftieth anniversary/);
  assert.match(owner.html, /Custom Quotes/);
  const cust = mail.find(m => m.to === 'meera@example.com');
  assert.ok(cust, 'customer email');
  assert.match(cust.html, new RegExp(code));
  assert.match(cust.html, /nothing starts until you do/);
});

test('no style chosen = Custom Art; an unknown style is ignored; no photo is flagged for the artist', async () => {
  reset();
  await call('POST /custom-artwork', { body: form({ art_type: '' }) });
  await call('POST /custom-artwork', { body: form({ art_type: 'Pizza Art' }) });
  orders().forEach(o => {
    assert.equal(o.art_type, 'Custom Art');
    assert.match(o.notes, /Style: not sure, please advise/);
    assert.match(o.notes, /NO REFERENCE PHOTO — ask the customer to send it/);
    assert.equal(o.reference_image, null);
  });
  assert.equal(orders().length, 2);
});

test('a photo the browser already made smaller is used', async () => {
  reset();
  await call('POST /custom-artwork', { body: form({ compressed_image_data: 'data:image/png;base64,' + PNG.toString('base64') }) });
  assert.match(orders()[0].reference_image, /^https:\/\/res\.cloudinary\.com/);
  assert.doesNotMatch(orders()[0].notes, /NO REFERENCE PHOTO/);
});

test('what is missing or wrong comes back on the same page with a clear message, keeps what was typed, and saves nothing', async () => {
  reset();
  const cases = [
    [{ name: '  ' }, /your name/i],
    [{ email: 'nope' }, /valid email/i],
    [{ phone: '12ab' }, /valid phone/i],
    [{ country: 'Atlantis' }, /country/i],
    [{ country: '' }, /country/i],
    [{ idea: 'too short' }, /a little more/i],
    [{ idea: '   ' }, /a little more/i]
  ];
  for (const [change, re] of cases) {
    const body = form(change);
    const r = await call('POST /custom-artwork', { body });
    assert.equal(r.status, 400, JSON.stringify(change));
    assert.match(r.rendered.data.error, re, JSON.stringify(change));
    assert.equal(r.rendered.data.success, null);
    assert.equal(r.rendered.data.old.idea, body.idea, 'what was typed stays');
  }
  assert.equal(orders().length, 0);
  assert.equal(mail.length, 0);
});

test('the same form sent twice is one request (a double tap), and a second form is another request', async () => {
  reset();
  const body = form({ checkout_token: 'same-token' });
  const a = await call('POST /custom-artwork', { body });
  const b = await call('POST /custom-artwork', { body });
  assert.equal(orders().length, 1);
  assert.equal(b.rendered.data.success, a.rendered.data.success);
  const mailCount = mail.length;
  await call('POST /custom-artwork', { body: form() });
  assert.equal(orders().length, 2);
  assert.ok(mail.length > mailCount);
  assert.equal(mail.filter(m => m.to === 'meera@example.com').length, 2, 'the repeat did not send a second confirmation');
});

test('a robot that fills the hidden field sees "thank you" and nothing is saved or emailed', async () => {
  reset();
  const r = await call('POST /custom-artwork', { body: form({ website: 'http://spam.example' }) });
  assert.match(r.rendered.data.success, /^KKA-/);
  assert.equal(orders().length, 0);
  assert.equal(mail.length, 0);
});

test('text is cleaned: one line, no control characters, capped; a bad date is dropped', async () => {
  reset();
  const body = form({ idea: ('Line one\nLine two\u0000\t' + 'x'.repeat(2000)), size_wanted: 'A1\n\nA0', people: '1'.repeat(50), budget: 'b'.repeat(100), needed_by: 'next week', name: 'Meera\u0007 K' });
  await call('POST /custom-artwork', { body });
  const o = orders()[0];
  assert.equal(o.delivery_date, '');
  assert.equal(o.name, 'Meera K');
  assert.doesNotMatch(o.notes, /[\u0000-\u0008\u000a-\u001f]/);
  assert.match(o.notes, /Size wanted: A1 A0/);
  assert.match(o.notes, /People: 1{20}( |$)/);
  assert.doesNotMatch(o.notes, /Needed by/);
  const idea = /NO REFERENCE PHOTO — ask the customer to send it — ([\s\S]*)$/.exec(o.notes)[1];
  assert.equal(idea.length, 1500);
  assert.match(idea, /^Line one Line two x/);
});

// ---------------------------------------------------------------- it is part of the quote flow
test('the request shows in Admin > Custom Quotes with the whole idea; the admin sends a price; the customer accepts; that locks the price', async () => {
  reset();
  const r = await call('POST /custom-artwork', { body: form(), file: pngFile() });
  const code = r.rendered.data.success;
  const list = (await call('GET /admin/quotes', { session: ADMIN })).rendered.data;
  const row = list.rows.find(x => x[0] === code);
  assert.ok(row, 'listed');
  assert.equal(row[3], 'Needs your price');
  assert.match(row[2], /fiftieth anniversary/, 'the long idea is not cut at 100 characters');
  assert.ok(row[4].html.includes('Send quote'));
  const id = String(orders()[0]._id);
  const sent = await call('POST /admin/orders/:id/quote', { session: ADMIN, params: { id }, body: { amount: '18000', scope: 'A1 charcoal family portrait of eleven people, with frame', valid_days: '7' } });
  assert.match(sent.redirected, /Quote%20emailed/);
  assert.equal(orders()[0].quote_status, 'quote_sent');
  const quoteMail = mongo.all('outbox').find(m => m.kind === 'quote');
  assert.ok(quoteMail, 'the quote email is queued');
  const token = /\/quote\/([A-Za-z0-9_-]+)/.exec(quoteMail.html)[1];
  const page = await call('GET /quote/:token', { params: { token } });
  assert.equal(page.rendered.view, 'quote');
  const acc = await call('POST /quote/:token/accept', { params: { token } });
  assert.equal(acc.rendered.data.order.quote_status, 'quote_accepted');
  assert.equal(orders()[0].estimated_price, '18000');
  assert.equal(orders()[0].quote_locked, true);
});

// ---------------------------------------------------------------- menu and sitemap
test('the "Custom Artwork" menu link opens the new page; other links are untouched', () => {
  assert.equal(layout.recommendedNav().find(i => i.label === 'Custom Artwork').url, '/custom-artwork');
  const saved = JSON.stringify([
    { type: 'link', label: 'Home', url: '/', children: [] },
    { type: 'link', label: 'Custom Artwork', url: '/order', children: [] },
    { type: 'link', label: 'Order Now', url: '/order', children: [] },
    { type: 'dropdown', label: 'More', url: '', children: [{ label: ' custom artwork ', url: '/order/' }, { label: 'Order', url: '/order' }, { label: 'Custom Artwork', url: '/somewhere-else' }] }
  ]);
  const nav = layout.getNav({ nav_portfolio_decided: '1', nav_how_decided: '1', nav_prices_decided: '1', nav_items_json: saved });     // (a menu the owner has saved: no automatic Portfolio, How It Works or Prices link added in front of her own)
  assert.equal(nav.find(i => i.label === 'Custom Artwork').url, '/custom-artwork');
  assert.equal(nav.find(i => i.label === 'Order Now').url, '/order');
  const more = nav.find(i => i.label === 'More').children;
  assert.equal(more[0].url, '/custom-artwork');
  assert.equal(more[1].url, '/order');
  assert.equal(more[2].url, '/somewhere-else', 'an owner\'s own address stays');
});

test('the page is in the sitemap', async () => {
  reset();
  const xml = String((await call('GET /sitemap.xml', {})).sent || '');
  assert.match(xml, /<loc>https:\/\/shop\.test\/custom-artwork<\/loc>/);
});

// ---------------------------------------------------------------- the view
test('the view: well-formed, one h1, a multipart form with the hidden robot field, labels for every field, a way back to the standard order, theme colours only', () => {
  const v = read('views/custom-artwork.ejs');
  assert.deepEqual(ejsProblems(v), []);
  assert.equal((v.match(/<h1\b/g) || []).length, 1);
  assert.match(v, /<form method="POST" action="\/custom-artwork" enctype="multipart\/form-data"/);
  assert.match(v, /name="website" tabindex="-1" autocomplete="off"/);
  assert.match(v, /<textarea id="caIdea" name="idea" rows="5" minlength="20" maxlength="1500" required/);
  assert.match(v, /href="\/order"/);
  assert.match(v, /only after you accept the price/);
  for (const f of ['name', 'phone', 'email', 'country', 'city', 'art_type', 'size_wanted', 'people', 'budget', 'needed_by', 'reference_image', 'idea']) {
    const id = new RegExp('<(?:input|select|textarea)[^>]*id="(ca[A-Za-z]+)"[^>]*name="' + f + '"').exec(v);
    assert.ok(id, f + ' has an id');
    assert.match(v, new RegExp('<label for="' + id[1] + '"'), f + ' has a label');
  }
  assert.doesNotMatch(v.replace(/var\([^)]*\)/g, ''), /#[0-9a-fA-F]{3,8}\b/, 'colours come from the site theme');
});
