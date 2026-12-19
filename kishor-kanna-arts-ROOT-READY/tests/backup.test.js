// The backup file and the weekly reminder (services/backup.js, Admin > Download Backup, the note on the Dashboard).
//   * the file holds everything important: orders AND what was paid, customers, gift vouchers, private notes, courses, the website's own content
//   * passwords and sign-in codes are never in it; a part that cannot be read is named in the file, never passed off as empty
//   * the time of the last good backup is written down; the Dashboard (and the morning e-mail) remind the owner when there is none or it is a week old
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/admin/core']);
const { mongo, call, mail, ADMIN } = H;
const backup = require('../services/backup');
const dashboard = require('../services/dashboard');
const dashboardData = require('../services/dashboard-data');
const morning = require('../services/morning-summary');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ist = (s) => Date.parse(s + '+05:30');
const NOW = ist('2026-12-18T10:00:00');
const DAY = 86400000;
const ago = (days, extraMs) => new Date(NOW - days * DAY - (extraMs || 0)).toISOString();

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

// ---------------------------------------------------------------- what goes in the file
test('the file holds the orders AND the money, vouchers, notes, courses and the website\'s own content', () => {
  const c = backup.COLLECTIONS;
  ['orders', 'order_notes', 'payment_transactions', 'manual_payments', 'wallet_transactions', 'gift_vouchers', 'refund_requests', 'parcel_claims', 'customers', 'addresses', 'referrals', 'leads',
    'newsletter', 'email_optouts', 'data_requests', 'messages', 'artworks', 'portfolio_items', 'services', 'videos', 'testimonials', 'coupons', 'offers', 'faqs', 'blocks', 'posts', 'gallery_photos',
    'student_works', 'instagram_gallery', 'blocked_dates', 'awards', 'timeline_milestones', 'studio_photos', 'category_cards', 'payment_config',
    'courses', 'course_batches', 'course_lessons', 'course_enrollments', 'course_reviews', 'course_certificates', 'course_attendance', 'course_waitlist'].forEach((name) => assert.ok(c.includes(name), name));
  assert.equal(new Set(c).size, c.length, 'no part is listed twice');
});

test('things that are only useful for a few days are left out: sign-in codes, the e-mail queue, logs', () => {
  ['link_otps', 'track_otps', 'outbox', 'audit_log', 'notification_log', 'notifications', 'payment_events', 'morning_summaries', 'order_progress', 'settings'].forEach((name) => assert.ok(!backup.COLLECTIONS.includes(name), name));
});

test('every part named in the backup is a real part of the website, so a spelling mistake cannot silently leave one out', () => {
  const used = new Set();
  const walk = (dir) => fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true }).forEach((e) => {
    const rel = dir ? dir + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!['node_modules', 'tests', 'public', 'views', '.git'].includes(e.name)) walk(rel); return; }
    if (!/\.js$/.test(e.name) || rel === 'services/backup.js') return;
    for (const m of read(rel).matchAll(/['"]([a-z][a-z_]+)['"]/g)) used.add(m[1]);
  });
  walk('');
  backup.COLLECTIONS.forEach((name) => assert.ok(used.has(name), name + ' is not used anywhere in the website'));
});

test('passwords and the codes that reset a password are never written into the file', () => {
  const doc = { _id: 'c1', name: 'Asha', email: 'a@b.test', password_hash: 'x', reset_token_hash: 'y', reset_token: 'z', verify_token: 'v', wallet_balance: 50 };
  assert.deepEqual(backup.stripSecrets(doc), { _id: 'c1', name: 'Asha', email: 'a@b.test', wallet_balance: 50 });
  assert.ok(doc.password_hash, 'the real record is not touched');
  assert.deepEqual(backup.SECRETS.slice().sort(), ['password_hash', 'reset_token', 'reset_token_hash', 'verify_token']);
});

function world() { mongo.reset(); mongo.settings({ site_name: 'KKA' }); mail.length = 0; }
const dbm = () => require('../db');

