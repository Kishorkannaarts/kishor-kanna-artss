// Admin > Orders: for a customer who was sent their finished artwork and has not answered, each order card shows how many days they
// have been waiting and a "Send artwork message" WhatsApp button (services/artwork-share.js). Nothing is sent by the website.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/admin/orders', 'routes/orders']);
const { mongo, call, mail, ADMIN } = H;
const share = require('../services/artwork-share');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const FINAL = 'https://res.cloudinary.com/x/image/upload/v1/final.jpg';
const WAIT = 'Artwork Sent - Awaiting Confirmation';
const ago = (days) => new Date(Date.now() - days * 86400e3).toISOString();
const row = (id, over) => Object.assign({ _id: id, order_code: 'KKA-10000' + id.slice(1) + '-AAAAA', name: 'Meera Rao', phone: '9876500002', email: '', status: WAIT, flow_status: 'Artwork Completed',
  final_artwork_image: FINAL, customer_confirmed: false, artwork_sent_at: ago(3), created_at: ago(10) }, over || {});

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

// ---------------------------------------------------------------- how long they have been waiting
const base = () => ({ final_artwork_image: FINAL, customer_confirmed: false, artwork_sent_at: '2026-03-06T08:00:00.000Z' });
// A day that is not "today" on the real clock, so the tests prove the given time is the one used.
const NOW = new Date('2026-03-10T10:00:00+05:30');

test('days waiting are counted in India\'s days, in plain words', () => {
  assert.equal(share.waitingWords(base(), NOW), '4 days');
  assert.equal(share.waitingWords(Object.assign(base(), { artwork_sent_at: '2026-03-09T01:00:00.000Z' }), NOW), '1 day');
  assert.equal(share.waitingWords(Object.assign(base(), { artwork_sent_at: '2026-03-10T01:00:00.000Z' }), NOW), 'sent today');
  // India's midnight, not the server's: 00:30 on the 10th in India is still the 9th in UTC, and it is "today"
  assert.equal(share.waitingWords(Object.assign(base(), { artwork_sent_at: '2026-03-09T19:00:00.000Z' }), NOW), 'sent today');
  assert.equal(share.waitingWords(Object.assign(base(), { artwork_sent_at: '2026-03-09T18:00:00.000Z' }), NOW), '1 day', '23:30 on the 9th in India is still the 9th, so it is 1 day');
});

test('a clock that is a little ahead never shows a negative number', () => {
  assert.equal(share.waitingWords(Object.assign(base(), { artwork_sent_at: '2026-03-13T00:00:00.000Z' }), NOW), 'sent today');
  assert.equal(share.waitingWords(base()), share.waitingWords(base(), new Date()), 'now is the default');
});

test('nothing is shown when we are not waiting for them, or the day was never saved', () => {
  for (const [why, over] of [['approved', { customer_confirmed: true }], ['change waiting', { revision_pending: true }], ['cancelled', { status: 'Cancelled' }],
    ['no photo', { final_artwork_image: '' }], ['no sent day', { artwork_sent_at: undefined }], ['empty sent day', { artwork_sent_at: '' }], ['junk sent day', { artwork_sent_at: 'not a date' }]]) {
    assert.equal(share.waitingWords(Object.assign(base(), over), NOW), '', why);
  }
  assert.equal(share.waitingWords(null, NOW), '');
});

// ---------------------------------------------------------------- the real Orders page
function seed(rows) { mongo.reset(); mongo.seed('orders', rows); mail.length = 0; }
const page = (query) => call('GET /admin/orders', { session: ADMIN, query: query || {}, locals: { settings: { site_name: 'KKA' } } });
const byId = (r, id) => r.rendered.data.orders.find((o) => String(o.id) === id);

test('each card gets the days waiting and the WhatsApp message only when it is true', async () => {
  // o2 was sent "just now" (ago(0)). It used to be 2.4 hours ago, which is the day before in India during the first hours after midnight there.
  seed([row('o1', { artwork_sent_at: ago(3) }), row('o2', { artwork_sent_at: ago(0) }), row('o3', { customer_confirmed: true, status: 'Customer Confirmed' }),
    row('o4', { revision_pending: true }), row('o5', { phone: '' }), row('o6', { final_artwork_image: '', status: 'Completed' }), row('o7', { status: 'In Progress', final_artwork_image: undefined, artwork_sent_at: undefined })]);
  const r = await page();
  assert.equal(r.rendered.view, 'admin/orders');
  assert.equal(byId(r, 'o1')._waiting, '3 days');
  assert.equal(byId(r, 'o2')._waiting, 'sent today');
  assert.ok(byId(r, 'o1')._wa.url.startsWith('https://wa.me/919876500002?text='));
  for (const id of ['o3', 'o4', 'o6', 'o7']) { assert.equal(byId(r, id)._waiting, '', id); assert.equal(byId(r, id)._wa, null, id); }
  assert.equal(byId(r, 'o5')._wa, null, 'no phone number, no button');
  assert.equal(byId(r, 'o5')._waiting, '3 days', 'but the days still show');
});

