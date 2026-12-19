// The login code for a new device (services/admin-code.js, the login page's second step, the Login code card in Settings).
//   * OFF until the owner switches it on, and it can only be switched on by typing back a test code that was e-mailed (so a wrong address can never lock the owner out)
//   * ON: the right password is not enough in a browser the website does not know: a 6-digit code goes to the owner's e-mail first. A wrong password sends nothing.
//   * the code: e-mailed only, kept only as a fingerprint, 10 minutes, one use, 5 wrong tries, one new code a minute, not usable from another browser or for another purpose
//   * "Remember this device" (30 days): a secret cookie, only its fingerprint is kept; "Forget all trusted devices" and "Switch off" remove them
//   * it never locks the owner out: nothing is asked while e-mail is not set up, ADMIN_LOGIN_CODE=off on Render switches it off, an unreadable switch stops the login (it is never taken as "off")
//   * a half-finished login (right password, no code yet) opens no admin page, and no form in the shop's own settings can change the switch
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/admin/core']);
const { mongo, call, mail } = H;
const adminCode = require('../services/admin-code');
const limiters = require('../services/limiters');
const morningSummary = require('../services/morning-summary');
const backup = require('../services/backup');
const dbm = require('../db');
const mailer = require('../mailer');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const OWNER = 'owner@example.com';
const PASS = 'correct horse battery staple';
const UA_PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const UA_LAPTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0';
const TOKEN64 = (c) => c.repeat(64);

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

// A fresh shop: the owner's address and password set, the login code OFF (or ON), nothing sent yet.
function world(opts) {
  const o = opts || {};
  mongo.reset();
  mongo.settings({ site_name: 'KKA' });
  mail.length = 0;
  process.env.ADMIN_USERNAME = 'kishor';
  process.env.ADMIN_PASSWORD = PASS;
  if (o.noAddress) delete process.env.NOTIFY_EMAIL; else process.env.NOTIFY_EMAIL = OWNER;
  delete process.env.ADMIN_LOGIN_CODE;
  if (o.on) mongo.seed('admin_security', [{ _id: 'login_code', on: true }]);
}

// One person's browser: it keeps its own session and cookies between requests, like the real thing.
function browser(ua) {
  const jar = {};
  const b = { session: {}, jar, last: null, ua: ua || UA_PHONE };
  b.call = async (key, opts) => {
    const o = Object.assign({}, opts || {});
    const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    o.headers = Object.assign({ 'user-agent': b.ua }, cookie ? { cookie } : {}, o.headers || {});
    o.session = b.session;
    const r = await call(key, o);
    b.session = r.req.session || {};
    Object.entries(r.cookies).forEach(([k, c]) => { jar[k] = c.value; });
    r.clearedCookies.forEach((k) => { delete jar[k]; });
    b.last = r;
    return r;
  };
  b.password = (pw, user) => b.call('POST /admin/login', { body: { username: user === undefined ? 'kishor' : user, password: pw === undefined ? PASS : pw } });
  b.code = (code, remember) => b.call('POST /admin/login/code', { body: Object.assign({ code }, remember === false ? {} : { remember: '1' }) });
  b.isAdmin = () => b.session.isAdmin === true;
  return b;
}
const codeFrom = (m) => (/<p style="font-size:32px[^>]*>(\d{6})<\/p>/.exec(m.html) || [])[1];
const lastCode = () => codeFrom(mail[mail.length - 1]);
const wrongOf = (code) => String((Number(code) + 1) % 1000000).padStart(6, '0');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const fakeRes = () => { const r = { cookies: {}, cleared: [] }; r.cookie = (n, v, o) => { r.cookies[n] = { value: v, options: o }; }; r.clearCookie = (n, o) => { r.cleared.push({ n, o }); }; return r; };
const fakeReq = (extra) => Object.assign({ headers: { 'user-agent': UA_PHONE }, ip: '9.9.9.9', session: {} }, extra || {});
const NOW = Date.parse('2026-12-19T10:00:00Z');
const DAY = 86400000;
const hasChain = (key, fn) => H.routes[key].includes(fn);

// ---------------------------------------------------------------- the small parts
test('the emergency switch ADMIN_LOGIN_CODE: off, 0, false, no or disabled (any capitals, any spaces); anything else is not an emergency', () => {
  const was = process.env.ADMIN_LOGIN_CODE;
  try {
    for (const v of ['off', 'OFF', ' Off ', '0', 'false', 'FALSE', 'no', 'No', 'disabled', ' disabled\n']) { process.env.ADMIN_LOGIN_CODE = v; assert.equal(adminCode.emergencyOff(), true, JSON.stringify(v)); }
    for (const v of ['', ' ', 'on', '1', 'true', 'yes', 'offf', 'of', 'enabled', 'off please']) { process.env.ADMIN_LOGIN_CODE = v; assert.equal(adminCode.emergencyOff(), false, JSON.stringify(v)); }
    delete process.env.ADMIN_LOGIN_CODE;
    assert.equal(adminCode.emergencyOff(), false, 'not set');
  } finally { if (was === undefined) delete process.env.ADMIN_LOGIN_CODE; else process.env.ADMIN_LOGIN_CODE = was; }
});

test('the owner\'s address is NOTIFY_EMAIL, trimmed, and only when it really looks like one; it is the same rule as the morning summary', () => {
  const was = process.env.NOTIFY_EMAIL;
  try {
    for (const v of [OWNER, '  ' + OWNER + ' ', 'a@b.co', 'first.last+tag@sub.example.in', '', ' ', 'nobody', 'a@b', 'a b@c.com', 'a@@b.com', 'a@b.c', 'x@y.com, z@y.com', 'x@y.com,z@y.com', undefined]) {
      if (v === undefined) delete process.env.NOTIFY_EMAIL; else process.env.NOTIFY_EMAIL = v;
      assert.equal(adminCode.ownerEmail(), morningSummary.ownerEmail(), 'same answer as the morning summary for ' + JSON.stringify(v));
    }
    process.env.NOTIFY_EMAIL = '  ' + OWNER + ' ';
    assert.equal(adminCode.ownerEmail(), OWNER);
    process.env.NOTIFY_EMAIL = 'nobody';
    assert.equal(adminCode.ownerEmail(), '');
  } finally { if (was === undefined) delete process.env.NOTIFY_EMAIL; else process.env.NOTIFY_EMAIL = was; }
});

test('a code is always exactly 6 digits, zeros kept in front, drawn from 000000 to 999999 by the secure random generator, and a new one every time', (t) => {
  const seen = [];
  let answer = 7;
  const stand = t.mock.method(crypto, 'randomInt', (a, b) => { seen.push([a, b]); return answer; });
  assert.equal(adminCode.newCode(), '000007');
  assert.deepEqual(seen, [[0, 1000000]]);
  answer = 999999; assert.equal(adminCode.newCode(), '999999');
  answer = 0; assert.equal(adminCode.newCode(), '000000');
  answer = 123456; assert.equal(adminCode.newCode(), '123456');
  stand.mock.restore();
  const codes = [];
  for (let i = 0; i < 300; i += 1) { codes.push(adminCode.newCode()); assert.match(codes[i], /^\d{6}$/); }
  assert.ok(new Set(codes).size > 290, 'the real generator gives a different code each time');
});

test('the fingerprint of a code: the same every time, different for another code, another purpose or another secret, and it never contains the code', () => {
  const a = adminCode.hashCode('123456', 'adminCode');
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.equal(a, adminCode.hashCode('123456', 'adminCode'));
  assert.notEqual(a, adminCode.hashCode('123457', 'adminCode'));
  assert.notEqual(a, adminCode.hashCode('123456', 'loginCodeTest'), 'a login code and a test code never match');
  assert.ok(!a.includes('123456'));
  const was = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'another-secret-another-secret-another-secret';
  try { assert.notEqual(a, adminCode.hashCode('123456', 'adminCode'), 'it depends on the secret of the website'); } finally { process.env.SESSION_SECRET = was; }
});

test('the browser is described in plain words for the e-mail', () => {
  assert.equal(adminCode.describeBrowser(UA_PHONE), 'Chrome on Android');
  assert.equal(adminCode.describeBrowser(UA_LAPTOP), 'Edge on Windows');
  assert.equal(adminCode.describeBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), 'Safari on iPhone or iPad');
  assert.equal(adminCode.describeBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'), 'Safari on a Mac');
  assert.equal(adminCode.describeBrowser('Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0'), 'Firefox on Linux');
  assert.equal(adminCode.describeBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 OPR/106.0.0.0'), 'Opera on a Mac');
  assert.equal(adminCode.describeBrowser('Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36'), 'Samsung Internet on Android');
  assert.equal(adminCode.describeBrowser('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'), 'Chrome on a Chromebook');
  assert.equal(adminCode.describeBrowser('curl/8.0'), 'a browser', 'something that is not a known browser, with no system named');
  assert.equal(adminCode.describeBrowser('Gecko/1 Weird'), 'a browser');
  assert.equal(adminCode.describeBrowser(''), 'an unknown browser');
  assert.equal(adminCode.describeBrowser(undefined), 'an unknown browser');
});

// ---------------------------------------------------------------- asking for a code, and checking one
test('a code is e-mailed to the owner only; the session keeps just its fingerprint, and the e-mail says when, from which browser and address, and what to do if it was not them', async () => {
  world();
  const req = fakeReq();
  const r = await adminCode.issue(req, adminCode.LOGIN, 'login');
  assert.deepEqual(r, { ok: true, to: OWNER });
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, OWNER);
  assert.equal(mail[0].subject, 'Your admin login code');
  const code = codeFrom(mail[0]);
  assert.match(code, /^\d{6}$/);
  assert.ok(mail[0].html.includes('works for 10 minutes and only once'));
  assert.ok(/Browser: Chrome on Android/.test(mail[0].html) && /Network address: 9\.9\.9\.9/.test(mail[0].html) && /Time: \d{4}-\d\d-\d\d \d\d:\d\d \(India time\)/.test(mail[0].html));
  assert.ok(/change ADMIN_PASSWORD on Render/.test(mail[0].html));
  assert.ok(!/https?:\/\//.test(mail[0].html), 'no web address in the e-mail');
  const kept = req.session[adminCode.LOGIN];
  assert.deepEqual(Object.keys(kept).sort(), ['exp', 'h', 'sentAt', 'tries']);
  assert.equal(kept.h, adminCode.hashCode(code, adminCode.LOGIN));
  assert.ok(!JSON.stringify(req.session).includes(code), 'the code itself is not kept anywhere in the session');
  assert.equal(kept.tries, 0);
  assert.ok(kept.exp - kept.sentAt === 10 * 60000, 'it works for 10 minutes');
});

test('the e-mail shows the time in India time (5 hours 30 minutes ahead of the server clock), and no address line when the address is not known', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });   // 10:00 on the server clock
  await adminCode.issue(fakeReq({ ip: '' }), adminCode.LOGIN, 'login');
  assert.ok(mail[0].html.includes('Time: 2026-12-19 15:30 (India time)'), 'half past three in the afternoon in India');
  assert.ok(!mail[0].html.includes('Network address'));
  assert.ok(mail[0].html.includes('Browser: Chrome on Android'));
  await adminCode.issue(fakeReq({ ip: undefined }), adminCode.TEST, 'test');
  assert.ok(!mail[1].html.includes('Network address'));
  await adminCode.issue(fakeReq({ ip: '8.8.4.4' }), adminCode.LOGIN, 'login');   // (a different request object, so no cool-down)
  assert.ok(mail[2].html.includes('Network address: 8.8.4.4'));
});

