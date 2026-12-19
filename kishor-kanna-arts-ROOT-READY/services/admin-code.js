// The login code for a new device: an extra lock on the admin panel. It is OFF until the owner switches it on in Settings.
//
//   * Switching it on needs a test code that was e-mailed to NOTIFY_EMAIL and typed back, so it can only ever be switched on while the
//     e-mail really arrives. A wrong address can therefore never lock the owner out.
//   * When it is on, the right username and password are not enough in a browser this website does not know: a 6-digit code is e-mailed
//     to NOTIFY_EMAIL and has to be typed before the login is finished. A wrong password sends no e-mail at all.
//   * "Remember this device for 30 days" (ticked by default) makes the website trust that browser: it is given a long random secret in a
//     cookie that only the admin pages receive, and the website keeps only a fingerprint (hash) of that secret. "Forget all trusted
//     devices" in Settings deletes them all.
//   * The code: 6 digits, e-mailed only, kept as a fingerprint in the visitor's own session (never in plain words), valid for
//     10 minutes, one use, and after 5 wrong tries it is gone. A new one can be asked for once a minute.
//   * It cannot lock the owner out: it asks for nothing while e-mail is not set up (NOTIFY_EMAIL and the mailer), and the server
//     setting ADMIN_LOGIN_CODE=off on Render switches it off without anyone having to log in.
//   * The on/off switch and the trusted devices live in their own collections (admin_security, admin_devices), not in the shop settings,
//     so no settings form can change them, and they are left out of the backup file.
'use strict';
const crypto = require('crypto');
const db = require('../db');
const mailer = require('../mailer');
const trackauth = require('./trackauth');

const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const RESEND_SECONDS = 60;
const TRUST_DAYS = 30;
const COOKIE = 'kka_admin_device';
const LOGIN = 'adminCode';          // where a login code that is waiting lives in the visitor's own session
const TEST = 'loginCodeTest';       // where the test code that is waiting (Settings) lives in the session
const DAY_MS = 86400000;

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const iso = (ms) => new Date(ms).toISOString();
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const adminName = () => String(process.env.ADMIN_USERNAME || 'admin').slice(0, 60);

// ---------------------------------------------------------------- the settings that come from the server, not from a form
// ADMIN_LOGIN_CODE=off (also 0, false, no, disabled) on Render: the way back in if the e-mail ever stops arriving.
const emergencyOff = () => ['off', '0', 'false', 'no', 'disabled'].includes(String(process.env.ADMIN_LOGIN_CODE || '').trim().toLowerCase());
// The owner's address (NOTIFY_EMAIL), the same rule as the morning summary. '' when it is not set or not an address.
const ownerEmail = () => { const e = String(process.env.NOTIFY_EMAIL || '').trim(); return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : ''; };

// ---------------------------------------------------------------- the code itself
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
// A fingerprint of the code. The slot (login or test) is part of it, so a code for one can never be used for the other.
const hashCode = (code, slot) => crypto.createHmac('sha256', process.env.SESSION_SECRET || 'dev').update('admin-login-code:' + slot + ':' + code).digest('hex');

// "Chrome on Android": enough for the owner to recognise their own phone in the e-mail.
function describeBrowser(ua) {
  const s = String(ua || '');
  if (!s) return 'an unknown browser';
  const browser = /Edg(e|A|iOS)?\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Firefox\/|FxiOS\//.test(s) ? 'Firefox'
    : /SamsungBrowser\//.test(s) ? 'Samsung Internet' : /Chrome\/|CriOS\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'a browser';
  const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad|iPod/.test(s) ? 'iPhone or iPad'
    : /Mac OS X|Macintosh/.test(s) ? 'a Mac' : /CrOS/.test(s) ? 'a Chromebook' : /Linux/.test(s) ? 'Linux' : '';
  return os ? browser + ' on ' + os : browser;
}

