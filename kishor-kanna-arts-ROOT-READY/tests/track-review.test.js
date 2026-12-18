// "Leave a review" on the customer's own order page, once the order is delivered (services/journey.js, views/partials/track-journey.ejs).
//   * the Delivered step shows a gold "Leave a review" button (the website's own review form) and a second "Share your photo" button
//   * it appears only once the order really is delivered, and on no other step
//   * the review form it points to really exists on the website
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');
const { buildJourney } = require('../services/journey');
const wf = require('../services/workflow');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/orders']);
const { mongo, call } = H;
const trackLink = require('../services/track-link');
const reviewLink = require('../services/review-link');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const NOW = Date.parse('2026-12-06T06:00:00Z');
const J = (o) => buildJourney(o, { now: NOW });
const order = (flow, over) => Object.assign({ order_code: 'KKA-123456-AB3DE', flow_status: flow, size: 'A3', art_type: 'Pencil Art', created_at: '2026-12-01T09:30:00+05:30', flow_history: [] }, over || {});
const REVIEW = { label: 'Leave a review', href: '/about#leave-review', external: false };
const PHOTO = { label: 'Share your photo', href: '/gallery', external: false };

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

// ---------------------------------------------------------------- the data
test('a delivered order gets the review button first and the photo button second, on the Delivered step', () => {
  const j = J(order('Delivered', { delivered_at: '2026-12-05T10:00:00+05:30' }));
  const step = j.steps[7];
  assert.equal(step.key, 'delivered');
  assert.equal(step.state, 'done');
  assert.deepEqual(step.action, REVIEW);
  assert.deepEqual(step.action2, PHOTO);
  assert.equal(REVIEW.href.startsWith('/'), true, 'a page of this website, never another site');
});

test('only the Delivered step has these buttons, and only once it is delivered', () => {
  for (const flow of wf.STATUSES) {
    const j = J(order(flow));
    j.steps.forEach((s, i) => {
      const reviewHere = [s.action, s.action2].some((a) => a && /review/i.test(a.label) && a.href === REVIEW.href);
      const photoHere = [s.action, s.action2].some((a) => a && a.href === PHOTO.href);
      if (flow === 'Delivered' && i === 7) { assert.equal(reviewHere && photoHere, true, 'delivered: both'); return; }
      assert.equal(reviewHere, false, flow + ' step ' + i + ': no review button before delivery');
      assert.equal(photoHere, false, flow + ' step ' + i + ': no photo button before delivery');
    });
  }
});

test('an order shipped but not yet delivered has no review button, and a cancelled or refunded one has none either', () => {
  for (const flow of ['Shipped', 'Packing', 'Fully Paid']) {
    const j = J(order(flow));
    assert.equal(j.steps[7].action, null, flow);
    assert.equal(j.steps[7].action2, null, flow);
  }
  for (const [flow, mode] of [['Order Cancelled', 'cancelled'], ['Refund Initiated', 'refund'], ['Refund Completed', 'refund']]) {
    const j = J(order(flow));
    assert.equal(j.mode, mode, flow + ' has its own page with no journey steps');
    assert.equal(j.steps.length, 0, flow + ': nothing to put a button on');
  }
});

test('every step carries both button fields, so the page never reads something missing', () => {
  for (const flow of wf.STATUSES) for (const s of J(order(flow)).steps) {
    assert.ok('action' in s && 'action2' in s, flow);
    assert.ok(s.action === null || (typeof s.action.label === 'string' && typeof s.action.href === 'string'));
    assert.ok(s.action2 === null || (typeof s.action2.label === 'string' && typeof s.action2.href === 'string'));
  }
});

test('older orders (no payment-flow status) that were delivered get the buttons too, and odd data never breaks it', () => {
  const j = J({ order_code: 'KKA-1', status: 'Delivered', size: 'A4', art_type: 'x', created_at: '2026-11-01T09:30:00+05:30' });
  assert.equal(j.steps[7].state, 'done');
  assert.deepEqual(j.steps[7].action, REVIEW);
  assert.deepEqual(j.steps[7].action2, PHOTO);
  for (const o of [null, undefined, {}, 'text', [], 42, { flow_status: 'Delivered' }, { flow_status: 'Delivered', flow_history: 'nope' }]) {
    const x = J(o);
    assert.equal(x.steps.length, 8);
  }
});

test('the other steps keep their own buttons as before', () => {
  assert.equal(J(order('Advance Payment Pending')).steps[1].action.label, 'Pay now');
  const sent = J(order('Artwork Completed', { final_artwork_image: 'https://res.cloudinary.com/x/image/upload/v1/final.jpg' }));
  assert.ok(sent.steps.some((s) => s.action && s.action.label === 'Review & approve'), 'the artwork approval button is untouched');
  assert.equal(J(order('Shipped', { tracking_url: 'https://t.example/x' })).steps[6].action.label, 'Track your parcel');
  assert.equal(J(order('Shipped', { tracking_url: 'https://t.example/x' })).steps[6].action2, null);
});