test('the e-mail for the test code says what it is for, and the words from the browser are written safely', async () => {
  world();
  const req = fakeReq({ headers: { 'user-agent': '<script>alert(1)</script> Chrome/1 Windows' }, ip: '<b>1.2.3.4</b>' });
  await adminCode.issue(req, adminCode.TEST, 'test');
  assert.equal(mail[0].subject, 'Your test code for the login code');
  assert.ok(mail[0].html.includes('You asked to switch on the login code'));
  assert.ok(mail[0].html.includes('you can ignore this e-mail'));
  assert.ok(!mail[0].html.includes('<script>') && !mail[0].html.includes('<b>1.2.3.4</b>'));
  assert.ok(mail[0].html.includes('&lt;b&gt;1.2.3.4&lt;/b&gt;'));
});

test('no address (or a bad one): nothing is sent and nothing is kept', async () => {
  world({ noAddress: true });
  const req = fakeReq();
  assert.deepEqual(await adminCode.issue(req, adminCode.LOGIN, 'login'), { error: 'no-address' });
  assert.equal(mail.length, 0);
  assert.equal(req.session[adminCode.LOGIN], undefined);
  process.env.NOTIFY_EMAIL = 'not an address';
  assert.deepEqual(await adminCode.issue(req, adminCode.LOGIN, 'login'), { error: 'no-address' });
  assert.equal(mail.length, 0);
});

test('if the e-mail does not go out (an error, "not configured", nothing at all, or a crash) no code is kept, so there is nothing to type that never arrived', async () => {
  world();
  const real = mailer.sendMail;
  try {
    for (const answer of [{ error: 'Brevo said no' }, { skipped: true }, undefined, null, {}]) {
      mailer.sendMail = async () => answer;
      const req = fakeReq();
      assert.deepEqual(await adminCode.issue(req, adminCode.LOGIN, 'login'), { error: 'send' }, JSON.stringify(answer));
      assert.equal(req.session[adminCode.LOGIN], undefined);
    }
    mailer.sendMail = async () => { throw new Error('network is down'); };
    const req = fakeReq();
    assert.deepEqual(await adminCode.issue(req, adminCode.LOGIN, 'login'), { error: 'send' });
    assert.equal(req.session[adminCode.LOGIN], undefined);
  } finally { mailer.sendMail = real; }
});

test('one new code a minute: asking again sooner sends nothing and says how many seconds are left (rounded up); later it replaces the code, and the old one stops working', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const req = fakeReq();
  await adminCode.issue(req, adminCode.LOGIN, 'login');
  const first = lastCode();
  t.mock.timers.tick(20500);
  assert.deepEqual(await adminCode.issue(req, adminCode.LOGIN, 'login'), { wait: 40 }, '39.5 seconds left is told as 40');
  assert.equal(mail.length, 1, 'nothing new was sent');
  t.mock.timers.tick(38500);
  assert.deepEqual(await adminCode.issue(req, adminCode.LOGIN, 'login'), { wait: 1 });
  t.mock.timers.tick(970);
  assert.deepEqual(await adminCode.issue(req, adminCode.LOGIN, 'login'), { wait: 1 }, '59.97 seconds is still too soon');
  assert.equal(mail.length, 1);
  t.mock.timers.tick(30);
  const again = await adminCode.issue(req, adminCode.LOGIN, 'login');
  assert.equal(again.ok, true, 'at exactly one minute a new code may be asked for');
  assert.equal(mail.length, 2);
  const second = lastCode();
  assert.equal(adminCode.check(req, adminCode.LOGIN, first === second ? wrongOf(first) : first).ok, undefined, 'the old code is dead');
  assert.equal(adminCode.check(req, adminCode.LOGIN, second).ok, true, 'the new code works');
});

test('typing the right code works once; the code is used up the moment it works', async () => {
  world();
  const req = fakeReq();
  await adminCode.issue(req, adminCode.LOGIN, 'login');
  const code = lastCode();
  assert.deepEqual(adminCode.check(req, adminCode.LOGIN, code), { ok: true });
  assert.equal(req.session[adminCode.LOGIN], undefined);
  assert.deepEqual(adminCode.check(req, adminCode.LOGIN, code), { error: 'none' }, 'the same code a second time');
});

test('spaces and dashes are fine ("123 456", "123-456"), as the e-mail may be copied from a phone', async () => {
  world();
  for (const shape of [(c) => c.slice(0, 3) + ' ' + c.slice(3), (c) => c.slice(0, 3) + '-' + c.slice(3), (c) => ' ' + c + ' ', (c) => c.split('').join(' ')]) {
    const req = fakeReq();
    await adminCode.issue(req, adminCode.LOGIN, 'login');
    assert.equal(adminCode.check(req, adminCode.LOGIN, shape(lastCode())).ok, true);
  }
});

test('five wrong codes and that code is gone: the tries left are counted down, and then even the right code is refused', async () => {
  world();
  const req = fakeReq();
  await adminCode.issue(req, adminCode.LOGIN, 'login');
  const code = lastCode(); const bad = wrongOf(code);
  assert.deepEqual(adminCode.check(req, adminCode.LOGIN, bad), { error: 'wrong', left: 4 });
  assert.deepEqual(adminCode.check(req, adminCode.LOGIN, bad), { error: 'wrong', left: 3 });
  assert.deepEqual(adminCode.check(req, adminCode.LOGIN, bad), { error: 'wrong', left: 2 });
  assert.deepEqual(adminCode.check(req, adminCode.LOGIN, bad), { error: 'wrong', left: 1 });
  assert.deepEqual(adminCode.check(req, adminCode.LOGIN, bad), { error: 'locked' });
  assert.equal(req.session[adminCode.LOGIN], undefined, 'nothing left to try');
  assert.deepEqual(adminCode.check(req, adminCode.LOGIN, code), { error: 'none' }, 'the right code is too late');
  assert.equal(adminCode.MAX_TRIES, 5);
});

test('the fifth try may still be the right one', async () => {
  world();
  const req = fakeReq();
  await adminCode.issue(req, adminCode.LOGIN, 'login');
  const code = lastCode(); const bad = wrongOf(code);
  for (let i = 0; i < 4; i += 1) assert.equal(adminCode.check(req, adminCode.LOGIN, bad).error, 'wrong');
  assert.equal(adminCode.check(req, adminCode.LOGIN, code).ok, true);
});

test('a code works for 10 minutes: at 9 minutes 59 seconds it still works, at 10 minutes it is gone and is deleted', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const a = fakeReq(); await adminCode.issue(a, adminCode.LOGIN, 'login'); const codeA = lastCode();
  t.mock.timers.tick(10 * 60000 - 1000);
  assert.equal(adminCode.check(a, adminCode.LOGIN, codeA).ok, true);
  const b = fakeReq(); await adminCode.issue(b, adminCode.LOGIN, 'login'); const codeB = lastCode();
  t.mock.timers.tick(10 * 60000);
  assert.deepEqual(adminCode.check(b, adminCode.LOGIN, codeB), { error: 'expired' });
  assert.equal(b.session[adminCode.LOGIN], undefined, 'an expired code is deleted');
  assert.deepEqual(adminCode.check(b, adminCode.LOGIN, codeB), { error: 'none' });
  assert.equal(adminCode.CODE_MINUTES, 10);
});

test('what is typed must be 6 digits: anything else is told "format" and does not use up a try; only plain text is read (no lists or objects)', async () => {
  world();
  const req = fakeReq();
  await adminCode.issue(req, adminCode.LOGIN, 'login');
  const code = lastCode();
  for (const v of ['', ' ', '12345', '1234567', 'abcdef', '12345a', code + 'x', undefined, null, 123456, [code], [code, code], { $ne: 'x' }, { code }, true]) {
    assert.deepEqual(adminCode.check(req, adminCode.LOGIN, v), { error: 'format' }, JSON.stringify(v));
  }
  assert.equal(req.session[adminCode.LOGIN].tries, 0, 'no try was used up');
  assert.equal(adminCode.check(req, adminCode.LOGIN, code).ok, true, 'the real code still works');
});

test('with no code waiting, nothing can be typed; a broken or odd session entry is not a code either', () => {
  for (const state of [undefined, null, 0, '', 'text', 5, true]) {
    const req = fakeReq({ session: { [adminCode.LOGIN]: state } });
    assert.deepEqual(adminCode.check(req, adminCode.LOGIN, '123456'), { error: 'none' }, JSON.stringify(state));
  }
  assert.deepEqual(adminCode.check(fakeReq(), adminCode.LOGIN, '123456'), { error: 'none' });
  for (const state of ['text', 5, true]) assert.equal(adminCode.pending({ [adminCode.LOGIN]: state }, adminCode.LOGIN), null, 'a waiting entry that is not a code: ' + JSON.stringify(state));
});

test('a damaged fingerprint in the session is just a wrong code: it never crashes the check', () => {
  for (const h of ['abc', '', 12345, null, undefined, 'x'.repeat(65), {}]) {
    const req = fakeReq({ session: { [adminCode.LOGIN]: { h, exp: Date.now() + 60000, tries: 0, sentAt: Date.now() } } });
    assert.deepEqual(adminCode.check(req, adminCode.LOGIN, '123456'), { error: 'wrong', left: 4 }, JSON.stringify(h));
  }
});

test('the typed code is compared in constant time (so the time taken tells nothing about how many digits were right)', async (t) => {
  world();
  const req = fakeReq();
  await adminCode.issue(req, adminCode.LOGIN, 'login');
  const code = lastCode();
  const real = crypto.timingSafeEqual;
  let calls = 0;
  t.mock.method(crypto, 'timingSafeEqual', (a, b) => { calls += 1; return real(a, b); });
  adminCode.check(req, adminCode.LOGIN, wrongOf(code));
  assert.equal(calls, 1);
  adminCode.check(req, adminCode.LOGIN, code);
  assert.equal(calls, 2);
});

test('a login code can never be used as a test code, nor the other way round', async () => {
  world();
  const req = fakeReq();
  await adminCode.issue(req, adminCode.LOGIN, 'login');
  const code = lastCode();
  req.session[adminCode.TEST] = Object.assign({}, req.session[adminCode.LOGIN]);   // someone copies the waiting login code into the test slot
  assert.equal(adminCode.check(req, adminCode.TEST, code).error, 'wrong');
  const other = fakeReq();
  await adminCode.issue(other, adminCode.TEST, 'test');
  const testCode = lastCode();
  other.session[adminCode.LOGIN] = Object.assign({}, other.session[adminCode.TEST]);
  assert.equal(adminCode.check(other, adminCode.LOGIN, testCode).error, 'wrong');
});