function emailHtml(kind, code, req, now) {
  const when = iso(now + 330 * 60000).slice(0, 16).replace('T', ' ') + ' (India time)';
  const ua = String((req && req.headers && req.headers['user-agent']) || '');
  const ip = String((req && req.ip) || '');
  const lead = kind === 'test'
    ? 'You asked to switch on the login code. To finish, type this code in Settings on your website:'
    : 'Someone has just logged in to your admin panel with the right password from a browser the website does not know yet. To finish logging in, type this code on the login page:';
  const care = kind === 'test'
    ? 'If you did not ask for this, you can ignore this e-mail. Nothing was changed.'
    : 'If this was not you, someone else knows your password: change ADMIN_PASSWORD on Render now. Without this code they cannot get in.';
  return '<div style="font-family:Arial,sans-serif; max-width:480px; color:#222;">'
    + '<p>' + esc(lead) + '</p>'
    + '<p style="font-size:32px; font-weight:bold; letter-spacing:6px; margin:16px 0;">' + code + '</p>'
    + '<p>The code works for ' + CODE_MINUTES + ' minutes and only once.</p>'
    + '<p style="font-size:13px; color:#555;">Time: ' + esc(when) + '<br>Browser: ' + describeBrowser(ua) + (ip ? '<br>Network address: ' + esc(ip) : '') + '</p>'   // describeBrowser gives fixed words only, never the browser's own text
    + '<p style="font-size:13px; color:#555;">' + esc(care) + '</p></div>';
}

// E-mails a new code and remembers its fingerprint in the visitor's session. kind: 'login' or 'test'.
// -> { ok, to } | { wait: seconds } (one code a minute) | { error: 'no-address' | 'send' }. Nothing is remembered unless the e-mail went out.
async function issue(req, slot, kind) {
  const now = Date.now();
  const prev = req.session[slot];
  if (prev && Number(prev.sentAt) && now - prev.sentAt < RESEND_SECONDS * 1000) return { wait: Math.ceil((RESEND_SECONDS * 1000 - (now - prev.sentAt)) / 1000) };
  const to = ownerEmail();
  if (!to) return { error: 'no-address' };
  const code = newCode();
  let r;
  try {
    r = await mailer.sendMail({ to, subject: kind === 'test' ? 'Your test code for the login code' : 'Your admin login code', html: emailHtml(kind, code, req, now) });
  } catch (e) { r = { error: String(e && e.message) }; }
  if (!r || !r.sent) return { error: 'send' };
  req.session[slot] = { h: hashCode(code, slot), exp: now + CODE_MINUTES * 60000, tries: 0, sentAt: now };
  return { ok: true, to };
}

// What the page needs to know about a code that is waiting: where it was sent, how long it still works, how long until a new one can be asked.
// An old one is thrown away here.
function pending(session, slot) {
  const p = session && session[slot];
  if (!p) return null;
  const now = Date.now();
  if (!(p.exp > now)) { delete session[slot]; return null; }
  return { sentTo: trackauth.maskEmail(ownerEmail()), minutes: Math.ceil((p.exp - now) / 60000), wait: Math.max(0, Math.ceil((RESEND_SECONDS * 1000 - (now - p.sentAt)) / 1000)) };
}

// Checks what was typed. -> { ok } (and the code is used up) | { error: 'none' | 'expired' | 'format' | 'wrong' | 'locked', left }.
// A code that was used, expired or locked is deleted, so it can never be tried again.
function check(req, slot, input) {
  const p = req.session[slot];
  if (!p || typeof p !== 'object') return { error: 'none' };
  if (!(p.exp > Date.now())) { delete req.session[slot]; return { error: 'expired' }; }
  const typed = (typeof input === 'string' ? input : '').replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(typed)) return { error: 'format' };
  if (!sameText(hashCode(typed, slot), p.h)) {
    p.tries = (Number(p.tries) || 0) + 1;
    if (p.tries >= MAX_TRIES) { delete req.session[slot]; return { error: 'locked' }; }
    return { error: 'wrong', left: MAX_TRIES - p.tries };
  }
  delete req.session[slot];
  return { ok: true };
}

