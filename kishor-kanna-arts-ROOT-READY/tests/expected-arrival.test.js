// "Expected to arrive" once a parcel has shipped (services/arrival.js).
//   * it is the day the parcel was sent (Indian time) plus the delivery days typed for the customer's country group in
//     Admin > Delivery & Extra Charges, written as a short date range such as "20-22 Dec"
//   * nothing is shown when no days were typed for that group, when the day it was sent is not known, when the parcel is not on its way,
//     or when the last expected day has already passed
//   * the Track Order page, the "Send tracking details" WhatsApp message and the shipped email all use that one function, so they
//     always show the same dates, and they agree with the delivery time the customer saw on the order form
//   * nothing changes for anyone while no days are typed: every message and page is exactly as before
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/orders', 'routes/admin/orders']);
const { mongo, call, mail, ADMIN } = H;
const arrival = require('../services/arrival');
const pricing = require('../services/pricing');
const share = require('../services/shipping-share');
const messages = require('../services/messages');
const { buildJourney } = require('../services/journey');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ist = (s) => Date.parse(s + '+05:30');                 // a time on Indian time
const SENT = ist('2026-12-18T10:00:00');                     // Friday 18 Dec 2026, 10:00
const SENT_ISO = '2026-12-18T10:00:00+05:30';
const R = (a, b) => ({ minDays: a, maxDays: b });
const D = '\u2013';                                          // the dash between two dates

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

// ---------------------------------------------------------------- the date maths
test('the days are counted from the day it was sent: 2 to 4 days after 18 Dec is 20 to 22 Dec', () => {
  assert.deepEqual(arrival.expected(SENT, R(2, 4), SENT), { label: '20' + D + '22 Dec', first: '2026-12-20', last: '2026-12-22' });
  assert.equal(arrival.expected(SENT, R(1, 2), SENT).label, '19' + D + '20 Dec');
  assert.equal(arrival.expected(SENT, R(10, 15), SENT).label, '28 Dec ' + D + ' 2 Jan 2027');
});

test('one date is written once, and a range inside one month shares the month', () => {
  assert.equal(arrival.expected(SENT, R(3, 3), SENT).label, '21 Dec');
  assert.equal(arrival.expected(SENT, R(1, 1), SENT).label, '19 Dec');
  assert.equal(arrival.expected(SENT, R(5, 8), SENT).label, '23' + D + '26 Dec');
});

test('a range that crosses a month or a year says so, and the year is written only when the last date is not in the current year', () => {
  assert.equal(arrival.expected(ist('2026-11-28T10:00:00'), R(2, 6), ist('2026-11-28T10:00:00')).label, '30 Nov ' + D + ' 4 Dec');
  const dec27 = ist('2026-12-27T10:00:00');
  assert.equal(arrival.expected(dec27, R(2, 6), dec27).label, '29 Dec ' + D + ' 2 Jan 2027', 'the last date is in next year');
  assert.equal(arrival.expected(dec27, R(2, 6), ist('2027-01-01T10:00:00')).label, '29 Dec ' + D + ' 2 Jan', 'looked at in January, 2027 is the current year');
  const dec29 = ist('2026-12-29T10:00:00');
  assert.equal(arrival.expected(dec29, R(5, 9), dec29).label, '3' + D + '7 Jan 2027');
  assert.equal(arrival.expected(dec29, R(5, 5), dec29).label, '3 Jan 2027');
  const feb27 = ist('2028-02-27T10:00:00');
  assert.equal(arrival.expected(feb27, R(2, 3), feb27).label, '29 Feb ' + D + ' 1 Mar', '2028 is a leap year');
  const feb27b = ist('2027-02-27T10:00:00');
  assert.equal(arrival.expected(feb27b, R(1, 2), feb27b).label, '28 Feb ' + D + ' 1 Mar');
});

test('the day is the Indian day: just before and just after midnight on Indian time', () => {
  const late = ist('2026-12-18T23:59:00'), early = ist('2026-12-19T00:00:00');
  assert.equal(arrival.expected(late, R(2, 2), late).first, '2026-12-20', '23:59 on the 18th is still the 18th');
  assert.equal(arrival.expected(early, R(2, 2), early).first, '2026-12-21', '00:00 on the 19th is already the 19th (it is still the 18th in UTC)');
  assert.equal(new Date(early).getUTCDate(), 18, 'the check really is across the UTC day');
});

test('it is shown up to and including the last day, and not after it', () => {
  assert.ok(arrival.expected(SENT, R(2, 4), SENT), 'the day it was sent');
  assert.ok(arrival.expected(SENT, R(2, 4), ist('2026-12-21T12:00:00')), 'in the middle of the range');
  assert.ok(arrival.expected(SENT, R(2, 4), ist('2026-12-22T23:59:00')), 'late on the last day');
  assert.equal(arrival.expected(SENT, R(2, 4), ist('2026-12-23T00:00:00')), null, 'the next day has begun');
  assert.ok(arrival.expected(SENT, R(2, 4), Date.parse('2026-12-22T18:25:00Z')), '23:55 on the 22nd on Indian time (still the 22nd)');
  assert.equal(arrival.expected(SENT, R(2, 4), Date.parse('2026-12-22T18:35:00Z')), null, '00:05 on the 23rd on Indian time (it is still the 22nd in UTC)');
  assert.equal(arrival.expected(SENT, R(2, 4), ist('2027-03-01T10:00:00')), null, 'long after');
});

