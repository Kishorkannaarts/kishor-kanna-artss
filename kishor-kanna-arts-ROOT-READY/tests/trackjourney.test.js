// The customer "artwork journey" on /track-order (services/journey.js + views/partials/track-journey.ejs).
// Checked without a browser:
//  - every order stage lands on the right one of the eight steps (Packing / Shipped no longer show "0% complete")
//  - dates (Indian time), photos, messages and buttons for each step
//  - cancelled / refunded / payment-rejected orders and orders from before the workflow existed
//  - odd or missing data never throws
//  - the wiring: the route builds it, the page keeps its simple-tracker fallback and its anchors, the finished
//    artwork is shown whole, nothing the site security policy blocks (blob: pictures, inline on...= handlers),
//    EJS tags are balanced, and only website colour variables are used
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { buildJourney, STEPS, TOTAL, fmtDate } = require('../services/journey');
const wf = require('../services/workflow');

const NOW = Date.parse('2026-12-06T06:00:00Z');
const at = (d, h) => '2026-12-0' + d + 'T' + String(h === undefined ? 9 : h).padStart(2, '0') + ':30:00+05:30';   // Indian time
const J = (o, now) => buildJourney(o, { now: now === undefined ? NOW : now });
const base = (flow, over) => Object.assign({ order_code: 'KKA-123456-AB3DE', flow_status: flow, size: 'A3', art_type: 'Pencil Art', created_at: at(1), flow_history: [] }, over || {});
const states = (j) => j.steps.map((s) => s.state[0]).join('');          // d = done, c = current, a = alert, t = still to come
const hist = (pairs) => pairs.map(([to, when]) => ({ from: null, to, at: when, by: 'admin', note: '' }));
const FINAL = 'https://res.cloudinary.com/x/image/upload/v1/final.jpg';

// ---------------------------------------------------------------- the eight steps
test('there are eight steps, in the order the customer sees them', () => {
  assert.equal(TOTAL, 8);
  assert.deepEqual(STEPS.map((s) => s.label), ['Order Received', 'Confirmed', 'In Progress', 'Artwork Ready', 'Approved & Paid', 'Packed', 'Shipped', 'Delivered']);
  const j = J(base('Order Placed'));
  assert.equal(j.steps.length, 8);
  assert.deepEqual(j.steps.map((s) => s.label), STEPS.map((s) => s.label));
});

const PATH_MAP = [
  ['Order Placed', 0], ['Awaiting Admin Confirmation', 0],
  ['Advance Payment Pending', 1], ['Advance Payment Verification', 1],
  ['Advance Payment Confirmed', 2], ['Artwork in Production', 2],
  ['Artwork Completed', 3],
  ['Balance Payment Pending', 4], ['Balance Payment Verification', 4],
  ['Fully Paid', 5], ['Packing', 5],
  ['Shipped', 6]
];
for (const [flow, idx] of PATH_MAP) {
  test('"' + flow + '" is on step ' + (idx + 1) + ' (' + STEPS[idx].label + ')', () => {
    const j = J(base(flow, { final_artwork_image: FINAL }));
    assert.equal(j.mode, 'flow');
    assert.equal(j.current, idx);
    assert.equal(j.selected, idx);
    assert.equal(states(j), 'd'.repeat(idx) + 'c' + 't'.repeat(7 - idx));
  });
}

test('"Delivered": every step is done, nothing is current, and it reads 100%', () => {
  const j = J(base('Delivered'));
  assert.equal(states(j), 'dddddddd');
  assert.equal(j.current, -1);
  assert.equal(j.selected, 7);
  assert.equal(j.percent, 100);
});

test('the percentage never goes backwards, and Packing / Shipped are no longer 0%', () => {
  let last = -1;
  for (const [flow] of PATH_MAP.concat([['Delivered', 7]])) {
    const j = J(base(flow, { final_artwork_image: FINAL }));
    assert.ok(j.percent >= last, flow + ' (' + j.percent + '%) is not below the step before (' + last + '%)');
    last = j.percent;
  }
  assert.ok(J(base('Packing')).percent > 50, 'Packing');
  assert.ok(J(base('Shipped')).percent > 70, 'Shipped');
  assert.equal(J(base('Order Placed')).percent, 6);
});

