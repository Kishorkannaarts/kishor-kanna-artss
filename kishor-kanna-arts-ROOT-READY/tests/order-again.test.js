// "Order again" and "Gift this" after a parcel is delivered.
//   * two buttons on the Track Order page and on each delivered row of My Orders
//   * they open the ordinary order form with art type, size, frame and number of people chosen; nothing personal is ever put in a link
//   * "Gift this" opens the form with a short gift note on top
//   * no buttons for an order that is not delivered, was cancelled or refunded; an original offers a portrait made from the customer's own photo
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

const H = boot(['routes/orders', 'routes/account']);
const { mongo, call } = H;
const reorder = require('../services/reorder');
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

const DONE = { _id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: 'meera@example.com', status: 'Delivered', flow_status: 'Delivered',
  art_type: 'Graphite Pencil Art', size: 'A4', frame: 'With Frame', faces_count: '2', country: 'India', address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001',
  notes: 'please keep the dog', created_at: '2026-12-01T10:00:00.000Z', customer_id: 'c1' };
const mk = (over) => Object.assign({}, DONE, over || {});

// ---------------------------------------------------------------- the rules (pure)
test('isDelivered: only an order that has arrived, and was not cancelled or refunded', () => {
  assert.equal(reorder.isDelivered(mk()), true);
  assert.equal(reorder.isDelivered(mk({ flow_status: undefined })), true, 'older orders have only the plain status');
  assert.equal(reorder.isDelivered(mk({ status: 'Customer Confirmed', flow_status: 'Delivered' })), true, 'the newer status alone');
  for (const status of ['Received', 'Confirmed', 'In Progress', 'Completed', 'Artwork Sent - Awaiting Confirmation', 'Customer Confirmed', 'Packing', 'Shipped']) assert.equal(reorder.isDelivered(mk({ status, flow_status: undefined })), false, status);
  for (const flow of ['Order Placed', 'Awaiting Admin Confirmation', 'Advance Payment Pending', 'Fully Paid', 'Packing', 'Shipped']) assert.equal(reorder.isDelivered(mk({ status: 'Shipped', flow_status: flow })), false, flow);
  assert.equal(reorder.isDelivered(mk({ status: 'Cancelled' })), false);
  for (const flow of ['Order Cancelled', 'Payment Rejected', 'Refund Initiated', 'Refund Completed']) assert.equal(reorder.isDelivered(mk({ flow_status: flow })), false, flow);
  for (const bad of [null, undefined, '', 'Delivered', 7, true, [], () => 1]) assert.equal(reorder.isDelivered(bad), false, String(bad));
});

test('links: a delivered commission opens the order form with the same art, size, frame and number of people', () => {
  const l = reorder.links(mk());
  assert.equal(l.original, false);
  assert.equal(l.again.href, '/order?art_type=Graphite%20Pencil%20Art&size=A4&frame=With%20Frame&faces=2');
  assert.equal(l.gift.href, '/order?art_type=Graphite%20Pencil%20Art&size=A4&frame=With%20Frame&faces=2&gift=1');
  assert.equal(l.again.label, 'Order again'); assert.equal(l.gift.label, 'Gift this');
  assert.equal(l.headline, 'Loved it? Get another one.');
  assert.equal(l.again.hint, 'Same art, size and frame. You only choose a new photo.');
  assert.equal(l.gift.hint, 'The same art for someone you love, with a message card.');
});

test('links: nothing when the parcel has not arrived or the order was cancelled', () => {
  assert.equal(reorder.links(mk({ status: 'Shipped', flow_status: 'Shipped' })), null);
  assert.equal(reorder.links(mk({ status: 'Cancelled' })), null);
  assert.equal(reorder.links(mk({ flow_status: 'Refund Completed' })), null);
  assert.equal(reorder.links(null), null);
  assert.equal(reorder.links(undefined), null);
});