// ---------------------------------------------------------------- the customer's page
test('the customer opens their private link after delivery and the journey carries both buttons', async () => {
  mongo.reset();
  mongo.seed('orders', [{ _id: 'o1', id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: '', status: 'Delivered', flow_status: 'Delivered', created_at: '2026-12-01T09:30:00+05:30', delivered_at: '2026-12-05T10:00:00+05:30', flow_history: [] }]);
  const token = trackLink.tokenFor({ id: 'o1', order_code: 'KKA-100001-AAAAA' });
  const r = await call('GET /track/:code/:token', { params: { code: 'KKA-100001-AAAAA', token } });
  assert.equal(r.rendered.view, 'track-order');
  const step = r.rendered.data.journey.steps[7];
  // the review button carries a code signed for THIS order, so the review comes back with the Verified tag (tests/verified-review.test.js)
  assert.deepEqual(step.action, { label: 'Leave a review', href: reviewLink.hrefFor({ id: 'o1', order_code: 'KKA-100001-AAAAA' }), external: false });
  assert.match(step.action.href, /^\/about\?review=KKA-100001-AAAAA\.[a-f0-9]{32}#leave-review$/);
  assert.deepEqual(step.action2, PHOTO);
  // and an order that has not arrived yet shows neither
  mongo.reset();
  mongo.seed('orders', [{ _id: 'o2', id: 'o2', order_code: 'KKA-100002-BBBBB', name: 'Ravi', phone: '9876500003', email: '', status: 'Shipped', flow_status: 'Shipped', created_at: '2026-12-01T09:30:00+05:30', flow_history: [] }]);
  const r2 = await call('GET /track/:code/:token', { params: { code: 'KKA-100002-BBBBB', token: trackLink.tokenFor({ id: 'o2', order_code: 'KKA-100002-BBBBB' }) } });
  assert.equal(r2.rendered.data.journey.steps[7].action, null);
  assert.equal(r2.rendered.data.journey.steps[7].action2, null);
});

// ---------------------------------------------------------------- the pages themselves
test('the page draws the review button gold and the photo button as an outline, side by side, only when there is something to show', () => {
  const src = read('views/partials/track-journey.ejs');
  assert.deepEqual(ejsProblems(src), []);
  assert.match(src, /s\.stage \|\| s\.note \|\| \(s\.meta && s\.meta\.length\) \|\| s\.action \|\| s\.action2/, 'a step with only a second button still opens its extra area');
  const block = /<% if \(s\.action \|\| s\.action2\) \{ %><div class="jr-acts">([\s\S]*?)<\/div><% \} %>/.exec(src);
  assert.ok(block, 'one row for the buttons');
  assert.match(block[1], /<% if \(s\.action\) \{ %><a class="btn btn-gold jr-act" href="<%= s\.action\.href %>"[^>]*>[\s\S]*?<%= s\.action\.label %> &rarr;<\/a><% \} %>/);
  assert.match(block[1], /<% if \(s\.action2\) \{ %><a class="btn btn-outline jr-act jr-act2" href="<%= s\.action2\.href %>"[^>]*>[\s\S]*?<%= s\.action2\.label %> &rarr;<\/a><% \} %>/);
  assert.ok(block[1].indexOf('s.action.href') < block[1].indexOf('s.action2.href'), 'the review button comes first');
  assert.ok(block[1].includes('<% if (s.action.external) { %> target="_blank" rel="noopener"<% } %>') && block[1].includes('<% if (s.action2.external) { %> target="_blank" rel="noopener"<% } %>'), 'a link to another site (the courier\'s) still opens in a new tab, safely');
  assert.equal(/<%-\s*s\.action/.test(src), false, 'labels and links are always written as text');
  assert.match(src, /\.jr-acts \{ display: flex; flex-wrap: wrap; gap: 0 10px; \}/, 'the two buttons sit in a row and wrap on a narrow phone');
  assert.equal((src.match(/class="btn btn-gold jr-act"/g) || []).length, 1, 'the single-button markup was moved, not copied');
});

test('the review form the button opens is on the website, and sends the review for approval', () => {
  const about = read('views/about.ejs');
  assert.match(about, /<section class="section" id="leave-review">/);
  assert.match(about, /<form action="\/testimonials" method="POST" enctype="multipart\/form-data">/);
  assert.match(about, /Reviews are shown after approval by the team/);
  assert.match(read('routes/public.js'), /app\.post\('\/testimonials'/);
  assert.match(read('routes/public.js'), /approved: false/, 'nothing is shown to others until you approve it');
  assert.match(read('routes/public.js'), /app\.get\('\/gallery'/, 'and the photo page exists');
});

// ---------------------------------------------------------------- the WhatsApp message that sends the customer here
test('the steps in the "ask for a review" WhatsApp message (Track Order, Order ID, phone number) lead to the Leave a review button', async () => {
  const reviewShare = require('../services/review-share');
  mongo.reset();
  const o = { _id: 'o9', id: 'o9', order_code: 'KKA-100009-CCCCC', name: 'Asha Rao', phone: '9876500004', email: '', status: 'Delivered', flow_status: 'Delivered', created_at: '2026-12-01T09:30:00+05:30', delivered_at: '2026-12-05T10:00:00+05:30', flow_history: [] };
  mongo.seed('orders', [o]);
  const msg = reviewShare.share(o, 'KKA');
  const text = decodeURIComponent(msg.url.split('?text=')[1]);
  assert.ok(text.includes('tap Track Order, enter that Order ID with your phone number, and tap Leave a review'));
  assert.equal(/https?:|\.com|onrender/i.test(text), false, 'no address in the message');
  const code = /order (KKA-\d{6}-[A-Z0-9]{5})/.exec(text)[1];
  const r = await call('POST /track-order', { body: { order_code: code, phone: '9876500004' } });
  assert.equal(r.rendered.view, 'track-order');
  assert.deepEqual(r.rendered.data.journey.steps[7].action, { label: 'Leave a review', href: reviewLink.hrefFor({ id: 'o9', order_code: 'KKA-100009-CCCCC' }), external: false }, 'the button the message promises is there');
  const wrong = await call('POST /track-order', { body: { order_code: code, phone: '9876500099' } });
  assert.ok(!wrong.rendered.data.order, 'someone else\'s phone number does not open the order');
});
