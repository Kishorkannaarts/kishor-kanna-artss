// "Send on WhatsApp" for an artwork that is waiting for the customer's approval (services/artwork-share.js).
//   * the message is ready-written, goes to the customer's own number and tells them how to open the order on the website (no web address in it)
//   * it is offered only while it is TRUE: a photo was sent, not approved, no change is waiting, not cancelled, and there is a phone number
//   * the steps in the message (Track Order, Order ID, phone number) really open that customer's order, and the page shows the message before anyone presses Send
//   * the website sends nothing by itself: it is a link the artist opens from their own WhatsApp
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/orders', 'routes/admin/orders', 'routes/admin/payflow']);
const { mongo, call, mail, ADMIN } = H;
const share = require('../services/artwork-share');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const FINAL = 'https://res.cloudinary.com/x/image/upload/v1/final.jpg';
// Nothing in a message to a customer may look like a web address (a long link looks like a scam to many people).
const hasAddress = (text) => /https?:|www\.|:\/\/|\.(com|in|org|net|app)\b|onrender|\/track\//i.test(text);
const WAITING = { id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: '', status: 'Artwork Sent - Awaiting Confirmation',
  flow_status: 'Artwork Completed', final_artwork_image: FINAL, customer_confirmed: false };
const waiting = (over) => Object.assign({}, WAITING, over || {});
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
test('the message goes to the customer, uses the first name only, says how to open the order, and holds no web address', () => {
  const s = share.share(waiting(), 'Kishor Kanna Arts');
  assert.ok(s.url.startsWith('https://wa.me/919876500002?text='), 'their own number, country code added');
  assert.equal(sentText(s), 'Hi Meera, your artwork for order KKA-100001-AAAAA is ready! To see it and approve it (or ask for a small change), open the Kishor Kanna Arts website, tap Track Order, and enter that Order ID with your phone number. - Kishor Kanna Arts');
  assert.equal(s.text, sentText(s), 'the preview is exactly what will be typed into WhatsApp');
  assert.equal(hasAddress(s.text), false, 'no link in the message');
  assert.equal(hasAddress(sentText(share.share(waiting(), 'My Shop'))), false);
});