test('nothing is made up when there is nothing sensible to work out', () => {
  const bad = [[SENT, null], [SENT, undefined], [SENT, {}], [SENT, R(0, 4)], [SENT, R(2, 0)], [SENT, R(5, 3)], [SENT, R('2', '4')], [SENT, R(2.5, 4)], [SENT, R(2, 4.5)],
    [SENT, R(NaN, 4)], [SENT, R(2, NaN)], [SENT, R(-1, 4)], [SENT, R(2, Infinity)], [SENT, 'x'], [SENT, R(2)], [SENT, { maxDays: 4 }],
    [null, R(2, 4)], [undefined, R(2, 4)], ['', R(2, 4)], ['not a date', R(2, 4)], [NaN, R(2, 4)]];
  bad.forEach(([when, range]) => assert.equal(arrival.expected(when, range, SENT), null, JSON.stringify([String(when), range])));
  [null, undefined, '', 'not a date', NaN].forEach((when) => assert.equal(arrival.expected(when, R(2, 4), 0), null, 'an unknown day it was sent is never counted as 1 Jan 1970: ' + String(when)));
  assert.equal(arrival.expected(SENT, R(2, 4), NaN), null, 'a broken clock gives nothing');
  assert.equal(arrival.expected(SENT, R(2, 4), Infinity), null);
});

test('the time it was sent may be written as text, a Date or a number', () => {
  const want = arrival.expected(SENT, R(2, 4), SENT);
  assert.deepEqual(arrival.expected(SENT_ISO, R(2, 4), SENT), want);
  assert.deepEqual(arrival.expected(new Date(SENT), R(2, 4), SENT), want);
  assert.deepEqual(arrival.expected(SENT, R(2, 4), SENT_ISO && SENT), want);
});

test('without a clock given it uses the real time: just sent works, sent long ago does not', () => {
  assert.ok(arrival.expected(Date.now() - 3600 * 1000, R(2, 4)), 'sent an hour ago');
  assert.equal(arrival.expected(Date.now() - 400 * 86400000, R(2, 4)), null, 'sent more than a year ago');
  assert.ok(arrival.expected(Date.now() - 3600 * 1000, R(2, 4), null), 'a missing clock means the real one');
});

// ---------------------------------------------------------------- when it was sent
test('when it was sent: the day the tracking was saved, else the first time it moved to Shipped', () => {
  const T1 = '2026-12-18T10:00:00+05:30', T2 = '2026-12-19T09:00:00+05:30', T3 = '2026-12-20T09:00:00+05:30';
  assert.equal(arrival.shippedAtMs({ dispatched_at: T1 }), Date.parse(T1));
  assert.equal(arrival.shippedAtMs({ dispatched_at: T1, flow_history: [{ to: 'Shipped', at: T2 }] }), Date.parse(T1), 'the time tracking was saved wins');
  assert.equal(arrival.shippedAtMs({ flow_history: [{ to: 'Packing', at: T1 }, { to: 'Shipped', at: T2 }, { to: 'Shipped', at: T3 }] }), Date.parse(T2), 'only Shipped counts');
  assert.equal(arrival.shippedAtMs({ flow_history: [{ to: 'Shipped', at: T3 }, { to: 'Shipped', at: T2 }] }), Date.parse(T2), 'the first time, even when it is listed later');
  assert.equal(arrival.shippedAtMs({ dispatched_at: 'garbage', flow_history: [{ to: 'Shipped', at: T2 }] }), Date.parse(T2), 'an unreadable time is skipped');
  assert.equal(arrival.shippedAtMs({ dispatched_at: '', flow_history: [{ to: 'Shipped', at: T2 }] }), Date.parse(T2));
  assert.equal(arrival.shippedAtMs({ flow_history: [{ to: 'Shipped', at: 'x' }, { to: 'Shipped', at: T2 }] }), Date.parse(T2));
  assert.equal(arrival.shippedAtMs({ dispatched_at: new Date(T1) }), Date.parse(T1), 'a stored Date works too');
  [null, undefined, {}, 'x', 5, { flow_history: [] }, { flow_history: 'x' }, { flow_history: [null, { to: 'Packing', at: T1 }] }, { dispatched_at: '' },
    { flow_history: [{ to: 'Shipped' }] }, { flow_history: [{ to: 'Shipped', at: null }] }].forEach((o) => assert.equal(arrival.shippedAtMs(o), null, JSON.stringify(o)));
});