test('the message holds that customer\'s Order ID and no web address, and the steps in it open that customer\'s order', async () => {
  seed([row('o1', { order_code: 'KKA-100001-AAAAA' })]);
  const o = byId(await page(), 'o1');
  const text = o._wa.text;
  assert.equal(/https?:|www\.|:\/\/|\/track\//i.test(text), false, 'no link in the message');
  assert.ok(text.includes('order KKA-100001-AAAAA is ready!'));
  assert.ok(text.includes('open the KKA website, tap Track Order, and enter that Order ID with your phone number'));
  assert.ok(text.endsWith(' - KKA'), 'the shop name from Settings');
  const opened = await call('POST /track-order', { body: { order_code: 'KKA-100001-AAAAA', phone: '9876500002' } });
  assert.equal(opened.rendered.data.order.final_artwork_image, FINAL);
  // and it is the very same message as on the Send Final Artwork page
  const send = await call('GET /admin/orders/:id/send-artwork', { params: { id: 'o1' }, session: ADMIN, locals: { settings: { site_name: 'KKA' } } });
  assert.equal(send.rendered.data.wa.text, text);
});

test('the list works as before: the status filter, the counts, and no messages sent', async () => {
  seed([row('o1'), row('o2', { order_code: 'KKA-100002-BBBBB', name: 'Ravi Kumar', phone: '9876500003', customer_confirmed: true, status: 'Customer Confirmed' }), row('o3', { order_code: 'KKA-100003-CCCCC', name: 'Asha', status: 'Received', final_artwork_image: undefined })]);
  const before = JSON.stringify(mongo.all('orders'));
  const f = await page({ status: WAIT });
  assert.deepEqual(f.rendered.data.orders.map((o) => String(o.id)), ['o1']);
  assert.equal(f.rendered.data.statusTotals[WAIT], 1);
  const all = await page();
  assert.equal(all.rendered.data.orders.length, 3);
  assert.equal(JSON.stringify(mongo.all('orders')), before, 'looking changes nothing');
  assert.equal(mail.length, 0, 'and sends nothing');
});

// ---------------------------------------------------------------- the card
test('the card: days in the badge, a "Send artwork message" button beside the old WhatsApp button, nothing lost', () => {
  const view = read('views/admin/orders.ejs');
  assert.deepEqual(ejsProblems(view), []);
  assert.match(view, /'Waiting for approval' \+ \(o\._waiting \? ' · ' \+ o\._waiting : ''\)/, 'days are in the badge');
  assert.match(view, /o\.revision_pending \? 'Customer asked for a change'/, 'a change request is not shown as "waiting"');
  const wa = view.indexOf('<% if (o._wa) {');
  const old = view.indexOf('<% if (wa) { %><a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://wa.me/<%= wa %>?text=');
  assert.ok(wa !== -1 && old !== -1 && wa < old, 'the new button first, the old general WhatsApp button still there');
  const btn = view.slice(wa, view.indexOf('<% } %>', wa));
  assert.match(btn, /target="_blank" rel="noopener" href="<%= o\._wa\.url %>"/);
  assert.match(btn, /💬 Send artwork message/);
  assert.match(btn, /title="Opens WhatsApp with 'your artwork is ready' and how to see it on the website already written\. You only press Send\."/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(btn), false);
  for (const keep of ['href="tel:', 'mailto:', '/invoice"', 'Resend Final Artwork']) assert.ok(view.includes(keep), keep + ' is still on the card');
});

test('the Orders route asks the one helper once per card, with the shop name', () => {
  const src = read('routes/admin/orders.js');
  assert.match(src, /_waiting: artworkShare\.waitingWords\(o\), _wa: artworkShare\.share\(o, res\.locals\.settings\.site_name\)/);
  assert.equal(/fetch\(|sendMail|sendTemplate|notifier/.test(read('services/artwork-share.js')), false, 'the helper only writes words and a chat link');
});
