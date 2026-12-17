// "Ask for a review on WhatsApp" for a delivered order (services/review-share.js, POST /admin/orders/:id/review-whatsapp).
//   * the message goes to the customer's own number and holds a thank-you and how to reach the website's "Leave a review" button (no web address in it)
//   * it is offered only while it is TRUE: delivered (not cancelled) and a phone number
//   * tapping the button tells the website the customer was asked, so the order leaves the "ask for a review" list
//   * the website sends nothing by itself: the button is a link the artist opens from their own WhatsApp
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

const H = boot(['routes/admin/orders']);
const { mongo, call, mail, ADMIN } = H;
const share = require('../services/review-share');
const dashboard = require('../services/dashboard');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const SITE = 'https://shop.test';
// Nothing in a message to a customer may look like a web address (a long link looks like a scam to many people).
const hasAddress = (text) => /https?:|www\.|:\/\/|\.(com|in|org|net|app)\b|onrender|#leave-review/i.test(text);
const DELIVERED = { id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: '', status: 'Delivered', flow_status: 'Delivered' };
const delivered = (over) => Object.assign({}, DELIVERED, over || {});
const sentText = (s) => decodeURIComponent(s.url.split('?text=')[1]);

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

// ---------------------------------------------------------------- the message
test('the message thanks the customer by first name, holds the order code and shop name, says how to leave a review, and has no web address', () => {
  const s = share.share(delivered(), 'Kishor Kanna Arts');
  assert.ok(s.url.startsWith('https://wa.me/919876500002?text='), 'their own number, country code added');
  assert.equal(sentText(s), 'Hi Meera, thank you for choosing Kishor Kanna Arts! We hope you love your artwork (order KKA-100001-AAAAA). ' +
    'If you have a minute, we would be so happy to read your review: open the Kishor Kanna Arts website, tap Track Order, enter that Order ID with your phone number, and tap Leave a review. - Kishor Kanna Arts');
  assert.equal(s.text, sentText(s), 'the preview is exactly what will be typed into WhatsApp');
  assert.equal(hasAddress(s.text), false, 'no link in the message');
});