test('for an order that was sent, the date is worked out from the order itself', () => {
  assert.deepEqual(arrival.forOrder({ dispatched_at: SENT_ISO }, R(2, 4), SENT), arrival.expected(SENT, R(2, 4), SENT));
  assert.equal(arrival.forOrder({ dispatched_at: SENT_ISO }, R(2, 4), SENT).label, '20' + D + '22 Dec');
  assert.equal(arrival.forOrder({ dispatched_at: SENT_ISO }, R(2, 4), ist('2030-01-01T10:00:00')), null, 'it uses the clock it is given (a long time later)');
  assert.equal(arrival.forOrder({}, R(2, 4), SENT), null, 'sent, but we do not know when');
  assert.equal(arrival.forOrder({ dispatched_at: SENT_ISO }, null, SENT), null, 'no delivery time typed');
});

// ---------------------------------------------------------------- the delivery days of a country
const CFG = pricing.normalizeConfig({
  zones: [
    { name: 'India', charge: 150, countries: ['India'], minDays: 2, maxDays: 4 },
    { name: 'Neighbours', charge: 900, countries: ['Nepal', 'Bhutan'], minDays: 5, maxDays: 8 },
    { name: 'West', charge: 1500, countries: ['France', 'Germany'], minDays: 7, maxDays: 12 },
    { name: 'No time here', charge: 1800, countries: ['Japan'] }
  ],
  rest: { name: 'Rest of the world', charge: 2000, minDays: 10, maxDays: 15 }
});

test('a country gets the days of its own group; a group with no time gives none (not the rest of the world\'s)', () => {
  assert.deepEqual(pricing.deliveryRange(CFG, 'India'), R(2, 4));
  assert.deepEqual(pricing.deliveryRange(CFG, 'Nepal'), R(5, 8));
  assert.deepEqual(pricing.deliveryRange(CFG, 'Germany'), R(7, 12));
  assert.equal(pricing.deliveryRange(CFG, 'Japan'), null, 'its group has no time, and it must not borrow the rest of the world\'s');
  assert.deepEqual(pricing.deliveryRange(CFG, 'Brazil'), R(10, 15), 'a country in no group is in the rest of the world');
  assert.deepEqual(pricing.deliveryRange(CFG, 'Atlantis'), R(10, 15));
  assert.deepEqual(pricing.deliveryRange(CFG, '  india '), R(2, 4), 'capitals and spaces do not matter');
  assert.deepEqual(pricing.deliveryRange(CFG, 'FRANCE'), R(7, 12));
  [undefined, null, '', '   '].forEach((c) => assert.equal(pricing.deliveryRange(CFG, c), null, JSON.stringify(c) + ' has no country'));
  [null, undefined, {}, { zones: 'x', rest: {} }, { zones: [] }].forEach((c) => assert.equal(pricing.deliveryRange(c, 'India'), null, 'no usable settings'));
  assert.equal(pricing.deliveryRange(pricing.normalizeConfig({}), 'India'), null, 'nothing typed (the shop\'s settings as they are today) means no time at all');
  assert.equal(pricing.deliveryRange(pricing.normalizeConfig({}), 'Brazil'), null);
  const restOnly = pricing.normalizeConfig({ rest: { name: 'Rest', charge: 2000, minDays: 9, maxDays: 9 } });
  assert.deepEqual(pricing.deliveryRange(restOnly, 'Brazil'), R(9, 9), 'only the rest of the world has a time');
  assert.equal(pricing.deliveryRange(restOnly, 'India'), null, 'India is in the shop\'s own India group, which has none');
});

test('every country gets the same delivery time here as the order form shows it', () => {
  const pub = pricing.publicConfig(CFG);
  const names = pricing.COUNTRIES.concat(['Atlantis', ' india ', 'FRANCE', 'Japan', '']);
  assert.ok(names.length > 190);
  names.forEach((c) => {
    const r = pricing.deliveryRange(CFG, c);
    assert.equal(r ? pricing.daysText(r.minDays, r.maxDays) : '', pricing.core.deliveryDays(pub, c), JSON.stringify(c));
  });
});

// ---------------------------------------------------------------- the Track Order page
const NOW = ist('2026-12-19T12:00:00');
const shippedOrder = (over) => Object.assign({ order_code: 'KKA-123456-AB3DE', flow_status: 'Shipped', status: 'Shipped', size: 'A3', art_type: 'Pencil Art', country: 'India',
  created_at: '2026-12-01T09:30:00+05:30', courier_name: 'DTDC', tracking_number: 'D123', tracking_url: 'https://courier.test/t?id=1', dispatched_at: SENT_ISO, flow_history: [] }, over || {});
const stepOf = (j) => j.steps.find((s) => s.key === 'shipped');
const rowsOf = (j) => [].concat(...j.steps.map((s) => s.meta)).filter((m) => m.k === 'Expected arrival');

test('on the Shipped step: Courier, Tracking no., Expected arrival, then the courier button', () => {
  const j = buildJourney(shippedOrder(), { now: NOW, deliveryRange: R(2, 4) });
  const s = stepOf(j);
  assert.equal(s.state, 'current');
  assert.deepEqual(s.meta, [{ k: 'Courier', v: 'DTDC' }, { k: 'Tracking no.', v: 'D123' }, { k: 'Expected arrival', v: 'About 20' + D + '22 Dec' }]);
  assert.equal(s.action.label, 'Track your parcel');
  assert.equal(s.date, '18 Dec', 'the Shipped step shows the same day the days are counted from');
  assert.equal(rowsOf(j).length, 1, 'only once on the whole page');
});

