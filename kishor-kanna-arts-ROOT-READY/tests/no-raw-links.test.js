// Customers never see a web address. A long link in an email or a message looks like a scam to many people, so:
//   * every EMAIL puts an address behind a named button ("Track my order", "Pay now", "Leave a review"): services/email-links.js
//   * the WhatsApp messages the artist taps Send on carry no address (services/artwork-share.js, shipping-share.js, review-share.js, payment-share.js)
// (Only the invoice message keeps its link on purpose: the customer has to open that page to see or save the invoice.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/orders', 'routes/admin/orders', 'routes/quotes', 'routes/account']);
const { mongo, call, mail, ADMIN, settle } = H;
const links = require('../services/email-links');
const helpers = require('../services/helpers');
const messages = require('../services/messages');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// What a customer can READ in an email: the words, not the tags. A web address in there is a printed address.
const visible = (html) => String(html).replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'")
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, ' ');   // an email address is not a web address
const ADDRESS = /https?:|www\.|:\/\/|\b[a-z0-9-]+\.(com|in|org|net|app|io|co|test|example)\b/i;
const printsAddress = (html) => ADDRESS.test(visible(html));
const buttonsIn = (html) => (String(html).match(/<a href="https?:\/\/[^"]+"[^>]*>[^<]+<\/a>/g) || []);

// The wording the site ships with (db.js): every customer email template, as written there.
function defaultTemplates() {
  const out = {};
  const re = /^\s*(tmpl_\w+):\s*(`[^`]*`|'(?:[^'\\]|\\.)*')\s*,?/gm;
  let m;
  const src = read('db.js');
  while ((m = re.exec(src))) out[m[1]] = Function('"use strict"; return ' + m[2])();
  return out;
}
const TEMPLATES = defaultTemplates();
const BODIES = Object.keys(TEMPLATES).filter((k) => /_body$/.test(k));

const DATA = {
  name: 'Meera', order_code: 'KKA-100001-AAAAA', art_type: 'Graphite Pencil Art', size: 'A4', notes: 'Please keep the smile', status: 'In Progress', amount: '500',
  reason: 'busy', courier_name: 'Delhivery', tracking_number: '1234567890', recipient_name: 'Ravi', occasion: 'Birthday', event_date: '2026-12-25',
  artwork_note: 'Hope you love it', progress_note: 'Shading is done', site_name: 'KKA',
  track_url: 'https://shop.test/track/KKA-100001-AAAAA/0123456789abcdef0123456789abcdef', payment_link: 'https://pay.test/a?x=1&y=2',
  tracking_url: 'https://courier.test/t?id=1', review_url: 'https://shop.test/about#leave-review', continue_url: 'https://shop.test/order/resume/tok',
  order_url: 'https://shop.test/order', video_url: 'https://youtu.be/abc', artwork_image: 'https://res.cloudinary.com/x/final.jpg',
  progress_image: 'https://res.cloudinary.com/x/progress.jpg'
};

// ---------------------------------------------------------------- the renderer
test('every placeholder that holds an address becomes a named button, with the same gold look as the other emails', () => {
  assert.deepEqual(Object.keys(links.LABELS).sort(), ['artwork_image', 'continue_url', 'order_url', 'payment_link', 'progress_image', 'review_url', 'track_url', 'tracking_url', 'video_url']);
  for (const [key, label] of Object.entries(links.LABELS)) {
    const html = links.renderEmailTemplate('Go: {{' + key + '}} done', DATA);
    assert.equal(html, 'Go: <a href="' + DATA[key].replace(/&/g, '&amp;') + '" style="background:#b8860b;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;margin:6px 0;">' + label + '</a> done', key);
    assert.equal(printsAddress(html), false, key + ' prints no address');
  }
  assert.equal(links.renderEmailTemplate('{{ track_url }}', DATA).includes('>Track my order</a>'), true, 'spaces inside the braces are fine, as before');
});

test('the labels are plain, different for every kind of link, and never come from an order or a customer', () => {
  const labels = Object.values(links.LABELS);
  assert.equal(new Set(labels).size, labels.length);
  for (const l of labels) assert.match(l, /^[A-Z][A-Za-z ]+$/, l);
  const html = links.renderEmailTemplate('{{track_url}}', Object.assign({}, DATA, { label: 'Click here to win', track_label: 'Free money' }));
  assert.equal(html.includes('Click here'), false);
  assert.equal(html.includes('Free money'), false);
});

test('only a normal web address becomes a button; anything else prints nothing at all', () => {
  const bad = ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,hi', 'ftp://files.test/x', '/track-order', 'www.example.com/x', 'not a link', 'http://a b.test',
    'https://', '//evil.test/x', '', '   ', null, undefined, 42, {}, [], 'https://x.test/' + 'a'.repeat(2100)];
  for (const v of bad) {
    for (const key of Object.keys(links.LABELS)) {
      const html = links.renderEmailTemplate('[{{' + key + '}}]', Object.assign({}, DATA, { [key]: v }));
      assert.equal(html, '[]', key + ' = ' + JSON.stringify(v));
    }
  }
  assert.ok(links.renderEmailTemplate('{{track_url}}', { track_url: 'http://shop.test/x' }).includes('href="http://shop.test/x"'), 'plain http works too');
  assert.ok(links.renderEmailTemplate('{{track_url}}', { track_url: '  https://shop.test/x  ' }).includes('href="https://shop.test/x"'), 'spaces around it are removed');
  assert.equal(links.webAddress('https://shop.test/x?a=1&b=2'), 'https://shop.test/x?a=1&b=2');
  assert.equal(links.webAddress('javascript:alert(1)'), '');
});

test('an address cannot break out of the button, and what a customer typed is still written safely', () => {
  const evil = 'https://shop.test/x"onmouseover="alert(1)';
  const html = links.renderEmailTemplate('{{track_url}}', { track_url: evil });
  assert.equal(/"onmouseover=/.test(html), false, 'the quote is escaped, so it cannot start a new attribute');
  assert.ok(html.includes('&quot;onmouseover=&quot;alert(1)'));
  const amp = links.renderEmailTemplate('{{payment_link}}', { payment_link: 'https://pay.test/a?x=1&y=<2>' });
  assert.ok(amp.includes('href="https://pay.test/a?x=1&amp;y=&lt;2&gt;"'));
  assert.equal(links.renderEmailTemplate('Hi {{name}}', { name: 'A<b>&"\'' }), 'Hi A&lt;b&gt;&amp;&quot;&#39;');
  assert.equal(links.button('https://shop.test/x', '<i>Hi</i>'), '<p><a href="https://shop.test/x" style="background:#b8860b;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;">&lt;i&gt;Hi&lt;/i&gt;</a></p>');
  assert.equal(links.button('javascript:alert(1)', 'Open'), '');
  assert.equal(links.inlineButton('https://shop.test/x', '<i>Hi</i>').includes('&lt;i&gt;Hi&lt;/i&gt;'), true, 'a label is always written as text, in the line version too');
  assert.equal(links.inlineButton('javascript:alert(1)', 'Open'), '');
});

test('everything else is filled in exactly as before (same as renderTemplate), and a missing value prints nothing', () => {
  const t = 'Hi {{name}}, order {{order_code}} ({{art_type}}, {{size}}) is {{status}}. {{nothing_here}}{{ site_name }}';
  assert.equal(links.renderEmailTemplate(t, DATA), helpers.renderTemplate(t, DATA));
  assert.equal(links.renderEmailTemplate(t, {}), helpers.renderTemplate(t, {}));
  assert.equal(links.renderEmailTemplate(t, null), helpers.renderTemplate(t, {}));
  assert.equal(links.renderEmailTemplate(undefined, DATA), '');
  assert.equal(links.renderEmailTemplate(null, DATA), '');
  assert.equal(links.renderEmailTemplate('no placeholders at all', DATA), 'no placeholders at all');
  assert.equal(links.renderEmailTemplate('Hi {{name}}', { name: 0 }), 'Hi 0');
  // the owner can write any word in braces: words that are not placeholders behave exactly as they always did
  for (const word of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const t = 'a {{' + word + '}} b';
    assert.equal(links.renderEmailTemplate(t, {}), helpers.renderTemplate(t, {}), word);
    assert.equal(links.renderEmailTemplate(t, DATA), helpers.renderTemplate(t, DATA), word);
  }
});

test('skip leaves the named placeholders empty (for an email that adds its own button)', () => {
  assert.equal(links.renderEmailTemplate('A {{review_url}} B {{track_url}}', DATA, { skip: ['review_url'] }).includes('Leave a review'), false);
  assert.ok(links.renderEmailTemplate('A {{review_url}} B {{track_url}}', DATA, { skip: ['review_url'] }).includes('Track my order'));
  assert.equal(links.renderEmailTemplate('A {{review_url}}', DATA, { skip: [] }).includes('Leave a review'), true);
  assert.equal(links.renderEmailTemplate('A {{review_url}}', DATA, {}).includes('Leave a review'), true);
});

// ---------------------------------------------------------------- the wording the site ships with
test('every email template the site ships with is found, and the ones with an address show a button instead', () => {
  assert.ok(BODIES.length >= 20, 'the templates were found in db.js (' + BODIES.length + ')');
  let withAddress = 0;
  for (const key of BODIES) {
    const body = TEMPLATES[key];
    const html = links.renderEmailTemplate(body, DATA).replace(/\n/g, '<br>');
    assert.equal(printsAddress(html), false, key + ' prints an address');
    const used = Object.keys(links.LABELS).filter((k) => new RegExp('{{\\s*' + k + '\\s*}}').test(body));
    for (const k of used) assert.ok(html.includes('>' + links.LABELS[k] + '</a>'), key + ' has the ' + links.LABELS[k] + ' button');
    assert.equal(buttonsIn(html).length, used.length, key + ': one button for each address');
    if (used.length) withAddress += 1;
  }
  assert.ok(withAddress >= 10, 'many of them hold an address (' + withAddress + ')');
});

test('the check can fail: the old way of filling the same wording does print the addresses', () => {
  const printed = BODIES.filter((k) => printsAddress(helpers.renderTemplate(TEMPLATES[k], DATA).replace(/\n/g, '<br>')));
  assert.ok(printed.length >= 10, 'the old way printed an address in ' + printed.length + ' templates');
  for (const k of ['tmpl_order_received_body', 'tmpl_status_update_body', 'tmpl_advance_body', 'tmpl_tracking_body', 'tmpl_review_request_body', 'tmpl_abandoned_recovery_body', 'tmpl_gift_reminder_body']) {
    assert.ok(printed.includes(k), k);
  }
});

// ---------------------------------------------------------------- the real routes
const FINAL = 'https://res.cloudinary.com/x/image/upload/v1/final.jpg';
const A = { _id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: 'meera@example.com', status: 'Received', advance_amount: '500', estimated_price: '1500', created_at: '2026-12-01T10:00:00.000Z' };
const B = { _id: 'o2', order_code: 'KKA-100002-BBBBB', name: 'Ravi Kumar', phone: '9876500003', email: 'ravi@example.com', status: 'Artwork Sent - Awaiting Confirmation',
  final_artwork_image: FINAL, customer_confirmed: false, created_at: '2026-12-02T10:00:00.000Z' };
const SETTINGS = Object.assign({ site_name: 'KKA', default_payment_link: 'https://pay.test/x' }, TEMPLATES);
function reset(rows) {
  mongo.reset();
  mongo.unique('orders', 'checkout_token');
  mongo.seed('orders', (rows || [A, B]).map((r) => Object.assign({}, r)));
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 2000 }, created_at: '2026-01-01' }]);
  mail.length = 0;
  delete process.env.NOTIFY_EMAIL;
}
const toCustomer = (email) => mail.filter((m) => m.to === email);

test('the emails the admin buttons send (advance, reject, balance, status, tracking, video, progress, review request) show buttons, never an address', async () => {
  reset([Object.assign({}, A, { progress_image: 'https://res.cloudinary.com/x/p.jpg' })]);
  const tries = [
    ['POST /admin/orders/:id/advance', { amount: '500', payment_link: 'https://pay.test/a?x=1&y=2' }, 'tmpl_advance_body'],
    ['POST /admin/orders/:id/status', { status: 'Confirmed' }, 'tmpl_status_update_body'],
    ['POST /admin/orders/:id/reject', { reason: 'busy' }, 'tmpl_reject_body'],
    ['POST /admin/orders/:id/balance', { amount: '700', payment_link: 'https://pay.test/b' }, 'tmpl_balance_body'],
    ['POST /admin/orders/:id/tracking', { courier_name: 'Delhivery', tracking_number: '12345', tracking_url: 'https://courier.test/t?id=1' }, 'tmpl_tracking_body'],
    ['POST /admin/orders/:id/making-video', { video_url: 'https://youtu.be/abc' }, 'tmpl_making_video_body'],
    ['POST /admin/orders/:id/progress', { note: 'Shading is done' }, 'tmpl_progress_update_body'],
    ['POST /admin/orders/:id/review-request', {}, 'tmpl_review_request_body']
  ];
  let checked = 0, buttons = 0;
  for (const [key, body, tpl] of tries) {
    mail.length = 0;
    await call(key, { params: { id: 'o1' }, session: ADMIN, body, locals: { settings: SETTINGS, siteUrl: 'https://shop.test' } });
    await settle();
    const sent = toCustomer('meera@example.com');
    if (!sent.length) continue;   // a step that is not allowed for this order sends nothing, which is fine here
    const used = Object.keys(links.LABELS).filter((k) => new RegExp('{{\\s*' + k + '\\s*}}').test(TEMPLATES[tpl]));
    for (const m of sent) {
      assert.equal(printsAddress(m.html), false, key + ' prints an address: ' + visible(m.html).replace(/\s+/g, ' ').slice(0, 200));
      for (const k of used) { assert.ok(m.html.includes('>' + links.LABELS[k] + '</a>'), key + ' has the ' + links.LABELS[k] + ' button'); buttons += 1; }
      assert.equal(buttonsIn(m.html).length, used.length, key + ': one button for each address in the wording');
    }
    checked += 1;
  }
  assert.ok(checked >= 6, 'at least six of the eight really sent an email (' + checked + ')');
  assert.ok(buttons >= 5, 'and the buttons were really there (' + buttons + ')');
});

test('the artwork-ready email shows the artwork and Track my order as buttons', async () => {
  reset();
  const r = await call('POST /admin/orders/:id/send-artwork', { params: { id: 'o2' }, session: ADMIN, body: { note: 'Hope you love it' }, locals: { settings: SETTINGS } });
  assert.ok(r.redirected, 'sent');
  const sent = toCustomer('ravi@example.com');
  assert.equal(sent.length, 1);
  assert.equal(printsAddress(sent[0].html), false, visible(sent[0].html));
  assert.ok(sent[0].html.includes('>See my artwork</a>') && sent[0].html.includes('>Track my order</a>'));
  // The finished artwork is a private photo: its plain address opens nothing, so the email never carries it. Both buttons open the customer's private order page,
  // where the photo is shown (services/photo-vault.js).
  assert.ok(!sent[0].html.includes(FINAL) && !/res\.cloudinary\.com/.test(sent[0].html), 'the email carries no photo address at all');
  const trackHref = /href="(https:\/\/shop\.test\/track\/KKA-100002-BBBBB\/[0-9a-f]{32})"/.exec(sent[0].html);
  assert.ok(trackHref, 'the buttons open the private order page');
  const artworkButton = buttonsIn(sent[0].html).find((b) => /See my artwork<\/a>$/.test(b));
  assert.ok(artworkButton && artworkButton.includes('href="' + trackHref[1] + '"'), 'the "See my artwork" button opens the private order page');
});

test('the order-received email shows a button, not the address', async () => {
  reset([]);
  const r = await call('POST /order', { locals: { settings: SETTINGS }, body: { name: 'Asha', phone: '9876543210', email: 'asha@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
    address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', checkout_token: 'nr-1', compressed_image_data: 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA' } });
  assert.ok(r.rendered.data.success, JSON.stringify(r.rendered.data.error));
  const sent = toCustomer('asha@example.com');
  assert.equal(sent.length, 1);
  assert.equal(printsAddress(sent[0].html), false, visible(sent[0].html));
  assert.ok(sent[0].html.includes('>Track my order</a>'));
});

test('the password reset email has a "Choose a new password" button, not the address', async () => {
  reset([]);
  mongo.seed('customers', [{ _id: 'c1', name: 'Meera', email: 'meera@example.com', password_hash: 'h:x' }]);
  await call('POST /account/forgot-password', { body: { email: 'meera@example.com' }, locals: { settings: { site_name: 'KKA' }, siteUrl: 'https://shop.test' } });
  await settle();
  const sent = toCustomer('meera@example.com');
  assert.equal(sent.length, 1, JSON.stringify(mail));
  assert.equal(printsAddress(sent[0].html), false, visible(sent[0].html));
  assert.match(sent[0].html, /<a href="https:\/\/shop\.test\/account\/reset-password\/[A-Za-z0-9_-]+"[^>]*>Choose a new password<\/a>/);
  assert.match(visible(sent[0].html), /Tap the button below to choose a new password\./);
});

test('every other email the site builds itself (payment, tracking, quote, invoice, reminders) shows buttons, never an address', () => {
  const ctx = { orderCode: 'KKA-100001-AAAAA', name: 'Meera', siteName: 'KKA', stage: 'advance', amountMinor: 50000, totalMinor: 150000, receivedMinor: 50000, dueMinor: 100000, reason: 'No credit found',
    payUrl: 'https://shop.test/pay/o?order_code=KKA-1', trackUrl: 'https://shop.test/track/KKA-1/abc', appUrl: 'https://shop.test/pay/open/tok', qrUrl: 'https://shop.test/qr.png', artworkUrl: 'https://shop.test/portfolio/x',
    quoteUrl: 'https://shop.test/quote/tok', reviewUrl: 'https://shop.test/about#leave-review', invoiceUrl: 'https://shop.test/invoice/o1/tok', courier: 'Delhivery', trackingNumber: '123',
    trackingUrl: 'https://courier.test/t?id=1', scope: 'A4 pencil portrait', expiresText: '31 Dec 2026', contact: '9999999999 · hello@kishorkannaarts.in', artworkTitle: 'Sunset', bodyHtml: '<p>Hi</p>', subject: 'x',
    pay: { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', contact_phone: '9999999999', contact_email: 'hello@kishorkannaarts.in' } };
  const events = messages.EVENTS.concat(['reservation_expired', 'payment_reminder', 'quote_reminder', 'review_invite', 'invoice']);
  let withButton = 0;
  for (const ev of events) {
    for (const stage of ['advance', 'balance']) {
      const built = messages.buildMessage(ev, Object.assign({}, ctx, { stage }));
      assert.ok(built && built.email, ev);
      assert.equal(printsAddress(built.email.html), false, ev + ' (' + stage + ') prints an address: ' + visible(built.email.html).replace(/\s+/g, ' ').slice(0, 240));
    }
    if (buttonsIn(messages.buildMessage(ev, ctx).email.html).length) withButton += 1;
  }
  assert.ok(withButton >= 8, 'most of them carry a button (' + withButton + ')');
});

test('no email says "link" where there is a button now (the invoice email)', () => {
  const html = messages.buildMessage('invoice', { orderCode: 'KKA-1', name: 'Meera', siteName: 'KKA', totalMinor: 100000, receivedMinor: 0, dueMinor: 100000, invoiceUrl: 'https://shop.test/invoice/o1/tok' }).email.html;
  assert.match(visible(html), /Tap the button to see every detail, print it, or save it as a PDF\./);
  assert.equal(/open the link/i.test(visible(html)), false);
});

// ---------------------------------------------------------------- nobody can forget it for a new email
test('every customer email made from the owner\'s wording uses the button renderer; only the owner\'s own alerts use the plain one', () => {
  const files = ['routes/admin/orders.js', 'routes/orders.js', 'routes/webhooks.js', 'services/cron.js', 'services/reminders.js', 'routes/public.js'];
  let customer = 0, owner = 0;
  for (const f of files) {
    for (const line of read(f).split('\n')) {
      const m = /renderTemplate\(([^,]*tmpl_\w+_body)/.exec(line) || /renderEmailTemplate\(([^,]*tmpl_\w+_body)/.exec(line);
      if (!m) continue;
      const toOwner = /NOTIFY_EMAIL/.test(line);
      if (toOwner) { owner += 1; assert.equal(/renderEmailTemplate\(/.test(line), false, f + ': an alert to the owner stays plain: ' + line.trim().slice(0, 90)); }
      else { customer += 1; assert.equal(/\brenderTemplate\([^,]*tmpl_\w+_body/.test(line), false, f + ': a customer email must use renderEmailTemplate: ' + line.trim().slice(0, 110)); }
    }
  }
  assert.ok(customer >= 16, 'customer emails found: ' + customer);
  assert.ok(owner >= 4, 'owner alerts found: ' + owner);
});

test('no email prints an address as the text of its own link, and the "link below" wording is gone from the code', () => {
  const files = ['routes/account.js', 'routes/quotes.js', 'routes/orders.js', 'routes/academy.js', 'routes/academy-extras.js', 'routes/admin/orders.js', 'services/courses.js', 'services/cron.js',
    'services/reminders.js', 'services/messages.js', 'services/notifier.js', 'referral.js'];
  for (const f of files) {
    const src = read(f);
    assert.equal(/<a href="\$\{[^}]*\}">\$\{[^}]*\}<\/a>/.test(src), false, f + ' prints an address as link text');
    assert.equal(/<a href="\$\{[^}]*\}">\$\{escapeHtml\([^)]*(link|url)[^)]*\)\}<\/a>/i.test(src), false, f + ' prints an address as link text (escaped)');
  }
  assert.equal(/Click the link below/.test(read('routes/account.js')), false);
});

test('the four WhatsApp messages the artist sends about an order carry no address, and only the invoice message keeps one', async () => {
  const order = { order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', status: 'Shipped', flow_status: 'Shipped', courier_name: 'Delhivery', tracking_number: '123', tracking_url: 'https://courier.test/t?id=1',
    final_artwork_image: FINAL, customer_confirmed: false };
  const text = (s) => decodeURIComponent(s.url.split('?text=')[1]);
  const artwork = require('../services/artwork-share').share(Object.assign({}, order, { status: 'Artwork Sent - Awaiting Confirmation', flow_status: 'Artwork Completed' }), 'KKA');
  const ship = require('../services/shipping-share').share(order, 'KKA');
  const review = require('../services/review-share').share(Object.assign({}, order, { status: 'Delivered', flow_status: 'Delivered' }), 'KKA');
  for (const [name, s] of [['artwork', artwork], ['tracking', ship], ['review', review]]) {
    assert.ok(s, name);
    assert.equal(ADDRESS.test(text(s)), false, name + ' message has no address: ' + text(s));
    assert.ok(text(s).includes('tap Track Order'), name + ' says how to open the order');
    assert.ok(text(s).includes('KKA-100001-AAAAA'), name + ' carries the Order ID the customer must type');
  }
  // the payment message pays from the customer's own UPI app: the UPI ID, the amount and the Order ID are written out, and the customer replies with the UTR
  const pay = await require('../services/payment-share').share({ id: 'p-nolinks', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', flow_status: 'Advance Payment Pending',
    estimated_price: '2500', advance_due_minor: 125000 }, { siteName: 'KKA', info: { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts' } });
  assert.ok(pay, 'payment');
  assert.equal(ADDRESS.test(text(pay)), false, 'payment message has no address: ' + text(pay));
  assert.ok(text(pay).includes('UPI ID: kishor@okhdfcbank') && text(pay).includes('Payment note: KKA-100001-AAAAA') && text(pay).includes('₹1,250.00'), 'payment message holds the UPI ID, the Order ID and the amount');
  assert.ok(text(pay).includes('reply here with the UTR'), 'and asks for the UTR');
  // the invoice message is the one where the customer has to open a page (to see, print or save the invoice), so it keeps its link
  assert.match(read('services/invoice.js'), /here is your invoice for order ' \+ order\.order_code \+ ' from ' \+ \(siteName \|\| 'Kishor Kanna Arts'\) \+ ': ' \+ url/);
});

// ---------------------------------------------------------------- quotes, courses, reminders
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

test('the custom-request confirmation and the quote email show buttons, not addresses', async () => {
  reset([]);
  mongo.unique('orders', 'checkout_token');
  const r = await call('POST /custom-artwork', { body: { name: 'Meera', phone: '9876543210', email: 'meera@example.com', country: 'India', checkout_token: 'nr-quote-1',
    idea: 'A family portrait of eleven people for our parents\' fiftieth anniversary, in charcoal, to hang in the hall.' }, file: { buffer: PNG, mimetype: 'image/png', originalname: 'x.png' } });
  assert.match(r.rendered.data.success, /^KKA-/, JSON.stringify(r.rendered.data.error));
  const got = toCustomer('meera@example.com');
  assert.equal(got.length, 1);
  assert.equal(printsAddress(got[0].html), false, visible(got[0].html));
  assert.match(got[0].html, /<a href="https:\/\/shop\.test\/track-order"[^>]*>Track my request<\/a>/);
  assert.match(visible(got[0].html), /tap the button below|with the button below/);

  mail.length = 0;
  const order = mongo.all('orders').find((o) => o.order_code === r.rendered.data.success);
  await call('POST /admin/orders/:id/quote', { session: ADMIN, params: { id: String(order._id) }, body: { amount: '4500', scope: 'A3 charcoal portrait, 2 faces', valid_days: '7' } });
  await settle();
  const queued = mongo.all('outbox').filter((m) => m.to === 'meera@example.com' && m.kind === 'quote');   // the quote email waits in the outbox, a job mails it
  assert.equal(queued.length, 1, JSON.stringify(mongo.all('outbox').map((m) => m.kind)));
  assert.equal(printsAddress(queued[0].html), false, visible(queued[0].html));
  assert.match(queued[0].html, /<a href="https:\/\/shop\.test\/quote\/[0-9a-f]+"[^>]*>Review and accept your quote<\/a>/);
  assert.match(visible(queued[0].html), /Your quote is valid for 7 days\./);
});

test('the reminder emails (review invitation, finish your order, gift reminder) show one button each, never an address', async () => {
  const cron = require('../services/cron');
  reset([]);
  // finish your order
  mongo.seed('__settings', [SETTINGS]);
  mongo.seed('order_progress', [{ _id: 'p1', email: 'asha@example.com', name: 'Asha', art_type: 'Charcoal Art', created_at: new Date(Date.now() - 3 * 3600e3).toISOString() }]);
  assert.equal(await cron.sendAbandonedReminder(mongo.all('order_progress')[0], SETTINGS), true);
  const rec = toCustomer('asha@example.com');
  assert.equal(rec.length, 1);
  assert.equal(printsAddress(rec[0].html), false, visible(rec[0].html));
  assert.match(rec[0].html, /<a href="https:\/\/shop\.test\/order\/resume\/[A-Za-z0-9_-]+"[^>]*>Finish my order<\/a>/);
  assert.match(rec[0].html, />Unsubscribe<\/a>/, 'the unsubscribe link stays, named');
  assert.equal(buttonsIn(rec[0].html).length, 2, 'the button and the unsubscribe link');
  // gift reminder
  mail.length = 0;
  mongo.seed('gift_reminders', [{ _id: 'g1', email: 'asha@example.com', name: 'Asha', recipient_name: 'Ravi', occasion: 'Birthday', event_date: '2027-01-05', recurring: false }]);
  await cron.sendGiftReminder(mongo.all('gift_reminders')[0], SETTINGS);
  const gift = toCustomer('asha@example.com');
  assert.equal(gift.length, 1);
  assert.equal(printsAddress(gift[0].html), false, visible(gift[0].html));
  assert.match(gift[0].html, /<a href="https:\/\/shop\.test\/order"[^>]*>Order now<\/a>/);
});

test('the review invitation sent a week after delivery has exactly one "Leave a review" button and no address', () => {
  const src = read('services/reminders.js');
  assert.match(src, /renderEmailTemplate\(settings\.tmpl_review_request_body, data, \{ skip: \['review_url'\] \}\)/, 'the owner\'s {{review_url}} adds nothing: the email adds its own button after the words');
  const body = links.renderEmailTemplate(TEMPLATES.tmpl_review_request_body, DATA, { skip: ['review_url'] }).replace(/\n/g, '<br>');
  const built = messages.buildMessage('review_invite', { orderCode: DATA.order_code, name: 'Meera', siteName: 'KKA', subject: 'x', bodyHtml: body, reviewUrl: DATA.review_url });
  assert.equal(printsAddress(built.email.html), false, visible(built.email.html));
  assert.equal((built.email.html.match(/>Leave a review</g) || []).length, 1, 'one button, not two');
  assert.equal(buttonsIn(built.email.html).length, 1);
});

test('the course emails (enrolment, live class, sketch feedback) show buttons, never an address', async () => {
  const courses = require('../services/courses');
  reset([]);
  mongo.seed('customers', [{ _id: 'cu1', name: 'Meera', email: 'meera@example.com' }]);
  mongo.seed('courses', [{ _id: 'k1', slug: 'portrait-basics', title: 'Portrait Basics', status: 'published', price_amount: 500 }]);
  mongo.seed('course_batches', [
    { _id: 'b1', course_id: 'k1', title: 'December batch', mode: 'online', start_date: '2099-12-14', end_date: '2099-12-15', schedule_text: 'Sat, 10 AM', seats: 5, meeting_link: 'https://meet.test/secret-room', status: 'open' },
    { _id: 'b2', course_id: 'k1', title: 'Studio batch', mode: 'in_person', start_date: '2099-12-21', schedule_text: 'Sunday 4 PM', seats: 5, venue: 'Studio, Hyderabad', meeting_link: 'https://meet.test/old-link', status: 'open' }
  ]);
  const enrol = (id, batch) => ({ _id: id, customer_id: 'cu1', course_id: 'k1', batch_id: batch, status: 'pending', amount: 500 });
  for (const [id, batch] of [['e1', 'b1'], ['e2', 'b2'], ['e3', null]]) {
    mongo.seed('course_enrollments', mongo.all('course_enrollments').concat([enrol(id, batch)]));
  }
  const paid = (id) => courses.markEnrollmentPaid(mongo.all('course_enrollments').find((r) => r._id === id), { siteName: 'KKA', siteUrl: 'https://shop.test' });

  mail.length = 0; await paid('e1'); await settle();
  let m = toCustomer('meera@example.com');
  assert.equal(m.length, 1);
  assert.equal(printsAddress(m[0].html), false, 'online class: ' + visible(m[0].html));
  assert.match(m[0].html, /<a href="https:\/\/shop\.test\/learn\/portrait-basics"[^>]*>Open your course<\/a>/);
  assert.match(m[0].html, /<a href="https:\/\/meet\.test\/secret-room"[^>]*>Join the live class<\/a>/, 'the class link is a button too');
  assert.match(visible(m[0].html), /Your live class:/);
  assert.match(visible(m[0].html), /Log in with this email address\./);

  mail.length = 0; await paid('e2'); await settle();
  m = toCustomer('meera@example.com');
  assert.equal(printsAddress(m[0].html), false, 'in-person class: ' + visible(m[0].html));
  assert.match(visible(m[0].html), /Venue: Studio, Hyderabad/);
  assert.equal(m[0].html.includes('meet.test'), false, 'an in-person class has no meeting link');

  mail.length = 0; await paid('e3'); await settle();
  m = toCustomer('meera@example.com');
  assert.equal(printsAddress(m[0].html), false, 'no class: ' + visible(m[0].html));
  assert.equal(buttonsIn(m[0].html).length, 1);

  mail.length = 0;
  courses.notifySketchFeedback({ customer: { _id: 'cu1', name: 'Meera', email: 'meera@example.com' }, course: { slug: 'portrait-basics', title: 'Portrait Basics' },
    text: 'Lovely shading on the eyes.', siteName: 'KKA', siteUrl: 'https://shop.test' });
  await settle();
  m = toCustomer('meera@example.com');
  assert.equal(m.length, 1);
  assert.equal(printsAddress(m[0].html), false, visible(m[0].html));
  assert.match(m[0].html, /<a href="https:\/\/shop\.test\/learn\/portrait-basics#sketches"[^>]*>See it with your sketch<\/a>/);
  assert.match(visible(m[0].html), /Lovely shading on the eyes\./, 'the artist\'s words are still there');
});
