// Verified reviews: the "Leave a review" button of a DELIVERED order (Track Order page, review email) carries a code signed for that order
// (services/review-link.js). A review sent through it is saved with the Verified tag and the order it is for, once per order, and the artist
// still approves it. Nothing else can earn the tag: no form field, no other link, no order that has not arrived.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/public', 'routes/orders', 'routes/admin/orders', 'routes/admin/content']);
const { mongo, mail, uploads, call, ADMIN, settle } = H;
const reviewLink = require('../services/review-link');
const trackLink = require('../services/track-link');
const invoiceSvc = require('../services/invoice');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const photo = () => ({ buffer: PNG, mimetype: 'image/png', originalname: 'x.png' });

const CODE = 'KKA-100001-AAAAA';
const DELIVERED = { _id: 'o1', id: 'o1', order_code: CODE, name: 'Meera Rao', phone: '9876500002', email: 'meera@example.com', art_type: 'Graphite Pencil Art', size: 'A3',
  status: 'Delivered', flow_status: 'Delivered', created_at: '2026-12-01T09:30:00+05:30', delivered_at: '2026-12-05T10:00:00+05:30', flow_history: [] };
const o = (over) => Object.assign({}, DELIVERED, over || {});
const VALUE = reviewLink.valueFor(DELIVERED);
const REVIEW = { name: 'Meera R.', rating: '5', message: 'The portrait is beautiful, my mother cried.' };

function reset(orders) {
  mongo.reset();
  mongo.unique('testimonials', 'review_lock');   // the real database has this unique sparse index (db.js)
  mongo.seed('orders', orders || [o()]);
  mail.length = 0;
  uploads.length = 0;
  delete process.env.NOTIFY_EMAIL;
}
const reviews = () => mongo.all('testimonials');
const send = (body, extra) => call('POST /testimonials', Object.assign({ body: Object.assign({}, REVIEW, body || {}) }, extra || {}));
const about = (query) => call('GET /about', { query });
const flatten = (html) => html.replace(/<[^>]*>/g, ' ');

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

// ---------------------------------------------------------------- the signed code
test('the code is 32 letters and digits, the same every time for one order, and different for another order', () => {
  const t = reviewLink.tokenFor(DELIVERED);
  assert.match(t, /^[a-f0-9]{32}$/);
  assert.equal(reviewLink.tokenFor(o()), t, 'the same order always gives the same code, so an old email still works');
  assert.notEqual(reviewLink.tokenFor(o({ id: 'o2' })), t, 'another order ID');
  assert.notEqual(reviewLink.tokenFor(o({ order_code: 'KKA-100002-BBBBB' })), t, 'another order code');
});

test('nothing is made when the order has no ID or no code, and the button then falls back to the plain form', () => {
  assert.equal(reviewLink.tokenFor(null), '');
  assert.equal(reviewLink.tokenFor({}), '');
  assert.equal(reviewLink.tokenFor({ id: 'o1' }), '');
  assert.equal(reviewLink.tokenFor({ order_code: CODE }), '');
  assert.equal(reviewLink.valueFor({ order_code: CODE }), '');
  assert.equal(reviewLink.hrefFor({ order_code: CODE }), '/about#leave-review');
  assert.equal(reviewLink.hrefFor(null), '/about#leave-review');
  assert.equal(reviewLink.hrefFor(undefined), '/about#leave-review');
});

test('the code cannot be borrowed from the private Track link or the invoice link, and works only for its own purpose', () => {
  assert.notEqual(reviewLink.tokenFor(DELIVERED), trackLink.tokenFor(DELIVERED), 'a Track link code is not a review code');
  assert.equal(reviewLink.isValidToken(DELIVERED, trackLink.tokenFor(DELIVERED)), false);
  assert.notEqual(reviewLink.tokenFor(DELIVERED), invoiceSvc.tokenFor(DELIVERED), 'an invoice link code is not a review code either');
  assert.equal(reviewLink.isValidToken(DELIVERED, invoiceSvc.tokenFor(DELIVERED)), false);
  assert.equal(trackLink.isValidToken(DELIVERED, reviewLink.tokenFor(DELIVERED)), false, 'and a review code does not open the private order page');
  assert.equal(reviewLink.isValidToken(DELIVERED, reviewLink.tokenFor(DELIVERED)), true);
});