test('what the page needs about a waiting code: where it went, minutes left, seconds until a new one; an old one is thrown away', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const req = fakeReq();
  assert.equal(adminCode.pending(req.session, adminCode.LOGIN), null);
  assert.equal(adminCode.pending(undefined, adminCode.LOGIN), null);
  await adminCode.issue(req, adminCode.LOGIN, 'login');
  assert.deepEqual(adminCode.pending(req.session, adminCode.LOGIN), { sentTo: 'ow***@example.com', minutes: 10, wait: 60 });
  t.mock.timers.tick(61000);
  assert.deepEqual(adminCode.pending(req.session, adminCode.LOGIN), { sentTo: 'ow***@example.com', minutes: 9, wait: 0 });
  t.mock.timers.tick(8 * 60000 + 30000);
  assert.equal(adminCode.pending(req.session, adminCode.LOGIN).minutes, 1, 'the last seconds still say 1 minute, never 0');
  t.mock.timers.tick(60000);
  assert.equal(adminCode.pending(req.session, adminCode.LOGIN), null);
  assert.equal(req.session[adminCode.LOGIN], undefined, 'and it is deleted');
});

// ---------------------------------------------------------------- trusted devices
test('trusting a browser: a secret goes to the browser (admin pages only, hidden from scripts), the website keeps only a fingerprint of it, for 30 days', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const res = fakeRes();
  await adminCode.trustThisBrowser(fakeReq(), res);
  const c = res.cookies[adminCode.COOKIE];
  assert.equal(adminCode.COOKIE, 'kka_admin_device');
  assert.match(c.value, /^[a-f0-9]{64}$/, 'a long random secret');
  assert.deepEqual(c.options, { httpOnly: true, sameSite: 'lax', secure: false, maxAge: 30 * DAY, path: '/admin' });
  const rows = mongo.all('admin_devices');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]._id, sha(c.value), 'only the fingerprint is kept');
  assert.ok(!JSON.stringify(rows).includes(c.value), 'the secret itself is nowhere in the database');
  assert.equal(rows[0].user, 'kishor');
  assert.equal(rows[0].expires_at, new Date(NOW + 30 * DAY).toISOString());
  assert.equal(rows[0].created_at, new Date(NOW).toISOString());
  assert.equal(rows[0].last_used_at, new Date(NOW).toISOString(), 'first used the moment it was trusted');
  assert.equal(rows[0].ip, '9.9.9.9');
  assert.equal(rows[0].agent, 'Chrome on Android');
  assert.equal(adminCode.TRUST_DAYS, 30);
  const was = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try { const prod = fakeRes(); await adminCode.trustThisBrowser(fakeReq(), prod); assert.equal(prod.cookies[adminCode.COOKIE].options.secure, true, 'on the real website the cookie only travels over https'); } finally { process.env.NODE_ENV = was; }
});

test('every trusted browser gets its own secret', async () => {
  world();
  const seen = new Set();
  for (let i = 0; i < 20; i += 1) { const res = fakeRes(); await adminCode.trustThisBrowser(fakeReq(), res); seen.add(res.cookies[adminCode.COOKIE].value); }
  assert.equal(seen.size, 20);
  assert.equal(mongo.all('admin_devices').length, 20);
});

test('a browser is trusted only with its own real, unexpired secret, for this admin name; other cookies around it do not matter', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const res = fakeRes();
  await adminCode.trustThisBrowser(fakeReq(), res);
  const secret = res.cookies[adminCode.COOKIE].value;
  const withCookie = (cookie) => fakeReq({ headers: { cookie } });
  assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device=' + secret)), true);
  assert.equal(await adminCode.isTrusted(withCookie('a=1; kka_admin_device=' + secret + '; b=2')), true, 'among other cookies');
  assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device=' + encodeURIComponent(secret))), true, 'written the way browsers write it');
  assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device=' + secret.split('').map((c) => '%' + c.charCodeAt(0).toString(16)).join(''))), true, 'every character written as %XX is still read');
  assert.equal(await adminCode.isTrusted(withCookie('x_kka_admin_device=' + secret)), false, 'a cookie with a longer name is not it');
  assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device_x=' + secret)), false);
  assert.equal(await adminCode.isTrusted(fakeReq()), false, 'no cookie at all');
  assert.equal(await adminCode.isTrusted({ headers: {} }), false);
  assert.equal(await adminCode.isTrusted(null), false);
  for (const bad of ['', 'abc', TOKEN64('a'), TOKEN64('A'), secret.slice(0, 63), secret + '0', secret.toUpperCase(), '%E0%A4%A', sha(secret)]) {
    assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device=' + bad)), false, 'a made-up or damaged secret: ' + bad.slice(0, 12));
  }
  assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device=' + sha(secret) + '; kka_admin_device=' + secret)), false, 'the first cookie of that name is the one read');
  // the record of another admin name does not count
  process.env.ADMIN_USERNAME = 'someone-else';
  assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device=' + secret)), false, 'a device trusted for another admin name');
  process.env.ADMIN_USERNAME = 'kishor';
  // 30 days later it has run out
  t.mock.timers.tick(30 * DAY - 1000);
  assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device=' + secret)), true, 'a second before 30 days');
  t.mock.timers.tick(1000);
  assert.equal(await adminCode.isTrusted(withCookie('kka_admin_device=' + secret)), false, 'at 30 days');
});

test('a cookie that cannot be one of ours (wrong length, capitals, other characters) is turned away without even asking the database', async () => {
  world({ on: true });
  const res = fakeRes();
  await adminCode.trustThisBrowser(fakeReq(), res);
  const secret = res.cookies[adminCode.COOKIE].value;
  const real = dbm.getDB;
  let asked = 0;
  dbm.getDB = async () => { asked += 1; return real(); };
  try {
    for (const bad of ['', 'abc', secret.slice(1), secret + 'a', secret.toUpperCase(), secret.replace(/./, 'g'), TOKEN64('A'), TOKEN64('0').replace(/0$/, 'Z')]) {
      assert.equal(await adminCode.isTrusted(fakeReq({ headers: { cookie: 'kka_admin_device=' + bad } })), false, bad.slice(0, 10));
    }
    assert.equal(asked, 0, 'the database was not asked');
    assert.equal(await adminCode.isTrusted(fakeReq({ headers: { cookie: 'kka_admin_device=' + secret } })), true);
    assert.ok(asked > 0, 'but the real one is looked up');
  } finally { dbm.getDB = real; }
});

test('each time a trusted browser is seen, the day is noted; a failing note never changes the answer', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const res = fakeRes();
  await adminCode.trustThisBrowser(fakeReq(), res);
  const secret = res.cookies[adminCode.COOKIE].value;
  t.mock.timers.tick(5 * DAY);
  assert.equal(await adminCode.isTrusted(fakeReq({ headers: { cookie: 'kka_admin_device=' + secret } })), true);
  assert.equal(mongo.all('admin_devices')[0].last_used_at, new Date(NOW + 5 * DAY).toISOString());
  assert.equal(mongo.all('admin_devices')[0].expires_at, new Date(NOW + 30 * DAY).toISOString(), 'the 30 days are counted from the first time, not renewed by use');
  mongo.failNext('admin_devices', 'updateOne', 1);
  assert.equal(await adminCode.isTrusted(fakeReq({ headers: { cookie: 'kka_admin_device=' + secret } })), true);
});

test('old trusted devices are tidied away when a new one is added', async (t) => {
  world();
  mongo.seed('admin_devices', [
    { _id: 'old', user: 'kishor', expires_at: new Date(NOW - 1000).toISOString() },
    { _id: 'fresh', user: 'kishor', expires_at: new Date(NOW + DAY).toISOString() }
  ]);
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  await adminCode.trustThisBrowser(fakeReq(), fakeRes());
  assert.deepEqual(mongo.all('admin_devices').map((d) => d._id).filter((id) => id === 'old' || id === 'fresh'), ['fresh']);
  assert.equal(mongo.all('admin_devices').length, 2);
});

test('counting trusted devices: only this admin\'s, only those not run out', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  mongo.seed('admin_devices', [
    { _id: 'a', user: 'kishor', expires_at: new Date(NOW + DAY).toISOString() },
    { _id: 'b', user: 'kishor', expires_at: new Date(NOW + 2 * DAY).toISOString() },
    { _id: 'c', user: 'kishor', expires_at: new Date(NOW - DAY).toISOString() },
    { _id: 'd', user: 'someone-else', expires_at: new Date(NOW + DAY).toISOString() }
  ]);
  assert.equal(await adminCode.countTrusted(), 2);
});

test('"forget all": every trusted device is deleted, this browser\'s cookie is removed, and the number is told', async () => {
  world();
  mongo.seed('admin_devices', [{ _id: 'a', user: 'kishor', expires_at: '2999-01-01T00:00:00.000Z' }, { _id: 'b', user: 'someone-else', expires_at: '2000-01-01T00:00:00.000Z' }, { _id: 'c', user: 'kishor', expires_at: '2999-01-01T00:00:00.000Z' }]);
  const res = fakeRes();
  assert.equal(await adminCode.forgetAll(res), 3);
  assert.deepEqual(mongo.all('admin_devices'), []);
  assert.deepEqual(res.cleared, [{ n: 'kka_admin_device', o: { path: '/admin' } }]);
  assert.equal(await adminCode.forgetAll(fakeRes()), 0);
});

// ---------------------------------------------------------------- the switch, and when a code is asked for
test('the switch is kept in its own place; turning it on needs this browser to be trusted first, turning it off forgets every device', async () => {
  world();
  assert.equal(await adminCode.isOn(), false);
  const res = fakeRes();
  await adminCode.switchOn(fakeReq(), res);
  assert.equal(await adminCode.isOn(), true);
  const doc = mongo.all('admin_security')[0];
  assert.equal(doc._id, 'login_code'); assert.equal(doc.on, true); assert.equal(doc.changed_by, 'kishor');
  assert.equal(mongo.all('admin_devices').length, 1, 'this browser was trusted at the same time');
  assert.ok(res.cookies[adminCode.COOKIE]);
  const off = fakeRes();
  assert.equal(await adminCode.switchOff(off), 1);
  assert.equal(await adminCode.isOn(), false);
  assert.equal(mongo.all('admin_security')[0].on, false);
  assert.deepEqual(mongo.all('admin_devices'), []);
  assert.equal(off.cleared.length, 1);
  assert.equal(mongo.all('admin_security').length, 1, 'one switch, never two');
});

test('only a switch that is exactly ON counts as on', async () => {
  world();
  for (const on of ['true', 1, 'on', 'yes', null, undefined, false, 0, '']) {
    mongo.seed('admin_security', [{ _id: 'login_code', on }]);
    assert.equal(await adminCode.isOn(), false, JSON.stringify(on));
  }
  mongo.seed('admin_security', [{ _id: 'another', on: true }]);
  assert.equal(await adminCode.isOn(), false, 'another document is not the switch');
  mongo.seed('admin_security', [{ _id: 'login_code', on: true }]);
  assert.equal(await adminCode.isOn(), true);
});

