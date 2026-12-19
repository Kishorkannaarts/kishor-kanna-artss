// "Send tracking details" for a parcel that is on its way (services/shipping-share.js).
//   * the message goes to the customer's own number and holds the courier and the tracking number (when entered), and tells them how to
//     follow the parcel: open the website, tap Track Order, enter the Order ID with their phone number. No web address is written in it
//   * it is offered only while it is TRUE: shipped (not delivered, not cancelled), something to track, and a phone number
//   * a tracking link counts only when it is a normal web address, and the Track Order page then shows it as a button
//   * the website sends nothing by itself: it is a link the artist opens from their own WhatsApp
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/orders', 'routes/admin/orders']);
const { mongo, call, mail, ADMIN } = H;
const share = require('../services/shipping-share');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// Nothing in a message to a customer may look like a web address (a long link looks like a scam to many people).
const hasAddress = (text) => /https?:|www\.|:\/\/|\.(com|in|org|net|app)\b|onrender|\/track\//i.test(text);
const HOW = 'To follow your parcel, open the KKA website, tap Track Order, and enter that Order ID with your phone number. - KKA';
const SHIPPED = { id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: '', status: 'Shipped', flow_status: 'Shipped',
  courier_name: 'Delhivery', tracking_number: '1234567890', tracking_url: 'https://www.delhivery.com/track/package/1234567890' };
const shipped = (over) => Object.assign({}, SHIPPED, over || {});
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
test('the message goes to the customer, uses the first name, holds the courier and number, says how to follow the parcel, and has no web address', () => {
  const s = share.share(shipped(), 'Kishor Kanna Arts');
  assert.ok(s.url.startsWith('https://wa.me/919876500002?text='), 'their own number, country code added');
  assert.equal(sentText(s), 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! Courier: Delhivery. Tracking number: 1234567890. ' +
    'To follow your parcel, open the Kishor Kanna Arts website, tap Track Order, and enter that Order ID with your phone number. - Kishor Kanna Arts');
  assert.equal(s.text, sentText(s), 'the preview is exactly what will be typed into WhatsApp');
  assert.equal(hasAddress(s.text), false, 'no link in the message, not even the courier\'s own');
  assert.equal(s.text.includes('delhivery.com'), false);
});

test('only what was entered is written: nothing is left blank or made up', () => {
  const onlyNumber = sentText(share.share(shipped({ courier_name: '', tracking_url: '' }), 'KKA'));
  assert.equal(onlyNumber, 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! Tracking number: 1234567890. ' + HOW);
  const onlyLink = sentText(share.share(shipped({ courier_name: '', tracking_number: '' }), 'KKA'));
  assert.equal(onlyLink, 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! ' + HOW);
  assert.equal(/Courier:|Tracking number:/.test(onlyLink), false);
  assert.equal(hasAddress(onlyLink), false, 'a tracking link entered by the artist is shown by the Track Order page, never written here');
  const noLink = sentText(share.share(shipped({ tracking_url: undefined }), 'KKA'));
  assert.ok(noLink.includes('Courier: Delhivery. Tracking number: 1234567890. To follow your parcel'));
});

test('spaces, new lines and very long entries are tidied', () => {
  const t = sentText(share.share(shipped({ courier_name: '  Blue\n Dart   Express ', tracking_number: ' 12 34\t56 ' }), 'KKA'));
  assert.ok(t.includes('Courier: Blue Dart Express. Tracking number: 12 34 56.'), t);
  assert.equal(/[\n\r\t]/.test(t), false, 'one tidy line');
  const long = sentText(share.share(shipped({ courier_name: 'C'.repeat(500), tracking_number: '9'.repeat(500) }), 'KKA'));
  assert.ok(long.includes('Courier: ' + 'C'.repeat(60) + '.') && !long.includes('C'.repeat(61)), 'courier capped at 60');
  assert.ok(long.includes('Tracking number: ' + '9'.repeat(80) + '.') && !long.includes('9'.repeat(81)), 'tracking number capped at 80');
});

test('a tracking link is never written in the message, and only a normal web address counts as something to share', () => {
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'ftp://files.test/x', 'data:text/html,hi', 'www.delhivery.com/x', 'not a link', 'http://a b.test', 'https://', '//evil.test/x']) {
    const s = share.share(shipped({ tracking_url: bad }), 'KKA');
    assert.equal(sentText(s).toLowerCase().includes('javascript:'), false, JSON.stringify(bad));
    assert.equal(hasAddress(sentText(s)), false, JSON.stringify(bad) + ' is not in the message');
    assert.ok(sentText(s).includes('Tracking number: 1234567890'), 'the rest of the message still works');
  }
  assert.equal(share.share(shipped({ tracking_number: '', tracking_url: 'javascript:alert(1)' }), 'KKA'), null, 'a bad link alone is nothing to share');
  assert.equal(share.share(shipped({ tracking_number: '', tracking_url: 'not a link' }), 'KKA'), null);
  assert.equal(share.share(shipped({ tracking_number: '', tracking_url: 'https://courier.test/' + 'a'.repeat(700) }), 'KKA'), null, 'an over-long address does not count');
  for (const good of ['http://courier.test/t?id=1&x=2', ' https://courier.test/t?id=1 ']) {
    const s = share.share(shipped({ courier_name: '', tracking_number: '', tracking_url: good }), 'KKA');
    assert.ok(s, 'a normal address alone is something to share: ' + good);
    assert.equal(s.text.includes('courier.test'), false, 'but it is shown by the Track Order page, not written in the message');
  }
});

