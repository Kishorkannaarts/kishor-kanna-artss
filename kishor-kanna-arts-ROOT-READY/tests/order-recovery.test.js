// "You did not finish your order" reminder: safe saving, ONE reminder per address, a private link, unsubscribe, tidy-up, and a finished Custom Artwork request.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/orders', 'routes/quotes', 'routes/admin/orders']);
const { mongo, call, mail, ADMIN } = H;
const rec = require('../services/order-recovery');
const cron = require('../services/cron');
const mailerStub = require('../mailer');
const fakeDb = require('../db');
const privacy = require('../routes/privacy');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
fakeDb.getArtTypes = async () => ['Charcoal Art', 'Graphite Pencil Art'];
fakeDb.getSizes = async () => ['A4', 'A3'];
fakeDb.getOccasions = async () => [{ name: 'Anniversary', emoji: '💞' }, { name: 'Wedding', emoji: '💍' }];

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const HOUR = 3600 * 1000, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const SETTINGS = { site_name: 'KKA', abandoned_recovery_enabled: '1', abandoned_recovery_delay_hours: '2',
  tmpl_abandoned_recovery_subject: 'Complete Your Order - {{site_name}}',
  tmpl_abandoned_recovery_body: 'Hi {{name}},\n\nYou started a {{art_type}}. Continue:\n{{continue_url}}\n\n- {{site_name}}' };
let rid = 0;
// every saved row has its own id, as in the real database
const row = (extra) => Object.assign({ _id: String(++rid).padStart(24, '0'), email: 'meera@example.com', name: 'Meera', phone: '9876543210', art_type: 'Charcoal Art', size: 'A4', country: 'India',
  converted: false, reminder_sent: false, updated_at: ago(3 * HOUR), created_at: ago(3 * HOUR) }, extra);
function reset(rows, settings) { mongo.reset(); mail.length = 0; mongo.seed('__settings', [Object.assign({}, SETTINGS, settings || {})]); mongo.seed('order_progress', rows || []); }
const progress = () => mongo.all('order_progress');
const save = (body) => call('POST /order/save-progress', { body: Object.assign({ email: 'meera@example.com', name: 'Meera' }, body), token: null });
const tokenIn = (html) => /\/order\/resume\/([A-Za-z0-9_-]+)/.exec(html)[1];

// ---------------------------------------------------------------- the rules
test('what is saved is cleaned and capped: only text, no street address or notes, a good date and price or nothing', () => {
  assert.equal(rec.cleanProgress({ name: 'x' }), null, 'no email, nothing to save');
  assert.equal(rec.cleanProgress({ email: 'not-an-email' }), null);
  assert.equal(rec.cleanProgress(null), null);
  assert.equal(rec.cleanProgress([]), null);
  assert.equal(rec.cleanProgress({ email: ['a@b.co'] }), null, 'a list is not an email');
  const c = rec.cleanProgress({ email: '  Meera@Example.COM ', name: 'Me\u0000era\n K', phone: { $ne: 1 }, art_type: ['Charcoal Art'], size: 'A'.repeat(500), address_line: '12 Main Road', notes: 'private', delivery_date: '2027-01-05', estimated_price: '2500', coupon_code: 'SAVE10', country: 'India', frame: 'wood' });
  assert.equal(c.email, 'meera@example.com');
  assert.equal(c.name, 'Me era K');
  assert.equal(c.phone, '', 'an object is not text');
  assert.equal(c.art_type, '');
  assert.equal(c.size.length, rec.LIMITS.size);
  assert.ok(!('address_line' in c) && !('notes' in c), 'street address and notes are not kept');
  assert.equal(c.delivery_date, '2027-01-05');
  assert.equal(c.estimated_price, '2500');
  assert.equal(rec.cleanProgress({ email: 'a@b.co', delivery_date: 'tomorrow', estimated_price: '12abc' }).delivery_date, '');
  assert.equal(rec.cleanProgress({ email: 'a@b.co', estimated_price: '12abc' }).estimated_price, '');
  assert.equal(rec.cleanProgress({ email: 'a@b.co', estimated_price: 2500 }).estimated_price, '2500');
  assert.equal(rec.cleanProgress({ email: 'a'.repeat(200) + '@b.co' }), null, 'too long to be an email');
});