test('when is a code asked for: only when it is ON, e-mail works, no emergency, and this browser is not trusted', async () => {
  world({ on: true });
  const res = fakeRes();
  await adminCode.trustThisBrowser(fakeReq(), res);
  const trusted = fakeReq({ headers: { cookie: 'kka_admin_device=' + res.cookies[adminCode.COOKIE].value } });
  assert.deepEqual(await adminCode.mustAsk(fakeReq()), { ask: true });
  assert.deepEqual(await adminCode.mustAsk(trusted), { ask: false, why: 'trusted' });
  process.env.ADMIN_LOGIN_CODE = 'off';
  assert.deepEqual(await adminCode.mustAsk(fakeReq()), { ask: false, why: 'emergency' });
  delete process.env.ADMIN_LOGIN_CODE;
  const addr = process.env.NOTIFY_EMAIL; delete process.env.NOTIFY_EMAIL;
  assert.deepEqual(await adminCode.mustAsk(fakeReq()), { ask: false, why: 'no-address' });
  process.env.NOTIFY_EMAIL = addr;
  const was = mailer.isConfigured; mailer.isConfigured = () => false;
  try { assert.deepEqual(await adminCode.mustAsk(fakeReq()), { ask: false, why: 'no-mail' }); } finally { mailer.isConfigured = was; }
  world();   // OFF
  assert.deepEqual(await adminCode.mustAsk(fakeReq()), { ask: false, why: 'off' });
});

test('an unreadable switch is an error, never "off": the question stops with the database problem', async () => {
  world({ on: true });
  const real = dbm.getDB;
  dbm.getDB = async () => { throw new Error('database is down'); };
  try { await assert.rejects(() => adminCode.mustAsk(fakeReq()), /database is down/); } finally { dbm.getDB = real; }
  // but with the emergency switch nothing is read at all
  process.env.ADMIN_LOGIN_CODE = 'off';
  dbm.getDB = async () => { throw new Error('database is down'); };
  try { assert.deepEqual(await adminCode.mustAsk(fakeReq()), { ask: false, why: 'emergency' }); } finally { dbm.getDB = real; delete process.env.ADMIN_LOGIN_CODE; }
});

// ---------------------------------------------------------------- logging in
test('with the login code OFF the login is exactly as before: password, a fresh session, the dashboard, no e-mail, no cookie', async () => {
  world();
  const b = browser();
  b.session = { csrfToken: 'tok', seenBefore: 'x' };
  const r = await b.password();
  assert.equal(r.redirected, '/admin/dashboard');
  assert.equal(b.isAdmin(), true);
  assert.equal(b.session.adminUser, 'kishor');
  assert.equal(r.regenerated, 1, 'a brand-new session starts at login');
  assert.equal(b.session.seenBefore, undefined, 'nothing of the old session is carried over');
  assert.equal(mail.length, 0);
  assert.deepEqual(r.cookies, {});
  assert.deepEqual(mongo.all('admin_devices'), []);
});

test('a wrong password or user name is refused in the same words as always, and nothing is sent even when the login code is ON', async () => {
  for (const on of [false, true]) {
    world({ on });
    for (const [pw, user] of [['wrong', 'kishor'], [PASS, 'nobody'], ['', ''], [PASS + ' ', 'kishor'], [undefined, 'kishor']]) {
      const b = browser();
      const r = pw === undefined ? await b.call('POST /admin/login', { body: { username: 'kishor' } }) : await b.password(pw, user);
      assert.equal(r.rendered.view, 'admin/login');
      assert.equal(r.rendered.data.error, 'Invalid username or password');
      assert.equal(b.isAdmin(), false);
      assert.equal(b.session[adminCode.LOGIN], undefined, 'no code is waiting');
    }
    assert.equal(mail.length, 0, 'no e-mail for a wrong password (on = ' + on + ')');
  }
});

test('the password must be plain text in the form: a list or an object is not a password', async () => {
  world({ on: true });
  const b = browser();
  for (const body of [{ username: ['kishor'], password: [PASS] }, { username: 'kishor', password: { $ne: 'x' } }, { username: { $ne: 'x' }, password: PASS }]) {
    const r = await b.call('POST /admin/login', { body });
    assert.equal(r.rendered.data.error, 'Invalid username or password');
  }
  assert.equal(mail.length, 0);
});

test('with the server login details missing nobody can log in', async () => {
  world();
  delete process.env.ADMIN_PASSWORD;
  const r = await browser().password('');
  assert.equal(r.rendered.data.error, 'Admin login is not configured on the server yet.');
  process.env.ADMIN_PASSWORD = PASS;
  delete process.env.ADMIN_USERNAME;
  const r2 = await browser().password(PASS, '');
  assert.equal(r2.rendered.data.error, 'Admin login is not configured on the server yet.');
});

test('with the login code ON, the right password from an unknown browser is NOT enough: a code is e-mailed and the admin pages stay closed', async () => {
  world({ on: true });
  const b = browser();
  const r = await b.password();
  assert.equal(r.redirected, '/admin/login', 'on to the second step');
  assert.equal(b.isAdmin(), false);
  assert.equal(b.session.adminUser, undefined);
  assert.equal(r.regenerated, 0);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, OWNER);
  assert.ok(b.session[adminCode.LOGIN], 'a code is waiting in this browser\'s session');
  assert.ok(!JSON.stringify(b.session).includes(lastCode()), 'only its fingerprint is in the session');
  assert.deepEqual(r.cookies, {}, 'no device is trusted yet');
  const page = await b.call('GET /admin/login');
  assert.equal(page.rendered.view, 'admin/login');
  assert.equal(page.rendered.data.step, 'code');
  assert.equal(page.rendered.data.sentTo, 'ow***@example.com');
  assert.equal(page.rendered.data.minutes, 10);
  assert.equal(page.rendered.data.error, null);
  assert.equal(page.rendered.data.help, true);
  // while the code is waiting NO admin page opens, whatever is asked
  for (const key of ['GET /admin/settings']) {
    const res = await b.call(key);
    assert.equal(res.redirected, '/admin/login', key);
  }
  for (const key of ['POST /admin/settings/login-code/off', 'POST /admin/settings/login-code/forget', 'POST /admin/settings/login-code/send-test', 'POST /admin/settings/login-code/on', 'POST /admin/settings/morning-test']) {
    const res = await b.call(key, { body: { code: lastCode() } });
    assert.equal(res.redirected, '/admin/login', key);
  }
  assert.equal(await adminCode.isOn(), true, 'nothing was switched');
});

test('the first step shows the password form again when no code is waiting, and goes straight to the dashboard for someone already logged in', async () => {
  world({ on: true });
  const b = browser();
  const page = await b.call('GET /admin/login');
  assert.deepEqual(page.rendered.data, { error: null });
  const admin = await call('GET /admin/login', { session: H.ADMIN });
  assert.equal(admin.redirected, '/admin/dashboard');
});

test('typing the right code finishes the login: a brand-new session, the dashboard, the code used up, and the day noted in the activity log', async () => {
  world({ on: true });
  const b = browser();
  await b.password();
  const code = lastCode();
  const waiting = JSON.stringify(b.session[adminCode.LOGIN]);
  const r = await b.code(code);
  assert.equal(r.redirected, '/admin/dashboard');
  assert.equal(b.isAdmin(), true);
  assert.equal(b.session.adminUser, 'kishor');
  assert.equal(r.regenerated, 1);
  assert.equal(b.session[adminCode.LOGIN], undefined, 'the new session does not carry the waiting code');
  assert.ok(waiting.length > 10);
  await H.settle();
  const log = mongo.all('audit_log').filter((a) => a.action === 'login.new_device');
  assert.equal(log.length, 1);
  assert.equal(log[0].actor, 'kishor');
  assert.deepEqual(log[0].details, { remembered: true });
  assert.ok(!JSON.stringify(mongo.all('audit_log')).includes(code), 'the code is never written in the activity log');
  const open = await b.call('GET /admin/settings');
  assert.equal(open.rendered.view, 'admin/settings', 'and now the admin pages are open');
});

test('"Remember this device" ticked: the browser gets its secret cookie and next time only the password is needed; unticked: nothing is remembered', async () => {
  world({ on: true });
  const b = browser();
  await b.password();
  const r = await b.code(lastCode(), true);
  assert.ok(r.cookies[adminCode.COOKIE], 'cookie given');
  assert.equal(mongo.all('admin_devices').length, 1);
  // log out (the cookie stays), then log in again with the password only
  b.session = {};
  mail.length = 0;
  const again = await b.password();
  assert.equal(again.redirected, '/admin/dashboard');
  assert.equal(b.isAdmin(), true);
  assert.equal(mail.length, 0, 'no code for a trusted device');

  world({ on: true });
  const c = browser();
  await c.password();
  const r2 = await c.code(lastCode(), false);
  assert.equal(c.isAdmin(), true);
  assert.deepEqual(r2.cookies, {}, 'no cookie when the box is not ticked');
  assert.deepEqual(mongo.all('admin_devices'), []);
  await H.settle();
  assert.deepEqual(mongo.all('audit_log').find((a) => a.action === 'login.new_device').details, { remembered: false });
  c.session = {}; mail.length = 0;
  const next = await c.password();
  assert.equal(next.redirected, '/admin/login', 'asked again next time');
  assert.equal(mail.length, 1);
});

test('only the value 1 ticks "remember": anything else in that field is not a yes', async () => {
  for (const remember of ['on', 'true', 'yes', '0', '', ['1'], { a: 1 }]) {
    world({ on: true });
    const b = browser();
    await b.password();
    const r = await b.call('POST /admin/login/code', { body: { code: lastCode(), remember } });
    assert.equal(b.isAdmin(), true, 'logged in');
    assert.deepEqual(r.cookies, {}, 'but not remembered for ' + JSON.stringify(remember));
  }
});