test('the file: when it was made, whose it is, every part, the settings, and no problems', async () => {
  world();
  mongo.seed('orders', [{ _id: 'o1', order_code: 'KKA-1', created_at: '2026-12-01T00:00:00Z' }, { _id: 'o2', order_code: 'KKA-2', created_at: '2026-12-02T00:00:00Z' }]);
  mongo.seed('customers', [{ _id: 'c1', name: 'Asha', password_hash: 'secret', reset_token_hash: 'secret2', created_at: '2026-11-01T00:00:00Z' }]);
  mongo.seed('payment_transactions', [{ _id: 't1', order_id: 'o1', amount_minor: 500000 }]);
  mongo.seed('gift_vouchers', [{ _id: 'g1', amount: 1000 }]);
  mongo.seed('order_notes', [{ _id: 'o1', order_id: 'o1', note: 'private words' }]);
  const out = await backup.build(dbm(), { site: 'KKA Arts', settings: { site_name: 'KKA Arts', x: 1 }, now: NOW });
  assert.equal(out.exported_at, new Date(NOW).toISOString()); assert.equal(out.site, 'KKA Arts'); assert.deepEqual(out.problems, []);
  assert.deepEqual(Object.keys(out.data).sort(), backup.COLLECTIONS.concat(['settings']).sort());
  assert.deepEqual(out.data.orders.map((o) => o.order_code), ['KKA-2', 'KKA-1'], 'newest first');
  assert.equal(out.data.payment_transactions.length, 1); assert.equal(out.data.gift_vouchers[0].amount, 1000); assert.equal(out.data.order_notes[0].note, 'private words');
  assert.equal(out.data.customers.length, 1); assert.equal(out.data.customers[0].name, 'Asha');
  assert.ok(!('password_hash' in out.data.customers[0]) && !('reset_token_hash' in out.data.customers[0]), 'the sign-in fields are taken out of every customer');
  assert.ok(!JSON.stringify(out).includes('secret'), 'no password or reset code anywhere in the file');
  assert.deepEqual(out.data.settings, { site_name: 'KKA Arts', x: 1 });
  assert.deepEqual(out.data.courses, [], 'a part with nothing in it is an empty list');
});

test('a part that cannot be read is empty in the file and NAMED, so it cannot pass for "nothing here"', async () => {
  world();
  mongo.seed('orders', [{ _id: 'o1', order_code: 'KKA-1' }]); mongo.seed('gift_vouchers', [{ _id: 'g1' }]);
  const d = dbm(), real = d.find;
  d.find = async (name, ...rest) => { if (name === 'payment_transactions' || name === 'courses') throw new Error('database is busy'); return real(name, ...rest); };
  let out;
  try { out = await backup.build(d, { now: NOW }); } finally { d.find = real; }
  assert.deepEqual(out.problems.sort(), ['courses', 'payment_transactions']);
  assert.deepEqual(out.data.payment_transactions, []); assert.equal(out.data.orders.length, 1); assert.equal(out.data.gift_vouchers.length, 1, 'the other parts are still saved');
});

test('without settings, a shop name or a time given, the file still builds', async () => {
  world();
  const out = await backup.build(dbm());
  assert.equal(out.site, ''); assert.deepEqual(out.data.settings, {}); assert.ok(Math.abs(Date.parse(out.exported_at) - Date.now()) < 5000);
  assert.deepEqual((await backup.build(dbm(), { now: 'soon' })).problems, []);
});

// ---------------------------------------------------------------- when is a new backup due
test('a new backup is due when there has never been one or the last is a week old, counted in whole days', () => {
  assert.deepEqual(backup.status(undefined, NOW), { due: true, never: true, days: null });
  [null, '', 'soon', 0, {}, [], NaN, 'x'.repeat(10)].forEach((v) => assert.deepEqual(backup.status(v, NOW), { due: true, never: true, days: null }, String(v)));
  assert.deepEqual(backup.status(ago(0), NOW), { due: false, never: false, days: 0 });
  assert.deepEqual(backup.status(ago(3), NOW), { due: false, never: false, days: 3 });
  assert.deepEqual(backup.status(ago(6, DAY - 1000), NOW), { due: false, never: false, days: 6 }, 'six days and almost a whole day is still six days');
  assert.deepEqual(backup.status(ago(7), NOW), { due: true, never: false, days: 7 }, 'exactly a week old is due');
  assert.deepEqual(backup.status(ago(7, -1000), NOW), { due: false, never: false, days: 6 }, 'a second short of a week is not');
  assert.deepEqual(backup.status(ago(30), NOW), { due: true, never: false, days: 30 });
  assert.equal(backup.DUE_AFTER_DAYS, 7);
});