test('with no delivery days the page is exactly as it was', () => {
  const plain = buildJourney(shippedOrder(), { now: NOW });
  assert.deepEqual(plain, buildJourney(shippedOrder(), { now: NOW, deliveryRange: null }));
  assert.deepEqual(plain, buildJourney(shippedOrder(), { now: NOW, deliveryRange: undefined }));
  assert.deepEqual(stepOf(plain).meta, [{ k: 'Courier', v: 'DTDC' }, { k: 'Tracking no.', v: 'D123' }]);
  assert.equal(rowsOf(plain).length, 0);
  assert.doesNotThrow(() => buildJourney(shippedOrder()), 'no options at all');
  assert.equal(rowsOf(buildJourney(shippedOrder())).length, 0);
  assert.equal(rowsOf(buildJourney(shippedOrder(), { now: NOW, deliveryRange: R(0, 0) })).length, 0, 'a broken range shows nothing');
});

test('only while the parcel is on its way: not before it ships, not after it is delivered, not for a cancelled order', () => {
  const opts = { now: NOW, deliveryRange: R(2, 4) };
  assert.equal(rowsOf(buildJourney(shippedOrder({ flow_status: 'Packing', status: 'Packing' }), opts)).length, 0, 'still being packed');
  assert.equal(rowsOf(buildJourney(shippedOrder({ flow_status: 'Fully Paid', status: 'Completed' }), opts)).length, 0, 'paid, not packed');
  const delivered = buildJourney(shippedOrder({ flow_status: 'Delivered', status: 'Delivered', delivered_at: '2026-12-19T09:00:00+05:30' }), opts);
  assert.equal(stepOf(delivered).state, 'done');
  assert.equal(rowsOf(delivered).length, 0, 'it has arrived: nothing to expect any more');
  assert.deepEqual(stepOf(delivered).meta, [{ k: 'Courier', v: 'DTDC' }, { k: 'Tracking no.', v: 'D123' }], 'the rest of the finished step is unchanged');
  const cancelled = buildJourney(shippedOrder({ flow_status: 'Order Cancelled', status: 'Cancelled' }), opts);
  assert.equal(cancelled.mode, 'cancelled');
  assert.equal(cancelled.steps.length, 0);
  assert.equal(buildJourney(shippedOrder({ flow_status: 'Refund Initiated' }), opts).steps.length, 0);
});

test('up to and including the last day, and not after: a late parcel shows no date that has gone by', () => {
  const j = (now) => buildJourney(shippedOrder(), { now, deliveryRange: R(2, 4) });
  assert.equal(rowsOf(j(ist('2026-12-22T21:00:00'))).length, 1, 'late on the last day');
  assert.equal(rowsOf(j(ist('2026-12-23T00:30:00'))).length, 0, 'the day after');
  const late = stepOf(j(ist('2026-12-30T12:00:00')));
  assert.deepEqual(late.meta, [{ k: 'Courier', v: 'DTDC' }, { k: 'Tracking no.', v: 'D123' }], 'courier and number are still there');
  assert.equal(late.action.label, 'Track your parcel', 'and so is the courier\'s button, which is the real answer for a late parcel');
});

test('when it was sent is read the same way as the Shipped step\'s date', () => {
  const fromHistory = shippedOrder({ dispatched_at: undefined, flow_history: [{ to: 'Packing', at: '2026-12-17T10:00:00+05:30' }, { to: 'Shipped', at: '2026-12-18T11:00:00+05:30' }] });
  const a = stepOf(buildJourney(fromHistory, { now: NOW, deliveryRange: R(2, 4) }));
  assert.equal(a.date, '18 Dec');
  assert.deepEqual(a.meta.filter((m) => m.k === 'Expected arrival'), [{ k: 'Expected arrival', v: 'About 20' + D + '22 Dec' }]);
  const both = stepOf(buildJourney(shippedOrder({ flow_history: [{ to: 'Shipped', at: '2026-12-19T11:00:00+05:30' }] }), { now: NOW, deliveryRange: R(2, 4) }));
  assert.equal(both.date, '18 Dec', 'the saved tracking time wins in both places');
  assert.equal(both.meta.find((m) => m.k === 'Expected arrival').v, 'About 20' + D + '22 Dec');
  const unknown = stepOf(buildJourney(shippedOrder({ dispatched_at: undefined, flow_history: [] }), { now: NOW, deliveryRange: R(2, 4) }));
  assert.equal(unknown.date, '', 'no ship date to show...');
  assert.equal(unknown.meta.filter((m) => m.k === 'Expected arrival').length, 0, '...so no arrival date is made up');
  // the two always agree: whatever date the step shows, the arrival is counted from that same day
  [{ dispatched_at: SENT_ISO }, { dispatched_at: undefined, flow_history: [{ to: 'Shipped', at: SENT_ISO }] }, { dispatched_at: '2026-12-17T23:30:00+05:30' }, { dispatched_at: '2026-12-17T18:30:00Z' }].forEach((over) => {
    const o = shippedOrder(over); const s = stepOf(buildJourney(o, { now: ist('2026-12-18T12:00:00'), deliveryRange: R(3, 3) }));
    const first = arrival.forOrder(o, R(3, 3), ist('2026-12-18T12:00:00')).first;
    assert.equal(s.date, String(Number(first.slice(8)) - 3) + ' Dec', JSON.stringify(over));
  });
});