test('a trusted browser skips the code, a different browser is asked, and a made-up or borrowed cookie does not help', async () => {
  world({ on: true });
  const mine = browser(UA_PHONE);
  await mine.password(); await mine.code(lastCode(), true);
  const secret = mine.jar[adminCode.COOKIE];
  mail.length = 0;
  // another browser, no cookie: asked
  const other = browser(UA_LAPTOP);
  const r1 = await other.password();
  assert.equal(r1.redirected, '/admin/login'); assert.equal(other.isAdmin(), false); assert.equal(mail.length, 1);
  assert.ok(/Browser: Edge on Windows/.test(mail[0].html), 'the e-mail names the browser that is trying');
  // another browser with a made-up cookie: asked
  mail.length = 0;
  const forger = browser(UA_LAPTOP);
  forger.jar[adminCode.COOKIE] = TOKEN64('a');
  const r2 = await forger.password();
  assert.equal(r2.redirected, '/admin/login'); assert.equal(forger.isAdmin(), false); assert.equal(mail.length, 1);
  // the fingerprint that the website keeps is not a key either
  mail.length = 0;
  const peeker = browser(UA_LAPTOP);
  peeker.jar[adminCode.COOKIE] = sha(secret);
  assert.equal((await peeker.password()).redirected, '/admin/login'); assert.equal(peeker.isAdmin(), false);
  // a trusted cookie with the WRONG password is still refused, and sends nothing
  mail.length = 0;
  const thief = browser();
  thief.jar[adminCode.COOKIE] = secret;
  const r3 = await thief.password('wrong');
  assert.equal(r3.rendered.data.error, 'Invalid username or password'); assert.equal(thief.isAdmin(), false); assert.equal(mail.length, 0);
  // the real one, with the cookie and the password, goes straight in
  const r4 = await thief.password();
  assert.equal(r4.redirected, '/admin/dashboard'); assert.equal(thief.isAdmin(), true);
});

test('a wrong code is refused and told how many tries are left; five wrong ones end that code, and the right one is then too late', async () => {
  world({ on: true });
  const b = browser();
  await b.password();
  const code = lastCode(); const bad = wrongOf(code);
  const r1 = await b.code(bad);
  assert.equal(b.isAdmin(), false);
  assert.equal(r1.rendered.data.error, 'That code is not correct. You have 4 tries left.');
  assert.equal(r1.rendered.data.step, 'code', 'still on the code step');
  assert.equal(r1.rendered.data.sentTo, 'ow***@example.com');
  assert.equal((await b.code(bad)).rendered.data.error, 'That code is not correct. You have 3 tries left.');
  assert.equal((await b.code(bad)).rendered.data.error, 'That code is not correct. You have 2 tries left.');
  assert.equal((await b.code(bad)).rendered.data.error, 'That code is not correct. You have 1 try left.');
  const last = await b.code(bad);
  assert.equal(last.rendered.data.error, 'Too many wrong codes. Please log in again to get a new code.');
  assert.equal(last.rendered.data.step, undefined, 'back to the password step');
  assert.equal(b.isAdmin(), false);
  await H.settle();
  assert.equal(mongo.all('audit_log').filter((a) => a.action === 'login.code_locked').length, 1);
  const late = await b.code(code);
  assert.equal(late.rendered.data.error, 'That code is no longer valid. Please log in again to get a new code.');
  assert.equal(b.isAdmin(), false);
});

test('a code typed wrongly (not 6 digits) is told so, and does not use up a try', async () => {
  world({ on: true });
  const b = browser();
  await b.password();
  const r = await b.code('12ab');
  assert.equal(r.rendered.data.error, 'Please type the 6 digits from the e-mail.');
  assert.equal(r.rendered.data.step, 'code');
  assert.equal(b.session[adminCode.LOGIN].tries, 0);
  assert.equal(b.isAdmin(), false);
  const none = await b.call('POST /admin/login/code', { body: {} });
  assert.equal(none.rendered.data.error, 'Please type the 6 digits from the e-mail.');
});

test('a code does not work from another browser: it belongs to the browser that gave the password', async () => {
  world({ on: true });
  const victim = browser(); await victim.password();
  const code = lastCode();
  const attacker = browser();   // never gave the password
  const r = await attacker.code(code);
  assert.equal(attacker.isAdmin(), false);
  assert.equal(r.rendered.data.error, 'That code is no longer valid. Please log in again to get a new code.');
  // even an attacker who got a code e-mailed to themselves for a different browser cannot use it here
  const second = browser(); await second.password(); const secondCode = lastCode();
  const r2 = await victim.code(secondCode);
  assert.equal(victim.isAdmin(), false, 'a code from another browser is just a wrong code');
  assert.match(r2.rendered.data.error, /not correct|no longer valid/);
  assert.equal((await second.code(secondCode)).redirected, '/admin/dashboard');
  assert.equal(second.isAdmin(), true);
});

test('a code that was used gets nowhere a second time: not from the same browser after logging out, and not for someone already in', async () => {
  world({ on: true });
  const b = browser();
  await b.password();
  const code = lastCode();
  await b.code(code);
  assert.equal(b.isAdmin(), true);
  const again = await b.code(code);
  assert.equal(again.redirected, '/admin/dashboard', 'someone already logged in is simply sent on, with nothing done again');
  assert.equal(again.regenerated, 0);
  b.session = {};   // logged out
  const replay = await b.code(code);
  assert.equal(b.isAdmin(), false);
  assert.equal(replay.rendered.data.error, 'That code is no longer valid. Please log in again to get a new code.');
  assert.equal(mongo.all('admin_devices').length, 1, 'no second device was trusted');
});

test('a code that ran out of time is refused with the password step shown again', async (t) => {
  world({ on: true });
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const b = browser();
  await b.password();
  const code = lastCode();
  t.mock.timers.tick(10 * 60000);
  const page = await b.call('GET /admin/login');
  assert.deepEqual(page.rendered.data, { error: null }, 'the old code step is not shown');
  const r = await b.code(code);
  assert.equal(r.rendered.data.error, 'That code is no longer valid. Please log in again to get a new code.');
  assert.equal(b.isAdmin(), false);
});

test('"Send a new code": one a minute, the old code dies, and a failing e-mail leaves the old code working', async (t) => {
  world({ on: true });
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const b = browser();
  await b.password();
  const first = lastCode();
  const soon = await b.call('POST /admin/login/code/resend');
  assert.equal(soon.rendered.data.error, 'Please wait 60 seconds before asking for another code.');
  assert.equal(soon.rendered.data.step, 'code');
  assert.equal(mail.length, 1);
  t.mock.timers.tick(61000);
  const real = mailer.sendMail;
  mailer.sendMail = async () => ({ error: 'down' });
  try {
    const broken = await b.call('POST /admin/login/code/resend');
    assert.equal(broken.rendered.data.error, 'We could not send your login code (the e-mail did not go out). Please try again in a minute.');
    assert.equal(broken.rendered.data.step, 'code');
  } finally { mailer.sendMail = real; }
  const r = await b.call('POST /admin/login/code/resend');
  assert.equal(r.rendered.data.notice, 'A new code was sent. The old one no longer works.');
  assert.equal(r.rendered.data.step, 'code');
  assert.equal(r.rendered.data.error, null);
  assert.equal(mail.length, 2);
  const second = lastCode();
  const old = await b.code(first === second ? wrongOf(first) : first);
  assert.equal(b.isAdmin(), false, 'the old code is dead');
  assert.match(old.rendered.data.error, /not correct/);
  await b.code(second);
  assert.equal(b.isAdmin(), true);
});

test('"Send a new code" with no code waiting, or for someone already in, sends nothing', async () => {
  world({ on: true });
  const b = browser();
  const r = await b.call('POST /admin/login/code/resend');
  assert.equal(r.rendered.data.error, 'That code is no longer valid. Please log in again to get a new code.');
  assert.equal(mail.length, 0, 'no e-mail without the password step');
  const admin = await call('POST /admin/login/code/resend', { session: H.ADMIN });
  assert.equal(admin.redirected, '/admin/dashboard');
  assert.equal(mail.length, 0);
  const admin2 = await call('POST /admin/login/code', { session: H.ADMIN, body: { code: '123456' } });
  assert.equal(admin2.redirected, '/admin/dashboard');
});

test('"Start over" forgets the waiting code and shows the password step', async () => {
  world({ on: true });
  const b = browser();
  await b.password();
  const code = lastCode();
  const r = await b.call('POST /admin/login/code/cancel');
  assert.equal(r.redirected, '/admin/login');
  assert.equal(b.session[adminCode.LOGIN], undefined);
  const page = await b.call('GET /admin/login');
  assert.deepEqual(page.rendered.data, { error: null });
  const late = await b.code(code);
  assert.equal(b.isAdmin(), false, 'the code that was waiting is gone');
  assert.match(late.rendered.data.error, /no longer valid/);
});

test('pressing the password button twice quickly does not send two e-mails; the code that went out is the one that works', async () => {
  world({ on: true });
  const b = browser();
  await b.password();
  const code = lastCode();
  const second = await b.password();
  assert.equal(second.redirected, '/admin/login');
  assert.equal(mail.length, 1);
  await b.code(code);
  assert.equal(b.isAdmin(), true);
});

test('it cannot lock the owner out: no address, no working e-mail, or the emergency setting on Render, and the password alone logs in', async () => {
  // no address
  world({ on: true, noAddress: true });
  let b = browser();
  assert.equal((await b.password()).redirected, '/admin/dashboard'); assert.equal(b.isAdmin(), true); assert.equal(mail.length, 0);
  // e-mail not set up at all
  world({ on: true });
  const was = mailer.isConfigured; mailer.isConfigured = () => false;
  try { b = browser(); assert.equal((await b.password()).redirected, '/admin/dashboard'); assert.equal(b.isAdmin(), true); } finally { mailer.isConfigured = was; }
  // the emergency setting
  for (const v of ['off', 'OFF', '0', 'false', 'no', 'disabled']) {
    world({ on: true });
    process.env.ADMIN_LOGIN_CODE = v;
    b = browser();
    assert.equal((await b.password()).redirected, '/admin/dashboard', v); assert.equal(b.isAdmin(), true, v); assert.equal(mail.length, 0, v);
  }
  delete process.env.ADMIN_LOGIN_CODE;
  // and the emergency setting does not let a wrong password in
  world({ on: true }); process.env.ADMIN_LOGIN_CODE = 'off';
  b = browser(); await b.password('nope'); assert.equal(b.isAdmin(), false);
  delete process.env.ADMIN_LOGIN_CODE;
});

test('if the code e-mail cannot be sent, the login stops with a clear message, the Can\'t-get-the-code help shows, and nothing is left waiting', async (t) => {
  world({ on: true });
  t.mock.method(console, 'error', () => {});
  const real = mailer.sendMail;
  mailer.sendMail = async () => ({ error: 'Brevo is down' });
  try {
    const b = browser();
    const r = await b.password();
    assert.equal(b.isAdmin(), false);
    assert.equal(r.rendered.data.error, 'We could not send your login code (the e-mail did not go out). Please try again in a minute.');
    assert.equal(r.rendered.data.help, true);
    assert.equal(b.session[adminCode.LOGIN], undefined);
  } finally { mailer.sendMail = real; }
});

test('if the switch cannot be read the login stops (it is not treated as off), and the emergency setting still opens the door', async (t) => {
  world({ on: true });
  t.mock.method(console, 'error', () => {});
  const real = dbm.getDB;
  dbm.getDB = async () => { throw new Error('database is down'); };
  try {
    const b = browser();
    const r = await b.password();
    assert.equal(b.isAdmin(), false);
    assert.equal(r.rendered.data.error, 'The login is not available for a moment. Please try again in a minute.');
    assert.equal(r.rendered.data.help, true);
    assert.equal(mail.length, 0);
    process.env.ADMIN_LOGIN_CODE = 'off';
    const c = browser();
    assert.equal((await c.password()).redirected, '/admin/dashboard');
    assert.equal(c.isAdmin(), true);
  } finally { dbm.getDB = real; delete process.env.ADMIN_LOGIN_CODE; }
});