test('every status the workflow knows is handled and never throws', () => {
  for (const flow of wf.STATUSES) {
    const j = J(base(flow));
    assert.ok(['flow', 'cancelled', 'refund'].includes(j.mode), flow + ' -> ' + j.mode);
    if (j.mode === 'flow') assert.equal(j.steps.length, 8, flow);
    else { assert.deepEqual(j.steps, [], flow); assert.ok(j.headline && j.text, flow); }
  }
});

test('every step, in every state, has a heading and a sentence (no empty boxes)', () => {
  const orders = PATH_MAP.map(([f]) => base(f, { final_artwork_image: FINAL })).concat([base('Delivered'), base('Payment Rejected'), base('Payment Rejected', { rejected_stage: 'balance' })]);
  for (const o of orders) {
    for (const s of J(o).steps) {
      assert.ok(s.title && s.title === s.title.trim(), o.flow_status + ' / ' + s.key + ' heading');
      assert.ok(s.text && s.text === s.text.trim(), o.flow_status + ' / ' + s.key + ' text');
      assert.ok(!/undefined|NaN|\[object/.test(s.title + s.text + s.pill + s.date), o.flow_status + ' / ' + s.key + ' has no junk text');
    }
  }
});

// ---------------------------------------------------------------- approval and payment
test('after the customer approves the artwork the order moves on to "Approved & Paid"', () => {
  const j = J(base('Artwork Completed', { final_artwork_image: FINAL, customer_confirmed: true, customer_confirmed_at: at(4) }));
  assert.equal(j.current, 4);
  assert.equal(j.steps[3].state, 'done');
  assert.equal(j.steps[3].action, null, 'nothing left to approve');
  assert.deepEqual(j.steps[3].meta, [{ k: 'You approved it on', v: '4 Dec' }]);
  // the old "status" says it too
  assert.equal(J(base('Artwork Completed', { status: 'Customer Confirmed' })).current, 4);
});

test('"Review & approve" appears only while there is a finished photo to approve', () => {
  assert.deepEqual(J(base('Artwork Completed', { final_artwork_image: FINAL })).steps[3].action, { label: 'Review & approve', href: '#artwork-review', external: false });
  assert.equal(J(base('Artwork Completed')).steps[3].action, null, 'no photo yet');
  assert.equal(J(base('Artwork Completed')).steps[3].title, 'Your artwork is finished');
  assert.equal(J(base('Artwork Completed', { final_artwork_image: FINAL })).steps[3].title, 'Your artwork is ready!');
});

test('a customer who paid everything up front stays on "In Progress" until the artwork exists', () => {
  assert.equal(J(base('Fully Paid')).current, 2);
  assert.equal(J(base('Fully Paid', { final_artwork_image: FINAL })).current, 5);
  assert.equal(J(base('Fully Paid', { customer_confirmed: true })).current, 5);
  assert.equal(J(base('Fully Paid', { flow_history: hist([['Artwork Completed', at(5)]]) })).current, 5);
});

test('"Pay now" shows only where a payment is actually due, with the order code in the link', () => {
  const adv = J(base('Advance Payment Pending'));
  assert.deepEqual(adv.steps[1].action, { label: 'Pay now', href: '/pay?order_code=KKA-123456-AB3DE', external: false });
  assert.equal(adv.steps[1].pill, 'Pay advance');
  const bal = J(base('Balance Payment Pending', { final_artwork_image: FINAL }));
  assert.equal(bal.steps[4].action.label, 'Pay now');
  assert.equal(bal.steps[4].pill, 'Pay balance');
  for (const f of ['Order Placed', 'Advance Payment Verification', 'Advance Payment Confirmed', 'Artwork in Production', 'Fully Paid', 'Packing', 'Shipped']) {
    assert.ok(J(base(f, { final_artwork_image: FINAL })).steps.every((s) => !s.action || s.action.label !== 'Pay now'), f + ' has no Pay now');
  }
  // older orders (before the workflow) were paid through their own links, so no new button
  assert.equal(J({ order_code: 'K1', status: 'Confirmed' }).steps[1].action, null);
  // strange order codes are encoded
  assert.equal(J(base('Advance Payment Pending', { order_code: 'A B&C' })).steps[1].action.href, '/pay?order_code=A%20B%26C');
});

test('a payment we could not verify is flagged on the right step and offers to pay again', () => {
  const a = J(base('Payment Rejected', { advance_paid: false, last_reject_note: 'The UTR number did not match.' }));
  assert.equal(a.alert, true);
  assert.equal(a.current, 1);
  assert.equal(a.steps[1].state, 'alert');
  assert.equal(a.steps[1].pill, 'Pay again');
  assert.equal(a.steps[1].action.label, 'Pay now');
  assert.match(a.steps[1].text, /UTR number did not match/);
  assert.equal(states(a), 'dattttt' + 't');
  const b = J(base('Payment Rejected', { advance_paid: true }));
  assert.equal(b.current, 4, 'the balance was rejected, so the advance step stays done');
  assert.equal(b.steps[4].state, 'alert');
  assert.equal(J(base('Payment Rejected', { rejected_stage: 'balance' })).current, 4);
  assert.equal(J(base('Payment Rejected', { rejected_stage: 'advance', advance_paid: true })).current, 4 - 3, 'the saved stage wins');
  // a very long note is cut short
  assert.ok(J(base('Payment Rejected', { last_reject_note: 'x'.repeat(5000) })).steps[1].text.length <= 240);
});

// ---------------------------------------------------------------- cancelled, refunded, older orders
test('a cancelled order shows a calm message instead of a timeline', () => {
  for (const o of [base('Order Cancelled'), { order_code: 'K1', status: 'Cancelled' }, base('Order Placed', { status: 'Cancelled' })]) {
    const j = J(o);
    assert.equal(j.mode, 'cancelled');
    assert.equal(j.headline, 'This order was cancelled');
    assert.equal(j.text, 'If you think this is a mistake, please contact us.');
    assert.deepEqual(j.steps, []);
    assert.equal(j.percent, 0);
  }
});

test('refunds are explained, started and completed', () => {
  const s = J(base('Refund Initiated'));
  const c = J(base('Refund Completed'));
  assert.equal(s.mode, 'refund'); assert.equal(c.mode, 'refund');
  assert.equal(s.headline, 'Your refund has been started');
  assert.equal(c.headline, 'Your refund is complete');
  assert.match(s.text, /cancelled/); assert.match(c.text, /refund is complete/);
});

test('orders from before the workflow (only the old status) still land on the right step', () => {
  const table = [['Received', 0], ['Confirmed', 1], ['In Progress', 2], ['Completed', 3], ['Artwork Sent - Awaiting Confirmation', 3],
    ['Customer Confirmed', 4], ['Packing', 5], ['Shipped', 6]];
  for (const [status, idx] of table) {
    const j = J({ order_code: 'K1', status });
    assert.equal(j.mode, 'flow', status);
    assert.equal(j.current, idx, status);
  }
  assert.equal(states(J({ order_code: 'K1', status: 'Delivered' })), 'dddddddd');
  assert.equal(J({ order_code: 'K1', status: 'Completed', balance_paid: true }).current, 5, 'old order with the balance paid');
  assert.equal(J({ order_code: 'K1', status: 'something odd' }).current, 0);
});

// ---------------------------------------------------------------- dates
test('dates are shown in Indian time, short, and the year only when it is not this year', () => {
  assert.equal(fmtDate(Date.parse('2026-12-05T20:00:00Z'), NOW), '6 Dec');          // 01:30 on the 6th in India
  assert.equal(fmtDate(Date.parse('2026-12-05T18:29:00Z'), NOW), '5 Dec');          // 23:59 on the 5th in India
  assert.equal(fmtDate(Date.parse('2025-12-20T10:00:00Z'), NOW), '20 Dec 2025');
  assert.equal(fmtDate(null, NOW), null);
  assert.equal(fmtDate(undefined, NOW), null);
  assert.equal(fmtDate(NaN, NOW), null);
  assert.equal(J(base('Order Placed', { created_at: '2026-12-05T20:00:00Z' })).steps[0].date, '6 Dec');
  assert.equal(J(base('Order Placed', { created_at: '2025-03-02T10:00:00Z' })).steps[0].date, '2 Mar 2025');
});

test('each step shows when it happened, from the order history', () => {
  const h = hist([['Advance Payment Confirmed', at(2)], ['Artwork in Production', at(3)], ['Artwork Completed', at(5)], ['Fully Paid', at(6)], ['Packing', at(7)], ['Shipped', at(8)], ['Delivered', at(9)]]);
  const j = J(base('Delivered', { flow_history: h, created_at: at(1) }), Date.parse('2026-12-10T06:00:00Z'));
  assert.deepEqual(j.steps.map((s) => s.date), ['1 Dec', '2 Dec', '3 Dec', '5 Dec', '6 Dec', '7 Dec', '8 Dec', '9 Dec']);
  // the dedicated time stamps win for shipping and delivery
  const k = J(base('Delivered', { flow_history: h, dispatched_at: at(8, 18), delivered_at: at(9, 17) }), Date.parse('2026-12-10T06:00:00Z'));
  assert.equal(k.steps[6].date, '8 Dec'); assert.equal(k.steps[7].date, '9 Dec');
  // production falls back to the day the advance was confirmed
  assert.equal(J(base('Artwork in Production', { flow_history: hist([['Advance Payment Confirmed', at(2)]]) })).steps[2].date, '2 Dec');
});

test('steps still to come never show a date, and a bad date shows nothing', () => {
  const j = J(base('Advance Payment Pending', { flow_history: hist([['Shipped', at(8)]]), delivered_at: at(9), dispatched_at: at(8) }));
  for (let i = 2; i < 8; i++) assert.equal(j.steps[i].date, '', 'step ' + (i + 1));
  const bad = J(base('Shipped', { created_at: 'not a date', flow_history: hist([['Packing', 'garbage'], ['Shipped', null]]), dispatched_at: 'nope' }));
  assert.ok(bad.steps.every((s) => s.date === ''), 'no Invalid Date');
});

test('the preferred delivery date is shown on the last step until it is delivered', () => {
  assert.equal(J(base('Order Placed', { delivery_date: '2026-12-20' })).steps[7].text, 'Preferred delivery date: 20 Dec.');
  assert.equal(J(base('Order Placed', { delivery_date: 'before Diwali' })).steps[7].text, 'Preferred delivery date: before Diwali.');
  assert.equal(J(base('Order Placed')).steps[7].text, 'We will let you know as soon as it arrives.');
});

// ---------------------------------------------------------------- photos, notes, shipping
test('the best photo for each step is used, and only where one exists', () => {
  const o = base('Artwork Completed', { reference_image: 'https://x/ref.jpg', progress_image: 'https://x/prog.jpg', final_artwork_image: FINAL,
    progress_note: '  Shading the\n background now.  ', progress_sent_at: at(4) });
  const j = J(o);
  assert.deepEqual(j.steps[0].photo, { url: 'https://x/ref.jpg', alt: 'The photo you sent us' });
  assert.deepEqual(j.steps[2].photo, { url: 'https://x/prog.jpg', alt: 'Your artwork in progress' });
  assert.deepEqual(j.steps[3].photo, { url: FINAL, alt: 'Your finished artwork' });
  for (const i of [1, 4, 5, 6, 7]) assert.equal(j.steps[i].photo, null, 'step ' + (i + 1) + ' has a drawing, not a photo');
  assert.equal(j.steps[2].note, 'Shading the background now.');
  assert.equal(j.steps[2].photoCaption, 'Update from 4 Dec');
  assert.equal(J(base('Order Placed')).steps[0].photo, null);
});

test('the artist note about progress is shown only once that step has started', () => {
  const o = { progress_note: 'Almost there!', progress_image: 'https://x/p.jpg' };
  assert.equal(J(base('Advance Payment Pending', o)).steps[2].note, '', 'step 3 has not started');
  assert.equal(J(base('Artwork in Production', o)).steps[2].note, 'Almost there!');
  assert.equal(J(base('Shipped', o)).steps[2].note, 'Almost there!', 'and it stays on the finished step');
  assert.ok(J(base('Artwork in Production', { progress_note: 'y'.repeat(2000) })).steps[2].note.length <= 400);
});

test('the small order card shows the order code, the size and type, and the best photo', () => {
  assert.deepEqual(J(base('Order Placed')).strip, { code: 'KKA-123456-AB3DE', label: 'A3 Pencil Art', photo: null });
  assert.equal(J(base('Order Placed', { reference_image: 'r' })).strip.photo, 'r');
  assert.equal(J(base('Order Placed', { reference_image: 'r', progress_image: 'p' })).strip.photo, 'p');
  assert.equal(J(base('Order Placed', { reference_image: 'r', progress_image: 'p', final_artwork_image: 'f' })).strip.photo, 'f');
  assert.equal(J(base('Order Placed', { size: '', art_type: 'Charcoal' })).strip.label, 'Charcoal');
  assert.ok(J(base('Order Placed', { order_code: 'Z'.repeat(999) })).strip.code.length <= 60);
});

// ---------------------------------------------------------------- the artwork the customer picked from the shop
const PICK = { url: 'https://res.cloudinary.com/x/image/upload/v1/krishna.jpg', title: 'Little Krishna' };
const ORIG = { order_type: 'original', artwork_id: '64b7f0c2a1b2c3d4e5f60718', artwork_title: 'Little Krishna' };

test('a ready-made original shows the artwork the customer picked (their own photo is never replaced)', () => {
  const j = J(base('Advance Payment Pending', ORIG), undefined);
  assert.equal(j.steps[0].photo, null, 'without the pick there is nothing to show');
  const p = buildJourney(base('Advance Payment Pending', ORIG), { now: NOW, chosen: PICK });
  assert.deepEqual(p.steps[0].photo, { url: PICK.url, alt: 'The artwork you chose' });
  assert.deepEqual(p.steps[0].meta, [{ k: 'You chose', v: 'Little Krishna' }]);
  assert.deepEqual(p.steps[2].photo, { url: PICK.url, alt: 'The artwork you chose' }, 'the original is already made, so it shows while "In Progress" too');
  assert.deepEqual(p.steps[3].photo, { url: PICK.url, alt: 'The artwork you chose' });
  assert.equal(p.strip.photo, PICK.url);
  // a photo the artist sent always wins on its own step
  const sent = buildJourney(base('Artwork Completed', Object.assign({ final_artwork_image: FINAL, progress_image: 'https://x/p.jpg' }, ORIG)), { now: NOW, chosen: PICK });
  assert.equal(sent.steps[3].photo.url, FINAL); assert.equal(sent.steps[2].photo.url, 'https://x/p.jpg'); assert.equal(sent.strip.photo, FINAL);
  // a customer photo wins on step 1
  const mine = buildJourney(base('Order Placed', { reference_image: 'https://x/mine.jpg' }), { now: NOW, chosen: PICK });
  assert.equal(mine.steps[0].photo.url, 'https://x/mine.jpg');
});

test('an order based on a shop artwork keeps the customer photo, says which artwork it is based on, and never fills the artist steps', () => {
  const o = base('Artwork in Production', { source_artwork_id: '64b7f0c2a1b2c3d4e5f60718', reference_image: 'https://x/mine.jpg' });
  const j = buildJourney(o, { now: NOW, chosen: PICK });
  assert.equal(j.steps[0].photo.url, 'https://x/mine.jpg');
  assert.deepEqual(j.steps[0].meta, [{ k: 'Based on', v: 'Little Krishna' }]);
  assert.equal(j.steps[2].photo, null, 'the shop artwork is not the customer\'s piece in progress');
  assert.equal(j.steps[3].photo, null);
  // no customer photo: the chosen artwork stands in on step 1 only
  const k = buildJourney(base('Artwork in Production', { source_artwork_id: '64b7f0c2a1b2c3d4e5f60718' }), { now: NOW, chosen: PICK });
  assert.deepEqual(k.steps[0].photo, { url: PICK.url, alt: 'The artwork you chose' });
  assert.equal(k.steps[2].photo, null); assert.equal(k.steps[3].photo, null);
  assert.equal(k.strip.photo, PICK.url);
  assert.equal(k.steps[0].meta[0].v, 'Little Krishna');
});

test('only a real web or site address is accepted as the picked picture', () => {
  const photo = (chosen) => buildJourney(base('Order Placed'), { now: NOW, chosen }).steps[0].photo;
  assert.equal(photo({ url: '/uploads/krishna.jpg', title: 'k' }).url, '/uploads/krishna.jpg');
  assert.equal(photo({ url: 'http://x.example/a.jpg', title: 'k' }).url, 'http://x.example/a.jpg');
  for (const bad of ['javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.example/x.jpg', 'ftp://x/y.jpg', '', null, undefined, 42, {}, 'has space.jpg']) assert.equal(photo({ url: bad, title: 'k' }), null, 'rejected: ' + String(bad));
  for (const bad of [null, undefined, 'text', 7, []]) assert.equal(photo(bad), null);
  assert.equal(buildJourney(base('Order Placed'), { now: NOW, chosen: { url: PICK.url, title: '  Little\n Krishna  ' } }).steps[0].meta[0].v, 'Little Krishna');
  assert.ok(buildJourney(base('Order Placed'), { now: NOW, chosen: { url: PICK.url, title: 'T'.repeat(999) } }).steps[0].meta[0].v.length <= 120);
});

test('a ready-made original goes straight on to packing once paid, and never says an artist is painting it', () => {
  const paid = J(base('Fully Paid', ORIG));
  assert.equal(paid.current, 5, 'Packed is next');
  assert.equal(states(paid), 'dddddctt');
  assert.equal(paid.steps[5].title, 'Getting ready to pack');
  // the same payment for a commission that has not been painted yet stays on "In Progress"
  assert.equal(J(base('Fully Paid')).current, 2);
  const words = J(base('Advance Payment Pending', ORIG)).steps.map((s) => s.title + ' ' + s.text).join(' | ');
  assert.ok(!/working on your piece|being created|Artwork created|Starting your artwork/.test(words), 'no painting wording for an original: ' + words);
  const j = J(base('Fully Paid', ORIG));
  assert.deepEqual([2, 3, 4].map((i) => j.steps[i].title), ['Ready-made original', 'Artwork ready', 'Paid']);
  assert.equal(j.steps[0].text, 'We have your order for this original artwork.');
  assert.equal(J(base('Advance Payment Pending', ORIG)).steps[4].title, 'Payment');
  assert.match(J(base('Advance Payment Pending', ORIG)).steps[2].text, /already made/);
});

test('"Order received" only mentions a reference photo when there is one', () => {
  assert.equal(J(base('Awaiting Admin Confirmation', { reference_image: 'https://x/m.jpg' })).steps[0].state, 'current');
  assert.equal(J(base('Advance Payment Pending', { reference_image: 'https://x/m.jpg' })).steps[0].text, 'We have your order and your reference photo.');
  assert.equal(J(base('Advance Payment Pending')).steps[0].text, 'We have your order.');
});

test('courier details appear once shipped, and only safe web links become a button', () => {
  const full = J(base('Shipped', { courier_name: 'DTDC', tracking_number: 'D123', tracking_url: 'https://t.example/x?y=1' }));
  assert.deepEqual(full.steps[6].meta, [{ k: 'Courier', v: 'DTDC' }, { k: 'Tracking no.', v: 'D123' }]);
  assert.deepEqual(full.steps[6].action, { label: 'Track your parcel', href: 'https://t.example/x?y=1', external: true });
  assert.match(full.steps[6].text, /Sent with DTDC/);
  assert.equal(J(base('Shipped', { tracking_url: 'http://t.example/x' })).steps[6].action.href, 'http://t.example/x');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,hi', 'ftp://x.example/y', '//evil.example', '/relative', 'https://has space.example']) {
    assert.equal(J(base('Shipped', { tracking_url: bad })).steps[6].action, null, 'rejected: ' + bad);
  }
  // before it ships there is nothing to show
  const early = J(base('Packing', { courier_name: 'DTDC', tracking_number: 'D123', tracking_url: 'https://t.example/x' }));
  assert.deepEqual(early.steps[6].meta, []); assert.equal(early.steps[6].action, null);
});