test('a code made with another secret is refused (so it cannot be worked out from the order ID)', () => {
  const good = reviewLink.tokenFor(DELIVERED);
  process.env.SESSION_SECRET = 'some-other-secret';
  try {
    assert.notEqual(reviewLink.tokenFor(DELIVERED), good);
    assert.equal(reviewLink.isValidToken(DELIVERED, good), false);
  } finally { process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link'; }
  assert.equal(reviewLink.isValidToken(DELIVERED, good), true);
});

test('a code that is damaged, for another order, or not text is refused', () => {
  const good = reviewLink.tokenFor(DELIVERED);
  const flipped = (good[0] === 'a' ? 'b' : 'a') + good.slice(1);
  for (const bad of [flipped, good.slice(1), good + '0', good.toUpperCase(), '', ' ' + good, good + ' ', 'z'.repeat(32), reviewLink.tokenFor(o({ id: 'o2' })), null, undefined, 12345, true, {}, [good], { toString: () => good }]) {
    assert.equal(reviewLink.isValidToken(DELIVERED, bad), false, 'refused: ' + JSON.stringify(bad));
  }
  assert.equal(reviewLink.isValidToken(null, good), false, 'no order');
  assert.equal(reviewLink.isValidToken({ id: 'o1' }, good), false, 'an order with no code');
});

test('the value in the address is "<order code>.<code>" and reads back; anything of another shape reads as nothing', () => {
  assert.equal(VALUE, CODE + '.' + reviewLink.tokenFor(DELIVERED));
  assert.deepEqual(reviewLink.parse(VALUE), { code: CODE, token: reviewLink.tokenFor(DELIVERED) });
  const t = reviewLink.tokenFor(DELIVERED);
  for (const bad of [undefined, null, '', '.', CODE, CODE + '.', '.' + t, CODE + '.' + t.slice(1), CODE + '.' + t.toUpperCase(), ' ' + CODE + '.' + t, CODE + ' .' + t,
    'KKA-1$gt.' + t, '{"$gt":""}.' + t, 'a b.' + t, '-' + CODE + '.' + t, 'ab.' + t, CODE + '.' + t + '.' + t, 'x'.repeat(200), 12, true, {}, { a: 1 }, [VALUE], [VALUE, VALUE], { $gt: '' }]) {
    assert.equal(reviewLink.parse(bad), null, 'not a good value: ' + JSON.stringify(bad));
  }
});

test('the button path holds the signed value and the jump to the form; the full address adds the website, with no double slash', () => {
  assert.equal(reviewLink.hrefFor(DELIVERED), '/about?review=' + CODE + '.' + reviewLink.tokenFor(DELIVERED) + '#leave-review');
  assert.equal(reviewLink.urlFor(DELIVERED, 'https://shop.test'), 'https://shop.test' + reviewLink.hrefFor(DELIVERED));
  assert.equal(reviewLink.urlFor(DELIVERED, 'https://shop.test/'), 'https://shop.test' + reviewLink.hrefFor(DELIVERED));
  assert.equal(reviewLink.urlFor(DELIVERED, 'https://shop.test///'), 'https://shop.test' + reviewLink.hrefFor(DELIVERED));
  assert.equal(reviewLink.urlFor(DELIVERED, ''), reviewLink.hrefFor(DELIVERED), 'no website address known: the path alone');
  assert.equal(reviewLink.urlFor(DELIVERED, undefined), reviewLink.hrefFor(DELIVERED));
  assert.equal(reviewLink.urlFor({ order_code: CODE }, 'https://shop.test'), 'https://shop.test/about#leave-review', 'an order with no ID: the plain form');
});

test('the name is tidied to first name and the first letter of the last name, and is empty when there is none', () => {
  const d = reviewLink.displayName;
  assert.equal(d('Meera Rao'), 'Meera R.');
  assert.equal(d('Meera'), 'Meera');
  assert.equal(d('  meera   rao  '), 'meera R.');
  assert.equal(d('Asha Devi Rao'), 'Asha R.');
  assert.equal(d('Priya\tKumar\n'), 'Priya K.');
  assert.equal(d('கலா சுந்தர்'), 'கலா ச.');
  assert.equal(d('Ana 😀tester'), 'Ana 😀.');
  assert.equal(d(''), '');
  assert.equal(d('   '), '');
  assert.equal(d(null), '');
  assert.equal(d(undefined), '');
  assert.equal(d(0), '0');
  assert.equal(d('x'.repeat(100) + ' Rao'), 'x'.repeat(40) + ' R.', 'a very long first name is cut');
});

// ---------------------------------------------------------------- checking a link against the real order
test('a good code on a delivered order opens the review for that order, with the tidied name', async () => {
  reset();
  const r = await reviewLink.resolve(VALUE);
  assert.equal(r.code, CODE);
  assert.equal(r.name, 'Meera R.');
  assert.equal(r.value, VALUE);
  assert.equal(r.already, false);
  assert.equal(String(r.order.id), 'o1');
});

test('the code is refused when the order has not arrived, was cancelled, is missing, or the code belongs to another order', async () => {
  const cases = [
    ['made but not shipped', o({ status: 'Confirmed', flow_status: 'In Progress' })],
    ['shipped, not delivered', o({ status: 'Shipped', flow_status: 'Shipped' })],
    ['cancelled after delivery', o({ status: 'Cancelled', flow_status: 'Delivered' })],
    ['order cancelled', o({ flow_status: 'Order Cancelled' })]
  ];
  for (const [label, order] of cases) {
    reset([order]);
    assert.equal(await reviewLink.resolve(VALUE), null, label);
  }
  reset([]);
  assert.equal(await reviewLink.resolve(VALUE), null, 'no such order');
  reset([o({ _id: 'o2', id: 'o2', order_code: 'KKA-100002-BBBBB' })]);
  assert.equal(await reviewLink.resolve(VALUE), null, 'the order the code names does not exist');
  assert.equal(await reviewLink.resolve('KKA-100002-BBBBB.' + reviewLink.tokenFor(o())), null, 'a code made for another order does not open this one');
  reset();
  assert.equal(await reviewLink.resolve(CODE + '.' + reviewLink.tokenFor(o({ id: 'other' }))), null, 'right order code, code made for another ID');
});

test('an order that was later delivered opens with the same old code (so an email sent early still works)', async () => {
  reset([o({ status: 'Shipped', flow_status: 'Shipped' })]);
  assert.equal(await reviewLink.resolve(VALUE), null);
  mongo.all('orders')[0].status = 'Delivered'; mongo.all('orders')[0].flow_status = 'Delivered';
  assert.equal((await reviewLink.resolve(VALUE)).code, CODE);
});

test('an order that already has its review says so', async () => {
  reset();
  assert.equal((await reviewLink.resolve(VALUE)).already, false);
  mongo.seed('testimonials', [{ _id: 't1', review_lock: 'o1', approved: false }]);   // the lock is what the database enforces, so it is what counts
  assert.equal((await reviewLink.resolve(VALUE)).already, true);
  reset([o(), o({ _id: 'o2', id: 'o2', order_code: 'KKA-100002-BBBBB' })]);
  mongo.seed('testimonials', [{ _id: 't1', review_lock: 'o2', order_id: 'o2' }]);
  assert.equal((await reviewLink.resolve(VALUE)).already, false, 'another order\'s review does not count');
});

// ---------------------------------------------------------------- the review form page
test('the page opens the form for that order, with the name filled in, and keeps the order private', async () => {
  reset();
  const r = await about({ review: VALUE });
  assert.equal(r.rendered.view, 'about');
  assert.deepEqual(r.rendered.data.reviewFor, { code: CODE, name: 'Meera R.', value: VALUE, already: false });
  const shown = JSON.stringify(r.rendered.data.reviewFor);
  assert.equal(/9876500002|meera@example\.com|Graphite|"o1"/.test(shown), false, 'only what the page shows: no phone, email or order ID');
  assert.match(r.headers['cache-control'], /no-store/, 'a page holding the code is never kept by a shared cache');
  assert.match(r.headers['x-robots-tag'], /noindex/);
});

test('the normal page and a wrong code both give the normal form, with no error and no hint of why', async () => {
  reset();
  const t = reviewLink.tokenFor(DELIVERED);
  const bads = [undefined, '', 'nonsense', CODE + '.' + t.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')), CODE + '.' + trackLink.tokenFor(DELIVERED), 'KKA-100002-BBBBB.' + t, ['a', 'b'], { a: 'b' }, VALUE + VALUE];
  for (const bad of bads) {
    const r = await about(bad === undefined ? {} : { review: bad });
    assert.equal(r.rendered.view, 'about', 'the page still opens');
    assert.equal(r.rendered.data.reviewFor, null, 'no review form for ' + JSON.stringify(bad));
    assert.equal(r.headers['cache-control'], undefined, 'and it is cached like any other page');
    assert.equal(r.status, 200);
  }
});

test('an order that has not arrived gets the normal form even with a good code', async () => {
  reset([o({ status: 'Shipped', flow_status: 'Shipped' })]);
  assert.equal((await about({ review: VALUE })).rendered.data.reviewFor, null);
});

test('an order that already sent its review is thanked instead of being asked again', async () => {
  reset();
  await send({ review: VALUE });
  const r = await about({ review: VALUE });
  assert.equal(r.rendered.data.reviewFor.already, true);
  assert.equal(r.rendered.data.reviewFor.code, CODE);
});

test('the thank-you shows after any review is sent, and not otherwise', async () => {
  reset();
  assert.equal((await about({})).rendered.data.reviewThanks, false);
  assert.equal((await about({ thanks: '1' })).rendered.data.reviewThanks, true);
  assert.equal((await about({ thanks: 'yes' })).rendered.data.reviewThanks, false);
});

// ---------------------------------------------------------------- sending the review
test('a review sent through the order\'s own button is Verified, knows its order, and still waits for the artist', async () => {
  reset();
  const r = await send({ review: VALUE });
  assert.equal(reviews().length, 1);
  const t = reviews()[0];
  assert.equal(t.verified, true);
  assert.equal(t.approved, false, 'the artist still approves every review');
  assert.equal(t.order_id, 'o1');
  assert.equal(t.order_code, CODE);
  assert.equal(t.review_lock, 'o1');
  assert.equal(t.name, 'Meera R.');
  assert.equal(t.rating, 5);
  assert.equal(t.message, REVIEW.message);
  assert.equal(r.redirected, '/about?review=' + encodeURIComponent(VALUE) + '&thanks=1#leave-review', 'back to the same page, with the thank-you');
});

test('the name can be changed, and the review keeps what the customer typed', async () => {
  reset();
  await send({ review: VALUE, name: 'Meera from Pune', rating: '4', message: 'Lovely work' });
  assert.equal(reviews()[0].name, 'Meera from Pune');
  assert.equal(reviews()[0].rating, 4);
  assert.equal(reviews()[0].verified, true);
});

test('only ONE review can be saved for an order: the second try saves nothing and sees the same thank-you', async () => {
  reset();
  const a = await send({ review: VALUE });
  const b = await send({ review: VALUE, message: 'a second review', name: 'Someone' });
  assert.equal(reviews().length, 1);
  assert.equal(reviews()[0].message, REVIEW.message, 'the first one stays');
  assert.equal(b.redirected, a.redirected);
  assert.equal(mail.length, 0);
});

test('a double tap on Submit saves ONE review, even when both reach the database at the same moment', async () => {
  reset();
  const rs = await Promise.all([send({ review: VALUE }), send({ review: VALUE }), send({ review: VALUE })]);
  assert.equal(reviews().length, 1);
  rs.forEach((r) => assert.match(r.redirected, /thanks=1/));
});

test('if the database refuses the second review (it was saved a moment ago), the customer still sees the thank-you', async () => {
  reset();
  await send({ review: VALUE });
  const real = reviewLink.resolve;
  reviewLink.resolve = async (v) => { const r = await real(v); if (r) r.already = false; return r; };   // the check ran before the first one was saved
  try {
    const r = await send({ review: VALUE, message: 'second' });
    assert.equal(reviews().length, 1);
    assert.equal(r.redirected, '/about?review=' + encodeURIComponent(VALUE) + '&thanks=1#leave-review');
  } finally { reviewLink.resolve = real; }
});

test('a second review for the same order does not upload its photo again', async () => {
  reset();
  await send({ review: VALUE }, { file: photo() });
  assert.equal(uploads.length, 1);
  assert.ok(reviews()[0].photo_url, 'the first review keeps its photo');
  await send({ review: VALUE, message: 'again' }, { file: photo() });
  assert.equal(uploads.length, 1, 'nothing new was sent to the picture store');
  assert.equal(reviews().length, 1);
});

test('if the order cannot be checked (a database problem), the About page still opens and the review is still kept, as a normal one', async () => {
  reset();
  const real = reviewLink.resolve, realError = console.error, logged = [];
  reviewLink.resolve = async () => { throw new Error('database is busy'); };
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const page = await about({ review: VALUE });
    assert.equal(page.rendered.view, 'about');
    assert.equal(page.rendered.data.reviewFor, null);
    const r = await send({ review: VALUE });
    assert.match(r.redirected, /thanks=1/);
    assert.equal(reviews().length, 1);
    assert.equal(reviews()[0].verified, false, 'nothing proved it, so no tag');
  } finally { reviewLink.resolve = real; console.error = realError; }
  assert.equal(logged.length, 2, 'both problems were written to the log for the owner');
  assert.ok(logged.every((l) => /database is busy/.test(l)));
});

test('another kind of database error is not hidden', async () => {
  reset();
  const db = require('../db');
  const real = db.insertOne;
  db.insertOne = async () => { const e = new Error('disk full'); e.code = 8000; throw e; };
  try { await assert.rejects(() => send({ review: VALUE }), /disk full/); }
  finally { db.insertOne = real; }
});

test('two different orders each get their own verified review', async () => {
  reset([o(), o({ _id: 'o2', id: 'o2', order_code: 'KKA-100002-BBBBB', name: 'Ravi Kumar' })]);
  await send({ review: VALUE });
  await send({ review: reviewLink.valueFor({ id: 'o2', order_code: 'KKA-100002-BBBBB' }), name: 'Ravi K.' });
  assert.equal(reviews().length, 2);
  assert.deepEqual(reviews().map((t) => t.order_code).sort(), [CODE, 'KKA-100002-BBBBB']);
  assert.ok(reviews().every((t) => t.verified === true));
});

test('NO other way earns the tag for an order: forged form fields, a wrong code, another link, or an order that has not arrived', async () => {
  const t = reviewLink.tokenFor(DELIVERED);
  const tries = [
    ['no code at all', {}],
    ['verified typed into the form', { verified: 'true' }],
    ['the order typed into the form', { order_id: 'o1', order_code: CODE, review_lock: 'o1', verified: true }],
    ['the order code alone', { review: CODE }],
    ['the order ID as the code', { review: 'o1' }],
    ['a damaged code', { review: CODE + '.' + (t[0] === 'a' ? 'b' : 'a') + t.slice(1) }],
    ['the Track link code', { review: CODE + '.' + trackLink.tokenFor(DELIVERED) }],
    ['a code made for another order', { review: CODE + '.' + reviewLink.tokenFor(o({ id: 'o2' })) }],
    ['a list of codes', { review: [VALUE, VALUE] }],
    ['a search rule instead of a code', { review: { $ne: '' } }]
  ];
  for (const [label, body] of tries) {
    reset();
    await send(body);
    assert.equal(reviews().length, 1, label + ': the review is still saved, as a normal one');
    const saved = reviews()[0];
    assert.equal(saved.verified, false, label);
    assert.equal(saved.approved, false, label);
    for (const k of ['order_id', 'order_code', 'review_lock']) assert.equal(k in saved, false, label + ': no ' + k);
  }
  reset([o({ status: 'Shipped', flow_status: 'Shipped' })]);
  await send({ review: VALUE });
  assert.equal(reviews()[0].verified, false, 'a good code on an order that has not arrived');
  assert.equal('review_lock' in reviews()[0], false);
  reset([o({ status: 'Cancelled' })]);
  await send({ review: VALUE });
  assert.equal(reviews()[0].verified, false, 'a cancelled order');
});

test('a normal review has no order lock, so any number of them can be saved', async () => {
  reset();
  await send({}); await send({ name: 'B' }); await send({ name: 'C' });
  assert.equal(reviews().length, 3);
  assert.ok(reviews().every((t) => !('review_lock' in t) && !('order_id' in t) && t.verified === false));
});

test('a logged-in customer is still Verified, with or without the order code', async () => {
  reset();
  await send({}, { session: { customerId: 'c1' } });
  assert.equal(reviews()[0].verified, true);
  assert.equal(reviews()[0].customer_id, 'c1');
  assert.equal('order_id' in reviews()[0], false, 'no order, so none is recorded');
  reset();
  await send({ review: VALUE }, { session: { customerId: 'c1' } });
  assert.equal(reviews()[0].verified, true);
  assert.equal(reviews()[0].customer_id, 'c1');
  assert.equal(reviews()[0].order_code, CODE);
});

test('the hidden trap field still drops a robot\'s review without telling it', async () => {
  reset();
  const r = await send({ review: VALUE, website: 'http://spam.example' });
  assert.equal(reviews().length, 0);
  assert.equal(r.redirected, '/about?thanks=1#leave-review');
});

test('the artist is still told about every new review, with the same stars that were saved', async () => {
  reset();
  process.env.NOTIFY_EMAIL = 'artist@example.com';
  const settings = new Proxy({ site_name: 'KKA', tmpl_new_review_admin_subject: 'New {{rating}}-star review from {{name}}', tmpl_new_review_admin_body: '{{name}} wrote:\n{{message}}' }, { get: (t, k) => (k in t ? t[k] : '') });
  try {
    await send({ review: VALUE, rating: '9' }, { locals: { settings } });
    await settle();
  } finally { delete process.env.NOTIFY_EMAIL; }
  const told = mail.filter((m) => m.to === 'artist@example.com');
  assert.equal(told.length, 1);
  assert.equal(told[0].subject, 'New 5-star review from Meera R.');
  assert.match(told[0].html, /The portrait is beautiful/);
});

// ---------------------------------------------------------------- the rest of the form
test('the stars are always 1 to 5, whatever the form says', async () => {
  const stars = [['5', 5], ['1', 1], ['3', 3], ['9', 5], ['999', 5], ['6', 5], ['0', 5], ['-3', 1], ['abc', 5], ['', 5], ['2.9', 2], [undefined, 5], [['9'], 5]];
  for (const [given, want] of stars) {
    reset();
    await send({ rating: given });
    assert.equal(reviews()[0].rating, want, 'rating ' + JSON.stringify(given));
  }
});

test('after a review the customer goes back to the page the form was on, never to another website', async () => {
  const back = [
    [undefined, '/about?thanks=1#leave-review'],
    ['', '/about?thanks=1#leave-review'],
    ['/portfolio/a1', '/portfolio/a1?thanks=1'],
    ['/portfolio/a1#artwork-reviews', '/portfolio/a1?thanks=1#artwork-reviews'],
    ['/portfolio/a1?size=A3', '/portfolio/a1?size=A3&thanks=1'],
    ['/portfolio/a1?size=A3#artwork-reviews', '/portfolio/a1?size=A3&thanks=1#artwork-reviews'],
    ['//evil.example/x', '/about?thanks=1#leave-review'],
    ['/\\evil.example', '/about?thanks=1#leave-review'],
    ['\\\\evil.example', '/about?thanks=1#leave-review'],
    ['https://evil.example/x', '/about?thanks=1#leave-review'],
    ['javascript:alert(1)', '/about?thanks=1#leave-review'],
    ['evil.example', '/about?thanks=1#leave-review'],
    [['/portfolio/a1'], '/about?thanks=1#leave-review']
  ];
  for (const [given, want] of back) {
    reset();
    const r = await send({ redirect_to: given });
    assert.equal(r.redirected, want, 'redirect_to ' + JSON.stringify(given));
  }
});

test('a review sent from an artwork page stays tied to that artwork and is not marked as bought', async () => {
  reset();
  await send({ artwork_id: 'a1', redirect_to: '/portfolio/a1#artwork-reviews' });
  assert.equal(reviews()[0].artwork_id, 'a1');
  assert.equal(reviews()[0].verified, false);
});

// ---------------------------------------------------------------- the whole story
test('story: the customer opens their Track page, taps Leave a review, sends it, and the artist approves a Verified review', async () => {
  reset();
  // 1. the private Track page shows the button
  const track = await call('GET /track/:code/:token', { params: { code: CODE, token: trackLink.tokenFor(DELIVERED) } });
  const href = track.rendered.data.journey.steps[7].action.href;
  assert.match(href, /^\/about\?review=[^#]+#leave-review$/);
  // 2. tapping it opens the form for that order
  const q = new URL('https://shop.test' + href).searchParams.get('review');
  assert.equal(q, VALUE);
  const page = await about({ review: q });
  assert.equal(page.rendered.data.reviewFor.name, 'Meera R.');
  // 3. sending it
  const sent = await send({ review: page.rendered.data.reviewFor.value, name: page.rendered.data.reviewFor.name, message: 'Worth every rupee.' });
  assert.match(sent.redirected, /thanks=1#leave-review$/);
  // 4. not on the website yet
  assert.equal((await about({})).rendered.data.testimonials.length, 0);
  // 5. the artist sees it with the order, approves it
  const admin = await call('GET /admin/testimonials', { session: ADMIN });
  const row = admin.rendered.data.testimonials[0];
  assert.equal(row.order_code, CODE);
  assert.equal(row.verified, true);
  assert.equal(row.approved, false);
  await call('POST /admin/testimonials/:id/approve', { params: { id: String(row.id) }, session: ADMIN });
  // 6. now it shows on the website with the Verified tag
  const live = (await about({})).rendered.data.testimonials;
  assert.equal(live.length, 1);
  assert.equal(live[0].verified, true);
  assert.equal(live[0].name, 'Meera R.');
  // 7. coming back to the same button gives a thank-you, not a second form
  assert.equal((await about({ review: VALUE })).rendered.data.reviewFor.already, true);
  // 8. the artist can still switch the tag off, and the order stays on the review
  await call('POST /admin/testimonials/:id/verify', { params: { id: String(row.id) }, session: ADMIN });
  assert.equal(reviews()[0].verified, false);
  assert.equal(reviews()[0].order_code, CODE);
});

test('story: the review email button carries the same signed code and prints no address', async () => {
  reset();
  const r = await call('POST /admin/orders/:id/review-request', { params: { id: 'o1' }, session: ADMIN, locals: { siteUrl: 'https://shop.test', settings: new Proxy({ site_name: 'KKA', tmpl_review_request_subject: 'How did we do?', tmpl_review_request_body: 'Hi {{name}},\n\nWe would love your review!\n{{review_url}}\n\n- {{site_name}}' }, { get: (t, k) => (k in t ? t[k] : '') }) } });
  assert.ok(r.redirected);
  const sent = mail.filter((m) => m.to === 'meera@example.com');
  assert.equal(sent.length, 1);
  assert.ok(sent[0].html.includes('href="' + reviewLink.urlFor(DELIVERED, 'https://shop.test') + '"'), 'the button opens the form signed for this order');
  assert.equal(/https?:|review=|leave-review/.test(flatten(sent[0].html)), false, 'and no address is printed');
  // tapping it from the email gives a Verified review
  const q = new URL(/href="([^"]*review=[^"]+)"/.exec(sent[0].html)[1].replace(/&amp;/g, '&')).searchParams.get('review');
  await send({ review: q });
  assert.equal(reviews()[0].verified, true);
});

// ---------------------------------------------------------------- the pages
test('the About page: a note and a hidden code only on the order\'s form, the name filled in, the thank-you instead of the form, escaped text only', () => {
  const src = read('views/about.ejs');
  assert.deepEqual(ejsProblems(src), []);
  assert.match(src, /<form action="\/testimonials" method="POST" enctype="multipart\/form-data">/, 'still the one review form');
  assert.match(src, /<% if \(_rf\) \{ %>\s*<input type="hidden" name="review" value="<%= _rf\.value %>">/, 'the code travels in the form only for an order');
  assert.equal((src.match(/name="review"/g) || []).length, 1, 'one place');
  assert.match(src, /<input type="text" name="name" value="<%= _rf \? _rf\.name : '' %>" required>/, 'the name is filled in, and can be changed');
  assert.match(src, /You are reviewing order <strong style="white-space:nowrap;"><%= _rf\.code %><\/strong>\. Your review will show a <strong>Verified<\/strong> tag once the artist approves it\./);
  assert.match(src, /<% if \(_rf && _rf\.already\) \{ %>\s*<div class="alert alert-success" role="status">Thank you! Your review for order <strong style="white-space:nowrap;"><%= _rf\.code %><\/strong> has been received\. Every review is checked by the artist before it appears on the website\.<\/div>/);
  assert.match(src, /<% \} else if \(_thanks\) \{ %>\s*<div class="alert alert-success" role="status">Thank you! Your review has been received\. Every review is checked by the artist before it appears on the website\.<\/div>/);
  assert.match(src, /<% \} else \{ %>\s*<div class="form-box">\s*<form action="\/testimonials"/, 'the form is drawn only when there is no thank-you to show');
  assert.equal(/<%-\s*_rf/.test(src), false, 'nothing from the order is written as raw HTML');
  assert.match(src, /typeof reviewFor !== 'undefined'/, 'the page still opens when it is given no review information');
  assert.match(src, /typeof reviewThanks !== 'undefined'/);
  // the form is not drawn when the thank-you is shown
  const sec = src.slice(src.indexOf('id="leave-review"'));
  assert.ok(sec.indexOf('alert alert-success') > -1 && sec.indexOf('alert alert-success') < sec.indexOf('<form action="/testimonials"'), 'thank-you first');
  assert.ok(sec.indexOf('</form>') > -1 && sec.indexOf('</form>') < sec.lastIndexOf('<% } %>'), 'and the else branch is closed after the form');
});

test('the artwork page: a thank-you above its reviews and the form sends the customer back to them', () => {
  const src = read('views/artwork-detail.ejs');
  assert.deepEqual(ejsProblems(src), []);
  assert.match(src, /<section class="section" id="artwork-reviews"/);
  assert.match(src, /typeof reviewThanks !== 'undefined' && reviewThanks/);
  assert.match(src, /Thank you! Your review has been received\./);
  assert.match(src, /name="redirect_to" value="\/portfolio\/<%= artwork\.id %>#artwork-reviews"/);
  const route = read('routes/public.js');
  assert.match(route, /reviewThanks: req\.query\.thanks === '1', courseHint/, 'the page is told when a review was just sent');
});

test('the admin Reviews page shows the order under the name, explains Verified, and uses only the admin colours', () => {
  const src = read('views/admin/testimonials.ejs');
  assert.deepEqual(ejsProblems(src), []);
  assert.match(src, /<td><%= t\.name %><% if \(t\.order_code\) \{ %><div style="color:var\(--muted\); font-size:0\.78rem; margin-top:2px; white-space:nowrap;">Order <%= t\.order_code %><\/div><% \} %><\/td>/);
  assert.match(src, /Verified automatically and shows its Order ID under the name/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(src.replace(/&#\d+;|href="#"/g, '')), false, 'no hard-coded colours');
});

test('every place that makes the button or the email link uses the signed link; only the public "Leave a Review" link stays plain', () => {
  assert.match(read('services/journey.js'), /href: reviewLink\.hrefFor\(o\), external: false/);
  assert.match(read('routes/admin/orders.js'), /const reviewUrl = reviewLink\.urlFor\(order, res\.locals\.siteUrl\);/);
  assert.match(read('services/reminders.js'), /const reviewUrl = reviewLink\.urlFor\(order, base\);/);
  assert.match(read('views/partials/home/reviews.ejs'), /href="\/about#leave-review">Leave a Review</, 'the public link has no order, so it stays plain');
  // nothing else builds a plain review link for a customer
  const files = ['services/journey.js', 'routes/admin/orders.js', 'services/reminders.js', 'services/messages.js', 'services/review-share.js', 'services/notifier.js', 'notify.js'];
  files.forEach((f) => assert.equal(/\/about#leave-review/.test(read(f)), false, f + ' builds no plain review link'));
});

test('the database makes one review per order a rule it enforces itself', () => {
  assert.match(read('db.js'), /createIndex\(\{ review_lock: 1 \}, \{ unique: true, sparse: true, background: true \}\)/);
  assert.match(read('db.js'), /db\.collection\('testimonials'\)\.createIndex\(\{ review_lock: 1 \}/);
});

test('the signed link service is plain code: no secret written in it, no database until asked, nothing printed', () => {
  const src = read('services/review-link.js');
  assert.equal(/console\.(log|error)/.test(src), false);
  assert.equal(/^const db\b/m.test(src), false, 'the database is only loaded inside resolve');
  assert.equal((src.match(/require\('\.\.\/db'\)/g) || []).length, 1);
  assert.match(src, /process\.env\.SESSION_SECRET \|\| 'dev-only-track-secret'/, 'the same secret as the private Track link');
  assert.match(src, /'review-link:v1:'/, 'its own purpose, so a Track or invoice code never works here');
  assert.match(src, /crypto\.timingSafeEqual/);
});