test('if a device cannot be remembered the login still works, only without the cookie', async (t) => {
  world({ on: true });
  t.mock.method(console, 'error', () => {});
  const b = browser();
  await b.password();
  mongo.failNext('admin_devices', 'insertOne', 1);
  const r = await b.code(lastCode(), true);
  assert.equal(b.isAdmin(), true);
  assert.equal(r.redirected, '/admin/dashboard');
  assert.deepEqual(r.cookies, {});
  await H.settle();
  assert.deepEqual(mongo.all('audit_log').find((a) => a.action === 'login.new_device').details, { remembered: false }, 'the log tells the truth');
});

test('if a fresh session cannot be started, the login does not go on', async (t) => {
  world();
  t.mock.method(console, 'error', () => {});
  const broken = Object.defineProperty({ csrfToken: 'tok' }, 'regenerate', { enumerable: false, value(cb) { cb(new Error('the session store is down')); } });
  const chain = H.routes['POST /admin/login'];
  const req = { method: 'POST', path: '/admin/login', body: { username: 'kishor', password: PASS }, headers: {}, ip: '1.1.1.1', session: broken };
  const answer = { rendered: null, redirected: null, cookies: 0 };
  const res = { render(v, d) { answer.rendered = { v, d }; }, redirect(u) { answer.redirected = u; }, cookie() { answer.cookies += 1; }, locals: {} };
  let problem;
  await chain[chain.length - 1](req, res, (e) => { problem = e; });
  assert.equal(problem, undefined);
  assert.equal(answer.redirected, null, 'not sent on to the dashboard');
  assert.equal(answer.rendered.d.error, 'Login failed, please try again.');
  assert.equal(broken.isAdmin, undefined, 'nobody is logged in');
  assert.equal(answer.cookies, 0);
});

// ---------------------------------------------------------------- the routes' protection
test('the three code routes have their own limiter, the password route keeps its own, and every new route is a POST that needs the page\'s token', async () => {
  world({ on: true });
  assert.ok(hasChain('POST /admin/login', limiters.loginLimiter));
  assert.ok(hasChain('POST /admin/login/code', limiters.adminCodeLimiter));
  assert.ok(hasChain('POST /admin/login/code/resend', limiters.adminCodeLimiter));
  assert.match(read('services/limiters.js'), /const adminCodeLimiter = rateLimit\(\{ windowMs: 15 \* 60 \* 1000, max: 20,/);
  const { csrfCheck, requireAdmin } = require('../services/helpers');
  for (const w of ['send-test', 'on', 'off', 'forget']) {
    const chain = H.routes['POST /admin/settings/login-code/' + w];
    assert.ok(chain.includes(requireAdmin) && chain.includes(csrfCheck), w + ' needs the admin login and, as every admin button, checks the token itself too');
    assert.ok(chain.indexOf(requireAdmin) < chain.indexOf(csrfCheck), 'the login is checked first');
  }
  for (const key of ['POST /admin/login', 'POST /admin/login/code', 'POST /admin/login/code/resend', 'POST /admin/login/code/cancel']) {
    const r = await call(key, { token: null, body: { username: 'kishor', password: PASS, code: '123456' } });
    assert.equal(r.status, 403, key + ' without the token');
    assert.equal(r.rendered, null);
  }
  for (const key of ['send-test', 'on', 'off', 'forget']) {
    const r = await call('POST /admin/settings/login-code/' + key, { token: null, session: H.ADMIN, body: { code: '123456' } });
    assert.equal(r.status, 403, key + ' without the token');
  }
  assert.equal(mail.length, 0);
  assert.equal(await adminCode.isOn(), true);
});

// ---------------------------------------------------------------- Settings
const lc = (r) => decodeURIComponent((/[?&]lc=([^&#]*)/.exec(r.redirected) || [])[1] || '');
const settings = (session, query) => call('GET /admin/settings', { session: session || H.ADMIN, query: query || {} });
const post = (what, body, session) => call('POST /admin/settings/login-code/' + what, { session: session || H.ADMIN, body: body || {} });

test('the Settings page tells the card what to show: off, on, the address (hidden in part), the devices, a test code waiting', async () => {
  world();
  let r = await settings();
  assert.deepEqual(r.rendered.data.loginCode, { emergency: false, hasAddress: true, to: 'ow***@example.com', mailReady: true, on: false, devices: 0, unknown: false, testSent: false });
  world({ on: true });
  mongo.seed('admin_devices', [{ _id: 'a', user: 'kishor', expires_at: '2999-01-01T00:00:00.000Z' }, { _id: 'b', user: 'kishor', expires_at: '2999-01-01T00:00:00.000Z' }]);
  r = await settings();
  assert.equal(r.rendered.data.loginCode.on, true); assert.equal(r.rendered.data.loginCode.devices, 2);
  world({ noAddress: true });
  r = await settings();
  assert.equal(r.rendered.data.loginCode.hasAddress, false); assert.equal(r.rendered.data.loginCode.to, '');
  world(); process.env.ADMIN_LOGIN_CODE = 'off';
  r = await settings(); assert.equal(r.rendered.data.loginCode.emergency, true);
  delete process.env.ADMIN_LOGIN_CODE;
  world();
  const a = browser(); a.session = Object.assign({}, H.ADMIN);
  await a.call('POST /admin/settings/login-code/send-test');
  r = await a.call('GET /admin/settings');
  assert.equal(r.rendered.data.loginCode.testSent, true);
});

test('a notice from the login code buttons is shown inside the card, and a long one is cut', async () => {
  world();
  let r = await settings(null, { lc: 'Done.', lcwarn: '1' });
  assert.equal(r.rendered.data.lcNotice, 'Done.'); assert.equal(r.rendered.data.lcWarn, true);
  for (const odd of ['0', 'yes', 'true', '', 'on', ['1']]) assert.equal((await settings(null, { lc: 'Hi', lcwarn: odd })).rendered.data.lcWarn, false, 'only 1 is a warning: ' + JSON.stringify(odd));
  r = await settings(null, { lc: 'x'.repeat(500) });
  assert.equal(r.rendered.data.lcNotice.length, 300); assert.equal(r.rendered.data.lcWarn, false);
  r = await settings(null, {});
  assert.equal(r.rendered.data.lcNotice, '');
});

test('a Settings page that cannot read the switch still opens, and says so, instead of guessing', async (t) => {
  world({ on: true });
  const real = dbm.getDB;
  dbm.getDB = async () => { throw new Error('database is down'); };
  try {
    const r = await settings();
    assert.equal(r.rendered.view, 'admin/settings');
    assert.equal(r.rendered.data.loginCode.unknown, true);
    assert.equal(r.rendered.data.loginCode.on, false);
  } finally { dbm.getDB = real; }
});

test('"Send me a test code": the code goes to the owner and the answer shows inside the card', async () => {
  world();
  const r = await post('send-test');
  assert.equal(mail.length, 1); assert.equal(mail[0].to, OWNER);
  assert.match(mail[0].subject, /test code/);
  assert.ok(r.redirected.startsWith('/admin/settings?lc=') && r.redirected.endsWith('#login-code'));
  assert.ok(!/[ "]/.test(r.redirected) && r.redirected.includes('%20'), 'the words are written the way a web address needs them');
  assert.equal(lc(r), 'A test code was sent to ow***@example.com. Type it below to switch the login code on. (Please look in the spam folder too.)');
  assert.ok(!r.redirected.includes('lcwarn'), 'not a warning');
  assert.ok(!r.redirected.includes(lastCode()), 'the code is not in the address');
});

test('the test code cannot be sent when it is not possible or not needed, and it says why', async () => {
  world({ noAddress: true });
  let r = await post('send-test');
  assert.equal(mail.length, 0);
  assert.equal(lc(r), 'Your e-mail address is not set up on Render yet (NOTIFY_EMAIL), so there is nowhere to send the code.');
  assert.ok(r.redirected.includes('lcwarn=1'));
  world(); process.env.ADMIN_LOGIN_CODE = 'off';
  r = await post('send-test');
  assert.equal(mail.length, 0);
  assert.equal(lc(r), 'The login code is switched off by the ADMIN_LOGIN_CODE setting on Render, so it cannot be used now.');
  delete process.env.ADMIN_LOGIN_CODE;
  world({ on: true });
  r = await post('send-test');
  assert.equal(mail.length, 0);
  assert.equal(lc(r), 'The login code is already on.');
});

test('one test code a minute; a test code that does not go out keeps the login code OFF', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const a = browser(); a.session = Object.assign({}, H.ADMIN);
  await a.call('POST /admin/settings/login-code/send-test');
  const soon = await a.call('POST /admin/settings/login-code/send-test');
  assert.equal(mail.length, 1);
  assert.equal(lc(soon), 'A test code was sent a moment ago. Please check your e-mail, or wait 60 seconds and ask again.');
  assert.ok(soon.redirected.includes('lcwarn=1'));
  t.mock.timers.tick(61000);
  await a.call('POST /admin/settings/login-code/send-test');
  assert.equal(mail.length, 2);
  world();
  const real = mailer.sendMail;
  mailer.sendMail = async () => ({ error: 'down' });
  try {
    const r = await post('send-test');
    assert.equal(lc(r), 'The test code could not be sent, so the login code stays off. Please check that your e-mail works (Brevo or SMTP on Render), then try again.');
    assert.ok(r.redirected.includes('lcwarn=1'));
    assert.equal(await adminCode.isOn(), false);
  } finally { mailer.sendMail = real; }
});

test('the login code can only be switched ON by typing the test code that was e-mailed; this browser is trusted at once', async () => {
  world();
  const a = browser(); a.session = Object.assign({}, H.ADMIN);
  await a.call('POST /admin/settings/login-code/send-test');
  const code = lastCode();
  const r = await a.call('POST /admin/settings/login-code/on', { body: { code } });
  assert.equal(await adminCode.isOn(), true);
  assert.equal(lc(r), 'The login code is now ON. This browser is trusted for 30 days, so you will not be asked here.');
  assert.ok(!r.redirected.includes('lcwarn'));
  assert.ok(r.cookies[adminCode.COOKIE], 'this browser got its secret');
  assert.equal(mongo.all('admin_devices').length, 1);
  assert.equal(a.session[adminCode.TEST], undefined, 'the test code is used up');
  await H.settle();
  const log = mongo.all('audit_log').filter((e) => e.action === 'login_code.on');
  assert.equal(log.length, 1); assert.equal(log[0].actor, 'kishor');
  assert.ok(!JSON.stringify(mongo.all('audit_log')).includes(code));
  // and from now on a new browser is asked, this one is not
  mail.length = 0;
  const fresh = browser(UA_LAPTOP); assert.equal((await fresh.password()).redirected, '/admin/login'); assert.equal(mail.length, 1);
  const same = browser(); same.jar[adminCode.COOKIE] = r.cookies[adminCode.COOKIE].value;
  assert.equal((await same.password()).redirected, '/admin/dashboard');
});

test('switching ON without a test code, with a wrong one, a spent one or a login code is refused and nothing changes', async () => {
  world();
  let r = await post('on', { code: '123456' });
  assert.equal(lc(r), 'There is no test code waiting. Press "Send me a test code" first.');
  assert.ok(r.redirected.includes('lcwarn=1'));
  assert.equal(await adminCode.isOn(), false);
  const a = browser(); a.session = Object.assign({}, H.ADMIN);
  await a.call('POST /admin/settings/login-code/send-test');
  const code = lastCode();
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code: '12' } })), 'Please type the 6 digits from the e-mail.');
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: {} })), 'Please type the 6 digits from the e-mail.');
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code: wrongOf(code) } })), 'That code is not correct. You have 4 tries left.');
  assert.equal(await adminCode.isOn(), false);
  assert.deepEqual(mongo.all('admin_devices'), []);
});