test('what to do with a saved row: wait while they may still be typing, send after the delay, never when too late, once per address in 14 days', () => {
  const d = 2 * HOUR;
  const r = (extra) => Object.assign({ converted: false, reminder_sent: false, updated_at: ago(3 * HOUR) }, extra);
  assert.equal(rec.stateOf(r(), NOW, d), 'send');
  assert.equal(rec.stateOf(r({ updated_at: ago(HOUR) }), NOW, d), 'wait');
  assert.equal(rec.stateOf(r({ updated_at: ago(2 * HOUR) }), NOW, d), 'send', 'exactly the delay is enough');
  assert.equal(rec.stateOf(r({ updated_at: ago(3 * DAY + HOUR) }), NOW, d), 'expired');
  assert.equal(rec.stateOf(r({ updated_at: ago(2 * DAY) }), NOW, d), 'send');
  assert.equal(rec.stateOf(r({ updated_at: 'garbage' }), NOW, d), 'expired');
  assert.equal(rec.stateOf(r({ converted: true }), NOW, d), 'done');
  assert.equal(rec.stateOf(r({ reminder_sent: true }), NOW, d), 'done');
  assert.equal(rec.stateOf(r({ last_reminder_at: ago(5 * DAY) }), NOW, d), 'cooldown');
  assert.equal(rec.stateOf(r({ last_reminder_at: ago(15 * DAY) }), NOW, d), 'send');
  assert.equal(rec.stateOf(null, NOW, d), 'done');
  assert.equal(rec.stateOf(r({ updated_at: ago(5 * DAY) }), NOW, 4 * DAY), 'send', 'an owner who waits 4 days before reminding is not cut off by the 3-day limit');
});

test('typing the address again re-arms the reminder only once its 14 days are over; links are random, stored only as a fingerprint', () => {
  assert.equal(rec.rearm(null, NOW), true);
  assert.equal(rec.rearm({}, NOW), true);
  assert.equal(rec.rearm({ last_reminder_at: ago(DAY) }, NOW), false);
  assert.equal(rec.rearm({ last_reminder_at: ago(15 * DAY) }, NOW), true);
  const a = rec.newToken(), b = rec.newToken();
  assert.notEqual(a, b);
  assert.ok(rec.looksLikeToken(a));
  assert.notEqual(rec.hashToken(a), a);
  assert.equal(rec.hashToken(a), rec.hashToken(a));
  ['', 'short', 'a'.repeat(100), 'bad token with spaces and symbols!!!', null, undefined, {}].forEach((t) => assert.equal(rec.looksLikeToken(t), false));
  assert.deepEqual(rec.prefillFrom(null), {});
  assert.deepEqual(rec.prefillFrom({ name: ' Meera ', phone: '', art_type: 'Charcoal Art', resume_token_hash: 'zzz', notes: 'x' }), { name: 'Meera', art_type: 'Charcoal Art' });
});

// ---------------------------------------------------------------- saving while they type
test('the browser save: kept cleaned, one row per address, no street address or notes; nothing without an email', async () => {
  reset();
  assert.deepEqual((await save({ email: '' })).json, { saved: false });
  assert.deepEqual((await save({ email: 'nope' })).json, { saved: false });
  assert.equal(progress().length, 0);
  const r = await save({ art_type: 'Charcoal Art', size: 'A4', address_line: '12 Main Road', notes: 'private note', phone: ['1'], occasion: 'Wedding' });
  assert.deepEqual(r.json, { saved: true });
  await save({ art_type: 'Graphite Pencil Art', email: 'MEERA@example.com' });
  assert.equal(progress().length, 1);
  const p = progress()[0];
  assert.equal(p.art_type, 'Graphite Pencil Art');
  assert.equal(p.phone, '');
  assert.ok(!('address_line' in p) && !('notes' in p));
  assert.equal(p.converted, false);
  assert.equal(p.reminder_sent, false);
});

test('an address that has unsubscribed is not saved at all', async () => {
  reset(); mongo.seed('email_optouts', [{ email: 'meera@example.com' }]);
  assert.deepEqual((await save({})).json, { saved: false });
  assert.equal(progress().length, 0);
});

test('typing a stranger\'s address again and again does not earn it another reminder inside 14 days; after 14 days it can', async () => {
  // The save route asks the real clock how old the last reminder is, so these two times come from the real clock too (NOW is a fixed moment in the past).
  const realAgo = (ms) => new Date(Date.now() - ms).toISOString();
  reset([row({ reminder_sent: true, last_reminder_at: realAgo(2 * DAY), updated_at: realAgo(2 * DAY) })]);
  await save({ name: 'Someone else' });
  assert.equal(progress()[0].reminder_sent, true, 'still inside its 14 days: stays "sent"');
  assert.equal(progress()[0].name, 'Someone else');
  reset([row({ reminder_sent: true, last_reminder_at: realAgo(20 * DAY), updated_at: realAgo(20 * DAY) })]);
  await save({});
  assert.equal(progress()[0].reminder_sent, false, 'after 14 days a new reminder is possible');
});

