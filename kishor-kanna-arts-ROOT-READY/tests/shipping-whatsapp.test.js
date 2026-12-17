// "Send tracking details" for a parcel that is on its way (services/shipping-share.js).
//   * the message goes to the customer's own number and holds the courier, the tracking number, the courier's tracking link
//     (when one was entered) and the customer's private Track Order link
//   * it is offered only while it is TRUE: shipped (not delivered, not cancelled), something to track, and a phone number
//   * only a normal web address is ever put in the message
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
const trackLink = require('../services/track-link');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const URL = 'https://shop.test/track/KKA-100001-AAAAA/0123456789abcdef0123456789abcdef';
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
test('the message goes to the customer, uses the first name, and holds the courier, number, tracking link and their Track Order link', () => {
  const s = share.share(shipped(), URL, 'Kishor Kanna Arts');
  assert.ok(s.url.startsWith('https://wa.me/919876500002?text='), 'their own number, country code added');
  assert.equal(sentText(s), 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! Courier: Delhivery. Tracking number: 1234567890. ' +
    'Track your parcel: https://www.delhivery.com/track/package/1234567890 You can also see your order here: ' + URL + ' - Kishor Kanna Arts');
  assert.equal(s.text, sentText(s), 'the preview is exactly what will be typed into WhatsApp');
});

test('only what was entered is written: nothing is left blank or made up', () => {
  const onlyNumber = sentText(share.share(shipped({ courier_name: '', tracking_url: '' }), URL, 'KKA'));
  assert.equal(onlyNumber, 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! Tracking number: 1234567890. You can also see your order here: ' + URL + ' - KKA');
  const onlyLink = sentText(share.share(shipped({ courier_name: '', tracking_number: '' }), URL, 'KKA'));
  assert.equal(onlyLink, 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! Track your parcel: https://www.delhivery.com/track/package/1234567890 You can also see your order here: ' + URL + ' - KKA');
  assert.equal(/Courier:|Tracking number:/.test(onlyLink), false);
  const noLink = sentText(share.share(shipped({ tracking_url: undefined }), URL, 'KKA'));
  assert.equal(noLink.includes('Track your parcel'), false);
  assert.ok(noLink.includes('Courier: Delhivery. Tracking number: 1234567890. You can also'));
});

test('spaces, new lines and very long entries are tidied', () => {
  const t = sentText(share.share(shipped({ courier_name: '  Blue\n Dart   Express ', tracking_number: ' 12 34\t56 ' }), URL, 'KKA'));
  assert.ok(t.includes('Courier: Blue Dart Express. Tracking number: 12 34 56.'), t);
  assert.equal(/[\n\r\t]/.test(t), false, 'one tidy line');
  const long = sentText(share.share(shipped({ courier_name: 'C'.repeat(500), tracking_number: '9'.repeat(500) }), URL, 'KKA'));
  assert.ok(long.includes('Courier: ' + 'C'.repeat(60) + '.') && !long.includes('C'.repeat(61)), 'courier capped at 60');
  assert.ok(long.includes('Tracking number: ' + '9'.repeat(80) + '.') && !long.includes('9'.repeat(81)), 'tracking number capped at 80');
});

test('only a normal web address is ever put in the message', () => {
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'ftp://files.test/x', 'data:text/html,hi', 'www.delhivery.com/x', 'not a link', 'http://a b.test', 'https://', '//evil.test/x']) {
    const s = share.share(shipped({ tracking_url: bad }), URL, 'KKA');
    assert.equal(sentText(s).includes('Track your parcel'), false, JSON.stringify(bad) + ' is left out');
    assert.equal(sentText(s).toLowerCase().includes('javascript:'), false);
    assert.ok(sentText(s).includes('Tracking number: 1234567890'), 'the rest of the message still works');
  }
  assert.equal(share.share(shipped({ tracking_number: '', tracking_url: 'javascript:alert(1)' }), URL, 'KKA'), null, 'a bad link alone is nothing to share');
  assert.ok(sentText(share.share(shipped({ tracking_url: 'http://courier.test/t?id=1&x=2' }), URL)).includes('Track your parcel: http://courier.test/t?id=1&x=2'), 'plain http works too');
  assert.ok(sentText(share.share(shipped({ tracking_url: ' https://courier.test/t?id=1 ' }), URL)).includes('Track your parcel: https://courier.test/t?id=1 You'), 'spaces around it are removed');
  assert.equal(sentText(share.share(shipped({ tracking_url: 'https://courier.test/' + 'a'.repeat(700) }), URL)).includes('Track your parcel'), false, 'an over-long address is left out, not cut in half');
});

