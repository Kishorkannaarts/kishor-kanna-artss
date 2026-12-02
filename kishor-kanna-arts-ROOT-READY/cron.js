// Background jobs: abandoned-order recovery and gift reminders
const db = require('../db');
const mailer = require('../mailer');
const { renderTemplate } = require('../services/helpers');


// ---------- Abandoned order recovery scheduler ----------
// Same SITE_URL-or-request-host pattern used per-request in res.locals.siteUrl
// above, but this runs outside any request, so it falls back to just the env
// var (no req.protocol/req.get('host') to read from).
function jobsSiteUrl() {
  return (process.env.SITE_URL || '').replace(/\/$/, '');
}

// Sends one reminder for a single saved order_progress row and marks it sent.
// Shared by the scheduler loop and the admin "Send Now" button.
async function sendAbandonedReminder(p, settings) {
  const continueUrl = `${jobsSiteUrl()}/order?` + new URLSearchParams({
    name: p.name || '', phone: p.phone || '', email: p.email || '',
    art_type: p.art_type || '', size: p.size || '',
    frame: p.frame || '', faces: p.faces_count || '', country: p.country || '', occasion: p.occasion || '',
    city: p.city || '', state: p.state || '', pincode: p.pincode || ''
  }).toString();
  const data = { name: p.name || 'there', art_type: p.art_type || 'your artwork', continue_url: continueUrl, site_name: settings.site_name };

  if (p.email) {
    await mailer.sendMail({
      to: p.email,
      subject: renderTemplate(settings.tmpl_abandoned_recovery_subject, data),
      html: renderTemplate(settings.tmpl_abandoned_recovery_body, data).replace(/\n/g, '<br>')
    });
  }
  const mdb = await db.getDB();
  await mdb.collection('order_progress').updateOne(
    { _id: p._id },
    { $set: { reminder_sent: true, reminder_sent_at: new Date().toISOString() } }
  );
}

// Runs periodically: finds everyone who saved progress, never converted to a
// real order, and has gone quiet past the configured delay — then reminds
// them once. Best-effort and self-contained; a failure here never touches
// the request/response cycle of the live site.
async function runAbandonedRecoveryJob() {
  try {
    const settings = await db.getAllSettings();
    if (settings.abandoned_recovery_enabled !== '1') return;
    const delayHours = parseFloat(settings.abandoned_recovery_delay_hours) || 2;
    const cutoff = new Date(Date.now() - delayHours * 60 * 60 * 1000).toISOString();

    const mdb = await db.getDB();
    const pending = await mdb.collection('order_progress').find({
      converted: false,
      reminder_sent: false,
      updated_at: { $lte: cutoff }
    }).toArray();

    const optouts = new Set((await mdb.collection('email_optouts').find({}).project({ email: 1 }).toArray()).map(o => o.email));
    for (const p of pending) {
      // [P1] Promotional follow-up stops immediately on opt-out.
      if (p.email && optouts.has(String(p.email).toLowerCase())) { await mdb.collection('order_progress').updateOne({ _id: p._id }, { $set: { reminder_sent: true, skipped_optout: true } }); continue; }
      await sendAbandonedReminder(p, settings).catch(err =>
        console.error(`[abandoned-recovery] reminder failed for ${p.email}:`, err.message));
    }
  } catch (err) {
    console.error('[abandoned-recovery] job run failed:', err.message);
  }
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
      html: renderTemplate(settings.tmpl_gift_reminder_body, data).replace(/\n/g, '<br>')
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