// ---------------------------------------------------------------- trusted devices
function readCookie(req, name) {
  const raw = req && req.headers && req.headers.cookie;
  if (typeof raw !== 'string') return '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return ''; }
  }
  return '';
}
const devices = async () => (await db.getDB()).collection('admin_devices');
const security = async () => (await db.getDB()).collection('admin_security');

// Is this browser one the owner chose to trust? (A real, unexpired record of THIS admin name, found by the fingerprint of its cookie.)
async function isTrusted(req) {
  const token = readCookie(req, COOKIE);
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const col = await devices();
  const rec = await col.findOne({ _id: sha(token) });
  if (!rec || rec.user !== adminName() || !(new Date(rec.expires_at).getTime() > Date.now())) return false;
  try { await col.updateOne({ _id: rec._id }, { $set: { last_used_at: iso(Date.now()) } }); } catch (e) { /* only a note of when it was last used */ }
  return true;
}

// Trusts this browser for 30 days: a random secret goes to the browser (admin pages only), only its fingerprint is kept here.
async function trustThisBrowser(req, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const col = await devices();
  await col.insertOne({ _id: sha(token), user: adminName(), created_at: iso(now), last_used_at: iso(now), expires_at: iso(now + TRUST_DAYS * DAY_MS),
    agent: describeBrowser(req.headers && req.headers['user-agent']), ip: String(req.ip || '') });
  try { await col.deleteMany({ expires_at: { $lt: iso(now) } }); } catch (e) { /* tidying old records can wait */ }
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: TRUST_DAYS * DAY_MS, path: '/admin' });
}

const countTrusted = async () => (await devices()).countDocuments({ user: adminName(), expires_at: { $gt: iso(Date.now()) } });

// Every trusted device is forgotten (and this browser's cookie is removed). -> how many records were deleted.
async function forgetAll(res) {
  const r = await (await devices()).deleteMany({});
  res.clearCookie(COOKIE, { path: '/admin' });
  return (r && r.deletedCount) || 0;
}

// ---------------------------------------------------------------- the switch
async function isOn() {
  const d = await (await security()).findOne({ _id: 'login_code' });
  return !!(d && d.on === true);
}

// Called only after the test code was typed back. This browser is trusted first, so the owner is not asked again on the spot.
async function switchOn(req, res) {
  await trustThisBrowser(req, res);
  await (await security()).updateOne({ _id: 'login_code' }, { $set: { on: true, changed_at: iso(Date.now()), changed_by: adminName() } }, { upsert: true });
}

// Switching it off also forgets every trusted device, so switching it on later starts clean.
async function switchOff(res) {
  await (await security()).updateOne({ _id: 'login_code' }, { $set: { on: false, changed_at: iso(Date.now()), changed_by: adminName() } }, { upsert: true });
  return forgetAll(res);
}

// Must this login (right password, this browser) type a code? Throws when the database cannot be read: the login then stops
// (an unreadable switch is never treated as "off").
async function mustAsk(req) {
  if (emergencyOff()) return { ask: false, why: 'emergency' };
  if (!ownerEmail()) return { ask: false, why: 'no-address' };
  if (!mailer.isConfigured()) return { ask: false, why: 'no-mail' };
  if (!(await isOn())) return { ask: false, why: 'off' };
  if (await isTrusted(req)) return { ask: false, why: 'trusted' };
  return { ask: true };
}

// Everything the Settings section shows.
async function overview(req) {
  const to = ownerEmail();
  const out = { emergency: emergencyOff(), hasAddress: !!to, to: to ? trackauth.maskEmail(to) : '', mailReady: !!mailer.isConfigured(), on: false, devices: 0, unknown: false,
    testSent: !!pending(req.session, TEST) };
  try { out.on = await isOn(); out.devices = await countTrusted(); } catch (e) { out.unknown = true; }
  return out;
}

module.exports = {
  CODE_MINUTES, MAX_TRIES, RESEND_SECONDS, TRUST_DAYS, COOKIE, LOGIN, TEST,
  emergencyOff, ownerEmail, newCode, hashCode, describeBrowser, issue, pending, check,
  isTrusted, trustThisBrowser, countTrusted, forgetAll, isOn, switchOn, switchOff, mustAsk, overview
};