test('names and numbers are written safely, and other countries work', () => {
  assert.equal(share.share(shipped({ name: '' }), URL).text.startsWith('Hi there, '), true);
  assert.equal(share.share(shipped({ name: null }), URL).text.startsWith('Hi there, '), true);
  assert.equal(share.share(shipped({ name: '  Ravi   Kumar ' }), URL).text.startsWith('Hi Ravi, '), true);
  const odd = share.share(shipped({ name: 'Tom&Jerry#1?x=2 Kumar', courier_name: 'A&B #1' }), URL);
  assert.equal(odd.url.split('?text=').length, 2, 'one text value, nothing can break out of it');
  assert.equal(/[&#]/.test(odd.url.split('?text=')[1]), false, '& and # are written safely, so they cannot cut the message short');
  assert.equal(sentText(odd).startsWith('Hi Tom&Jerry#1?x=2, '), true);
  assert.ok(sentText(odd).includes('Courier: A&B #1.'));
  assert.ok(share.share(shipped({ phone: '+44 7911 123456' }), URL).url.startsWith('https://wa.me/447911123456?text='));
  assert.ok(share.share(shipped({ phone: '098765 00002' }), URL).url.startsWith('https://wa.me/919876500002?text='));
  assert.equal(share.share(shipped(), URL).text.endsWith(' - Kishor Kanna Arts'), true, 'the shop name has a safe default');
  assert.equal(share.share(shipped(), URL, '  ').text.endsWith(' - Kishor Kanna Arts'), true);
  assert.equal(share.share(shipped(), URL, 'My Shop').text.endsWith(' - My Shop'), true);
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
  for (const [why, over] of cases) assert.equal(share.share(shipped(over), URL, 'KKA'), null, why);
  assert.equal(share.share(null, URL), null);
  assert.equal(share.share(undefined, URL), null);
  const broken = shipped(); Object.defineProperty(broken, 'phone', { get() { throw new Error('unreadable'); } });
  assert.equal(share.share(broken, URL), null, 'a problem while working it out means no button, never a broken page');
  assert.equal(share.share(shipped(), ''), null, 'no link, no message');
  assert.equal(share.share(shipped(), undefined), null);
  assert.ok(share.share(shipped({ flow_status: undefined }), URL), 'an older order shipped before the payment flow works too');
  assert.ok(share.share(shipped({ status: 'Shipped', flow_status: 'Shipped' }), URL));
  assert.ok(share.share(shipped({ status: 'Completed', flow_status: 'Shipped' }), URL), 'the payment-flow status counts');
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
const linkOf = (text) => /https:\/\/shop\.test\/track\/[^\s]+/.exec(text)[0];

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
  for (const id of ['o3', 'o4', 'o5', 'o6']) assert.equal(by[id]._waShip, null, id + ' shows no button');
});

test('the link in the message opens that customer\'s order, and only theirs', async () => {
  reset([shipped(), shipped({ id: 'o2', order_code: 'KKA-100002-BBBBB' })]);
  const by = await orders();
  const url = linkOf(by.o1._waShip.text);
  assert.equal(url, 'https://shop.test/track/KKA-100001-AAAAA/' + trackLink.tokenFor({ id: 'o1', order_code: 'KKA-100001-AAAAA' }));
  const opened = await call('GET /track/:code/:token', { params: { code: 'KKA-100001-AAAAA', token: url.split('/').pop() } });
  assert.equal(opened.rendered.data.order.order_code, 'KKA-100001-AAAAA');
  assert.notEqual(linkOf(by.o2._waShip.text), url, 'another order, another link');
  const wrong = await call('GET /track/:code/:token', { params: { code: 'KKA-100002-BBBBB', token: url.split('/').pop() } });
  assert.notEqual(wrong.rendered.data.order && wrong.rendered.data.order.order_code, 'KKA-100002-BBBBB', 'one customer\'s link never opens another\'s order');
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

test('the route asks the one helper with the private Track link and the shop name; the helper only writes a link', () => {
  assert.match(read('routes/admin/orders.js'), /_waShip: shippingShare\.share\(o, trackLink\.urlFor\(o, siteBase\), res\.locals\.settings\.site_name\)/);
  const svc = read('services/shipping-share.js');
  assert.match(svc, /require\('\.\.\/whatsapp'\)/);
  assert.equal(/fetch\(|sendMail|sendTemplate|sendEvent|notifier|require\('\.\.\/db'\)|updateOne|insertOne|\$set/.test(svc), false, 'it sends and saves nothing');
});