test('names, numbers and the shop name are written safely', () => {
  assert.equal(share.share(delivered({ name: '' })).text.startsWith('Hi there, '), true);
  assert.equal(share.share(delivered({ name: null })).text.startsWith('Hi there, '), true);
  assert.equal(share.share(delivered({ name: '  Ravi   Kumar ' })).text.startsWith('Hi Ravi, '), true);
  const odd = share.share(delivered({ name: 'Tom&Jerry#1?x=2 Kumar' }), 'A&B #1 Arts');
  assert.equal(odd.url.split('?text=').length, 2, 'one text value, nothing can break out of it');
  assert.equal(/[&#]/.test(odd.url.split('?text=')[1]), false, '& and # are written safely, so they cannot cut the message short');
  assert.equal(sentText(odd).startsWith('Hi Tom&Jerry#1?x=2, thank you for choosing A&B #1 Arts!'), true);
  assert.ok(share.share(delivered({ phone: '+44 7911 123456' })).url.startsWith('https://wa.me/447911123456?text='));
  assert.ok(share.share(delivered({ phone: '098765 00002' })).url.startsWith('https://wa.me/919876500002?text='));
  assert.ok(share.share(delivered()).text.includes('thank you for choosing Kishor Kanna Arts!'), 'the shop name has a safe default');
  assert.ok(share.share(delivered(), '   ').text.endsWith(' - Kishor Kanna Arts'));
  assert.ok(share.share(delivered(), 'S'.repeat(300)).text.includes('S'.repeat(80) + '!') && !share.share(delivered(), 'S'.repeat(300)).text.includes('S'.repeat(81)), 'a very long shop name is capped');
  assert.equal(/[\n\r\t]/.test(share.share(delivered({ name: 'A\nB' }), 'My\nShop').text), false, 'one tidy line');
});

// ---------------------------------------------------------------- when it is offered
test('it is offered only while it is true', () => {
  const cases = [
    ['not delivered: shipped', { status: 'Shipped', flow_status: 'Shipped' }], ['packing', { status: 'Packing', flow_status: 'Packing' }],
    ['in production', { status: 'In Progress', flow_status: 'Artwork in Production' }], ['received', { status: 'Received', flow_status: 'Order Placed' }],
    ['cancelled', { status: 'Cancelled', flow_status: undefined }], ['cancelled after delivery state', { status: 'Delivered', flow_status: 'Order Cancelled' }],
    ['cancelled (status)', { status: 'Cancelled', flow_status: 'Delivered' }],
    ['no phone', { phone: '' }], ['junk phone', { phone: 'n/a' }], ['phone missing', { phone: undefined }]
  ];
  for (const [why, over] of cases) assert.equal(share.share(delivered(over), 'KKA'), null, why);
  assert.ok(share.share(delivered(), 'KKA'), 'it needs no website address: nothing about a link can stop it');
  assert.ok(share.share(delivered()), 'and the shop name has a safe default');
  assert.equal(share.share(null), null);
  assert.equal(share.share(undefined), null);
  const broken = delivered(); Object.defineProperty(broken, 'phone', { get() { throw new Error('unreadable'); } });
  assert.equal(share.share(broken), null, 'a problem while working it out means no button, never a broken page');
  assert.ok(share.share(delivered({ flow_status: undefined })), 'an older order delivered before the payment flow works too');
  assert.ok(share.share(delivered({ status: 'Completed', flow_status: 'Delivered' })), 'the payment-flow status counts');
  assert.ok(share.share(delivered({ review_requested: true })), 'still offered after an email was sent: the artist may want to ask again on WhatsApp');
  assert.equal(share.isDelivered(delivered()), true);
  assert.equal(share.isDelivered(delivered({ status: 'Shipped', flow_status: 'Shipped' })), false);
});

// ---------------------------------------------------------------- the real page and route
function reset(rows) {
  mongo.reset();
  mongo.seed('orders', (rows || []).map((r) => Object.assign({ _id: r.id }, r)));
  mail.length = 0;
}
const orders = async () => {
  const r = await call('GET /admin/orders', { session: ADMIN, query: {}, locals: { settings: { site_name: 'KKA' }, siteUrl: SITE } });
  assert.equal(r.rendered.view, 'admin/orders');
  const by = {}; r.rendered.data.orders.forEach((o) => { by[o.id] = o; });
  return by;
};
const mark = (id) => call('POST /admin/orders/:id/review-whatsapp', { params: { id }, session: ADMIN, body: {}, locals: { settings: { site_name: 'KKA' }, siteUrl: SITE } });
const row = (id) => mongo.all('orders').find((o) => String(o._id) === id);

test('the Orders page gives each delivered customer their own message, and the others nothing', async () => {
  reset([delivered(), delivered({ id: 'o2', order_code: 'KKA-100002-BBBBB', name: 'Ravi Kumar', phone: '9876500003', review_requested: true }),
    delivered({ id: 'o3', order_code: 'KKA-100003-CCCCC', status: 'Shipped', flow_status: 'Shipped' }), delivered({ id: 'o4', order_code: 'KKA-100004-DDDDD', phone: '' }),
    delivered({ id: 'o5', order_code: 'KKA-100005-EEEEE', status: 'Cancelled', flow_status: 'Order Cancelled' })]);
  const by = await orders();
  assert.ok(by.o1._waReview.url.startsWith('https://wa.me/919876500002?text='));
  assert.ok(by.o2._waReview.url.startsWith('https://wa.me/919876500003?text='), 'also when an email request was already sent');
  assert.ok(sentText(by.o1._waReview).includes('(order KKA-100001-AAAAA)') && sentText(by.o1._waReview).includes('Hi Meera,'));
  assert.ok(sentText(by.o2._waReview).includes('(order KKA-100002-BBBBB)') && sentText(by.o2._waReview).includes('Hi Ravi,'));
  assert.ok(sentText(by.o1._waReview).includes('tap Track Order, enter that Order ID with your phone number, and tap Leave a review. - KKA'), 'how to reach the review button, and the shop name from Settings');
  assert.equal(by.o1._waReview.text.includes('Hi Meera'), true);
  for (const id of ['o1', 'o2']) assert.equal(hasAddress(by[id]._waReview.text), false, id + ': no web address in the message');
  for (const id of ['o3', 'o4', 'o5']) assert.equal(by[id]._waReview, null, id + ' shows no button');
});

test('the message does not depend on the website address setting, and never shows it', async () => {
  reset([delivered()]);
  const a = await call('GET /admin/orders', { session: ADMIN, query: {}, locals: { settings: { site_name: 'KKA' }, siteUrl: 'https://www.kishorkannaarts.example' } });
  const b = await call('GET /admin/orders', { session: ADMIN, query: {}, locals: { settings: { site_name: 'KKA' } } });
  assert.ok(a.rendered.data.orders[0]._waReview, 'a button, whatever the setting says');
  assert.equal(a.rendered.data.orders[0]._waReview.text, b.rendered.data.orders[0]._waReview.text);
  assert.equal(a.rendered.data.orders[0]._waReview.text.includes('kishorkannaarts'), false);
});

test('tapping the button marks the order as asked, once, and it leaves the "ask for a review" list', async () => {
  reset([delivered(), delivered({ id: 'o2', order_code: 'KKA-100002-BBBBB' })]);
  assert.equal(dashboard.toReview(row('o1')), true, 'before: on the list');
  const r = await mark('o1');
  assert.deepEqual(r.json, { ok: true });
  assert.equal(row('o1').review_requested, true);
  assert.equal(row('o1').review_requested_via, 'whatsapp');
  assert.ok(!Number.isNaN(Date.parse(row('o1').review_requested_at)), 'when it was asked');
  assert.equal(dashboard.toReview(row('o1')), false, 'after: off the list');
  assert.equal(dashboard.toReview(row('o2')), true, 'another order is not touched');
  assert.equal(row('o2').review_requested, undefined);
  const when = row('o1').review_requested_at;
  await mark('o1');
  assert.equal(row('o1').review_requested_at, when, 'a second tap changes nothing');
  assert.equal(mail.length, 0, 'the website sent nothing');
});

test('an order that was already asked by email is left exactly as it is', async () => {
  reset([delivered({ review_requested: true, auto_review_invite_at: '2026-12-10T10:00:00.000Z' })]);
  const r = await mark('o1');
  assert.deepEqual(r.json, { ok: true });
  assert.equal(row('o1').review_requested_via, undefined, 'it was not asked on WhatsApp by this tap');
  assert.equal(row('o1').review_requested_at, undefined);
  assert.equal(row('o1').auto_review_invite_at, '2026-12-10T10:00:00.000Z');
});

test('nothing is marked when there was no message to send', async () => {
  reset([delivered({ id: 'a1', phone: '' }), delivered({ id: 'a2', status: 'Shipped', flow_status: 'Shipped' }), delivered({ id: 'a3', status: 'Cancelled', flow_status: 'Order Cancelled' })]);
  for (const id of ['a1', 'a2', 'a3']) {
    const r = await mark(id);
    assert.equal(r.status, 404, id);
    assert.deepEqual(r.json, { ok: false });
    assert.equal(row(id).review_requested, undefined, id + ' is not marked');
  }
  const gone = await mark('nope');
  assert.equal(gone.status, 404);
  assert.equal(mongo.all('orders').length, 3, 'and nothing was added');
});

test('looking at the Orders page sends nothing and changes nothing', async () => {
  reset([delivered()]);
  const before = JSON.stringify(mongo.all('orders'));
  await orders();
  assert.equal(JSON.stringify(mongo.all('orders')), before);
  assert.equal(mail.length, 0);
});

// ---------------------------------------------------------------- the pages themselves
test('the button opens WhatsApp in a new tab and carries what the page script needs', () => {
  const list = read('views/admin/orders.ejs');
  assert.deepEqual(ejsProblems(list), []);
  assert.equal((list.match(/💬 Ask for a review on WhatsApp<\/a>/g) || []).length, 1, 'once');
  const m = /<% if \(o\._waReview\) \{ %>(<a [\s\S]*?)>💬 Ask for a review on WhatsApp<\/a><% \} %>/.exec(list);
  assert.ok(m, 'the button, shown only when there is a message');
  assert.match(m[1], /target="_blank" rel="noopener" href="<%= o\._waReview\.url %>"/);
  assert.match(m[1], /data-review-wa="<%= o\.id %>"/);
  assert.match(m[1], /data-csrf="<%= csrfToken %>"/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(m[0]), false, 'the admin look (and its dark mode) decides the colours');
  assert.equal(/<%-\s*o\._waReview/.test(list), false, 'the link is always written as text');
  assert.equal(/\sonclick=/i.test(m[0]), false, 'no inline handler: the site security settings block those');
});

test('the page script tells the website, safely, and swaps the email button on success only', () => {
  const list = read('views/admin/orders.ejs');
  const script = list.slice(list.lastIndexOf('<script>'));
  assert.equal((list.match(/<script>/g) || []).length, 1, 'one inline script, as before');
  assert.match(script, /closest\('a\[data-review-wa\]'\)/);
  assert.match(script, /'\/admin\/orders\/' \+ encodeURIComponent\(a\.getAttribute\('data-review-wa'\)\) \+ '\/review-whatsapp'/);
  assert.match(script, /method: 'POST', credentials: 'same-origin', keepalive: true, headers: \{ 'X-CSRF-Token': a\.getAttribute\('data-csrf'\) \|\| '' \}/);
  assert.match(script, /if \(!r\.ok\) return;/, 'nothing changes on screen unless the website accepted it');
  assert.match(script, /form\[action\$="\/review-request"\] button\.btn/, 'the card\'s email button is the one swapped (not the one in the More actions menu)');
  assert.match(script, /Review requested \\u2713/);
  assert.match(script, /if \(note && note\.tagName === 'SMALL'\) note\.textContent = /, 'only a real note line is changed, never something else');
  assert.match(script, /note\.textContent = 'You already asked for a review\.'/, 'the line under the button says the same as after a refresh');
  assert.ok(list.includes("note: 'You already asked for a review.'"), 'and that is the words the page itself uses');
  assert.match(script, /\.catch\(function \(\) \{/, 'a failed request never blocks or breaks the page');
  assert.equal(/preventDefault/.test(script.slice(script.indexOf('data-review-wa'))), false, 'the link is never stopped: WhatsApp always opens');
  new Function(script.replace(/^<script>/, '').replace(/<\/script>[\s\S]*$/, ''));   // the script is valid JavaScript
});

test('the route is for the signed-in admin only, and the helper only writes a chat link', () => {
  const route = read('routes/admin/orders.js');
  assert.match(route, /app\.post\('\/admin\/orders\/:id\/review-whatsapp', requireAdmin, ah\(/);
  assert.match(route, /_waReview: reviewShare\.share\(o, res\.locals\.settings\.site_name\)/);
  assert.match(route, /if \(!order \|\| !reviewShare\.share\(order, s\.site_name\)\) return res\.status\(404\)\.json\(\{ ok: false \}\);/);
  const block = route.slice(route.indexOf("app.post('/admin/orders/:id/review-whatsapp'"), route.indexOf("// ---- Send Finished Artwork"));
  assert.equal(/sendMail|notifyOrder|sendEvent|notifier/.test(block), false, 'marking sends nothing');
  assert.match(block, /audit\.log\(req, 'order\.review_requested', 'order', req\.params\.id, \{ via: 'whatsapp' \}\)/);
  const svc = read('services/review-share.js');
  assert.match(svc, /require\('\.\.\/whatsapp'\)/);
  assert.equal(/fetch\(|sendMail|sendTemplate|sendEvent|notifier|require\('\.\.\/db'\)|updateOne|insertOne|\$set/.test(svc), false, 'it sends and saves nothing');
});