test('a code e-mailed for a LOGIN cannot switch the login code on', async () => {
  world();
  const a = browser(); a.session = Object.assign({}, H.ADMIN);
  await adminCode.issue(a, adminCode.LOGIN, 'login');   // a login code is waiting in this very session
  const loginCode = lastCode();
  const r = await a.call('POST /admin/settings/login-code/on', { body: { code: loginCode } });
  assert.equal(lc(r), 'There is no test code waiting. Press "Send me a test code" first.');
  assert.equal(await adminCode.isOn(), false);
  assert.ok(a.session[adminCode.LOGIN], 'and the login code is still waiting, untouched');
});

test('five wrong test codes end that test code; the right one is then too late, and a new test code starts fresh', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const a = browser(); a.session = Object.assign({}, H.ADMIN);
  await a.call('POST /admin/settings/login-code/send-test');
  const code = lastCode(); const bad = wrongOf(code);
  for (const left of [4, 3, 2]) assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code: bad } })), 'That code is not correct. You have ' + left + ' tries left.');
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code: bad } })), 'That code is not correct. You have 1 try left.');
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code: bad } })), 'Too many wrong codes. Please send a new test code.');
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code } })), 'There is no test code waiting. Press "Send me a test code" first.');
  assert.equal(await adminCode.isOn(), false);
  t.mock.timers.tick(61000);
  await a.call('POST /admin/settings/login-code/send-test');
  const fresh = lastCode();
  await a.call('POST /admin/settings/login-code/on', { body: { code: fresh } });
  assert.equal(await adminCode.isOn(), true);
});

test('a test code has 10 minutes', async (t) => {
  world();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const a = browser(); a.session = Object.assign({}, H.ADMIN);
  await a.call('POST /admin/settings/login-code/send-test');
  const code = lastCode();
  t.mock.timers.tick(10 * 60000);
  const r = await a.call('POST /admin/settings/login-code/on', { body: { code } });
  assert.equal(lc(r), 'That test code has run out of time. Please send a new test code.');
  assert.equal(await adminCode.isOn(), false);
});

test('the emergency setting or a missing address also stop the switching ON (even with a right code)', async () => {
  world();
  const a = browser(); a.session = Object.assign({}, H.ADMIN);
  await a.call('POST /admin/settings/login-code/send-test');
  const code = lastCode();
  process.env.ADMIN_LOGIN_CODE = 'off';
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code } })), 'The login code is switched off by the ADMIN_LOGIN_CODE setting on Render, so it cannot be used now.');
  delete process.env.ADMIN_LOGIN_CODE;
  delete process.env.NOTIFY_EMAIL;
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code } })), 'Your e-mail address is not set up on Render yet (NOTIFY_EMAIL), so there is nowhere to send the code.');
  assert.equal(await adminCode.isOn(), false);
  process.env.NOTIFY_EMAIL = OWNER;
  assert.equal(lc(await a.call('POST /admin/settings/login-code/on', { body: { code } })).startsWith('The login code is now ON'), true, 'the code was still waiting and still right');
});

test('"Switch it off": the login code is off and every trusted device is forgotten', async () => {
  world({ on: true });
  mongo.seed('admin_devices', [{ _id: 'a', user: 'kishor', expires_at: '2999-01-01T00:00:00.000Z' }, { _id: 'b', user: 'kishor', expires_at: '2999-01-01T00:00:00.000Z' }]);
  const a = browser(); a.session = Object.assign({}, H.ADMIN); a.jar[adminCode.COOKIE] = 'x';
  const r = await a.call('POST /admin/settings/login-code/off');
  assert.equal(await adminCode.isOn(), false);
  assert.deepEqual(mongo.all('admin_devices'), []);
  assert.equal(lc(r), 'The login code is now OFF. Every trusted device was forgotten.');
  assert.deepEqual(r.clearedCookies, [adminCode.COOKIE]);
  await H.settle();
  const log = mongo.all('audit_log').find((e) => e.action === 'login_code.off');
  assert.deepEqual(log.details, { forgotten: 2 });
  // switching it back on later starts clean: the old devices are not trusted again
  mail.length = 0;
  assert.equal((await browser().password()).redirected, '/admin/dashboard', 'off: no code');
});

test('"Forget all trusted devices": they are all deleted, the login code stays on, and every browser is asked again', async () => {
  world({ on: true });
  const mine = browser(); await mine.password(); await mine.code(lastCode(), true);
  const other = browser(UA_LAPTOP); await other.password(); await other.code(lastCode(), true);
  assert.equal(mongo.all('admin_devices').length, 2);
  const a = browser(); a.session = Object.assign({}, H.ADMIN); a.jar[adminCode.COOKIE] = mine.jar[adminCode.COOKIE];
  const r = await a.call('POST /admin/settings/login-code/forget');
  assert.equal(lc(r), 'All trusted devices were forgotten. Each one, this browser too, will ask for a code the next time it logs in.');
  assert.deepEqual(mongo.all('admin_devices'), []);
  assert.equal(await adminCode.isOn(), true);
  assert.deepEqual(r.clearedCookies, [adminCode.COOKIE]);
  await H.settle();
  assert.deepEqual(mongo.all('audit_log').find((e) => e.action === 'login_code.forget').details, { forgotten: 2 });
  mail.length = 0;
  for (const who of [mine, other]) { who.session = {}; assert.equal((await who.password()).redirected, '/admin/login'); }
  assert.equal(mail.length, 2);
  const none = await post('forget');
  assert.equal(lc(none), 'There were no trusted devices to forget.');
});

test('a visitor who is not logged in cannot use any of the four buttons, and nothing changes', async () => {
  world({ on: true });
  mongo.seed('admin_devices', [{ _id: 'a', user: 'kishor', expires_at: '2999-01-01T00:00:00.000Z' }]);
  for (const what of ['send-test', 'on', 'off', 'forget']) {
    const r = await call('POST /admin/settings/login-code/' + what, { body: { code: '123456' } });
    assert.equal(r.redirected, '/admin/login', what);
  }
  assert.equal(mail.length, 0);
  assert.equal(await adminCode.isOn(), true);
  assert.equal(mongo.all('admin_devices').length, 1);
  assert.ok(['send-test', 'on', 'off', 'forget'].every((w) => H.routes['POST /admin/settings/login-code/' + w].includes(require('../services/helpers').requireAdmin)));
});

test('no form in the shop\'s own settings can switch the login code on, off or trust anything', async () => {
  world();
  const r = await call('POST /admin/settings/save', { session: H.ADMIN, body: { admin_login_code: 'on', on: 'true', login_code: 'on', admin_security: '1', site_name: 'Changed' } });
  assert.equal(r.redirected, '/admin/settings');
  assert.deepEqual(mongo.all('admin_security'), [], 'nothing was written to the switch');
  assert.equal(await adminCode.isOn(), false);
  const b = browser();
  assert.equal((await b.password()).redirected, '/admin/dashboard', 'so the login is still password only');
  assert.equal(mail.length, 0);
});

test('the Settings page also shows the switch to the owner who has the emergency setting, and a stored ON stays ON underneath', async () => {
  world({ on: true });
  process.env.ADMIN_LOGIN_CODE = 'off';
  const r = await settings();
  assert.equal(r.rendered.data.loginCode.emergency, true);
  assert.equal(r.rendered.data.loginCode.on, true);
  delete process.env.ADMIN_LOGIN_CODE;
});