test('names and numbers are written safely, and other countries work', () => {
  assert.equal(share.share(shipped({ name: '' })).text.startsWith('Hi there, '), true);
  assert.equal(share.share(shipped({ name: null })).text.startsWith('Hi there, '), true);
  assert.equal(share.share(shipped({ name: '  Ravi   Kumar ' })).text.startsWith('Hi Ravi, '), true);
  const odd = share.share(shipped({ name: 'Tom&Jerry#1?x=2 Kumar', courier_name: 'A&B #1' }));
  assert.equal(odd.url.split('?text=').length, 2, 'one text value, nothing can break out of it');
  assert.equal(/[&#]/.test(odd.url.split('?text=')[1]), false, '& and # are written safely, so they cannot cut the message short');
  assert.equal(sentText(odd).startsWith('Hi Tom&Jerry#1?x=2, '), true);
  assert.ok(sentText(odd).includes('Courier: A&B #1.'));
  assert.ok(share.share(shipped({ phone: '+44 7911 123456' })).url.startsWith('https://wa.me/447911123456?text='));
  assert.ok(share.share(shipped({ phone: '098765 00002' })).url.startsWith('https://wa.me/919876500002?text='));
  assert.equal(share.share(shipped()).text.endsWith(' - Kishor Kanna Arts'), true, 'the shop name has a safe default');
  assert.equal(share.share(shipped(), '  ').text.endsWith(' - Kishor Kanna Arts'), true);
  assert.equal(share.share(shipped(), 'My Shop').text.endsWith(' - My Shop'), true);
});

// ---------------------------------------------------------------- when it is offered
test('it is offered only while it is true', () => {
  const cases = [
    ['not shipped yet: packing', { status: 'Packing', flow_status: 'Packing' }], ['fully paid', { status: 'Completed', flow_status: 'Fully Paid' }],
    ['in production', { status: 'In Progress', flow_status: 'Artwork in Production' }],
    ['already delivered', { status: 'Delivered', flow_status: 'Delivered' }], ['delivered (older order)', { status: 'Delivered', flow_status: undefined }],
    ['delivered in the payment flow only', { flow_status: 'Delivered' }],
    ['cancelled', { status: 'Cancelled' }], ['cancelled in the payment flow', { flow_status: 'Order Cancelled' }],
    ['nothing to track', { tracking_number: '', tracking_url: '' }], ['nothing to track (missing)', { tracking_number: undefined, tracking_url: undefined }],
    ['only spaces', { tracking_number: '   ', tracking_url: '  ' }],
    ['no phone', { phone: '' }], ['junk phone', { phone: 'n/a' }], ['phone missing', { phone: undefined }]
  ];
  for (const [why, over] of cases) assert.equal(share.share(shipped(over), 'KKA'), null, why);
  assert.equal(share.share(null), null);
  assert.equal(share.share(undefined), null);
  const broken = shipped(); Object.defineProperty(broken, 'phone', { get() { throw new Error('unreadable'); } });
  assert.equal(share.share(broken), null, 'a problem while working it out means no button, never a broken page');
  assert.ok(share.share(shipped()), 'it needs no website address: nothing about a link can stop it');
  assert.ok(share.share(shipped({ flow_status: undefined })), 'an older order shipped before the payment flow works too');
  assert.ok(share.share(shipped({ status: 'Shipped', flow_status: 'Shipped' })));
  assert.ok(share.share(shipped({ status: 'Completed', flow_status: 'Shipped' })), 'the payment-flow status counts');
  assert.equal(share.isShipped(shipped()), true);
  assert.equal(share.isShipped(shipped({ status: 'Delivered' })), false);
});

// ---------------------------------------------------------------- the real page
function reset(rows) {
  mongo.reset();
  mongo.seed('orders', (rows || []).map((r) => Object.assign({ _id: r.id }, r)));
  mail.length = 0;
}
const orders = async () => {
  const r = await call('GET /admin/orders', { session: ADMIN, query: {}, locals: { settings: { site_name: 'KKA' } } });
  assert.equal(r.rendered.view, 'admin/orders');
  const by = {}; r.rendered.data.orders.forEach((o) => { by[o.id] = o; });
  return by;
};

test('the Orders page gives each shipped customer their own message, and the others nothing', async () => {
  reset([shipped(), shipped({ id: 'o2', order_code: 'KKA-100002-BBBBB', name: 'Ravi Kumar', phone: '9876500003', courier_name: 'India Post', tracking_number: 'EE123IN', tracking_url: '' }),
    shipped({ id: 'o3', order_code: 'KKA-100003-CCCCC', status: 'Delivered', flow_status: 'Delivered' }), shipped({ id: 'o4', order_code: 'KKA-100004-DDDDD', status: 'Packing', flow_status: 'Packing' }),
    shipped({ id: 'o5', order_code: 'KKA-100005-EEEEE', phone: '' }), shipped({ id: 'o6', order_code: 'KKA-100006-FFFFF', tracking_number: '', tracking_url: '' })]);
  const by = await orders();
  assert.ok(by.o1._waShip.url.startsWith('https://wa.me/919876500002?text='));
  assert.ok(by.o2._waShip.url.startsWith('https://wa.me/919876500003?text='));
  assert.ok(sentText(by.o1._waShip).includes('KKA-100001-AAAAA') && sentText(by.o1._waShip).includes('Delhivery'), 'each card has its own details');
  assert.ok(sentText(by.o2._waShip).includes('KKA-100002-BBBBB') && sentText(by.o2._waShip).includes('India Post') && sentText(by.o2._waShip).includes('EE123IN'));
  assert.equal(sentText(by.o2._waShip).includes('Delhivery'), false);
  assert.ok(sentText(by.o1._waShip).endsWith(' - KKA'), 'the shop name from Settings');
  for (const id of ['o1', 'o2']) assert.equal(hasAddress(by[id]._waShip.text), false, id + ': no web address in the message');
  for (const id of ['o3', 'o4', 'o5', 'o6']) assert.equal(by[id]._waShip, null, id + ' shows no button');
});

test('the steps in the message open that customer\'s order, with the courier button, and only for them', async () => {
  reset([shipped(), shipped({ id: 'o2', order_code: 'KKA-100002-BBBBB', name: 'Ravi Kumar', phone: '9876500003', tracking_url: 'https://www.bluedart.com/x' })]);
  const by = await orders();
  const code = /order (KKA-\d{6}-[A-Z0-9]{5})/.exec(by.o1._waShip.text)[1];
  assert.equal(code, 'KKA-100001-AAAAA');
  const opened = await call('POST /track-order', { body: { order_code: code, phone: '9876500002' } });
  assert.equal(opened.rendered.data.order.order_code, 'KKA-100001-AAAAA', 'Track Order, the Order ID from the message and their phone number open the order');
  const step = opened.rendered.data.journey.steps[6];
  assert.equal(step.key, 'shipped');
  assert.equal(step.action.label, 'Track your parcel');
  assert.equal(step.action.href, 'https://www.delhivery.com/track/package/1234567890', 'the courier\'s tracking page is one tap away on that page');
  const wrong = await call('POST /track-order', { body: { order_code: code, phone: '9876500003' } });
  assert.ok(!wrong.rendered.data.order, 'another customer\'s phone number never opens this order');
});

test('looking at the page sends nothing and changes nothing', async () => {
  reset([shipped()]);
  const before = JSON.stringify(mongo.all('orders'));
  await orders();
  assert.equal(JSON.stringify(mongo.all('orders')), before);
  assert.equal(mail.length, 0);
});

// ---------------------------------------------------------------- the pages themselves
test('the button is on the Orders card, opens WhatsApp in a new tab, and has no colours of its own', () => {
  const list = read('views/admin/orders.ejs');
  assert.deepEqual(ejsProblems(list), []);
  assert.equal((list.match(/Send tracking details/g) || []).length, 1, 'once');
  const m = /<% if \(o\._waShip\) \{ %><a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="<%= o\._waShip\.url %>"[^>]*>💬 Send tracking details<\/a><% \} %>/.exec(list);
  assert.ok(m, 'the button, shown only when there is a message');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(m[0]), false, 'the admin look (and its dark mode) decides the colours');
  assert.equal(/<%-\s*o\._waShip/.test(list), false, 'the link is always written as text');
  const contact = list.slice(list.indexOf('class="oc-contact"'));
  assert.ok(contact.indexOf('_waShip') > 0 && contact.indexOf('_waShip') < contact.indexOf('</div>'), 'in the same row as the other message buttons');
});

test('the route asks the one helper with the shop name; the helper only writes a chat link', () => {
  assert.match(read('routes/admin/orders.js'), /_waShip: shippingShare\.share\(o, res\.locals\.settings\.site_name, arrivalText\(res\.locals\.pricingCfg, o, arrival\.shippedAtMs\(o\)\)\)/);
  const svc = read('services/shipping-share.js');
  assert.match(svc, /require\('\.\.\/whatsapp'\)/);
  assert.equal(/fetch\(|sendMail|sendTemplate|sendEvent|notifier|require\('\.\.\/db'\)|updateOne|insertOne|\$set/.test(svc), false, 'it sends and saves nothing');
  assert.equal(/track-link|trackUrl/.test(svc), false, 'and builds no link at all');
});
