// [P1] Notification outbox. Emails are written to the database first, then sent by a worker
// with retry/backoff - so a provider hiccup never loses a message or blocks a webhook.
const db = require('../db');
const MAX_ATTEMPTS = 5;

// The mail library is needed only to SEND (processOutbox). Queueing an email just writes a row in the database, so it must
// never depend on that library: loading it at the top of this file made every "queue this email" call fail wherever the
// library could not be loaded (for example a machine where `npm ci` has not been run), and the customer was never told.
const mailer = () => require('../mailer');

async function enqueueMail({ to, subject, html, dedupeKey, kind }) {
  if (!to) return null;
  const mdb = await db.getDB();
  const doc = { channel: 'email', kind: kind || 'generic', to, subject, html, status: 'pending', attempts: 0,
    next_attempt_at: new Date().toISOString(), created_at: new Date().toISOString() };
  if (dedupeKey) doc.dedupe_key = dedupeKey;
  try { await mdb.collection('outbox').insertOne(doc); }
  catch (e) { if (e && e.code === 11000) return null; throw e; } // same event already queued
  return true;
}

async function processOutbox(limit) {
  const sender = mailer();   // loaded before any row is claimed, so a load problem can never leave a row stuck in 'sending'
  const mdb = await db.getDB();
  const col = mdb.collection('outbox');
  for (let i = 0; i < (limit || 20); i++) {
    const claimed = await col.findOneAndUpdate(
      { status: 'pending', next_attempt_at: { $lte: new Date().toISOString() } },
      { $set: { status: 'sending', claimed_at: new Date().toISOString() } },
      { sort: { next_attempt_at: 1 }, returnDocument: 'after' });
    const m = claimed && (claimed.value !== undefined ? claimed.value : claimed);
    if (!m || !m._id) break;
    const r = await sender.sendMail({ to: m.to, subject: m.subject, html: m.html });
    if (r && r.error) {
      const attempts = (m.attempts || 0) + 1;
      const backoffMin = Math.min(60, Math.pow(2, attempts)); // 2,4,8,16,32 min
      await col.updateOne({ _id: m._id }, { $set: attempts >= MAX_ATTEMPTS
        ? { status: 'failed', attempts, last_error: r.error }
        : { status: 'pending', attempts, last_error: r.error, next_attempt_at: new Date(Date.now() + backoffMin * 60000).toISOString() } });
    } else {
      await col.updateOne({ _id: m._id }, { $set: { status: r && r.skipped ? 'skipped' : 'sent', sent_at: new Date().toISOString() } });
    }
  }
  // Release rows stuck in 'sending' (e.g. server restarted mid-send) after 10 minutes.
  await col.updateMany({ status: 'sending', claimed_at: { $lt: new Date(Date.now() - 600000).toISOString() } }, { $set: { status: 'pending' } });
}
module.exports = { enqueueMail, processOutbox };
