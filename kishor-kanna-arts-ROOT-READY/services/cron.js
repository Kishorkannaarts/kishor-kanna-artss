// Background jobs: abandoned-order recovery and gift reminders
const db = require('../db');
const mailer = require('../mailer');
const { renderTemplate, escapeHtml } = require('../services/helpers');
const { renderEmailTemplate } = require('./email-links');
const recovery = require('./order-recovery');


// ---------- Abandoned order recovery scheduler ----------
// The rules live in services/order-recovery.js. In short: ONE reminder per email address in 14 days, never for something left more
// than 3 days ago, a private link (no name, phone or email in the address), an unsubscribe line, and saved answers are deleted
// a day after the order is placed and after 30 days in any case.
// Runs outside any request, so the website address comes from the environment (SITE_URL, or the address Render gives the site).
function jobsSiteUrl() {
  return String(process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
}

// Sends one reminder for a single saved order_progress row and marks it sent. Shared by the scheduler loop and the admin "Send Now" button.
// Returns true when an email really went out. It never emails an address that has unsubscribed, and it only marks the row as sent
// when the mailer says it was sent (a mailer that is switched off or failing leaves the row to try again until it is too old).
async function sendAbandonedReminder(p, settings) {
  const mdb = await db.getDB();
  const email = String(p.email || '').trim().toLowerCase();
  if (!email) return false;
  if (await mdb.collection('email_optouts').findOne({ email })) {
    await mdb.collection('order_progress').updateOne({ _id: p._id }, { $set: { reminder_sent: true, skipped: 'unsubscribed', skipped_optout: true } });
    return false;
  }
  const base = jobsSiteUrl();
  if (!base) throw new Error('SITE_URL is not set, so the link in the email would not work');
  const token = recovery.newToken();
  const data = { name: p.name || 'there', art_type: p.art_type || 'your artwork', continue_url: `${base}/order/resume/${token}`, site_name: settings.site_name };
  const unsubscribe = `${base}/unsubscribe?e=${encodeURIComponent(email)}&t=${require('../routes/privacy').unsubToken(email)}`;
  const html = renderEmailTemplate(settings.tmpl_abandoned_recovery_body, data).replace(/\n/g, '<br>') +
    `<br><br><small style="color:#777">You are getting this once because you started an order on ${escapeHtml(settings.site_name || 'our website')}. ` +
    `<a href="${escapeHtml(unsubscribe)}">Unsubscribe</a></small>`;
  const out = await mailer.sendMail({ to: email, subject: renderTemplate(settings.tmpl_abandoned_recovery_subject, data), html });
  if (!out || !out.sent) throw new Error('the email was not sent' + (out && out.error ? ': ' + out.error : ''));
  const now = Date.now();
  await mdb.collection('order_progress').updateOne(
    { _id: p._id },
    { $set: { reminder_sent: true, reminder_sent_at: new Date(now).toISOString(), last_reminder_at: new Date(now).toISOString(),
      resume_token_hash: recovery.hashToken(token), resume_expires_at: new Date(now + recovery.TOKEN_MS).toISOString() } }
  );
  return true;
}

// Runs periodically: reminds each person who saved progress and went quiet, at most once, then tidies up old saved answers. Best-effort and
// self-contained; a failure here never touches the request/response cycle of the live site.
async function runAbandonedRecoveryJob(nowMs) {
  const out = { sent: 0, skipped: 0, deleted: 0 };
  try {
    const settings = await db.getAllSettings();
    const mdb = await db.getDB();
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const iso = (t) => new Date(t).toISOString();

    // Tidy first, whether or not reminders are switched on: saved answers are not kept for ever.
    const a = await mdb.collection('order_progress').deleteMany({ converted: true, updated_at: { $lt: iso(now - recovery.CONVERTED_KEEP_MS) } });
    const b = await mdb.collection('order_progress').deleteMany({ updated_at: { $lt: iso(now - recovery.KEEP_MS) } });
    out.deleted = ((a && a.deletedCount) || 0) + ((b && b.deletedCount) || 0);

    if (settings.abandoned_recovery_enabled !== '1') return out;
    const delayMs = (parseFloat(settings.abandoned_recovery_delay_hours) || 2) * 3600 * 1000;
    const pending = await mdb.collection('order_progress').find({ converted: false, reminder_sent: false, updated_at: { $lte: iso(now - delayMs) } }).toArray();

    for (const p of pending) {
      if (out.sent >= recovery.MAX_PER_RUN) break;
      const state = recovery.stateOf(p, now, delayMs);
      if (state === 'expired' || state === 'cooldown') {
        await mdb.collection('order_progress').updateOne({ _id: p._id }, { $set: { reminder_sent: true, skipped: state } });
        out.skipped += 1;
        continue;
      }
      if (state !== 'send') continue;
      // Claim the row before emailing, so two runs at once can never send twice; give it back if the email fails.
      const claim = await mdb.collection('order_progress').updateOne({ _id: p._id, reminder_sent: false }, { $set: { reminder_sent: true } });
      if (!claim || claim.modifiedCount !== 1) continue;
      try {
        if (await sendAbandonedReminder(p, settings)) out.sent += 1; else out.skipped += 1;
      } catch (err) {
        console.error(`[abandoned-recovery] reminder failed for ${p.email}:`, err.message);
        await mdb.collection('order_progress').updateOne({ _id: p._id }, { $set: { reminder_sent: false } }).catch(() => {});
      }
    }
  } catch (err) {
    console.error('[abandoned-recovery] job run failed:', err.message);
  }
  return out;
}

// ---------- Gift reminders (birthday / anniversary / wedding) ----------
// The customer picks a date once; for a recurring occasion we always store
// the *next* upcoming occurrence (rolling the year forward as needed) so the
// scheduler's query never has to reason about "which year" itself.
function nextOccurrence(dateStr, recurring) {
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return dateStr;
  if (!recurring) return dateStr; // one-time event — keep the exact date the customer chose
  const today = new Date(new Date().toDateString());
  const thisYear = new Date(d);
  thisYear.setFullYear(today.getFullYear());
  if (thisYear < today) thisYear.setFullYear(today.getFullYear() + 1);
  return thisYear.toISOString().slice(0, 10);
}

// Shared by the daily job and the admin "Send Now" button.
async function sendGiftReminder(r, settings) {
  const orderUrl = `${jobsSiteUrl()}/order`;
  const data = {
    name: r.name || 'there', recipient_name: r.recipient_name, occasion: r.occasion,
    event_date: r.event_date, order_url: orderUrl, site_name: settings.site_name
  };

  if (r.email) {
    await mailer.sendMail({
      to: r.email,
      subject: renderTemplate(settings.tmpl_gift_reminder_subject, data),
      html: renderEmailTemplate(settings.tmpl_gift_reminder_body, data).replace(/\n/g, '<br>')
    });
  }
  const mdb = await db.getDB();
  if (r.recurring) {
    // Roll straight to next year and re-arm — a recurring reminder should
    // never need the customer to re-add it.
    const next = new Date(r.event_date + 'T00:00:00');
    next.setFullYear(next.getFullYear() + 1);
    await mdb.collection('gift_reminders').updateOne(
      { _id: r._id },
      { $set: { event_date: next.toISOString().slice(0, 10), reminder_sent: false } }
    );
  } else {
    await mdb.collection('gift_reminders').updateOne(
      { _id: r._id },
      { $set: { reminder_sent: true, reminder_sent_at: new Date().toISOString() } }
    );
  }
}

// Runs a few times a day rather than exactly at midnight — good enough for
// a "days before" reminder window and avoids relying on server timezone.
async function runGiftReminderJob() {
  try {
    const settings = await db.getAllSettings();
    const mdb = await db.getDB();
    const today = new Date(new Date().toDateString());
    const candidates = await mdb.collection('gift_reminders').find({ reminder_sent: false }).toArray();

    for (const r of candidates) {
      const eventDate = new Date(r.event_date + 'T00:00:00');
      if (isNaN(eventDate.getTime())) continue;
      const remindFrom = new Date(eventDate);
      remindFrom.setDate(remindFrom.getDate() - (r.remind_days_before || 7));
      if (today < remindFrom) continue;
      await sendGiftReminder(r, settings).catch(err =>
        console.error(`[gift-reminder] reminder failed for ${r.email}:`, err.message));
    }
  } catch (err) {
    console.error('[gift-reminder] job run failed:', err.message);
  }
}

module.exports = {
  jobsSiteUrl,
  sendAbandonedReminder,
  runAbandonedRecoveryJob,
  nextOccurrence,
  sendGiftReminder,
  runGiftReminderJob
};