test('a row that already became an order stays finished when a late save arrives', async () => {
  reset([row({ converted: true })]);
  await save({ name: 'Late' });
  assert.equal(progress()[0].converted, true);
});

test('the save call is rate limited (a script cannot hammer it)', () => {
  assert.match(read('routes/orders.js'), /app\.post\('\/order\/save-progress', progressLimiter, express\.json\(\)/);
  assert.match(read('services/limiters.js'), /const progressLimiter = rateLimit\(\{ windowMs: 15 \* 60 \* 1000, max: 30/);
});

// ---------------------------------------------------------------- the reminder email
test('one reminder goes out after the delay: a private link without name, phone or email, an unsubscribe line, and the row is marked', async () => {
  reset([row()]);
  const out = await cron.runAbandonedRecoveryJob(NOW);
  assert.equal(out.sent, 1);
  assert.equal(mail.length, 1);
  const m = mail[0];
  assert.equal(m.to, 'meera@example.com');
  assert.match(m.subject, /Complete Your Order - KKA/);
  assert.match(m.html, /Hi Meera/);
  const link = /https:\/\/shop\.test\/order\/resume\/[A-Za-z0-9_-]+/.exec(m.html)[0];
  assert.ok(!/meera|9876543210|example\.com|\?/i.test(link), 'the link holds no personal details');
  assert.match(m.html, /Unsubscribe/);
  const unsub = /href="([^"]*\/unsubscribe[^"]*)"/.exec(m.html)[1].replace(/&amp;/g, '&');
  assert.ok(unsub.includes('e=meera%40example.com') && unsub.includes('t=' + privacy.unsubToken('meera@example.com')), 'a valid one-click unsubscribe link');
  const p = progress()[0];
  assert.equal(p.reminder_sent, true);
  assert.ok(p.last_reminder_at && p.resume_expires_at);
  assert.equal(p.resume_token_hash, rec.hashToken(tokenIn(m.html)), 'only the fingerprint of the link code is stored');
  assert.ok(!JSON.stringify(p).includes(tokenIn(m.html)), 'the code itself is not stored');
  const again = await cron.runAbandonedRecoveryJob(NOW + HOUR);
  assert.equal(again.sent, 0);
  assert.equal(mail.length, 1, 'never a second one');
});

test('a person is not emailed too early, too late, twice in 14 days, after unsubscribing, or after finishing', async () => {
  reset([
    row({ email: 'early@example.com', updated_at: ago(HOUR) }),
    row({ email: 'late@example.com', updated_at: ago(4 * DAY) }),
    row({ email: 'cool@example.com', last_reminder_at: ago(3 * DAY) }),
    row({ email: 'stop@example.com' }),
    row({ email: 'done@example.com', converted: true }),
    row({ email: 'ok@example.com' })
  ]);
  mongo.seed('email_optouts', [{ email: 'stop@example.com' }]);
  const out = await cron.runAbandonedRecoveryJob(NOW);
  assert.deepEqual(mail.map((m) => m.to), ['ok@example.com']);
  assert.equal(out.sent, 1);
  const by = (e) => progress().find((p) => p.email === e);
  assert.equal(by('early@example.com').reminder_sent, false, 'still within the delay: it can be reminded later');
  assert.equal(by('late@example.com').skipped, 'expired');
  assert.equal(by('cool@example.com').skipped, 'cooldown');
  assert.equal(by('stop@example.com').skipped, 'unsubscribed');
  assert.equal(by('late@example.com').reminder_sent, true, 'and it will never be emailed');
});

test('a mailer that is off or failing sends nothing, marks nothing as sent, and tries again at the next run', async () => {
  reset([row()]);
  const real = mailerStub.sendMail;
  try {
    mailerStub.sendMail = async () => ({ error: 'smtp down' });
    let out = await cron.runAbandonedRecoveryJob(NOW);
    assert.equal(out.sent, 0);
    assert.equal(progress()[0].reminder_sent, false);
    assert.ok(!progress()[0].last_reminder_at);
    mailerStub.sendMail = async () => ({ skipped: true });
    await cron.runAbandonedRecoveryJob(NOW);
    assert.equal(progress()[0].reminder_sent, false);
  } finally { mailerStub.sendMail = real; }
  const ok = await cron.runAbandonedRecoveryJob(NOW + HOUR);
  assert.equal(ok.sent, 1);
});

test('two runs at the same moment (two servers, a restart) still send only one email per person', async () => {
  reset([row({ email: 'one@example.com' }), row({ email: 'two@example.com' })]);
  await Promise.all([cron.runAbandonedRecoveryJob(NOW), cron.runAbandonedRecoveryJob(NOW), cron.runAbandonedRecoveryJob(NOW)]);
  assert.deepEqual(mail.map((m) => m.to).sort(), ['one@example.com', 'two@example.com']);
});

test('at most 20 emails per run; the rest wait for the next run', async () => {
  reset(Array.from({ length: 25 }, (_, i) => row({ email: 'p' + i + '@example.com' })));
  assert.equal((await cron.runAbandonedRecoveryJob(NOW)).sent, 20);
  assert.equal((await cron.runAbandonedRecoveryJob(NOW + 1000)).sent, 5);
  assert.equal(mail.length, 25);
});

test('with reminders switched off nothing is emailed', async () => {
  reset([row()], { abandoned_recovery_enabled: '0' });
  const out = await cron.runAbandonedRecoveryJob(NOW);
  assert.equal(out.sent, 0);
  assert.equal(mail.length, 0);
  assert.equal(progress()[0].reminder_sent, false);
});

test('no website address (SITE_URL) means no email with a broken link', async () => {
  reset([row()]);
  const keep = process.env.SITE_URL, keep2 = process.env.RENDER_EXTERNAL_URL;
  delete process.env.SITE_URL; delete process.env.RENDER_EXTERNAL_URL;
  try {
    assert.equal((await cron.runAbandonedRecoveryJob(NOW)).sent, 0);
    assert.equal(mail.length, 0);
    assert.equal(progress()[0].reminder_sent, false);
    process.env.RENDER_EXTERNAL_URL = 'https://kka.onrender.com/';
    assert.equal((await cron.runAbandonedRecoveryJob(NOW)).sent, 1);
    assert.match(mail[0].html, /https:\/\/kka\.onrender\.com\/order\/resume\//);
  } finally { process.env.SITE_URL = keep; if (keep2 === undefined) delete process.env.RENDER_EXTERNAL_URL; else process.env.RENDER_EXTERNAL_URL = keep2; }
});

test('what someone typed as their name cannot put a link or code into the email', async () => {
  reset([row({ name: '<a href="https://evil.test">Click</a>' })]);
  await cron.runAbandonedRecoveryJob(NOW);
  assert.ok(!mail[0].html.includes('<a href="https://evil.test">'));
  assert.match(mail[0].html, /&lt;a href=/);
});

// ---------------------------------------------------------------- tidy-up
test('saved answers are deleted: a day after the order was placed, and after 30 days whatever happened; recent ones stay', async () => {
  reset([
    row({ email: 'a@example.com', converted: true, updated_at: ago(2 * DAY) }),
    row({ email: 'b@example.com', converted: true, updated_at: ago(HOUR) }),
    row({ email: 'c@example.com', reminder_sent: true, updated_at: ago(31 * DAY) }),
    row({ email: 'd@example.com', reminder_sent: true, updated_at: ago(10 * DAY) }),
    row({ email: 'e@example.com' })
  ]);
  const out = await cron.runAbandonedRecoveryJob(NOW);
  assert.equal(out.deleted, 2);
  assert.deepEqual(progress().map((p) => p.email).sort(), ['b@example.com', 'd@example.com', 'e@example.com']);
  reset([row({ email: 'old@example.com', updated_at: ago(40 * DAY), reminder_sent: true })], { abandoned_recovery_enabled: '0' });
  await cron.runAbandonedRecoveryJob(NOW);
  assert.equal(progress().length, 0, 'tidy-up happens even with reminders off');
});

// ---------------------------------------------------------------- the private link
async function sentLink() {
  reset([row({ occasion: 'Wedding', frame: 'none', faces_count: '1', city: 'Chennai' })]);
  await cron.runAbandonedRecoveryJob(NOW);
  return tokenIn(mail[0].html);
}
test('the private link opens the order form with the earlier answers back, kept out of search engines and caches', async () => {
  const token = await sentLink();
  const r = await call('GET /order/resume/:token', { params: { token } });
  assert.equal(r.rendered.view, 'order');
  const old = r.rendered.data.old;
  assert.equal(old.name, 'Meera');
  assert.equal(old.email, 'meera@example.com');
  assert.equal(old.phone, '9876543210');
  assert.equal(old.art_type, 'Charcoal Art');
  assert.equal(old.size, 'A4');
  assert.equal(old.city, 'Chennai');
  assert.equal(old.occasion, 'Wedding');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
});

test('a wrong, made-up, old or used link shows the empty form and reveals nothing', async () => {
  const token = await sentLink();
  const blank = async (t) => { const r = await call('GET /order/resume/:token', { params: { token: t } }); assert.equal(r.rendered.view, 'order'); assert.ok(!r.rendered.data.old.name && !r.rendered.data.old.email, 'nothing from the saved row: ' + t); };
  await blank('x'.repeat(32));
  await blank('short');
  await blank('../../etc/passwd');
  await blank({ $ne: '' });
  progress()[0].resume_expires_at = ago(DAY);
  await blank(token);
  progress()[0].resume_expires_at = new Date(NOW + 10 * DAY).toISOString();
  progress()[0].resume_expires_at = new Date(Date.now() + 5 * DAY).toISOString();
  progress()[0].converted = true;
  await blank(token);
});

// ---------------------------------------------------------------- finishing by another way
test('sending a Custom Artwork request counts as finishing: no "complete your order" email afterwards', async () => {
  reset([row()]);
  const IDEA = 'A family portrait of eleven people for our parents\' fiftieth anniversary, in charcoal, to hang in the hall.';
  mongo.unique('orders', 'checkout_token');
  const r = await call('POST /custom-artwork', { body: { name: 'Meera', phone: '9876543210', email: 'Meera@Example.com', country: 'India', idea: IDEA, checkout_token: 'tok-recovery-1' } });
  assert.match(r.rendered.data.success, /^KKA-/);
  assert.equal(progress()[0].converted, true);
  mail.length = 0;
  await cron.runAbandonedRecoveryJob(NOW);
  assert.equal(mail.length, 0);
});

// ---------------------------------------------------------------- admin
test('Admin > Abandoned Orders "Send Now" says what happened: sent, unsubscribed, or why it could not send', async () => {
  reset([row()]);
  const id = String(progress()[0]._id);
  let r = await call('POST /admin/abandoned-orders/:id/send-now', { session: ADMIN, params: { id } });
  assert.match(decodeURIComponent(r.redirected), /msg=Reminder sent to meera@example\.com/);
  assert.equal(mail.length, 1);
  mongo.seed('email_optouts', [{ email: 'meera@example.com' }]);
  r = await call('POST /admin/abandoned-orders/:id/send-now', { session: ADMIN, params: { id } });
  assert.match(decodeURIComponent(r.redirected), /has unsubscribed/);
  assert.equal(mail.length, 1);
  mongo.reset(); mongo.seed('__settings', [SETTINGS]); mongo.seed('order_progress', [row({ email: 'x@example.com' })]);
  const id2 = String(progress()[0]._id);
  const real = mailerStub.sendMail;
  try {
    mailerStub.sendMail = async () => ({ skipped: true });
    r = await call('POST /admin/abandoned-orders/:id/send-now', { session: ADMIN, params: { id: id2 } });
    assert.match(decodeURIComponent(r.redirected), /Not sent: the email was not sent/);
  } finally { mailerStub.sendMail = real; }
  const page = await call('GET /admin/abandoned-orders', { session: ADMIN, query: { msg: 'Reminder sent to a@b.co.' } });
  assert.equal(page.rendered.data.notice, 'Reminder sent to a@b.co.');
});

test('the order form and the admin page: the reminder note, the saved fields, and the status badge', () => {
  const o = read('views/order.ejs');
  assert.match(o, /we may send you one reminder with a link to continue\. You can unsubscribe from it\./);
  assert.match(o, /\['name','phone','email','art_type','size','frame','faces_count','country','occasion','delivery_date','city','state','pincode'\]/);
  assert.doesNotMatch(o, /'notes','address_line'/, 'the street address and notes are not sent');
  const a = read('views/admin/abandoned-orders.ejs');
  assert.match(a, /'Skipped'/);
  assert.match(a, /<%= notice %>/);
  assert.equal((a.match(/<%-/g) || []).length, 2, 'only the two include lines print unescaped');
});
