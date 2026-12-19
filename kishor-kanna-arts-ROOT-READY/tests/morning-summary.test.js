// The morning summary e-mail to the owner (services/morning-summary.js).
//   * ONE e-mail a day, after 8 in the morning India time, listing what needs the owner (the same numbers as the Dashboard)
//   * order numbers only: never a customer's name, phone number or address
//   * nothing is sent (and the day is not used up) until the owner's address is set; nothing when the owner switched it off
//   * two runs at once, a restart or a second server cannot send twice; a failed send is tried again (3 times a day at most)
//   * the owner can switch it off in Settings and press "send me the summary now" to see it
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

const H = boot(['routes/admin/core']);
const { mongo, call, mail, ADMIN } = H;
const MS = require('../services/morning-summary');
const dashboard = require('../services/dashboard');
const dashboardData = require('../services/dashboard-data');
const pricing = require('../services/pricing');
const mailer = require('../mailer');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ist = (s) => Date.parse(s + '+05:30');
const MORNING = ist('2026-12-18T08:30:00');            // Friday 18 Dec 2026
const col = () => mongo.all('morning_summaries');
const OWNER = 'owner@example.com';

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

const order = (n, over) => Object.assign({ _id: 'o' + n, order_code: 'KKA-' + (1000 + n), name: 'Priya Sharma', phone: '9876543210', email: 'priya@example.com', address: '12 Rose Street, Chennai', status: 'Received', created_at: '2026-12-17T09:00:00.000Z' }, over || {});
function world(orders, extra) {
  mongo.reset(); mail.length = 0;
  mongo.settings(Object.assign({ site_name: 'Kishor Kanna Arts' }, (extra && extra.settings) || {}));
  mongo.seed('orders', orders || []);
  process.env.NOTIFY_EMAIL = OWNER; process.env.SITE_URL = 'https://shop.test';
  delete process.env.RENDER_EXTERNAL_URL;
}
const busy = () => world([order(1), order(2), order(3, { status: 'Customer Confirmed' }), order(4, { status: 'Packing' })]);

// ---------------------------------------------------------------- the hours and the subject
test('the e-mail goes out between 8 in the morning and 9 at night in India, not before and not after', () => {
  assert.deepEqual([7, 8, 9, 20, 21, 22, 0, 23].map(MS.inWindow), [false, true, true, true, false, false, false, false]);
  assert.deepEqual([MS.FROM_HOUR, MS.UNTIL_HOUR], [8, 21]);
});

test('the subject says how many things need you, in plain words', () => {
  const hot = (...ns) => ({ greeting: 'Good morning', hot: ns.map((n) => ({ n })) });
  assert.equal(MS.subjectFor(hot(1)), 'Good morning - 1 thing needs you today');
  assert.equal(MS.subjectFor(hot(2, 3)), 'Good morning - 5 things need you today');
  assert.equal(MS.subjectFor(hot()), 'Good morning - nothing needs you today');
  assert.equal(MS.subjectFor({ greeting: 'Good afternoon', hot: [{ n: 4 }] }), 'Good afternoon - 4 things need you today');
  assert.equal(MS.total(hot(2, 3, 1)), 6); assert.equal(MS.total(null), 0); assert.equal(MS.total({ hot: [{ n: 'x' }, { n: 2 }] }), 2);
});