// ---------------------------------------------------------------- the pages
function drawLogin(locals) {
  return render(path.join(__dirname, '..', 'views/admin/login.ejs'), Object.assign({ settings: { site_name: 'KKA' }, csrfToken: 'tok', error: null }, locals || {}));
}
function drawSettings(locals) {
  const src = read('views/admin/settings.ejs').replace(/<%- include\('partials\/(sidebar|page-help)'\) %>/g, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-lc-'));
  const f = path.join(dir, 'page.ejs'); fs.writeFileSync(f, src);
  try { const html = render(f, Object.assign({ settings: { site_name: 'KKA' } }, locals)); return html.slice(html.indexOf('id="login-code"')); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const OVERVIEW = { emergency: false, hasAddress: true, to: 'ow***@example.com', mailReady: true, on: false, devices: 0, unknown: false, testSent: false };

test('the login page is the same as before when no code step is asked for: only the old data is needed', () => {
  const html = drawLogin();
  assert.ok(html.includes('<h1>Admin Login</h1>') && html.includes('KKA management panel'));
  assert.ok(html.includes('action="/admin/login" method="POST"') && html.includes('name="username"') && html.includes('name="password"') && html.includes('Show password'));
  assert.ok(!html.includes('6-digit') && !html.includes('Remember this device') && !html.includes("Can't get the code"));
  assert.ok(/<div class="error-box" role="alert">Wrong<\/div>/.test(drawLogin({ error: 'Wrong' })));
  assert.ok(!/class="error-box"/.test(html), 'no error, no box');
});

test('the login page\'s code step: where it was sent, the box for the 6 digits, "remember" ticked, send-a-new-code, start over, and what to do when no code comes', () => {
  const html = drawLogin({ step: 'code', sentTo: 'ow***@example.com', minutes: 7, help: true });
  assert.ok(html.includes('Step 2 of 2: check your e-mail'));
  assert.ok(html.includes('We sent a 6-digit code to <b>ow***@example.com</b>. It works for 7 more minutes.'));
  assert.ok(/<form action="\/admin\/login\/code" method="POST">/.test(html));
  assert.ok(/<input type="text" name="code" inputmode="numeric" pattern="\[0-9 \\-\]\*" maxlength="9" required autofocus autocomplete="one-time-code"/.test(html));
  assert.ok(/<input type="checkbox" name="remember" value="1" checked[^>]*> Remember this device for 30 days/.test(html));
  assert.ok(/<form action="\/admin\/login\/code\/resend" method="POST"[^>]*><button[^>]*>Send a new code<\/button><\/form>/.test(html));
  assert.ok(/<form action="\/admin\/login\/code\/cancel" method="POST"[^>]*><button[^>]*>Start over<\/button><\/form>/.test(html));
  assert.ok(!html.includes('name="password"') && !html.includes('name="username"'), 'the password form is not shown again');
  assert.ok(html.includes("Can't get the code?") && html.includes('ADMIN_LOGIN_CODE') && html.includes('<b>off</b>'));
  assert.ok(drawLogin({ step: 'code', sentTo: 'a***@b.com', minutes: 1 }).includes('It works for 1 more minute.'), 'one minute, not "1 minutes"');
  assert.ok(!/It works for 1 more minutes/.test(drawLogin({ step: 'code', sentTo: 'a***@b.com', minutes: 1 })));
});

test('the code step shows an error and a gentle notice, and writes the address safely', () => {
  const html = drawLogin({ step: 'code', sentTo: '<i>x</i>@y.com', minutes: 3, error: 'That code is not correct. You have 4 tries left.', notice: 'A new code was sent. <b>ok</b>' });
  assert.ok(html.includes('<div class="error-box" role="alert">That code is not correct. You have 4 tries left.</div>'));
  assert.ok(html.includes('class="alert alert-success" role="status" style="margin-bottom:18px;">A new code was sent. &lt;b&gt;ok&lt;/b&gt;</div>'));
  assert.ok(html.includes('&lt;i&gt;x&lt;/i&gt;@y.com') && !html.includes('<i>x</i>'));
  const plain = drawLogin({ error: 'x', help: true });
  assert.ok(plain.includes("Can't get the code?") && plain.includes('name="password"'), 'the help also shows with the password step after an e-mail problem');
});

test('the login page writes an error safely, and the Settings card writes the address safely', () => {
  const html = drawLogin({ error: '<b>x</b>' });
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;') && !html.includes('<b>x</b>'));
  const card = drawSettings({ loginCode: Object.assign({}, OVERVIEW, { to: '<i>x</i>@y.com' }) });
  assert.ok(card.includes('(to <b>&lt;i&gt;x&lt;/i&gt;@y.com</b>)') && !card.includes('<i>x</i>'));
});

test('the login page carries the page\'s token into every form, the new ones too', () => {
  const src = read('views/admin/login.ejs');
  assert.ok(src.includes("querySelectorAll('form[method=\"POST\"], form[method=\"post\"]')"), 'the script adds the token to every POST form');
  assert.equal((src.match(/<form action="/g) || []).length, 4, 'the password form, the code form, the new-code form and the start-over form');
  assert.deepEqual(ejsProblems(src), []);
  assert.ok(!/\sonclick=/.test(src));
});

test('the Settings card: OFF with an address offers the test code; it says what the lock is and where the code goes', () => {
  const html = drawSettings({ loginCode: OVERVIEW });
  assert.ok(html.includes('id="login-code"') && html.includes('Login code on a new device'));
  assert.ok(/>OFF<\/span>/.test(html) && !/>ON<\/span>/.test(html));
  assert.ok(html.includes('(to <b>ow***@example.com</b>)') && html.includes('trusted for 30 days'));
  assert.ok(/<form action="\/admin\/settings\/login-code\/send-test" method="POST">[\s\S]*Send me a test code<\/button>/.test(html));
  assert.ok(html.includes('you can never be locked out by a wrong address'));
  assert.ok(!html.includes('Switch the login code ON') && !html.includes('Forget all trusted devices') && !html.includes('Switch it off'));
  assert.ok(html.includes('What if the code e-mail ever stops arriving?') && html.includes('ADMIN_LOGIN_CODE'));
});

test('the Settings card: a test code is waiting -> the box to type it, and a way to ask again', () => {
  const html = drawSettings({ loginCode: Object.assign({}, OVERVIEW, { testSent: true }) });
  assert.ok(/<form action="\/admin\/settings\/login-code\/on" method="POST">/.test(html));
  assert.ok(/name="code" inputmode="numeric" pattern="\[0-9 \\-\]\*" maxlength="9" required autocomplete="one-time-code"/.test(html));
  assert.ok(html.includes('Switch the login code ON') && html.includes('The code did not come: send a new test code'));
  assert.ok(/<form action="\/admin\/settings\/login-code\/send-test"/.test(html));
  assert.ok(!html.includes('Send me a test code'));
});

test('the Settings card: ON shows the devices, a confirm before forgetting or switching off, and no test code', () => {
  const html = drawSettings({ loginCode: Object.assign({}, OVERVIEW, { on: true, devices: 3 }) });
  assert.ok(/>ON<\/span>/.test(html) && !/>OFF<\/span>/.test(html));
  assert.ok(html.includes('Trusted devices right now: <b>3</b>.'));
  assert.ok(/<form action="\/admin\/settings\/login-code\/forget" method="POST" data-confirm="[^"]+"><button[^>]*>Forget all trusted devices<\/button><\/form>/.test(html));
  assert.ok(/<form action="\/admin\/settings\/login-code\/off" method="POST" data-confirm="[^"]+"><button[^>]*>Switch it off<\/button><\/form>/.test(html));
  assert.ok(!html.includes('Send me a test code') && !html.includes('Switch the login code ON'));
});

test('the Settings card: no address, the emergency setting, or an unreadable switch each say so and offer no buttons', () => {
  const none = drawSettings({ loginCode: Object.assign({}, OVERVIEW, { hasAddress: false, to: '' }) });
  assert.ok(none.includes('Your e-mail address is not set up on Render yet (<b>NOTIFY_EMAIL</b>)') && none.includes('Nobody is asked for a code until it is set.'));
  assert.ok(!none.includes('Send me a test code') && !none.includes('(to <b>'));
  const emergency = drawSettings({ loginCode: Object.assign({}, OVERVIEW, { emergency: true, on: true, devices: 2 }) });
  assert.ok(emergency.includes('switched off by the <b>ADMIN_LOGIN_CODE</b> setting on Render') && emergency.includes('Delete that setting on Render to use the login code.'));
  assert.ok(!emergency.includes('Forget all trusted devices') && !emergency.includes('Send me a test code'));
  const unknown = drawSettings({ loginCode: Object.assign({}, OVERVIEW, { unknown: true }) });
  assert.ok(unknown.includes('could not be read just now') && !unknown.includes('Send me a test code'));
  const missing = drawSettings({});   // the page was drawn without the data at all
  assert.ok(missing.includes('could not be read just now'), 'safe when the data is missing');
});

test('the Settings card shows a notice inside the card, as success or as a warning, written safely', () => {
  const ok = drawSettings({ loginCode: OVERVIEW, lcNotice: 'Done <b>1</b>', lcWarn: false });
  assert.ok(ok.includes('class="alert alert-success" role="status" style="margin-bottom:12px;">Done &lt;b&gt;1&lt;/b&gt;'));
  const bad = drawSettings({ loginCode: OVERVIEW, lcNotice: 'Oops', lcWarn: true });
  assert.ok(bad.includes('class="alert alert-error" role="status"') && bad.includes('Oops'));
  assert.ok(!/class="alert alert-(success|error)"/.test(drawSettings({ loginCode: OVERVIEW })), 'no notice, no box');
});

test('the Settings card uses the panel\'s own colours only (so dark mode works), has no inline click scripts, and its tags are balanced', () => {
  const src = read('views/admin/settings.ejs');
  assert.deepEqual(ejsProblems(src), []);
  const card = src.slice(src.indexOf('id="login-code"'));
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(card.replace(/&#\d+;/g, '')), 'no fixed colours in the card');
  assert.ok(!/\sonclick=/.test(card));
  assert.ok(!/<script/.test(card));
});

test('the admin help mentions the login code on the Settings page', () => {
  assert.ok(/Login code \(at the bottom\): an extra lock/.test(read('views/admin/partials/page-help.ejs')));
});

// ---------------------------------------------------------------- nothing leaks, nothing is backed up
test('the code and the device secret never reach the logs: the service never prints, and a whole login story leaves neither in the activity log', async (t) => {
  const src = read('services/admin-code.js');
  assert.ok(!/console\.(log|info|warn|error|debug)/.test(src), 'the service prints nothing');
  world({ on: true });
  const logged = [];
  ['log', 'info', 'warn', 'error', 'debug'].forEach((m) => t.mock.method(console, m, (...a) => { logged.push(a.map(String).join(' ')); }));
  const b = browser();
  await b.password();
  const code = lastCode();
  await b.code(wrongOf(code));
  await b.code(code, true);
  const secret = b.jar[adminCode.COOKIE];
  await H.settle();
  assert.ok(secret);
  const everything = JSON.stringify(mongo.all('audit_log')) + logged.join('\n');
  assert.ok(!everything.includes(code) && !everything.includes(secret), 'not in the activity log or on the screen of the server');
  assert.ok(!JSON.stringify(mongo.all('admin_devices')).includes(secret));
  assert.ok(!JSON.stringify(mongo.all('sessions')).includes(code));
});

test('the switch and the trusted devices stay out of the backup file, and only the service and its routes know their names', async () => {
  assert.ok(!backup.COLLECTIONS.includes('admin_security') && !backup.COLLECTIONS.includes('admin_devices'));
  world({ on: true });
  mongo.seed('admin_devices', [{ _id: sha('x'), user: 'kishor', expires_at: '2999-01-01T00:00:00.000Z' }]);
  const out = await backup.build(await dbm.getDB(), { site: 'x', settings: {}, now: new Date() });
  assert.ok(!JSON.stringify(out).includes(sha('x')) && !('admin_devices' in out.data) && !('admin_security' in out.data));
  const allowed = new Set(['services/admin-code.js']);
  const hits = [];
  const walk = (dir) => fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true }).forEach((e) => {
    const rel = dir ? dir + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!['node_modules', '.git', 'tests', 'public'].includes(e.name)) walk(rel); return; }
    if (!/\.(js|ejs)$/.test(e.name)) return;
    if (/kka_admin_device|admin_devices|admin_security/.test(read(rel)) && !allowed.has(rel)) hits.push(rel);
  });
  walk('');
  assert.deepEqual(hits, [], 'only the service names the cookie and its two collections');
});

test('the e-mail and cookie wording is plain: no web addresses in the e-mails, the codes never in a web address', async () => {
  world({ on: true });
  const b = browser();
  const r = await b.password();
  assert.ok(!/https?:\/\//.test(mail[0].html));
  assert.ok(!(r.redirected || '').includes(lastCode()));
  const page = await b.call('GET /admin/login');
  assert.ok(!JSON.stringify(page.rendered.data).includes(lastCode()), 'the page is never given the code');
});

test('the files the feature adds are plain, and server.js needs no change for it', () => {
  const server = read('server.js');
  assert.ok(!/admin-code|login-code|adminCode/.test(server));
  assert.match(read('env.example'), /# ADMIN_LOGIN_CODE=off/);
  const core = read('routes/admin/core.js');
  assert.ok(/const adminCode = require\('\.\.\/\.\.\/services\/admin-code'\);/.test(core));
});
