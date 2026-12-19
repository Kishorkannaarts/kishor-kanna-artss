// The morning summary: ONE e-mail a day to the owner, listing what needs them. It uses exactly the Dashboard's "things to do" numbers
// (services/dashboard-data.js), and shows order numbers only: never a customer's name, phone number or address.
//
// Rules (all tested in tests/morning-summary.test.js):
//   * it goes to NOTIFY_EMAIL (the owner's address on Render). Nothing is sent, and nothing is used up, until that address is set;
//   * only between 8 in the morning and 9 at night, India time. The free Render plan sleeps when nobody visits, so the e-mail goes out the
//     first time the website is awake after 8, never in the middle of the night;
//   * at most ONE per day: the day is claimed in the database before the e-mail is made, so two runs, two servers or a restart cannot send twice;
//   * when nothing needs the owner there is no e-mail (the day is still marked done);
//   * a failed send is tried again on the next run, up to 3 times a day;
//   * it can be switched off in Admin > Settings, and the owner can press "send me the summary now" to see what it looks like.
const db = require('../db');
const mailer = require('../mailer');
const dashboard = require('./dashboard');
const dashboardData = require('./dashboard-data');
const pricing = require('./pricing');

const FROM_HOUR = 8;               // India time, from 08:00 ...
const UNTIL_HOUR = 21;             // ... until 20:59
const MAX_ATTEMPTS = 3;            // sends tried per day
const STUCK_MS = 30 * 60 * 1000;   // a run that began sending and never finished may be tried again after this long
const SHOW_CODES = 6;              // order numbers shown on one line

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const siteBase = () => String(process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
const ownerEmail = () => { const e = String(process.env.NOTIFY_EMAIL || '').trim(); return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : ''; };
const inWindow = (hour) => hour >= FROM_HOUR && hour < UNTIL_HOUR;
const total = (d) => ((d && d.hot) || []).reduce((sum, c) => sum + (Number(c.n) || 0), 0);

function subjectFor(d) {
  const n = total(d);
  if (n === 0) return d.greeting + ' - nothing needs you today';
  return d.greeting + ' - ' + n + (n === 1 ? ' thing needs you today' : ' things need you today');
}

// The e-mail. ctx: { siteName, dashboardUrl } (dashboardUrl '' = no website address known: the button is left out).
function buildEmail(d, ctx) {
  const site = (ctx && ctx.siteName) || 'your website';
  const hot = (d && d.hot) || [];
  const url = String((ctx && ctx.dashboardUrl) || '');
  const button = /^https?:\/\/\S+$/i.test(url) ? '<p><a href="' + esc(url) + '" style="background:#b8860b;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;">Open my Dashboard</a></p>' : '';
  const rows = hot.map((c) => {
    const codes = Array.isArray(c.codes) ? c.codes.filter(Boolean) : [];
    const shown = codes.slice(0, SHOW_CODES), more = (Number(c.n) || 0) - shown.length;
    const line = shown.length ? '<br><span style="font-size:13px;">' + shown.map(esc).join(', ') + (more > 0 ? ' and ' + more + ' more' : '') + '</span>' : '';
    return '<tr><td style="font-size:22px;font-weight:700;padding:8px 16px 8px 0;vertical-align:top;">' + esc(c.n) + '</td>' +
      '<td style="padding:8px 0;vertical-align:top;"><b>' + esc(c.title) + '</b><br><span style="color:#666;font-size:13px;">' + esc(c.sub) + '</span>' + line + '</td></tr>';
  }).join('');
  const body = hot.length
    ? '<p>' + esc(d.greeting) + '! Here is your list for ' + esc(d.todayText) + '.</p><table cellpadding="0" cellspacing="0" style="border-collapse:collapse;">' + rows + '</table>'
    : '<p>' + esc(d.greeting) + '! Nothing needs you right now (' + esc(d.todayText) + '). Enjoy the day.</p>';
  // A week since the last backup (or none yet): one more line, so the reminder reaches the owner where they read their mail.
  const reminder = d && d.backup && d.backup.due ? '<p style="font-size:13px;">\uD83D\uDCBE ' + esc(d.backup.text) + '</p>' : '';
  return {
    subject: subjectFor(d),
    html: body + reminder + button + '<p style="color:#888;font-size:12px;">You get this once a day, after 8 in the morning, from ' + esc(site) + '. To stop it, untick "Morning summary" in Admin &gt; Settings.</p>'
  };
}

async function loadDashboard(now) {
  let cfg = null;
  try { cfg = await pricing.getConfig(); } catch (e) { cfg = null; }
  return (await dashboardData.load(new Date(now), cfg)).d;
}

const outcome = (r) => (r && r.sent ? 'sent' : (r && r.error ? 'failed' : 'skipped'));

// Takes today for this run. True for exactly one caller per day (plus a retry after a failed or stuck send, up to MAX_ATTEMPTS).
async function claim(day, now) {
  const col = (await db.getDB()).collection('morning_summaries');
  const at = new Date(now).toISOString();
  try {
    await col.insertOne({ _id: day, status: 'sending', attempts: 1, claimed_at: at });
    return true;
  } catch (e) {
    if (!(e && e.code === 11000)) throw e;
  }
  const r = await col.updateOne(
    { _id: day, attempts: { $lt: MAX_ATTEMPTS }, $or: [{ status: 'failed' }, { status: 'sending', claimed_at: { $lt: new Date(now - STUCK_MS).toISOString() } }] },
    { $set: { status: 'sending', claimed_at: at }, $inc: { attempts: 1 } });
  return !!(r && r.matchedCount === 1);
}
const note = (day, set) => db.getDB().then((m) => m.collection('morning_summaries').updateOne({ _id: day }, { $set: set })).catch((e) => console.error('[morning-summary] could not note the result:', e && e.message));

// One run (the website calls this every 30 minutes). Never throws. Returns { sent, reason }.
async function run(nowMs) {
  const out = { sent: false, reason: '' };
  try {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const settings = await db.getAllSettings();
    if (settings.morning_summary === 'off') { out.reason = 'off'; return out; }
    const to = ownerEmail();
    if (!to) { out.reason = 'no-address'; return out; }
    if (!inWindow(dashboard.istHour(now))) { out.reason = 'outside-hours'; return out; }
    const day = dashboard.istDay(now);
    if (!(await claim(day, now))) { out.reason = 'already-done'; return out; }
    let d;
    try { d = await loadDashboard(now); } catch (e) { console.error('[morning-summary] could not load the numbers:', e && e.message); await note(day, { status: 'failed', error: 'could not load the numbers' }); out.reason = 'failed'; return out; }
    if (d.allClear) { await note(day, { status: 'quiet', finished_at: new Date(now).toISOString() }); out.reason = 'nothing-to-report'; return out; }
    const base = siteBase();
    const m = buildEmail(d, { siteName: settings.site_name, dashboardUrl: base ? base + '/admin/dashboard' : '' });
    let result;
    try { result = await mailer.sendMail({ to, subject: m.subject, html: m.html }); } catch (e) { result = { error: String(e && e.message || e) }; }
    const how = outcome(result);
    if (how === 'sent') { await note(day, { status: 'sent', things: total(d), finished_at: new Date(now).toISOString() }); out.sent = true; out.reason = 'sent'; }
    else { await note(day, { status: 'failed', error: how === 'skipped' ? 'e-mail is not set up' : String(result && result.error || '').slice(0, 200) }); out.reason = 'failed'; }
  } catch (e) { console.error('[morning-summary] run failed:', e && e.message); out.reason = 'error'; }
  return out;
}

// The owner pressed "send me the summary now": the same e-mail, right away, whatever the hour and whether or not today's was sent.
// Returns { ok, reason, to } where reason is 'no-address', 'failed' (with .detail) or ''.
async function sendNow(nowMs) {
  const to = ownerEmail();
  if (!to) return { ok: false, reason: 'no-address', to: '' };
  try {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const settings = await db.getAllSettings();
    const d = await loadDashboard(now);
    const base = siteBase();
    const m = buildEmail(d, { siteName: settings.site_name, dashboardUrl: base ? base + '/admin/dashboard' : '' });
    const how = outcome(await mailer.sendMail({ to, subject: '[Test] ' + m.subject, html: m.html }));
    return how === 'sent' ? { ok: true, reason: '', to } : { ok: false, reason: 'failed', detail: how === 'skipped' ? 'e-mail is not set up on the website' : 'the e-mail could not be sent', to };
  } catch (e) {
    console.error('[morning-summary] test failed:', e && e.message);
    return { ok: false, reason: 'failed', detail: 'something went wrong', to };
  }
}

module.exports = { run, sendNow, claim, buildEmail, subjectFor, inWindow, ownerEmail, total, FROM_HOUR, UNTIL_HOUR, MAX_ATTEMPTS, STUCK_MS, SHOW_CODES };