test('a Date works as well as text, a time in the future is not due, and an unknown clock never invents a reminder', () => {
  assert.deepEqual(backup.status(new Date(NOW - 8 * DAY), NOW), { due: true, never: false, days: 8 });
  assert.deepEqual(backup.status(new Date(NOW + 5 * DAY).toISOString(), NOW), { due: false, never: false, days: 0 });
  [NaN, undefined, null, Infinity, 'x'].forEach((now) => assert.deepEqual(backup.status(ago(20), now), { due: false, never: false, days: null }, String(now)));
  assert.deepEqual(backup.status(undefined, NaN), { due: true, never: true, days: null }, 'never saved is never saved, whatever the clock');
});

// ---------------------------------------------------------------- the download
test('downloading the backup gives the file, names it after today\'s India date, and writes the time down', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: ist('2026-12-18T01:00:00') });
  world(); mongo.seed('orders', [{ _id: 'o1', order_code: 'KKA-1' }]);
  const r = await call('GET /admin/backup', { session: ADMIN });
  assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(r.headers['content-disposition'], 'attachment; filename=kishor-kanna-arts-backup-2026-12-18.json', 'the India day (it is still 17 December in UTC)');
  const out = JSON.parse(r.sent);
  assert.equal(out.site, 'KKA'); assert.equal(out.data.orders[0].order_code, 'KKA-1'); assert.deepEqual(out.problems, []);
  assert.equal(out.data.settings.site_name, 'KKA', 'the website settings are in the file');
  assert.equal(await dbm().getSetting('last_backup_at'), new Date(ist('2026-12-18T01:00:00')).toISOString());
  const log = mongo.all('audit_log').filter((a) => a.action === 'backup.download');
  assert.equal(log.length, 1); assert.deepEqual(log[0].details, { problems: 0 }); assert.equal(log[0].actor, 'kishor');
});

test('a backup with a part missing does NOT count as saved, so the reminder stays', async () => {
  world();
  const d = dbm(), real = d.find;
  d.find = async (name, ...rest) => { if (name === 'courses') throw new Error('busy'); return real(name, ...rest); };
  let r;
  try { r = await call('GET /admin/backup', { session: ADMIN }); } finally { d.find = real; }
  assert.deepEqual(JSON.parse(r.sent).problems, ['courses']);
  assert.ok(!(await d.getSetting('last_backup_at')), 'no time written down');
  assert.deepEqual(mongo.all('audit_log').filter((a) => a.action === 'backup.download')[0].details, { problems: 1 });
});

test('if the time cannot be written down the file is still given', async () => {
  world(); mongo.seed('orders', [{ _id: 'o1', order_code: 'KKA-1' }]);
  const d = dbm(), real = d.setSetting;
  d.setSetting = async () => { throw new Error('cannot write'); };
  const quiet = console.error; console.error = () => {};
  let r;
  try { r = await call('GET /admin/backup', { session: ADMIN }); } finally { d.setSetting = real; console.error = quiet; }
  assert.equal(JSON.parse(r.sent).data.orders.length, 1);
});

test('only the admin can download a backup: a visitor is sent to the login page and nothing is given', async () => {
  world();
  const r = await call('GET /admin/backup', {});
  assert.match(String(r.redirected), /\/admin\/login/); assert.equal(r.sent, null); assert.ok(!(await dbm().getSetting('last_backup_at')));
});

// ---------------------------------------------------------------- the Dashboard
const build = (extra) => dashboard.buildDashboard({ now: new Date(NOW), orders: [], ledgerRows: [], statuses: [], extra: extra || {}, rangeOf: () => null });

test('the Dashboard reminder: none ever saved, a week old, or fresh', () => {
  let b = build({}).backup;
  assert.deepEqual(b, { due: true, never: true, days: null, href: '/admin/backup', text: 'You have not saved a backup of your data yet. It takes a few seconds and protects all your orders.' });
  b = build({ lastBackupAt: ago(9) }).backup;
  assert.deepEqual(b, { due: true, never: false, days: 9, href: '/admin/backup', text: 'Your last backup was 9 days ago. Save a new one every week.' });
  assert.equal(build({ lastBackupAt: ago(7) }).backup.text, 'Your last backup was 7 days ago. Save a new one every week.');
  b = build({ lastBackupAt: ago(2) }).backup;
  assert.equal(b.due, false); assert.equal(b.never, false); assert.equal(b.days, 2);
});