test('once delivered, the customer is invited to leave a review and to share a photo', () => {
  assert.deepEqual(J(base('Delivered')).steps[7].action, { label: 'Leave a review', href: '/about#leave-review', external: false });
  assert.deepEqual(J(base('Delivered')).steps[7].action2, { label: 'Share your photo', href: '/gallery', external: false });
  assert.equal(J(base('Shipped')).steps[7].action, null);
  assert.equal(J(base('Shipped')).steps[7].action2, null);
});

// ---------------------------------------------------------------- odd data
test('missing or strange data never throws and still gives eight sensible steps', () => {
  for (const o of [null, undefined, {}, 'text', [], 42, true, { flow_history: 'nope' }, { flow_history: [null, 5, {}, { to: 'Shipped' }] },
    { order_code: { a: 1 }, size: [], art_type: 7, created_at: {}, flow_status: 'Shipped' }, base('Shipped', { flow_history: [{ at: {}, to: 'Packing' }] })]) {
    const j = J(o);
    assert.equal(j.mode, 'flow');
    assert.equal(j.steps.length, 8);
    assert.ok(Number.isInteger(j.percent) && j.percent >= 0 && j.percent <= 100);
    assert.ok(j.selected >= 0 && j.selected <= 7);
  }
  // the order is never changed
  const o = base('Shipped', { flow_history: hist([['Shipped', at(8)]]) });
  const before = JSON.stringify(o);
  J(o);
  assert.equal(JSON.stringify(o), before);
});