test('names and numbers are written safely, and other countries work', () => {
  assert.equal(share.share(waiting({ name: '' })).text.startsWith('Hi there, '), true);
  assert.equal(share.share(waiting({ name: null })).text.startsWith('Hi there, '), true);
  assert.equal(share.share(waiting({ name: '  Ravi   Kumar ' })).text.startsWith('Hi Ravi, '), true);
  const odd = share.share(waiting({ name: 'Tom&Jerry#1?x=2 Kumar' }));
  assert.equal(odd.url.split('?text=').length, 2, 'one text value, nothing can break out of it');
  assert.equal(/[&#]/.test(odd.url.split('?text=')[1]), false, '& and # in a name are written safely, so they cannot cut the message short');
  assert.equal(sentText(odd).startsWith('Hi Tom&Jerry#1?x=2, '), true, 'and WhatsApp shows the name exactly as typed');
  assert.equal(sentText(share.share(waiting({ name: 'D\'Souza' }))).startsWith('Hi D\'Souza, '), true);
  assert.ok(share.share(waiting({ phone: '+44 7911 123456' })).url.startsWith('https://wa.me/447911123456?text='));
  assert.ok(share.share(waiting({ phone: '098765 00002' })).url.startsWith('https://wa.me/919876500002?text='));
  assert.equal(share.share(waiting()).text.endsWith(' - Kishor Kanna Arts'), true, 'the shop name has a safe default');
  assert.equal(share.share(waiting()).text.includes('open the Kishor Kanna Arts website'), true, 'and it is used in the words too');
  assert.equal(share.share(waiting(), 'My Shop').text.endsWith(' - My Shop'), true);
});

test('it is offered only while it is true', () => {
  const cases = [
    ['no photo sent yet', { final_artwork_image: '' }], ['no photo (missing)', { final_artwork_image: undefined }],
    ['already approved', { customer_confirmed: true }], ['a change is waiting for a new photo', { revision_pending: true }],
    ['cancelled', { status: 'Cancelled' }], ['cancelled in the payment flow', { flow_status: 'Order Cancelled' }],
    ['no phone', { phone: '' }], ['junk phone', { phone: 'n/a' }], ['phone missing', { phone: undefined }]
  ];
  for (const [why, over] of cases) assert.equal(share.share(waiting(over), 'KKA'), null, why);
  assert.equal(share.share(null), null);
  assert.ok(share.share(waiting()), 'and it does not depend on any website address setting');
  assert.ok(share.share(waiting({ flow_status: undefined, status: 'Completed', final_artwork_image: FINAL })), 'older orders without a workflow status work too');
  assert.equal(share.waitingForApproval(waiting()), true);
  assert.equal(share.waitingForApproval(waiting({ revision_pending: false, customer_confirmed: false })), true);
});

// ---------------------------------------------------------------- the real pages
function reset(rows) {
  mongo.reset();
  mongo.seed('orders', (rows || []).map((r) => Object.assign({ _id: r.id }, r)));
  mail.length = 0;
}

test('the Send Final Artwork page shows the message and button for a customer who is waiting, and the steps in it open the right order', async () => {
  reset([waiting({ id: 'o1' })]);
  const r = await call('GET /admin/orders/:id/send-artwork', { params: { id: 'o1' }, session: ADMIN, locals: { settings: { site_name: 'KKA' } } });
  assert.equal(r.rendered.view, 'admin/send-artwork');
  const wa = r.rendered.data.wa;
  assert.ok(wa && wa.url.startsWith('https://wa.me/919876500002?text='));
  assert.equal(hasAddress(wa.text), false, 'no web address in the message');
  assert.ok(wa.text.includes('open the KKA website, tap Track Order, and enter that Order ID with your phone number'));
  // the customer does exactly what the message says: Track Order, the Order ID from the message, their phone number
  const id = /order (KKA-\d{6}-[A-Z0-9]{5})/.exec(wa.text)[1];
  const opened = await call('POST /track-order', { body: { order_code: id, phone: '9876500002' } });
  assert.equal(opened.rendered.data.order.order_code, 'KKA-100001-AAAAA', 'the steps in the message open that order');
  assert.equal(opened.rendered.data.order.final_artwork_image, FINAL);
  assert.ok(wa.text.endsWith(' - KKA'), 'the shop name from Settings');
});

test('the order workflow page shows it in the same way, and not when there is nothing true to send', async () => {
  reset([waiting({ id: 'o1' }), waiting({ id: 'o2', order_code: 'KKA-100002-BBBBB', customer_confirmed: true }), waiting({ id: 'o3', order_code: 'KKA-100003-CCCCC', final_artwork_image: '' }),
    waiting({ id: 'o4', order_code: 'KKA-100004-DDDDD', revision_pending: true }), waiting({ id: 'o5', order_code: 'KKA-100005-EEEEE', phone: '' })]);
  const flow = (id) => call('GET /admin/orders/:id/flow', { params: { id }, session: ADMIN, locals: { settings: { site_name: 'KKA' } } });
  const yes = await flow('o1');
  assert.equal(yes.rendered.view, 'admin/order-flow');
  assert.ok(yes.rendered.data.waArtwork.url.startsWith('https://wa.me/919876500002?text='));
  for (const id of ['o2', 'o3', 'o4', 'o5']) assert.equal((await flow(id)).rendered.data.waArtwork, null, id + ' shows no button');
  const page = await call('GET /admin/orders/:id/send-artwork', { params: { id: 'o2' }, session: ADMIN });
  assert.equal(page.rendered.data.wa, null, 'approved: the Send Final Artwork page shows none either');
});

test('looking at the pages sends nothing and changes nothing', async () => {
  reset([waiting({ id: 'o1' })]);
  const before = JSON.stringify(mongo.all('orders'));
  await call('GET /admin/orders/:id/send-artwork', { params: { id: 'o1' }, session: ADMIN });
  await call('GET /admin/orders/:id/flow', { params: { id: 'o1' }, session: ADMIN });
  assert.equal(JSON.stringify(mongo.all('orders')), before);
  assert.equal(mail.length, 0);
});

test('an unknown order goes back to the list, as before', async () => {
  reset([]);
  const r = await call('GET /admin/orders/:id/send-artwork', { params: { id: 'nope' }, session: ADMIN });
  assert.equal(r.redirected, '/admin/orders');
});

// ---------------------------------------------------------------- the pages themselves
test('the button opens WhatsApp in a new tab, safely, and has no colours of its own', () => {
  const partial = read('views/admin/partials/artwork-whatsapp.ejs');
  assert.deepEqual(ejsProblems(partial), []);
  assert.match(partial, /<% if \(typeof wa !== 'undefined' && wa && wa\.url\) \{ %>/, 'nothing is shown without a message');
  assert.match(partial, /target="_blank" rel="noopener" href="<%= wa\.url %>"/);
  assert.match(partial, /class="btn btn-ghost"/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(partial), false, 'the admin look (and its dark mode) decides the colours');
});

test('both pages use the button only where it belongs', () => {
  const flow = read('views/admin/order-flow.ejs'), send = read('views/admin/send-artwork.ejs');
  assert.deepEqual(ejsProblems(flow), []); assert.deepEqual(ejsProblems(send), []);
  // workflow page: inside the "Artwork Completed" step, beside "Send the artwork again", and in the waiting-for-approval branch only
  const step = flow.slice(flow.indexOf("flow === 'Artwork Completed'"), flow.indexOf("next.indexOf('Order Cancelled')"));
  assert.equal((flow.match(/artwork-whatsapp/g) || []).length, 1, 'once');
  assert.ok(step.includes("include('partials/artwork-whatsapp', { wa: typeof waArtwork !== 'undefined' ? waArtwork : null })"));
  assert.ok(step.indexOf('send-artwork') < step.indexOf('artwork-whatsapp') && step.indexOf('artwork-whatsapp') < step.indexOf('Waiting for the customer to approve'));
  assert.match(step, /You can also tell them on WhatsApp\./);
  assert.equal(/artwork-whatsapp/.test(step.slice(step.indexOf('&#10003; The customer approved'))), false, 'not after approval');
  // Send Final Artwork page: a box with the words that will be sent, shown only when there is a message
  assert.match(send, /<% if \(typeof wa !== 'undefined' && wa\) \{ %>[\s\S]*Also send it on WhatsApp[\s\S]*<%= wa\.text %>[\s\S]*include\('partials\/artwork-whatsapp', \{ wa: wa \}\)/);
  assert.ok(send.indexOf('Also send it on WhatsApp') < send.indexOf('Currently sent photo'), 'above the big photo, so nobody has to scroll past it to find the button');
  assert.ok(send.indexOf('Also send it on WhatsApp') < send.indexOf('<form class="admin-form"'));
  assert.equal(/<%-\s*wa\.text/.test(send), false, 'the words are shown as text (a name cannot add markup)');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(send), false);
  assert.match(send, /use the "Send on WhatsApp" button to message them\./, 'the no-email note points to the button');
  assert.match(send, /This emails the customer a button to their Track Order page/, 'the email carries a button, not a printed address');
});

test('both routes ask the one helper with the shop name, and the helper needs no website address', () => {
  const orders = read('routes/admin/orders.js'), flow = read('routes/admin/payflow.js');
  assert.match(orders, /artworkShare\.share\(order, res\.locals\.settings\.site_name\)/);
  assert.match(flow, /waArtwork: artworkShare\.share\(order, res\.locals\.settings && res\.locals\.settings\.site_name\)/);
  assert.equal(/track-link/.test(read('services/artwork-share.js')), false, 'the helper no longer builds any link');
  assert.match(read('services/artwork-share.js'), /require\('\.\.\/whatsapp'\)/);
  assert.equal(/fetch\(|sendMail|sendTemplate|notifier/.test(read('services/artwork-share.js')), false, 'the helper only writes a link; it sends nothing');
});