test('the reminder is a note, not a to-do: a shop with nothing waiting still shows "all clear"', () => {
  const d = build({});
  assert.equal(d.backup.due, true); assert.equal(d.allClear, true); assert.equal(d.hot.length, 0);
  assert.ok(!d.cards.some((c) => /backup/i.test(c.key + c.title)), 'no to-do card');
});

test('the Dashboard page loads the time of the last backup and shows the reminder', async () => {
  world();
  // The page asks the real clock "how many days ago?", so the saved time is worked out from the real clock too (NOW is a fixed moment in the past).
  mongo.settings({ site_name: 'KKA', last_backup_at: new Date(Date.now() - 10 * DAY - 3600000).toISOString() });
  let r = await call('GET /admin/dashboard', { session: ADMIN });
  assert.equal(r.rendered.data.d.backup.due, true); assert.equal(r.rendered.data.d.backup.days, 10);
  mongo.settings({ site_name: 'KKA', last_backup_at: new Date().toISOString() });
  r = await call('GET /admin/dashboard', { session: ADMIN });
  assert.equal(r.rendered.data.d.backup.due, false);
  mongo.settings({ site_name: 'KKA' });
  assert.equal((await call('GET /admin/dashboard', { session: ADMIN })).rendered.data.d.backup.never, true);
});

test('if the time of the last backup cannot be read the Dashboard still opens (and asks for a backup)', async () => {
  world();
  const d = dbm(), real = d.getSetting;
  d.getSetting = async (k, ...rest) => { if (k === 'last_backup_at') throw new Error('busy'); return real(k, ...rest); };
  const quiet = console.error; console.error = () => {};
  try {
    const loaded = await dashboardData.load(new Date(NOW), null);
    assert.equal(loaded.d.backup.never, true);
  } finally { d.getSetting = real; console.error = quiet; }
});