test('an order from before the payment flow (no workflow status) that was sent also gets it', () => {
  const j = buildJourney(shippedOrder({ flow_status: undefined, status: 'Shipped' }), { now: NOW, deliveryRange: R(2, 4) });
  assert.equal(stepOf(j).state, 'current');
  assert.equal(rowsOf(j).length, 1);
});

test('the Track Order page prints the rows as plain, escaped text', () => {
  const view = read('views/partials/track-journey.ejs');
  assert.match(view, /s\.meta\.forEach\(function \(m\) \{ %><span><%= m\.k %>: <b><%= m\.v %><\/b><\/span>/);
  assert.equal(/<%-\s*m\.[kv]/.test(view), false);
});

// ---------------------------------------------------------------- the WhatsApp message
const SHIPPED = { id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: '', status: 'Shipped', flow_status: 'Shipped', country: 'India',
  courier_name: 'Delhivery', tracking_number: '1234567890', tracking_url: 'https://www.delhivery.com/track/package/1234567890', dispatched_at: SENT_ISO };
const shipped = (over) => Object.assign({}, SHIPPED, over || {});
const sentText = (s) => decodeURIComponent(s.url.split('?text=')[1]);
const HOW = 'To follow your parcel, open the KKA website, tap Track Order, and enter that Order ID with your phone number. - KKA';
const hasAddress = (text) => /https?:|www\.|:\/\/|\.(com|in|org|net|app)\b|onrender|\/track\//i.test(text);

test('the message says when it should arrive, between the tracking number and how to follow the parcel', () => {
  const s = share.share(shipped(), 'KKA', '20' + D + '22 Dec');
  assert.equal(sentText(s), 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! Courier: Delhivery. Tracking number: 1234567890. Expected to arrive about 20' + D + '22 Dec. ' + HOW);
  assert.equal(s.text, sentText(s), 'the preview is exactly what is typed into WhatsApp');
  assert.equal(hasAddress(s.text), false, 'still no web address');
  const noNumber = sentText(share.share(shipped({ courier_name: '', tracking_number: '' }), 'KKA', '23 Dec'));
  assert.equal(noNumber, 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! Expected to arrive about 23 Dec. ' + HOW);
});

test('with no date given the message is word for word what it was', () => {
  const old = sentText(share.share(shipped(), 'KKA'));
  assert.equal(old, 'Hi Meera, your artwork for order KKA-100001-AAAAA is on its way! Courier: Delhivery. Tracking number: 1234567890. ' + HOW);
  [undefined, null, '', '   ', '\n'].forEach((none) => assert.equal(sentText(share.share(shipped(), 'KKA', none)), old, JSON.stringify(none)));
  assert.equal(share.messageText(shipped(), 'KKA'), old);
  assert.equal(share.messageText(shipped(), 'KKA', '20' + D + '22 Dec').includes('Expected to arrive about 20' + D + '22 Dec. '), true);
});

test('the date is tidied, and a very long one is cut', () => {
  const t = sentText(share.share(shipped(), 'KKA', '  20\n' + D + '  22   Dec \t'));
  assert.ok(t.includes('Tracking number: 1234567890. Expected to arrive about 20 ' + D + ' 22 Dec. To follow'), t);
  assert.equal(/[\n\r\t]/.test(t), false);
  const long = sentText(share.share(shipped(), 'KKA', 'x'.repeat(100)));
  assert.ok(long.includes('about ' + 'x'.repeat(40) + '. To follow') && !long.includes('x'.repeat(41)), 'at most 40 characters');
});

test('a date never makes the message appear when it should not', () => {
  assert.equal(share.share(shipped({ status: 'Delivered', flow_status: 'Delivered' }), 'KKA', '20' + D + '22 Dec'), null);
  assert.equal(share.share(shipped({ tracking_number: '', tracking_url: '' }), 'KKA', '20' + D + '22 Dec'), null);
  assert.equal(share.share(shipped({ phone: '' }), 'KKA', '20' + D + '22 Dec'), null);
});

// ---------------------------------------------------------------- the shipped email
const EMAIL = { orderCode: 'KKA-100001-AAAAA', name: 'Meera Rao', courier: 'DTDC', trackingNumber: 'D123', trackingUrl: 'https://courier.test/t?id=1', trackUrl: 'https://shop.test/track-order/abc', siteName: 'KKA' };

test('the shipped email has an Expected arrival row between the tracking number and the buttons', () => {
  const html = messages.buildMessage('shipped', Object.assign({}, EMAIL, { expectedArrival: '20' + D + '22 Dec' })).email.html;
  const at = (s) => html.indexOf(s);
  assert.ok(at('Expected arrival') > at('Tracking number') && at('Expected arrival') < at('Track the parcel'), 'the row sits in the same table, before the buttons');
  assert.ok(html.includes('<b>About 20' + D + '22 Dec</b>'));
  assert.equal((html.match(/Expected arrival/g) || []).length, 1);
});

test('with no date the shipped email and its WhatsApp template are exactly what they were', () => {
  const none = messages.buildMessage('shipped', EMAIL);
  [undefined, '', null].forEach((v) => assert.deepEqual(messages.buildMessage('shipped', Object.assign({}, EMAIL, { expectedArrival: v })), none, JSON.stringify(v)));
  assert.equal(none.email.html.includes('Expected arrival'), false);
  const withDate = messages.buildMessage('shipped', Object.assign({}, EMAIL, { expectedArrival: '20' + D + '22 Dec' }));
  assert.deepEqual(withDate.whatsapp, none.whatsapp, 'the approved WhatsApp template is not touched: it has no place for a date');
  assert.equal(withDate.email.subject, none.email.subject);
  assert.equal(withDate.email.html.replace(/<tr><td[^>]*>Expected arrival<\/td><td[^>]*><b>About [^<]*<\/b><\/td><\/tr>/, ''), none.email.html, 'the row is the only difference');
});

test('the date in the email is written safely', () => {
  const html = messages.buildMessage('shipped', Object.assign({}, EMAIL, { expectedArrival: '<script>x</script>&' })).email.html;
  assert.ok(html.includes('About &lt;script&gt;x&lt;/script&gt;&amp;'));
  assert.equal(html.includes('<script>'), false);
});

// ---------------------------------------------------------------- the real pages and buttons
const FIXED_NOW = ist('2026-12-18T10:00:00');
function seed(rows) {
  mongo.reset();
  mongo.seed('orders', rows.map((r) => Object.assign({ _id: r.id }, r)));
  mail.length = 0;
}
const adminOrders = async (cfg) => {
  const r = await call('GET /admin/orders', { session: ADMIN, query: {}, locals: Object.assign({ settings: { site_name: 'KKA' } }, cfg === undefined ? {} : { pricingCfg: cfg }) });
  assert.equal(r.rendered.view, 'admin/orders');
  const by = {}; r.rendered.data.orders.forEach((o) => { by[o.id] = o; });
  return by;
};
const COUNTRY_ROWS = () => [['o1', 'India'], ['o2', 'Nepal'], ['o3', 'France'], ['o4', 'Japan'], ['o5', 'Brazil'], ['o6', '']].map(([id, country], i) =>
  shipped({ id, country, order_code: 'KKA-10000' + (i + 1) + '-AAAAA', phone: '98765000' + (10 + i) }));

test('the Orders page: each shipped customer\'s message gets the date for their own country group, and nothing when that group has no time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  seed(COUNTRY_ROWS());
  const by = await adminOrders(CFG);
  const line = (id) => (/Tracking number: 1234567890\. (Expected to arrive about [^.]*? ?[^.]*\.)? ?To follow/.exec(sentText(by[id]._waShip)) || [])[1] || '';
  assert.equal(line('o1'), 'Expected to arrive about 20' + D + '22 Dec.', 'India: 2 to 4 days');
  assert.equal(line('o2'), 'Expected to arrive about 23' + D + '26 Dec.', 'Nepal: 5 to 8 days');
  assert.equal(line('o3'), 'Expected to arrive about 25' + D + '30 Dec.', 'France: 7 to 12 days');
  assert.equal(line('o4'), '', 'Japan is in a group with no time typed');
  assert.equal(line('o5'), 'Expected to arrive about 28 Dec ' + D + ' 2 Jan 2027.', 'Brazil is in the rest of the world: 10 to 15 days');
  assert.equal(line('o6'), '', 'an order with no country');
  ['o1', 'o2', 'o3', 'o4', 'o5', 'o6'].forEach((id) => assert.equal(hasAddress(by[id]._waShip.text), false, id + ': still no web address'));
});

test('the Orders page with no delivery days typed gives the old message to everyone', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  seed(COUNTRY_ROWS());
  const by = await adminOrders(pricing.normalizeConfig({}));
  ['o1', 'o2', 'o3', 'o4', 'o5', 'o6'].forEach((id) => assert.equal(sentText(by[id]._waShip), share.messageText(by[id], 'KKA').replace(/^/, ''), id));
  ['o1', 'o2', 'o5'].forEach((id) => assert.equal(sentText(by[id]._waShip).includes('Expected'), false, id));
});

test('the Orders page keeps working when the price settings cannot be read, and an old parcel shows no date', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  seed(COUNTRY_ROWS());
  const broken = new Proxy({}, { get() { throw new Error('unreadable'); } });
  const by = await adminOrders(broken);
  assert.equal(sentText(by.o1._waShip).includes('Expected'), false);
  assert.ok(by.o1._waShip.url.startsWith('https://wa.me/'), 'the button still works');
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date'], now: ist('2026-12-31T10:00:00') });
  const late = await adminOrders(CFG);
  ['o1', 'o2', 'o3'].forEach((id) => assert.equal(sentText(late[id]._waShip).includes('Expected'), false, id + ' was due by 30 Dec at the latest: that day has gone'));
  assert.ok(sentText(late.o5._waShip).includes('Expected to arrive about 28 Dec ' + D + ' 2 Jan 2027.'), 'Brazil is not due until 2 Jan');
});

function trackOrder(over) { return shipped(Object.assign({ id: 'o1' }, over || {})); }
const trackPage = async (cfg, who) => {
  const r = await call('POST /track-order', { body: { order_code: (who || SHIPPED).order_code, phone: (who || SHIPPED).phone }, locals: cfg === undefined ? {} : { pricingCfg: cfg } });
  assert.ok(r.rendered.data.journey, 'the journey was built');
  return r.rendered.data.journey;
};

test('the real Track Order page shows the date for the customer\'s own country group', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  const want = [['India', 'About 20' + D + '22 Dec'], ['Nepal', 'About 23' + D + '26 Dec'], ['France', 'About 25' + D + '30 Dec'], ['Brazil', 'About 28 Dec ' + D + ' 2 Jan 2027'], ['Japan', null], ['', null]];
  for (const [country, row] of want) {
    seed([trackOrder({ country })]);
    const rows = rowsOf(await trackPage(CFG));
    assert.deepEqual(rows.map((m) => m.v), row ? [row] : [], JSON.stringify(country));
  }
  seed([trackOrder()]);
  assert.equal(rowsOf(await trackPage(pricing.normalizeConfig({}))).length, 0, 'no days typed: the page is as it was');
  assert.equal(rowsOf(await trackPage(new Proxy({}, { get() { throw new Error('unreadable'); } }))).length, 0, 'unreadable settings: the page still opens, without a date');
});