test('links: nothing about the customer is ever put in a link', () => {
  const l = reorder.links(mk({ name: 'Zed Person', phone: '9123456789', email: 'zed@example.com', address_line: '77 Secret Lane', city: 'Pune', pincode: '411001', order_code: 'KKA-SECRET-1', notes: 'private note', gift_message: 'my love', reference_image: 'https://img.example/me.jpg', _id: 'abc123', id: 'abc123', customer_id: 'c9' }));
  for (const href of [l.again.href, l.gift.href]) {
    for (const secret of ['Zed', 'Person', '9123456789', 'zed@', 'Secret', 'Pune', '411001', 'KKA-', 'private', 'love', 'img.example', 'abc123', 'c9', 'India', 'Chennai', 'Rao', '9876500002', 'meera']) assert.ok(!href.includes(secret), secret + ' in ' + href);
    assert.ok(href.startsWith('/order?') && !/https?:|\/\//.test(href), 'only a link inside this site');
    assert.deepEqual([...new URL('http://x' + href).searchParams.keys()].filter((k) => !['art_type', 'size', 'frame', 'faces', 'gift'].includes(k)), [], 'only the five allowed names');
  }
});

test('links: the frame is "With Frame" or "No Frame", whatever the older wording was; nothing saved means nothing in the link', () => {
  const frame = (v) => new URL('http://x' + reorder.links(mk({ frame: v })).again.href).searchParams.get('frame');
  for (const v of ['With Frame', 'with frame', ' WITH FRAME ', 'Wooden Frame', 'Premium Frame', 'frame', 'Frame']) assert.equal(frame(v), 'With Frame', v);
  for (const v of ['No Frame', 'none', 'Unframed', 'zzz']) assert.equal(frame(v), 'No Frame', v);
  for (const v of [undefined, null, '', '   ', 5, {}, []]) assert.equal(frame(v), null, 'omitted for ' + JSON.stringify(v));
});

test('links: the number of people is kept only when it is a plain key', () => {
  const faces = (v) => new URL('http://x' + reorder.links(mk({ faces_count: v })).again.href).searchParams.get('faces');
  for (const v of ['1', '2', '3', 'group', 'Group-2', 'a_b']) assert.equal(faces(v), v);
  assert.equal(faces(4), '4'); assert.equal(faces(0), '0');
  assert.equal(faces(' 2 '), '2', 'spaces around are removed');
  for (const v of [undefined, null, '', '2 people', '<b>', '../x', 'a'.repeat(31), NaN, Infinity, {}, [], true]) assert.equal(faces(v), null, JSON.stringify(v));
});

test('links: words are written safely and very long text is cut', () => {
  const l = reorder.links(mk({ art_type: 'Pencil & Charcoal "Art" <b>é</b>\nline', size: 'A4 / 8x12 in' }));
  const p = new URL('http://x' + l.again.href).searchParams;
  assert.equal(p.get('art_type'), 'Pencil & Charcoal "Art" <b>é</b> line');
  assert.equal(p.get('size'), 'A4 / 8x12 in');
  assert.ok(!/[<>"&]|\s/.test(l.again.href.split('?')[1].replace(/&(size|frame|faces|gift|art_type)=/g, '=')), 'nothing unsafe is written raw');
  assert.ok(l.again.href.includes('Pencil%20%26%20Charcoal'), 'an & inside the name cannot start a new value');
  const inject = reorder.links(mk({ art_type: 'x&gift=1&size=Z', size: 'A4' }));
  const q = new URL('http://x' + inject.again.href).searchParams;
  assert.equal(q.get('gift'), null, 'the order link never turns into a gift link by itself'); assert.equal(q.get('size'), 'A4');
  const long = reorder.links(mk({ art_type: 'a'.repeat(200), size: 'b'.repeat(200) }));
  const lp = new URL('http://x' + long.again.href).searchParams;
  assert.equal(lp.get('art_type').length, 80); assert.equal(lp.get('size').length, 40);
});

test('links: odd characters and extra spaces in a name are tidied', () => {
  const art = (v) => new URL('http://x' + reorder.links(mk({ art_type: v })).again.href).searchParams.get('art_type');
  assert.equal(art('Pen\u0000cil\u0007 Art\u007f'), 'Pen cil Art', 'hidden control characters become a space');
  assert.equal(art('Pencil      Art'), 'Pencil Art', 'many spaces become one');
  assert.equal(art('  Pencil Art  '), 'Pencil Art', 'spaces at the ends are removed');
  assert.equal(art('Pencil\u00a0\u00a0Art'), 'Pencil Art', 'a non-breaking space is a space');
  assert.equal(art('\u0000\u0001'), null, 'only control characters leave nothing');
  assert.equal(reorder.text('a\tb\r\nc', 10), 'a b c');
  assert.equal(reorder.text('abcdef', 3), 'abc');
  assert.equal(reorder.text(' abcdef ', 6), 'abcdef', 'the cut is made after tidying');
});

test('links: pieces that are missing or not text are left out', () => {
  assert.equal(reorder.links(mk({ art_type: undefined, size: undefined, frame: undefined, faces_count: undefined })).again.href, '/order');
  assert.equal(reorder.links(mk({ art_type: undefined, size: undefined, frame: undefined, faces_count: undefined })).gift.href, '/order?gift=1');
  assert.equal(reorder.links(mk({ art_type: 5, size: {}, frame: null, faces_count: [] })).again.href, '/order');
  assert.equal(reorder.links(mk({ art_type: '   ', size: '' })).again.href, '/order?frame=With%20Frame&faces=2');
  assert.equal(reorder.links(mk({ size: undefined })).again.href, '/order?art_type=Graphite%20Pencil%20Art&frame=With%20Frame&faces=2');
});

test('links: a delivered original cannot be bought twice, so it offers a portrait of the customer\'s own photo and carries only the art type', () => {
  const l = reorder.links(mk({ order_type: 'original', art_type: 'Oil Painting', size: 'A3', frame: 'With Frame', faces_count: '1', artwork_id: 'a1', artwork_title: 'Sunset' }));
  assert.equal(l.original, true);
  assert.equal(l.again.href, '/order?art_type=Oil%20Painting');
  assert.equal(l.gift.href, '/order?art_type=Oil%20Painting&gift=1');
  assert.ok(!/artwork_id|a1|Sunset|size|frame/.test(l.again.href + l.gift.href), 'the original itself is never put in the link');
  assert.equal(l.headline, 'Loved your original? Get a portrait made from your own photo.');
  assert.equal(l.again.label, 'Order a portrait'); assert.equal(l.gift.label, 'Gift a portrait');
  assert.equal(reorder.links(mk({ order_type: 'original', status: 'Shipped', flow_status: 'Shipped' })), null);
});

test('the helper is small and pure', () => {
  const src = read('services/reorder.js');
  assert.ok(!/require\(/.test(src) && !/Date\.now|Math\.random|process\.env|fetch\(/.test(src));
  assert.deepEqual(Object.keys(reorder).sort(), ['CLOSED_FLOW', 'CLOSED_STATUS', 'facesKey', 'frameKey', 'isDelivered', 'links', 'text']);
});

// ---------------------------------------------------------------- the order form
const form = (query) => call('GET /order', { query });
const seedForm = () => { mongo.reset(); mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 1000 }, created_at: '2026-01-01' }]); };

test('the order form opens with the choices from the link already filled in', async () => {
  seedForm();
  const r = await form({ art_type: 'Graphite Pencil Art', size: 'A4', frame: 'With Frame', faces: '2' });
  const old = r.rendered.data.old;
  assert.equal(old.art_type, 'Graphite Pencil Art'); assert.equal(old.size, 'A4'); assert.equal(old.frame, 'With Frame');
  assert.ok(!old.gift, 'no gift note on an ordinary reorder');
});

test('"Gift this" asks the form for the gift note, and only the exact value 1 does', async () => {
  seedForm();
  assert.equal((await form({ art_type: 'Graphite Pencil Art', gift: '1' })).rendered.data.old.gift, '1');
  for (const v of ['0', '2', 'true', 'yes', '', ' 1', '1 ', '11', ['1', '1'], { a: '1' }, undefined]) assert.ok(!(await form({ gift: v })).rendered.data.old.gift, JSON.stringify(v));
});

test('the gift note is only a note on the page: it is also fine on the continue-later link, and nothing posted back is called gift', async () => {
  seedForm();
  const r = await call('GET /order/resume/:token', { params: { token: 'not-a-real-code' }, query: { gift: '1' } });
  assert.equal(r.rendered.data.old.gift, '1', 'the flag is just a note on the page');
  const src = read('routes/orders.js');
  assert.ok(!/req\.body\.gift\b/.test(src), 'nothing posted is called gift');
});

test('the order page: the gift note sits on top of the form, and the gift message box is highlighted', () => {
  const page = read('views/order.ejs');
  const start = page.indexOf("<% if (old.gift === '1') { %>");
  assert.ok(start > 0 && page.indexOf('id="giftStartNote"') > start);
  assert.ok(start < page.indexOf('<div class="form-row">') && start < page.indexOf('id="artTypeSelect"'), 'before the first question');
  const end = page.indexOf('<% } %>', page.indexOf('id="giftStartNote"'));
  const snippet = page.slice(start, end + '<% } %>'.length);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-gift-note-'));
  const f = path.join(dir, 'note.ejs'); fs.writeFileSync(f, snippet);
  const on = render(f, { old: { gift: '1' } });
  assert.ok(/Ordering this as a gift\./.test(on) && /choose the photo and write your message/.test(on) && /type your loved one's address/.test(on));
  assert.ok(/id="giftStartNote"/.test(on));
  assert.equal(render(f, { old: {} }).trim(), '', 'nothing without the flag');
  assert.equal(render(f, { old: { gift: '0' } }).trim(), '');
  const orig = render(f, { old: { gift: '1' }, originalArtwork: { id: 'a1' } });
  assert.ok(/write your message/.test(orig) && !/choose the photo/.test(orig), 'a finished original has no photo to choose');
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(/<div class="form-group gift-box<%= old\.gift === '1' \? ' gift-box-on' : '' %>">/.test(page));
  assert.ok(/\.gift-box-on \{[^}]*var\(--gold/.test(page), 'a gold edge from the site colours');
  assert.deepEqual(ejsProblems(page), []);
});

// ---------------------------------------------------------------- Track Order
const track = (over) => {
  mongo.reset();
  mongo.seed('orders', [mk(over)]);
  return call('POST /track-order', { body: { order_code: DONE.order_code, phone: DONE.phone }, session: { trackVerified: { [DONE.order_code]: Date.now() + 600000 } } });
};

test('Track Order: a delivered order gets the two buttons', async () => {
  const r = await track();
  assert.equal(r.rendered.view, 'track-order');
  const l = r.rendered.data.reorder;
  assert.equal(l.again.href, '/order?art_type=Graphite%20Pencil%20Art&size=A4&frame=With%20Frame&faces=2');
  assert.ok(l.gift.href.endsWith('&gift=1'));
});

test('Track Order: no buttons before delivery, and none when cancelled or refunded', async () => {
  for (const over of [{ status: 'Shipped', flow_status: 'Shipped' }, { status: 'Received', flow_status: 'Order Placed' }, { status: 'Cancelled', flow_status: 'Order Cancelled' }, { flow_status: 'Refund Completed' }]) {
    const r = await track(over);
    assert.equal(r.rendered.view, 'track-order');
    assert.equal(r.rendered.data.reorder, null, JSON.stringify(over));
  }
});

test('Track Order: if the buttons ever failed, the page still opens, just without them', async () => {
  const real = reorder.links;
  reorder.links = () => { throw new Error('boom'); };
  const quiet = console.error; console.error = () => {};
  try {
    const r = await track();
    assert.equal(r.rendered.view, 'track-order');
    assert.equal(r.rendered.data.reorder, null);
    assert.equal(r.rendered.data.order.order_code, DONE.order_code, 'the order itself still shows');
  } finally { reorder.links = real; console.error = quiet; }
});

test('Track Order: a wrong phone shows no order, so no buttons', async () => {
  mongo.reset(); mongo.seed('orders', [mk()]);
  const r = await call('POST /track-order', { body: { order_code: DONE.order_code, phone: '9000000000' } });
  assert.ok(!r.rendered.data.reorder);
  assert.ok(!r.rendered.data.order);
});

test('Track Order: the page puts the card under the progress steps, before the order details', () => {
  const v = read('views/track-order.ejs');
  const card = v.indexOf("include('partials/reorder-card'");
  assert.ok(card > v.indexOf("include('partials/track-journey'") && card < v.indexOf('id="order-details"'));
  assert.ok(/include\('partials\/reorder-card', \{ reorder: \(typeof reorder !== 'undefined' \? reorder : null\) \}\)/.test(v), 'a missing value never stops the page');
  assert.deepEqual(ejsProblems(v), []);
});

// ---------------------------------------------------------------- the card itself
const card = read('views/partials/reorder-card.ejs');
const cardFile = (() => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-reorder-card-')); const f = path.join(dir, 'card.ejs'); fs.writeFileSync(f, card); return f; })();

test('the card: shows the headline and both buttons with their short lines', () => {
  const out = render(cardFile, { reorder: reorder.links(mk()) });
  assert.ok(out.includes('<section class="reorder-card reveal" id="order-again"'));
  assert.ok(out.includes('Loved it? Get another one.'));
  assert.ok(out.includes('<a class="btn btn-gold" href="/order?art_type=Graphite%20Pencil%20Art&amp;size=A4&amp;frame=With%20Frame&amp;faces=2">🔁 Order again</a>'));
  assert.ok(out.includes('<a class="btn btn-outline" href="/order?art_type=Graphite%20Pencil%20Art&amp;size=A4&amp;frame=With%20Frame&amp;faces=2&amp;gift=1">🎁 Gift this</a>'));
  assert.ok(out.includes('Same art, size and frame. You only choose a new photo.') && out.includes('The same art for someone you love, with a message card.'));
});

test('the card: an original shows the portrait wording', () => {
  const out = render(cardFile, { reorder: reorder.links(mk({ order_type: 'original', art_type: 'Oil Painting' })) });
  assert.ok(out.includes('Loved your original? Get a portrait made from your own photo.') && out.includes('🔁 Order a portrait') && out.includes('🎁 Gift a portrait'));
  assert.ok(out.includes('href="/order?art_type=Oil%20Painting"') && out.includes('href="/order?art_type=Oil%20Painting&amp;gift=1"'));
});

test('the card: nothing at all when there are no buttons, even if the page forgot to pass the value', () => {
  assert.equal(render(cardFile, { reorder: null }).trim(), '');
  assert.equal(render(cardFile, {}).trim(), '');
  assert.equal(render(cardFile, { reorder: undefined }).trim(), '');
});

test('the card: everything is written safely, nothing runs, and it follows light and dark', () => {
  const out = render(cardFile, { reorder: { headline: '<script>x</script>', again: { label: '"><img onerror=x>', href: 'javascript:alert(1)"', hint: '<b>h</b>' }, gift: { label: 'g', href: '/order?a=1&b=2', hint: 'h' } } });
  assert.ok(!/<script>x|<img onerror|<b>h<\/b>/.test(out));
  assert.ok(out.includes('&lt;script&gt;'));
  assert.ok(!/\son(click|error|load)=/.test(card) && !/<%-/.test(card), 'no inline handlers, nothing written unescaped');
  const css = card.slice(card.indexOf('<style>'), card.indexOf('</style>'));
  assert.ok(/var\(--border/.test(css) && /var\(--text-secondary/.test(css) && /var\(--bg-secondary/.test(css));
  assert.ok(!/#fff\b|#000\b|white|black/i.test(css));
  assert.ok(/@media \(min-width: 560px\)/.test(css), 'two columns only when there is room');
  assert.ok(/\.reorder-card__row \{[^}]*grid-template-columns: minmax\(0, 1fr\);/.test(css), 'one column on a phone');
  assert.ok(/@media \(min-width: 560px\) \{ \.reorder-card__row \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \} \}/.test(css), 'two columns on a laptop');
  assert.deepEqual(ejsProblems(card), []);
});

// ---------------------------------------------------------------- My Orders
const seedAccount = () => {
  mongo.reset();
  mongo.seed('customers', [{ _id: 'c1', name: 'Meera', email: 'meera@example.com', phone: '9876500002' }, { _id: 'c2', name: 'Other', email: 'o@example.com' }]);
  mongo.seed('orders', [
    mk({ _id: 'o1', order_code: 'KKA-A', created_at: '2026-12-03T10:00:00.000Z' }),
    mk({ _id: 'o2', order_code: 'KKA-B', status: 'Shipped', flow_status: 'Shipped', created_at: '2026-12-02T10:00:00.000Z' }),
    mk({ _id: 'o3', order_code: 'KKA-C', status: 'Cancelled', flow_status: 'Order Cancelled', created_at: '2026-12-01T10:00:00.000Z' }),
    mk({ _id: 'o4', order_code: 'KKA-D', order_type: 'original', art_type: 'Oil Painting', created_at: '2026-11-30T10:00:00.000Z' }),
    mk({ _id: 'o5', order_code: 'KKA-E', customer_id: 'c2', created_at: '2026-11-29T10:00:00.000Z' })
  ]);
};

test('My Orders: only the delivered orders carry the buttons', async () => {
  seedAccount();
  const r = await call('GET /account/dashboard', { session: { customerId: 'c1' } });
  const by = {}; r.rendered.data.orders.forEach((o) => { by[o.order_code] = o; });
  assert.deepEqual(Object.keys(by).sort(), ['KKA-A', 'KKA-B', 'KKA-C', 'KKA-D'], 'only this customer\'s orders');
  assert.equal(by['KKA-A'].reorder.again.href, '/order?art_type=Graphite%20Pencil%20Art&size=A4&frame=With%20Frame&faces=2');
  assert.equal(by['KKA-B'].reorder, null); assert.equal(by['KKA-C'].reorder, null);
  assert.equal(by['KKA-D'].reorder.original, true);
});

test('My Orders: if the buttons ever failed, the list still opens, just without them', async () => {
  seedAccount();
  const real = reorder.links;
  reorder.links = () => { throw new Error('boom'); };
  try {
    const r = await call('GET /account/dashboard', { session: { customerId: 'c1' } });
    assert.equal(r.rendered.view, 'account/dashboard');
    assert.equal(r.rendered.data.orders.length, 4);
    assert.ok(r.rendered.data.orders.every((o) => o.reorder === null));
  } finally { reorder.links = real; }
});

test('My Orders: a customer who is not signed in is sent to log in', async () => {
  seedAccount();
  const r = await call('GET /account/dashboard', {});
  assert.ok(r.redirected && /\/account\/login/.test(String(r.redirected.url || r.redirected)));
});

test('My Orders: the buttons sit under the other buttons of a delivered row, small, and only when there are links', () => {
  const v = read('views/account/dashboard.ejs');
  const start = v.indexOf('<% if (o.reorder) { %>');
  assert.ok(start > v.indexOf('Share Photo') && start < v.indexOf('</td>', start));
  const end = v.indexOf('<% } %>', v.indexOf('</div>', start));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-dash-'));
  const f = path.join(dir, 'row.ejs'); fs.writeFileSync(f, v.slice(start, end + '<% } %>'.length));
  const on = render(f, { o: { reorder: reorder.links(mk()) } });
  assert.ok(on.includes('<a class="btn btn-sm btn-gold" href="/order?art_type=Graphite%20Pencil%20Art&amp;size=A4&amp;frame=With%20Frame&amp;faces=2">🔁 Order again</a>'));
  assert.ok(on.includes('btn btn-sm btn-outline" href="/order?art_type=Graphite%20Pencil%20Art&amp;size=A4&amp;frame=With%20Frame&amp;faces=2&amp;gift=1">🎁 Gift this</a>'));
  assert.equal(render(f, { o: { reorder: null } }).trim(), '');
  assert.equal(render(f, { o: {} }).trim(), '');
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(ejsProblems(v), []);
  assert.ok(!/\sonclick=/.test(v));
});

// On a phone the table used to scroll sideways and the whole button column (Track, Invoice, Order again, Gift this) sat off-screen to the right.
test('My Orders on a phone: each order is a small card with its buttons in view, the laptop table is left as it was', () => {
  const v = read('views/account/dashboard.ejs');
  const css = v.slice(v.indexOf('<style>'), v.indexOf('</style>'));
  const phone = css.slice(css.indexOf('@media (max-width: 700px)'));
  assert.ok(phone.includes('@media (max-width: 700px)'), 'the card layout is for phones only');
  assert.ok(/tr\.mo-head \{ display: none; \}/.test(phone), 'the column titles are hidden when each order is a card');
  assert.ok(/tr\.mo-row \{ display: grid;/.test(phone) && /td\.mo-actions \{[^}]*flex-wrap: wrap;[^}]*white-space: normal;/.test(phone), 'the buttons wrap onto the next line instead of running off the edge');
  assert.ok(/td\.mo-actions \{ white-space: nowrap; \}/.test(css.slice(0, css.indexOf('@media'))), 'on a laptop the buttons stay in one row as before');
  assert.ok(/<table class="mo-table">/.test(v) && /<tr class="mo-head">/.test(v) && /<tr class="mo-row">/.test(v));
  for (const c of ['mo-id', 'mo-type', 'mo-status', 'mo-date', 'mo-actions']) assert.ok(v.includes('<td class="' + c + '">'), c);
  assert.ok(!/white-space:nowrap/.test(v.slice(v.indexOf('</style>'))), 'no fixed no-wrap left on the buttons cell (it would keep them off-screen on a phone)');
});

test('the help text for the shop mentions nothing new to do (the buttons are for customers)', () => {
  const src = read('services/reorder.js');
  assert.ok(/Nothing personal/.test(src));
});