// ---------------------------------------------------------------- the wiring (read as text, like the other page tests)
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const routes = read('routes/orders.js');
const trackPage = read('views/track-order.ejs');
const partial = read('views/partials/track-journey.ejs');
const awPartial = read('views/partials/artwork-review.ejs');   // the finished-artwork box (moved out of the page so it can come first)
const markup = (src) => src.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<%[\s\S]*?%>/g, '');

// EJS silently drops a stray "%>" in plain text, which would break the page on the live site: tags must strictly alternate.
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

test('both templates have balanced EJS tags', () => {
  assert.deepEqual(ejsProblems(trackPage), [], 'views/track-order.ejs');
  assert.deepEqual(ejsProblems(partial), [], 'views/partials/track-journey.ejs');
  assert.deepEqual(ejsProblems('a <%= 1 %> b %> c'), ['line 1: stray "%>" in plain text'], 'the checker itself works');
});

test('the tracking route builds the journey and survives a failure', () => {
  assert.match(routes, /require\('\.\.\/services\/journey'\)\.buildJourney\(order, \{ chosen, deliveryRange \}\)/);
  assert.match(routes, /catch \(e\) \{ console\.error\('\[track-order\] journey failed:'/);
  assert.match(routes, /res\.render\('track-order', Object\.assign\(\{\s*paySum, journey,/);
});

test('the tracking route looks up the artwork the customer picked (size photo first, then the main photo) and survives a failure', () => {
  assert.match(routes, /order\.artwork_id \|\| order\.source_artwork_id/);
  assert.match(routes, /db\.findById\('artworks', pickedId\)/);
  assert.match(routes, /bySize\[order\.size\] \|\| art\.image/);
  assert.match(routes, /\/\^\[a-f0-9\]\{24\}\$\/i\.test\(String\(pickedId\)\)/, 'only a well-formed id is looked up');
  assert.match(routes, /catch \(e\) \{ console\.error\('\[track-order\] picked artwork lookup failed:'/);
  // the order form saves exactly these two fields, so the lookup reads the right ones
  assert.match(routes, /artwork_id: originalArtwork \? originalArtwork\.id : null/);
  assert.match(routes, /source_artwork_id: commissionRef \? commissionRef\.id : null/);
  // and the admin "progress" and "send finished artwork" forms save the photos the journey reads
  const adminOrders = read('routes/admin/orders.js');
  assert.match(adminOrders, /progress_image, progress_note: req\.body\.note \|\| '', progress_sent_at/);
  assert.match(adminOrders, /final_artwork_image,\s*\n\s*final_artwork_note: req\.body\.note \|\| ''/);
});

test('the tracking page shows the journey, keeps the simple tracker as a fallback, and has the anchors the journey links to', () => {
  assert.match(trackPage, /hasJourney = \(typeof journey !== 'undefined' && journey && journey\.mode\)/);
  assert.match(trackPage, /include\('partials\/track-journey', \{ journey: journey \}\)/);
  assert.match(trackPage, /class="tracker-wrap"/, 'old tracker still there for the fallback');
  assert.match(trackPage, /id="order-details"/);
  assert.match(awPartial, /id="artwork-review"/);
  assert.match(trackPage, /include\('partials\/artwork-review', \{ top: (true|false) \}\)/);
  assert.match(partial, /href="#order-details"/);
  // the "Review & approve" button points at the same anchor
  const href = J(base('Artwork Completed', { final_artwork_image: FINAL })).steps[3].action.href;
  assert.equal(href, '#artwork-review');
  assert.ok(awPartial.includes('id="' + href.slice(1) + '"'));
});

test('the finished artwork is shown whole (never cropped or zoomed) and gets a side-by-side layout on wide screens', () => {
  const img = awPartial.split('\n').find((l) => l.includes('alt="Your finished artwork"'));
  assert.ok(img, 'finished artwork image found');
  assert.match(img, /object-fit:\s*contain/);
  assert.match(img, /aspect-ratio:\s*auto/);
  assert.match(img, /transform:\s*none !important/);
  assert.match(img, /height:\s*auto/);
  assert.match(img, /max-height:\s*80vh/);
  assert.match(awPartial, /class="aw-grid"/);
  assert.match(awPartial, /@media \(min-width: 760px\)/);
  assert.match(awPartial, /\.aw-grid\.is-wide \{ display: block; \}/, 'landscape photos stay stacked and big');
  // everything that was inside the box before (confirm, adjustment, code check) is still inside it
  const body = awPartial.slice(awPartial.indexOf('class="aw-body"'));
  for (const needle of ['/track-order/confirm', '/track-order/revision', '/track-order/otp/send', '/track-order/otp/verify']) assert.ok(body.includes(needle), needle);
});

test('nothing the site security policy would block: no blob: pictures, no inline on...= handlers', () => {
  assert.ok(!/blob:/.test(trackPage) && !/blob:/.test(partial) && !/blob:/.test(awPartial));
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(markup(trackPage)), 'track-order.ejs');
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(markup(awPartial)), 'artwork-review.ejs');
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(markup(partial)), 'track-journey.ejs');
  // resized pictures go through the site helper only when it exists, and every picture can fall back to the original
  assert.match(partial, /typeof cld === 'function'/);
  assert.match(awPartial, /typeof cld === 'function'/);
  assert.equal((partial.match(/<img /g) || []).length, (partial.match(/data-full=/g) || []).length, 'every picture has its original as a fallback');
});

test('the journey card uses a drawing for every step and keeps clear of the generic .card styles', () => {
  for (let i = 0; i < TOTAL; i++) assert.ok(partial.includes('<symbol id="jr-i' + i + '"'), 'drawing for step ' + (i + 1));
  assert.ok(!/<symbol id="jr-i8"/.test(partial), 'exactly eight drawings');
  assert.ok(!/class="[^"]*\bcard\b/.test(markup(partial)), 'the .card rules crop pictures and lift on hover');
  assert.match(partial, /aria-pressed/);
  assert.match(partial, /prefers-reduced-motion: reduce/);
});

test('only the website colours are used (every colour comes from a site variable, with a plain fallback)', () => {
  const offenders = partial.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /#[0-9a-fA-F]{3,8}\b/.test(l) && !/var\(--|--jr-|color-mix/.test(l));
  assert.deepEqual(offenders.map(([n]) => n), [], 'hard-coded colours outside the variable definitions');
  for (const v of ['--gold', '--accent', '--accent-dark', '--paper', '--text-primary', '--text-secondary', '--bg-primary', '--bg-secondary', '--border-color']) {
    assert.ok(partial.includes('var(' + v + ','), v + ' drives the card colours (so themes and dark mode apply)');
  }
});