function drawDashboard(dashboardObj) {
  const src = read('views/admin/dashboard.ejs').replace(/<%- include\('partials\/(sidebar|page-help)'\) %>/g, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-dash-')); const f = path.join(dir, 'page.ejs'); fs.writeFileSync(f, src);
  try { return render(f, { d: dashboardObj, shop: { artworks: 0, customers: 0, subscribers: 0, liveCoupons: 0, walletOwed: 0, offerTitle: '' }, csrfToken: 'tok', settings: {} }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test('the Dashboard page shows the reminder with a button that saves the file, and nothing when the backup is fresh', () => {
  const due = drawDashboard(build({ lastBackupAt: ago(9) }));
  assert.ok(/<div class="showing" role="note"><span>💾 Your last backup was 9 days ago\. Save a new one every week\.<\/span><a class="btn btn-primary btn-sm" href="\/admin\/backup" download>Save backup now<\/a><\/div>/.test(due));
  assert.ok(drawDashboard(build({})).includes('💾 You have not saved a backup of your data yet.'));
  const fresh = drawDashboard(build({ lastBackupAt: ago(1) }));
  assert.ok(!fresh.includes('Save backup now') && !fresh.includes('💾'), 'nothing to say when it is fresh');
  assert.ok(due.indexOf('Save backup now') > due.indexOf('Today is') && due.indexOf('Save backup now') < due.indexOf('What needs you today'), 'right under the greeting');
});

test('the reminder text is written safely and the page follows the admin rules', () => {
  const html = drawDashboard(Object.assign(build({}), { backup: { due: true, never: false, days: 3, href: '/admin/backup', text: 'a <b>bold</b> & "word"' } }));
  assert.ok(html.includes('💾 a &lt;b&gt;bold&lt;/b&gt; &amp; &quot;word&quot;') && !html.includes('<b>bold</b>'));
  const v = read('views/admin/dashboard.ejs');
  assert.deepEqual(ejsProblems(v), []); assert.ok(!/\sonclick=/.test(v));
});

// ---------------------------------------------------------------- the morning e-mail and the Help page
test('the morning e-mail adds one reminder line when a backup is due, and not when it is fresh', () => {
  const base = { greeting: 'Good morning', todayText: 'Friday, 18 December 2026', hot: [{ n: 2, title: 'Orders', sub: 'Do them.', codes: ['KKA-1'] }] };
  const due = morning.buildEmail(Object.assign({ backup: { due: true, text: 'Your last backup was 9 days ago. Save a new one every week.' } }, base), { siteName: 'S', dashboardUrl: 'https://shop.test/admin/dashboard' }).html;
  assert.ok(due.includes('<p style="font-size:13px;">\uD83D\uDCBE Your last backup was 9 days ago. Save a new one every week.</p>'));
  assert.ok(due.indexOf('\uD83D\uDCBE') > due.indexOf('</table>') && due.indexOf('\uD83D\uDCBE') < due.indexOf('<a href='), 'after the list, before the button');
  assert.ok(!morning.buildEmail(Object.assign({ backup: { due: false, text: 'x' } }, base), {}).html.includes('\uD83D\uDCBE'));
  assert.ok(!morning.buildEmail(base, {}).html.includes('\uD83D\uDCBE'), 'no information, no line');
  assert.ok(morning.buildEmail(Object.assign({ backup: { due: true, text: '<i>x</i>' } }, base), {}).html.includes('&lt;i&gt;x&lt;/i&gt;'), 'written safely');
});

test('a quiet shop gets no e-mail just because a backup is due', async () => {
  world(); process.env.NOTIFY_EMAIL = 'owner@example.com'; process.env.SITE_URL = 'https://shop.test';
  const r = await morning.run(ist('2026-12-18T09:00:00'));
  assert.deepEqual(r, { sent: false, reason: 'nothing-to-report' }); assert.equal(mail.length, 0);
});

test('the Help page says when the last backup was saved, or that none was', async () => {
  world();
  let r = await call('GET /admin/help', { session: ADMIN });
  assert.equal(r.rendered.view, 'admin/help'); assert.equal(r.rendered.data.lastBackup, ''); assert.equal(r.rendered.data.backupDue, true);
  mongo.settings({ site_name: 'KKA', last_backup_at: new Date(Date.now() - 2 * DAY).toISOString() });
  r = await call('GET /admin/help', { session: ADMIN });
  assert.match(r.rendered.data.lastBackup, /^\d{2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} (am|pm)$/); assert.equal(r.rendered.data.backupDue, false);
  assert.match(String((await call('GET /admin/help', {})).redirected), /\/admin\/login/);
});

test('the Help page copes with a missing time (nothing, or a "nothing" the database sends) and with a database problem', async () => {
  world();
  const d = dbm(), real = d.getSetting;
  try {
    d.getSetting = async () => null;
    let r = await call('GET /admin/help', { session: ADMIN });
    assert.equal(r.rendered.data.lastBackup, '', 'never a date in 1970'); assert.equal(r.rendered.data.backupDue, true);
    d.getSetting = async () => { throw new Error('busy'); };
    r = await call('GET /admin/help', { session: ADMIN });
    assert.equal(r.rendered.view, 'admin/help'); assert.equal(r.rendered.data.lastBackup, ''); assert.equal(r.rendered.data.backupDue, true);
  } finally { d.getSetting = real; }
});

function drawHelp(locals) {
  const src = read('views/admin/help.ejs').replace(/<%- include\('partials\/(sidebar|page-help)'\) %>/g, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-help-')); const f = path.join(dir, 'page.ejs'); fs.writeFileSync(f, src);
  try { return render(f, Object.assign({ settings: {} }, locals)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test('the Help page card tells the owner what is in the backup, to keep it private, and when it was last saved', () => {
  const saved = drawHelp({ lastBackup: '18 Dec 2026, 9:00 am' });
  assert.ok(saved.includes('Your last backup was saved on 18 Dec 2026, 9:00 am.') && !saved.includes('You have not saved a backup yet.'));
  assert.ok(drawHelp({ lastBackup: '' }).includes('You have not saved a backup yet.'));
  assert.ok(drawHelp({}).includes('You have not saved a backup yet.'), 'a page opened without the information still opens');
  assert.ok(drawHelp({ lastBackup: '<i>x</i>' }).includes('&lt;i&gt;x&lt;/i&gt;') && !drawHelp({ lastBackup: '<i>x</i>' }).includes('<i>x</i>'));
  assert.ok(/payments, customers, gift vouchers, artworks, courses/.test(saved) && /keep it private/.test(saved));
  assert.deepEqual(ejsProblems(read('views/admin/help.ejs')), []);
});

test('the Dashboard help mentions the backup note', () => {
  assert.match(read('views/admin/partials/page-help.ejs'), /A gold note at the top asks you to save a backup/);
});