// ---------------------------------------------------------------- the shipped email, through the real buttons
function readyToShip(over) {
  mongo.reset(); mail.length = 0;
  mongo.seed('orders', [Object.assign({ _id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: 'meera@example.com', country: 'India',
    status: 'Packing', flow_status: 'Packing', estimated_price: 2000, qc_passed: true }, over || {})]);
  mongo.seed('payment_transactions', [{ _id: 't1', type: 'payment', provider: 'upi_manual', stage: 'advance', order_id: 'o1', order_code: 'KKA-100001-AAAAA', amount_minor: 200000 }]);
}
const shippedMail = () => mail.filter((m) => /has been shipped/.test(m.subject));
const BUTTONS = [
  ['the tracking details form', 'POST /admin/orders/:id/tracking', { courier_name: 'DTDC', tracking_number: 'D123', tracking_url: '' }],
  ['the Mark as Sent button', 'POST /admin/orders/:id/shipped', {}],
  ['the status drop-down', 'POST /admin/orders/:id/status', { status: 'Shipped' }]
];

for (const [name, key, body] of BUTTONS) {
  test('the shipped email says when it should arrive: ' + name, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
    readyToShip();
    const r = await call(key, { params: { id: 'o1' }, body, session: ADMIN, locals: { pricingCfg: CFG } });
    assert.equal(mongoShipped(), true, 'the order was shipped: ' + (r.redirected || ''));
    const sent = shippedMail();
    assert.equal(sent.length, 1, 'one shipped email');
    assert.ok(sent[0].html.includes('Expected arrival') && sent[0].html.includes('About 20' + D + '22 Dec'), sent[0].html);
  });
}
function mongoShipped() { return mongo.all('orders')[0].flow_status === 'Shipped'; }