// ---------------------------------------------------------------- the e-mail
test('the e-mail lists each thing with its number, what to do, and the first few order numbers', () => {
  const d = { greeting: 'Good morning', todayText: 'Friday, 18 December 2026', hot: [
    { key: 'ship', n: 8, title: 'Ready to pack or send', sub: 'Customer approved. Pack it and add tracking.', codes: ['KKA-1', 'KKA-2', 'KKA-3', 'KKA-4', 'KKA-5', 'KKA-6', 'KKA-7', 'KKA-8'] },
    { key: 'verify', n: 2, title: 'UPI payments to check', sub: 'Customer paid.', codes: [] },
    { key: 'late', n: 1, title: 'Running late', sub: 'Past the date.', codes: ['KKA-9'] }
  ] };
  const m = MS.buildEmail(d, { siteName: 'Kishor Kanna Arts', dashboardUrl: 'https://shop.test/admin/dashboard' });
  assert.equal(m.subject, 'Good morning - 11 things need you today');
  for (const bit of ['Good morning! Here is your list for Friday, 18 December 2026.', '>8</td>', '<b>Ready to pack or send</b>', 'Customer approved. Pack it and add tracking.', 'KKA-1, KKA-2, KKA-3, KKA-4, KKA-5, KKA-6 and 2 more', '>2</td>', '<b>UPI payments to check</b>', '>1</td>', 'KKA-9</span>',
    'from Kishor Kanna Arts', 'untick "Morning summary" in Admin &gt; Settings']) assert.ok(m.html.includes(bit), bit);
  assert.ok(!m.html.includes('KKA-7'), 'only the first six are listed');
  assert.ok(!/UPI payments to check<\/b><br><span[^>]*>Customer paid\.<\/span><br>/.test(m.html), 'a line with no order numbers has no empty number line');
  assert.ok(m.html.includes('<a href="https://shop.test/admin/dashboard" style='), 'the button');
  assert.equal((m.html.match(/https?:\/\//g) || []).length, 1, 'the address is only inside the button');
  assert.ok(!/>\s*https?:/.test(m.html), 'never as visible text');
});

test('a button only with a real website address; names and numbers from outside are written safely; an empty list says so', () => {
  const d = { greeting: 'Good morning', todayText: 'Friday', hot: [{ n: 1, title: 'A <b>', sub: 'x & y', codes: ['<i>K</i>'] }] };
  for (const bad of ['', undefined, null, 'javascript:alert(1)', '/admin/dashboard', 'ftp://x', 'https://a b']) assert.ok(!MS.buildEmail(d, { siteName: 'S', dashboardUrl: bad }).html.includes('<a href'), String(bad));
  const m = MS.buildEmail(d, { siteName: 'Ann\'s <Shop>', dashboardUrl: '' });
  assert.ok(m.html.includes('A &lt;b&gt;') && m.html.includes('x &amp; y') && m.html.includes('&lt;i&gt;K&lt;/i&gt;') && m.html.includes('Ann&#39;s &lt;Shop&gt;'));
  assert.ok(!m.html.includes('<i>K') && !m.html.includes('<Shop>'));
  const empty = MS.buildEmail({ greeting: 'Good morning', todayText: 'Friday, 18 December 2026', hot: [] }, {});
  assert.equal(empty.subject, 'Good morning - nothing needs you today'); assert.ok(empty.html.includes('Nothing needs you right now (Friday, 18 December 2026).') && !empty.html.includes('<table'));
  assert.ok(MS.buildEmail({ greeting: 'Hi', todayText: 'x', hot: [{ n: 2, title: 'T', sub: 'S' }] }, undefined).html.includes('from your website'), 'no shop name: "your website"');
  const dropped = MS.buildEmail({ greeting: 'Hi', todayText: 'x', hot: [{ n: 2, title: 'T', sub: 'S', codes: ['A', '', null, 'B'] }] }, {}).html;
  assert.ok(dropped.includes('>A, B</span>'), 'empty entries are dropped, not shown as blanks');
  // the greeting is written safely in both versions of the e-mail
  assert.ok(MS.buildEmail({ greeting: 'G<i>', todayText: 'x', hot: [{ n: 1, title: 'T', sub: 'S' }] }, {}).html.includes('<p>G&lt;i&gt;! Here is your list'));
  assert.ok(MS.buildEmail({ greeting: 'G<i>', todayText: 'x', hot: [] }, {}).html.includes('<p>G&lt;i&gt;! Nothing needs you'));
});

test('"and N more" counts every order that needs you, not only the numbers that were passed along', () => {
  const codes = Array.from({ length: 8 }, (_, i) => 'KKA-' + (i + 1));
  const html = MS.buildEmail({ greeting: 'Hi', todayText: 'x', hot: [{ n: 12, title: 'Ship', sub: 'S', codes }] }, {}).html;
  assert.ok(html.includes('KKA-1, KKA-2, KKA-3, KKA-4, KKA-5, KKA-6 and 6 more</span>'), 'twelve orders, six shown, six more');
  const few = MS.buildEmail({ greeting: 'Hi', todayText: 'x', hot: [{ n: 1, title: 'Ship', sub: 'S', codes: ['KKA-1', 'KKA-2'] }] }, {}).html;
  assert.ok(few.includes('>KKA-1, KKA-2</span>') && !/more/.test(few.replace(/Nothing needs you|more than|moreover/g, '')), 'never "and -1 more" or "and 0 more"');
});

test('the Dashboard button uses SITE_URL, else Render\'s own address, never doubles the slash, and is left out when neither is known', async () => {
  busy();
  process.env.SITE_URL = 'https://shop.test/';
  await MS.run(MORNING);
  assert.ok(mail[0].html.includes('href="https://shop.test/admin/dashboard"'), 'a trailing slash is not doubled');
  busy(); delete process.env.SITE_URL; process.env.RENDER_EXTERNAL_URL = 'https://kka.onrender.com/';
  await MS.run(MORNING);
  assert.ok(mail[0].html.includes('href="https://kka.onrender.com/admin/dashboard"'), 'the Render address is the fallback');
  busy(); delete process.env.SITE_URL; delete process.env.RENDER_EXTERNAL_URL;
  await MS.run(MORNING);
  assert.equal(mail.length, 1); assert.ok(!mail[0].html.includes('<a href'), 'no address, no button');
  assert.ok(mail[0].html.includes('KKA-1001'), 'the list itself is still there');
});

// ---------------------------------------------------------------- one e-mail a day
test('a normal morning: one e-mail to the owner with what needs them, and the day is written down', async () => {
  busy();
  const r = await MS.run(MORNING);
  assert.deepEqual(r, { sent: true, reason: 'sent' });
  assert.equal(mail.length, 1); assert.equal(mail[0].to, OWNER);
  assert.equal(mail[0].subject, 'Good morning - 4 things need you today');
  assert.ok(mail[0].html.includes('New orders to accept') && mail[0].html.includes('KKA-1001, KKA-1002') && mail[0].html.includes('Ready to pack or send') && mail[0].html.includes('KKA-1003, KKA-1004'));
  assert.ok(mail[0].html.includes('href="https://shop.test/admin/dashboard"'));
  assert.equal(col().length, 1); assert.equal(col()[0]._id, '2026-12-18'); assert.equal(col()[0].status, 'sent'); assert.equal(col()[0].things, 4); assert.equal(col()[0].attempts, 1);
});

test('it never contains a customer\'s name, phone number, e-mail or address', async () => {
  busy();
  mongo.seed('manual_payments', [{ _id: 'p1', status: 'awaiting', order_code: 'KKA-1001', utr: 'UTR12345678', name: 'Priya Sharma' }]);
  await MS.run(MORNING);
  const text = mail[0].html.replace(/<[^>]*>/g, ' ');
  for (const secret of ['Priya', 'Sharma', '9876543210', 'priya@example.com', 'Rose Street', 'UTR12345678']) assert.ok(!mail[0].html.includes(secret), secret);
  assert.ok(!/https?:/.test(text), 'no web address is printed as text');
});

test('a second run the same day sends nothing; the next day sends again', async () => {
  busy();
  await MS.run(MORNING);
  assert.deepEqual(await MS.run(MORNING + 60 * 60 * 1000), { sent: false, reason: 'already-done' });
  assert.deepEqual(await MS.run(MORNING + 11 * 60 * 60 * 1000), { sent: false, reason: 'already-done' }, 'even at 7:30 in the evening');
  assert.equal(mail.length, 1);
  const next = await MS.run(MORNING + 24 * 60 * 60 * 1000);
  assert.equal(next.sent, true); assert.equal(mail.length, 2); assert.deepEqual(col().map((d) => d._id), ['2026-12-18', '2026-12-19']);
});

test('the day is the Indian day: 11 pm on the 18th and 8:30 in the morning on the 19th are two days, 8:30 and 9:30 on the 18th are one', async () => {
  busy();
  assert.equal((await MS.run(ist('2026-12-18T08:00:00'))).sent, true);
  assert.equal((await MS.run(ist('2026-12-18T20:59:00'))).reason, 'already-done');
  assert.equal((await MS.run(ist('2026-12-18T23:00:00'))).reason, 'outside-hours');
  assert.equal((await MS.run(ist('2026-12-19T00:30:00'))).reason, 'outside-hours', 'just after midnight is too early');
  assert.equal((await MS.run(ist('2026-12-19T08:30:00'))).sent, true);
  assert.deepEqual(col().map((d) => d._id), ['2026-12-18', '2026-12-19']);
});

test('two runs at the very same moment send one e-mail', async () => {
  busy();
  const results = await Promise.all([MS.run(MORNING), MS.run(MORNING), MS.run(MORNING), MS.run(MORNING + 1000)]);
  assert.equal(results.filter((r) => r.sent).length, 1); assert.equal(mail.length, 1);
  assert.deepEqual(results.filter((r) => !r.sent).map((r) => r.reason), ['already-done', 'already-done', 'already-done']);
  assert.equal(col().length, 1);
});

// ---------------------------------------------------------------- when nothing is sent
test('too early or too late: nothing is sent and the day is not used up', async () => {
  busy();
  assert.deepEqual(await MS.run(ist('2026-12-18T07:59:00')), { sent: false, reason: 'outside-hours' });
  assert.deepEqual(await MS.run(ist('2026-12-18T21:00:00')), { sent: false, reason: 'outside-hours' });
  assert.equal(mail.length, 0); assert.equal(col().length, 0);
  assert.equal((await MS.run(ist('2026-12-18T09:00:00'))).sent, true, 'the morning is still available afterwards');
});

test('switched off in Settings: nothing is sent and nothing is claimed; switched on again it works', async () => {
  world([order(1)], { settings: { morning_summary: 'off' } });
  assert.deepEqual(await MS.run(MORNING), { sent: false, reason: 'off' });
  assert.equal(mail.length, 0); assert.equal(col().length, 0);
  mongo.settings({ site_name: 'KKA', morning_summary: 'on' });
  assert.equal((await MS.run(MORNING)).sent, true);
  mongo.reset(); mongo.settings({ site_name: 'KKA' }); mongo.seed('orders', [order(1)]); mail.length = 0;
  assert.equal((await MS.run(MORNING)).sent, true, 'never set means on');
});

test('no owner address yet: nothing is sent and the day is NOT used up, so it works the same day once the address is set', async () => {
  busy(); delete process.env.NOTIFY_EMAIL;
  assert.deepEqual(await MS.run(MORNING), { sent: false, reason: 'no-address' });
  process.env.NOTIFY_EMAIL = 'not an address';
  assert.deepEqual(await MS.run(MORNING), { sent: false, reason: 'no-address' });
  assert.equal(col().length, 0); assert.equal(mail.length, 0);
  process.env.NOTIFY_EMAIL = '  ' + OWNER + ' ';
  assert.equal((await MS.run(MORNING)).sent, true); assert.equal(mail[0].to, OWNER);
});

test('nothing needs the owner: no e-mail, and the day is marked done so it is not checked again all day', async () => {
  world([]);
  assert.deepEqual(await MS.run(MORNING), { sent: false, reason: 'nothing-to-report' });
  assert.equal(mail.length, 0); assert.equal(col()[0].status, 'quiet');
  mongo.seed('orders', [order(1)]);
  assert.deepEqual(await MS.run(MORNING + 3600 * 1000), { sent: false, reason: 'already-done' }, 'work that arrives later waits for tomorrow\'s summary');
  assert.equal(mail.length, 0);
});

// ---------------------------------------------------------------- when something goes wrong
test('a failed send is tried again on the next run, up to three times, then left for tomorrow', async () => {
  busy();
  const real = mailer.sendMail; let tries = 0;
  mailer.sendMail = async () => { tries += 1; return { error: 'smtp down' }; };
  try {
    assert.deepEqual(await MS.run(MORNING), { sent: false, reason: 'failed' });
    assert.equal(col()[0].status, 'failed'); assert.equal(col()[0].attempts, 1); assert.equal(col()[0].error, 'smtp down');
    assert.equal((await MS.run(MORNING + 30 * 60 * 1000)).reason, 'failed'); assert.equal(col()[0].attempts, 2);
    assert.equal((await MS.run(MORNING + 60 * 60 * 1000)).reason, 'failed'); assert.equal(col()[0].attempts, 3);
    assert.equal((await MS.run(MORNING + 90 * 60 * 1000)).reason, 'already-done'); assert.equal(tries, 3);
    assert.equal((await MS.run(MORNING + 24 * 3600 * 1000)).reason, 'failed', 'a new day, a new chance'); assert.equal(tries, 4);
  } finally { mailer.sendMail = real; }
});

test('a send that works on the second try is sent once and then left alone', async () => {
  busy();
  const real = mailer.sendMail; let n = 0;
  mailer.sendMail = async (m) => { n += 1; if (n === 1) return { error: 'busy' }; mail.push(m); return { sent: true }; };
  try {
    assert.equal((await MS.run(MORNING)).reason, 'failed');
    assert.deepEqual(await MS.run(MORNING + 30 * 60 * 1000), { sent: true, reason: 'sent' });
    assert.equal((await MS.run(MORNING + 60 * 60 * 1000)).reason, 'already-done');
    assert.equal(mail.length, 1); assert.equal(col()[0].status, 'sent'); assert.equal(col()[0].attempts, 2);
  } finally { mailer.sendMail = real; }
});

test('e-mail not set up, or an e-mail error that is thrown: a plain "failed", never a crash', async () => {
  busy();
  const real = mailer.sendMail;
  try {
    mailer.sendMail = async () => ({ skipped: true });
    assert.equal((await MS.run(MORNING)).reason, 'failed'); assert.equal(col()[0].error, 'e-mail is not set up');
    mailer.sendMail = async () => { throw new Error('boom'); };
    assert.equal((await MS.run(MORNING + 1800 * 1000)).reason, 'failed'); assert.equal(col()[0].error, 'boom'); assert.equal(col()[0].attempts, 2);
    mailer.sendMail = async () => ({ error: 'x'.repeat(500) });
    assert.equal((await MS.run(MORNING + 3600 * 1000)).reason, 'failed'); assert.equal(col()[0].error.length, 200);
  } finally { mailer.sendMail = real; }
});

test('a run that began sending and never finished is only retried after half an hour', async () => {
  busy();
  mongo.seed('morning_summaries', [{ _id: '2026-12-18', status: 'sending', attempts: 1, claimed_at: new Date(MORNING).toISOString() }]);
  assert.equal((await MS.run(MORNING + 29 * 60 * 1000)).reason, 'already-done', 'another run is probably still busy');
  const r = await MS.run(MORNING + 31 * 60 * 1000);
  assert.equal(r.sent, true); assert.equal(col()[0].attempts, 2); assert.equal(col()[0].status, 'sent');
});

test('a day that was already sent or found quiet is never retried, whatever the attempt count', async () => {
  busy();
  mongo.seed('morning_summaries', [{ _id: '2026-12-18', status: 'sent', attempts: 1, claimed_at: new Date(MORNING - 3600 * 1000 * 5).toISOString() }]);
  assert.equal((await MS.run(MORNING + 3600 * 1000 * 5)).reason, 'already-done');
  mongo.seed('morning_summaries', [{ _id: '2026-12-18', status: 'quiet', attempts: 1, claimed_at: '2026-12-18T00:00:00.000Z' }]);
  assert.equal((await MS.run(MORNING + 3600 * 1000 * 5)).reason, 'already-done'); assert.equal(mail.length, 0);
});

test('if the numbers cannot be loaded the day is marked failed, nothing is sent, and the next run tries again', async () => {
  busy();
  const db = require('../db'); const real = db.find;
  db.find = async () => { throw new Error('database is busy'); };
  const quiet = console.error; console.error = () => {};
  try {
    assert.equal((await MS.run(MORNING)).reason, 'failed'); assert.equal(col()[0].status, 'failed'); assert.equal(col()[0].error, 'could not load the numbers'); assert.equal(mail.length, 0);
  } finally { db.find = real; console.error = quiet; }
  assert.equal((await MS.run(MORNING + 1800 * 1000)).sent, true); assert.equal(col()[0].attempts, 2);
});

test('a database problem while taking the day is an error (not "already done"), nothing is sent, and the next run works', async () => {
  busy();
  mongo.failNext('morning_summaries', 'insertOne', 1);
  const quiet = console.error; console.error = () => {};
  try { assert.deepEqual(await MS.run(MORNING), { sent: false, reason: 'error' }); } finally { console.error = quiet; }
  assert.equal(mail.length, 0); assert.equal(col().length, 0);
  assert.equal((await MS.run(MORNING + 60 * 1000)).sent, true); assert.equal(mail.length, 1);
});

test('if the delivery-time settings cannot be read the summary still goes out', async () => {
  busy();
  const real = pricing.getConfig; pricing.getConfig = async () => { throw new Error('settings are busy'); };
  try { assert.deepEqual(await MS.run(MORNING), { sent: true, reason: 'sent' }); } finally { pricing.getConfig = real; }
  assert.equal(mail.length, 1); assert.ok(mail[0].html.includes('Ready to pack or send'));
});

test('run never throws, even when the database or the settings fail', async () => {
  busy();
  const db = require('../db'); const real = db.getAllSettings;
  db.getAllSettings = async () => { throw new Error('settings broke'); };
  const quiet = console.error; console.error = () => {};
  try { assert.deepEqual(await MS.run(MORNING), { sent: false, reason: 'error' }); } finally { db.getAllSettings = real; console.error = quiet; }
  assert.deepEqual(await MS.run('not a number'.length ? undefined : 0) === undefined, false);
});

test('without a time given it uses the clock (and an odd time is treated as "now")', async (t) => {
  busy();
  t.mock.timers.enable({ apis: ['Date'], now: MORNING });
  assert.equal((await MS.run()).sent, true);
  assert.equal(col()[0]._id, '2026-12-18');
  assert.equal((await MS.run(NaN)).reason, 'already-done'); assert.equal((await MS.run('soon')).reason, 'already-done');
});

// ---------------------------------------------------------------- same numbers as the Dashboard
test('the numbers in the e-mail are exactly the Dashboard\'s "things to do" numbers', async () => {
  busy();
  mongo.seed('manual_payments', [{ _id: 'p1', status: 'awaiting' }, { _id: 'p2', status: 'awaiting' }, { _id: 'p3', status: 'verified' }]);
  mongo.seed('messages', [{ _id: 'm1', read: false }, { _id: 'm2', read: true }]);
  mongo.seed('gift_vouchers', [{ _id: 'v1', status: 'payment_submitted' }]);
  const { d } = await dashboardData.load(new Date(MORNING), null);
  await MS.run(MORNING);
  const numbers = [...mail[0].html.matchAll(/font-size:22px;font-weight:700;padding:8px 16px 8px 0;vertical-align:top;">(\d+)<\/td><td[^>]*><b>([^<]+)<\/b>/g)].map((m) => [m[2], Number(m[1])]);
  assert.deepEqual(numbers, d.hot.map((c) => [c.title, c.n]));
  assert.ok(numbers.some(([t, n]) => t === 'UPI payments to check' && n === 2) && numbers.some(([t, n]) => t === 'Gift voucher payments to check' && n === 1) && numbers.some(([t, n]) => t === 'Unread messages' && n === 1));
  assert.equal(MS.total(d), numbers.reduce((s, [, n]) => s + n, 0)); assert.ok(mail[0].subject.includes(MS.total(d) + ' things need you'));
});

test('the Dashboard loader gives the same Dashboard and the shop row as the page showed before it was moved', async () => {
  mongo.reset();
  mongo.seed('orders', [order(1), order(2, { status: 'Shipped', dispatched_at: '2026-11-01T10:00:00.000Z' })]);
  mongo.seed('manual_payments', [{ _id: 'p1', status: 'awaiting' }]); mongo.seed('artworks', [{ _id: 'a1' }, { _id: 'a2' }]); mongo.seed('customers', [{ _id: 'c1', wallet_balance: 150.5 }, { _id: 'c2', wallet_balance: 0 }, { _id: 'c3', wallet_balance: 49.5 }]);
  mongo.seed('newsletter', [{ _id: 'n1' }]); mongo.seed('leads', [{ _id: 'l1', status: 'new', follow_up_date: '2026-12-17' }, { _id: 'l2', status: 'lost', follow_up_date: '2026-12-17' }, { _id: 'l3', status: 'new', follow_up_date: '2027-01-01' }]);
  mongo.seed('outbox', [{ _id: 'x1', status: 'failed' }, { _id: 'x2', status: 'sent' }]);
  mongo.seed('refund_requests', [{ _id: 'r1', status: 'requested' }, { _id: 'r2', status: 'done' }]); mongo.seed('parcel_claims', [{ _id: 'pc1', status: 'open' }]);
  mongo.seed('offers', [{ _id: 'f1', active: true, title: 'Winter sale', created_at: '2026-12-01' }]);
  mongo.seed('coupons', [{ _id: 'k1', active: true, used_count: 0 }, { _id: 'k2', active: false }, { _id: 'k3', active: true, expires_at: '2020-01-01' }, { _id: 'k4', active: true, max_uses: 2, used_count: 2 }]);
  const { d, shop } = await dashboardData.load(new Date(MORNING), require('../services/pricing').normalizeConfig({}));
  const n = (key) => d.cards.find((c) => c.key === key).n;
  assert.deepEqual([n('verify'), n('new'), n('way'), n('parcels-late'), n('refunds'), n('leads'), n('emails')], [1, 1, 1, 1, 2, 1, 1]);
  assert.deepEqual(shop, { artworks: 2, customers: 3, subscribers: 1, liveCoupons: 1, walletOwed: 200, offerTitle: 'Winter sale' });
  assert.equal(d.totalOrders, 2); assert.equal(d.greeting, dashboard.greeting(new Date(MORNING)));
});

test('the Dashboard cards about orders carry their first order numbers (at most 8), the others carry none', async () => {
  const orders = Array.from({ length: 11 }, (_, i) => order(i + 1, { status: 'Customer Confirmed' }));
  const d = dashboard.buildDashboard({ now: new Date(MORNING), orders: orders.map((o) => Object.assign({ id: o._id }, o)), ledgerRows: [], statuses: ['Received'], extra: { pendingPayments: 3 }, rangeOf: () => null });
  const ship = d.cards.find((c) => c.key === 'ship');
  assert.equal(ship.n, 11); assert.deepEqual(ship.codes, orders.slice(0, 8).map((o) => o.order_code));
  // an order that has no number is still counted, but never listed as a blank
  const odd = [order(50, { status: 'Customer Confirmed', order_code: undefined })].concat(orders);
  const d2 = dashboard.buildDashboard({ now: new Date(MORNING), orders: odd.map((o) => Object.assign({ id: o._id }, o)), ledgerRows: [], statuses: ['Received'], extra: {}, rangeOf: () => null });
  const ship2 = d2.cards.find((c) => c.key === 'ship');
  assert.equal(ship2.n, 12); assert.deepEqual(ship2.codes, orders.slice(0, 8).map((o) => o.order_code));
  assert.equal(d.cards.find((c) => c.key === 'verify').codes, undefined);
  assert.deepEqual(d.cards.find((c) => c.key === 'new').codes, []);
});

// ---------------------------------------------------------------- "send me the summary now"
test('send me the summary now: goes to the owner at any hour, marked as a test, and does not use up the morning e-mail', async () => {
  busy();
  const r = await MS.sendNow(ist('2026-12-18T23:30:00'));
  assert.deepEqual(r, { ok: true, reason: '', to: OWNER });
  assert.equal(mail.length, 1); assert.equal(mail[0].to, OWNER); assert.equal(mail[0].subject, '[Test] Good evening - 4 things need you today');
  assert.equal(col().length, 0, 'nothing was claimed');
  assert.equal((await MS.run(MORNING)).sent, true, 'the real morning e-mail still goes');
  assert.equal((await MS.sendNow(MORNING + 1000)).ok, true); assert.equal(mail.length, 3);
});

test('send me the summary now when nothing needs the owner still sends, saying so', async () => {
  world([]);
  assert.equal((await MS.sendNow(MORNING)).ok, true);
  assert.equal(mail[0].subject, '[Test] Good morning - nothing needs you today'); assert.ok(mail[0].html.includes('Nothing needs you right now'));
});

test('send me the summary now says why it could not: no address, e-mail not set up, e-mail failed, or a crash', async () => {
  busy(); delete process.env.NOTIFY_EMAIL;
  assert.deepEqual(await MS.sendNow(MORNING), { ok: false, reason: 'no-address', to: '' });
  process.env.NOTIFY_EMAIL = OWNER;
  const real = mailer.sendMail; const quiet = console.error; console.error = () => {};
  try {
    mailer.sendMail = async () => ({ skipped: true });
    assert.deepEqual(await MS.sendNow(MORNING), { ok: false, reason: 'failed', detail: 'e-mail is not set up on the website', to: OWNER });
    mailer.sendMail = async () => ({ error: 'bad' });
    assert.deepEqual(await MS.sendNow(MORNING), { ok: false, reason: 'failed', detail: 'the e-mail could not be sent', to: OWNER });
    mailer.sendMail = async () => { throw new Error('boom'); };
    assert.deepEqual(await MS.sendNow(MORNING), { ok: false, reason: 'failed', detail: 'something went wrong', to: OWNER });
  } finally { mailer.sendMail = real; console.error = quiet; }
});

// ---------------------------------------------------------------- the Settings page and its buttons
test('Settings: the switch is saved from the page, on until unticked, and an old open page cannot switch it off by accident', async () => {
  world([]);
  const save = (body) => call('POST /admin/settings/save', { session: ADMIN, body });
  const value = () => require('../db').getSetting('morning_summary');
  await save({ site_name: 'KKA', morning_summary_form: '1' });
  assert.equal(await value(), 'off', 'the page had the box and it was not ticked');
  await save({ site_name: 'KKA', morning_summary_form: '1', morning_summary: 'on' });
  assert.equal(await value(), 'on');
  await save({ site_name: 'KKA' });
  assert.equal(await value(), 'on', 'a page without the box leaves the switch alone');
  await save({ site_name: 'KKA', morning_summary_form: '1', morning_summary: 'yes' });
  assert.equal(await value(), 'off', 'only the exact word on switches it on');
  await save({ morning_summary_form: '2' });
  assert.equal(await value(), 'off');
});

test('Settings page data: the masked address it goes to, and a notice from the last button', async () => {
  world([]);
  let r = await call('GET /admin/settings', { session: ADMIN });
  assert.equal(r.rendered.view, 'admin/settings'); assert.equal(r.rendered.data.summaryTo, 'ow***@example.com'); assert.equal(r.rendered.data.notice, ''); assert.equal(r.rendered.data.noticeWarn, false);
  delete process.env.NOTIFY_EMAIL;
  r = await call('GET /admin/settings', { session: ADMIN, query: { notice: 'x'.repeat(500), warn: '1' } });
  assert.equal(r.rendered.data.summaryTo, ''); assert.equal(r.rendered.data.notice.length, 300); assert.equal(r.rendered.data.noticeWarn, true);
  assert.equal((await call('GET /admin/settings', { session: ADMIN, query: { warn: '0', notice: ['a'] } })).rendered.data.noticeWarn, false);
  assert.match(String((await call('GET /admin/settings', {})).redirected), /\/admin\/login/);
});

test('the test button: sends, and tells the owner where it went; or says plainly what is missing; every press is written in the activity log', async () => {
  busy();
  let r = await call('POST /admin/settings/morning-test', { session: ADMIN, body: {} });
  assert.equal(mail.length, 1);
  const go = (msg, warn) => '/admin/settings?notice=' + encodeURIComponent(msg) + (warn ? '&warn=1' : '');   // the words are written safely for the address bar
  assert.equal(r.redirected, go('A test summary was sent to ow***@example.com. Please check your inbox (and the spam folder).', false));
  delete process.env.NOTIFY_EMAIL;
  r = await call('POST /admin/settings/morning-test', { session: ADMIN, body: {} });
  assert.equal(r.redirected, go('Your e-mail address is not set up on Render yet (NOTIFY_EMAIL), so there is nowhere to send it.', true));
  process.env.NOTIFY_EMAIL = OWNER;
  const real = mailer.sendMail; mailer.sendMail = async () => ({ skipped: true });
  try { r = await call('POST /admin/settings/morning-test', { session: ADMIN, body: {} }); } finally { mailer.sendMail = real; }
  assert.equal(r.redirected, go('The test summary could not be sent: e-mail is not set up on the website.', true));
  const log = mongo.all('audit_log').filter((a) => a.action === 'settings.morning_test');
  assert.deepEqual(log.map((a) => a.details.ok), [true, false, false]); assert.equal(log[0].actor, 'kishor');
  assert.match(String((await call('POST /admin/settings/morning-test', { body: {} })).redirected), /\/admin\/login/);
  assert.equal(mail.length, 1, 'a visitor cannot make it send');
});

function drawSettings(locals) {
  const src = read('views/admin/settings.ejs').replace(/<%- include\('partials\/(sidebar|page-help)'\) %>/g, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-settings-'));
  const f = path.join(dir, 'page.ejs'); fs.writeFileSync(f, src);
  // The login code card at the end of the page has its own tests (admin-login-code.test.js); here only the morning summary part is read.
  try { return render(f, Object.assign({ settings: { site_name: 'KKA' } }, locals)).replace(/<div class="admin-form" id="login-code"[\s\S]*$/, ''); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test('the Settings page shows the switch (on unless switched off), where it goes, the test button and any notice', () => {
  const on = drawSettings({ summaryTo: 'ow***@example.com' });
  assert.ok(/<input type="hidden" name="morning_summary_form" value="1">/.test(on));
  assert.ok(/<input type="checkbox"[^>]*name="morning_summary" checked>/.test(on), 'ticked when never set');
  assert.ok(on.includes('It goes to <b>ow***@example.com</b>.') && !on.includes('NOTIFY_EMAIL'));
  assert.ok(/<form class="admin-form" action="\/admin\/settings\/morning-test" method="POST"[^>]*data-confirm="[^"]+"/.test(on) && on.includes('Send me the summary now'));
  assert.ok(!/<form[^>]*action="\/admin\/settings\/save"[\s\S]*<form[\s\S]*<\/form>[\s\S]*<\/form>/.test(on.replace(/<form class="admin-form" action="\/admin\/settings\/morning-test"[\s\S]*$/, '')), 'the test button is its own form, not inside the big one');
  assert.ok(!/name="morning_summary" checked>/.test(drawSettings({ summaryTo: '', settings: { morning_summary: 'off' } })), 'not ticked when switched off');
  assert.ok(/name="morning_summary" checked>/.test(drawSettings({ settings: { morning_summary: 'on' } })));
  const none = drawSettings({ summaryTo: '' });
  assert.ok(none.includes('<b>Your email address is not set up on Render yet (NOTIFY_EMAIL), so nothing can be sent.</b>') && !none.includes('It goes to'));
  const tricky = drawSettings({ summaryTo: '<i>x</i>@y.com' });
  assert.ok(tricky.includes('It goes to <b>&lt;i&gt;x&lt;/i&gt;@y.com</b>.') && !tricky.includes('<i>x</i>'), 'the address is written safely');
  assert.ok(drawSettings({ notice: 'Done <b>1</b>', noticeWarn: false }).includes('class="alert alert-success" style="margin-bottom:12px;">Done &lt;b&gt;1&lt;/b&gt;'));
  assert.ok(drawSettings({ notice: 'Oops', noticeWarn: true }).includes('class="alert alert-error"'));
  assert.ok(!/class="alert/.test(none), 'no notice, no box');
  const src = read('views/admin/settings.ejs');
  assert.deepEqual(ejsProblems(src), []); assert.ok(!/\sonclick=/.test(src));
});

// ---------------------------------------------------------------- wiring
test('the website runs it every 30 minutes and once shortly after it wakes; the job never keeps the server from stopping', () => {
  const srv = read('server.js');
  assert.ok(/const summaryTimer = setInterval\(safeJob\('morning-summary', \(\) => require\('\.\/services\/morning-summary'\)\.run\(\)\), 30 \* 60 \* 1000\);\s*summaryTimer\.unref\(\);/.test(srv));
  assert.ok(/setTimeout\(safeJob\('morning-summary', \(\) => require\('\.\/services\/morning-summary'\)\.run\(\)\), 150 \* 1000\)\.unref\(\);/.test(srv));
  const svc = read('services/morning-summary.js');
  assert.ok(/insertOne\(\{ _id: day, status: 'sending'/.test(svc), 'the day is claimed by an insert that only one caller can win');
  assert.ok(!/Math\.random/.test(svc));
  assert.ok(/app\.post\('\/admin\/settings\/morning-test', requireAdmin, csrfCheck, ah\(/.test(read('routes/admin/core.js')), 'the test button needs the admin login and the form check');
  assert.match(read('views/admin/partials/page-help.ejs'), /Morning summary: one email a day with the things that need you\. Press "Send me the summary now" to see it\./);
});