test('the shipped email has no date when no days were typed, or for a group with no time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  for (const [, key, body] of BUTTONS) {
    readyToShip();
    await call(key, { params: { id: 'o1' }, body, session: ADMIN, locals: { pricingCfg: pricing.normalizeConfig({}) } });
    assert.equal(mongoShipped(), true);
    assert.equal(shippedMail().length, 1);
    assert.equal(shippedMail()[0].html.includes('Expected arrival'), false, key + ': no days typed');
    readyToShip({ country: 'Japan' });
    await call(key, { params: { id: 'o1' }, body, session: ADMIN, locals: { pricingCfg: CFG } });
    assert.equal(shippedMail().length, 1);
    assert.equal(shippedMail()[0].html.includes('Expected arrival'), false, key + ': Japan has no time');
  }
});

test('an unreadable price list never stops a parcel from being shipped', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  readyToShip();
  await call('POST /admin/orders/:id/tracking', { params: { id: 'o1' }, body: BUTTONS[0][2], session: ADMIN, locals: { pricingCfg: new Proxy({}, { get() { throw new Error('unreadable'); } }) } });
  assert.equal(mongoShipped(), true, 'shipped all the same');
  assert.equal(shippedMail().length, 1, 'and the customer still gets the email, just without a date');
  assert.equal(shippedMail()[0].html.includes('Expected arrival'), false);
});

test('only the shipped message is given an arrival date, never the delivered one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  const calls = [];
  t.mock.method(H.notifier, 'sendEvent', async (order, event, ctx) => { calls.push({ event, ctx }); return {}; });
  readyToShip();
  await call('POST /admin/orders/:id/status', { params: { id: 'o1' }, body: { status: 'Shipped' }, session: ADMIN, locals: { pricingCfg: CFG } });
  await call('POST /admin/orders/:id/status', { params: { id: 'o1' }, body: { status: 'Delivered' }, session: ADMIN, locals: { pricingCfg: CFG } });
  const ship = calls.find((c) => c.event === 'shipped'), done = calls.find((c) => c.event === 'delivered');
  assert.ok(ship && done, 'both messages were asked for');
  assert.equal(ship.ctx.expectedArrival, '20' + D + '22 Dec');
  assert.equal(done.ctx.expectedArrival, '', 'a parcel that has arrived has nothing to expect');
});

// ---------------------------------------------------------------- all three always agree
test('the Track Order page, the WhatsApp message and the email show the same dates, and they match the delivery time the order form showed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW });
  for (const country of ['India', 'Nepal', 'France', 'Brazil']) {
    const order = shipped({ id: 'o1', country });
    const range = pricing.deliveryRange(CFG, country);
    const want = arrival.forOrder(order, range, FIXED_NOW);
    // Track Order page
    seed([order]);
    const onPage = rowsOf(await trackPage(CFG))[0].v;
    // WhatsApp message on the Orders page
    seed([order]);
    const text = sentText((await adminOrders(CFG)).o1._waShip);
    // email
    readyToShip({ country });
    await call('POST /admin/orders/:id/tracking', { params: { id: 'o1' }, body: BUTTONS[0][2], session: ADMIN, locals: { pricingCfg: CFG } });
    const html = shippedMail()[0].html;
    assert.equal(onPage, 'About ' + want.label, country + ': Track Order');
    assert.ok(text.includes('Expected to arrive about ' + want.label + '. '), country + ': WhatsApp');
    assert.ok(html.includes('<b>About ' + want.label + '</b>'), country + ': email');
    // and it is exactly the days the order form promised: from the day it was sent, minimum to maximum days
    const dayOf = (iso) => Date.parse(iso + 'T00:00:00Z') / 86400000;
    assert.equal(dayOf(want.first) - dayOf('2026-12-18'), range.minDays, country + ': first day');
    assert.equal(dayOf(want.last) - dayOf('2026-12-18'), range.maxDays, country + ': last day');
    assert.equal(pricing.daysText(range.minDays, range.maxDays), pricing.core.deliveryDays(pricing.publicConfig(CFG), country), country + ': same days as the order form');
  }
});

// ---------------------------------------------------------------- how it is wired
test('it is one small file with no database, no network and no web address of its own', () => {
  const src = read('services/arrival.js');
  assert.equal(/require\(/.test(src), false, 'it needs nothing else');
  assert.equal(/fetch\(|http|db\.|mongo|sendMail|process\.env/.test(src), false);
  assert.equal((src.match(/Date\.now\(\)/g) || []).length, 2, 'the real clock is read in two places only (expected and overdue), and only when no clock was given');
  assert.deepEqual(Object.keys(arrival).sort(), ['expected', 'forOrder', 'overdue', 'shippedAtMs']);
});

test('every place that tells the customer uses it, and never fails because of it', () => {
  const journey = read('services/journey.js');
  assert.match(journey, /const arrival = require\('\.\/arrival'\);/);
  assert.match(journey, /shipped: arrival\.shippedAtMs\(o\),/);
  assert.match(journey, /arrival\.expected\(when\.shipped, opts && opts\.deliveryRange, nowMs\)/);
  assert.match(journey, /state === 'current' \? arrival\.expected/);
  const track = read('routes/orders.js');
  assert.match(track, /deliveryRange = order \? pricing\.deliveryRange\(res\.locals\.pricingCfg, order\.country\) : null; \} catch \(e\) \{ deliveryRange = null; \}/);
  const adminRoutes = read('routes/admin/orders.js');
  assert.match(adminRoutes, /try \{ const due = arrival\.expected\(sentMs, pricing\.deliveryRange\(cfg, order\.country\)\); return due \? due\.label : ''; \} catch \(e\) \{ return ''; \}/);
  assert.equal((adminRoutes.match(/expectedArrival: /g) || []).length, 3, 'all three ways of shipping tell the email');
  assert.equal((adminRoutes.match(/arrivalText\(res\.locals\.pricingCfg, /g) || []).length, 4, 'and the Orders page message');
  assert.match(read('services/messages.js'), /\$\{c\.expectedArrival \? row\('Expected arrival', 'About ' \+ c\.expectedArrival\) : ''\}/);
  assert.match(read('services/shipping-share.js'), /const arrives = clean\(expected, 40\);\n\s+if \(arrives\) parts\.push\('Expected to arrive about ' \+ arrives \+ '\.'\);/);
});

test('Admin tells the owner what the days are also used for', () => {
  const view = read('views/admin/extra-charges.ejs');
  assert.match(view, /Once a parcel has shipped, the same days also give its expected arrival date on the Track Order page and in the tracking WhatsApp message and the shipped email\./);
  assert.match(read('views/admin/partials/page-help.ejs'), /Once a parcel has shipped, the same days give its expected arrival date on the Track Order page and in the tracking WhatsApp message and the shipped email\./);
  ['views/admin/extra-charges.ejs', 'views/admin/partials/page-help.ejs'].forEach((f) => assert.deepEqual(ejsProblems(read(f)), [], f));
});
