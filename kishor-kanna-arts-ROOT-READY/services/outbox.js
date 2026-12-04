// [P1] Notification outbox for BOTH channels (email + WhatsApp). Every message is written to the database first,
// then sent by a worker with retry/backoff, so a provider hiccup never loses a message or blocks a request.
//
// Honest statuses (a message is never shown as sent unless the provider's response says it accepted it):
//   pending    queued, waiting for the worker (or for the next retry)
//   sending    the worker is sending it right now
//   sent       the provider ACCEPTED it (email: Brevo/SMTP accepted; WhatsApp: Meta returned a message id)
//   delivered  WhatsApp only: Meta's webhook says it reached the phone
//   read       WhatsApp only: Meta's webhook says it was read
//   failed     gave up (permanent error, or out of retries); the admin can retry it
//   skipped    that channel is not configured, so nothing was sent
// The email and the WhatsApp message of one event share an event_id but are separate rows with separate statuses,
// so a WhatsApp failure can never stop the email.
const crypto = require('crypto');
const db = require('../db');
const mailer = require('../mailer');
const whatsapp = require('../whatsapp');
const MAX_ATTEMPTS = 5;

const newEventId = () => 'evt_' + crypto.randomBytes(6).toString('hex');
const nowIso = () => new Date().toISOString();
const RANK = { sent: 1, delivered: 2, read: 3 };

// Meta rejects template parameters with newlines, tabs or 4+ consecutive spaces.
const cleanParam = (v) => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 1000) || '-';

// Rate limits and server errors are worth retrying; client errors (bad number, template not approved) are not.
function isPermanentFailure(err) {
  if (!err) return false;
  if (err.permanent === true) return true;
  const s = err.status;
  if (s && s >= 400 && s < 500 && s !== 429 && s !== 408) {
    const transientMetaCodes = [130429, 131056, 131048, 80007, 4, 17, 613];
    return !(err.code && transientMetaCodes.indexOf(err.code) !== -1);
  }
  return false;
}

async function insert(doc, dedupeKey) {
  const mdb = await db.getDB();
  const row = Object.assign({ status: 'pending', attempts: 0, next_attempt_at: nowIso(), created_at: nowIso() }, doc);
  if (dedupeKey) row.dedupe_key = dedupeKey;
  try { await mdb.collection('outbox').insertOne(row); }
  catch (e) { if (e && e.code === 11000) return null; throw e; } // same event already queued
  return row;
}

async function enqueueMail({ to, subject, html, dedupeKey, kind, orderId, orderCode, event, eventId }) {
  if (!to) return null;
  return insert({ channel: 'email', kind: kind || event || 'generic', event: event || kind || 'generic', event_id: eventId || newEventId(),
    order_id: orderId ? String(orderId) : null, order_code: orderCode || null, to, subject, html }, dedupeKey);
}

async function enqueueWhatsApp({ to, template, params, language, dedupeKey, kind, orderId, orderCode, event, eventId }) {
  if (!to || !template) return null;
  return insert({ channel: 'whatsapp', kind: kind || event || 'generic', event: event || kind || 'generic', event_id: eventId || newEventId(),
    order_id: orderId ? String(orderId) : null, order_code: orderCode || null, to, template, language: language || 'en',
    params: (params || []).map(cleanParam) }, dedupeKey);
}

async function deliver(m) {
  if (m.channel === 'whatsapp') {
    if (!whatsapp.isConfigured()) return { skipped: true, reason: 'WhatsApp is not configured' };
    const r = await whatsapp.sendTemplate({ to: m.to, template: m.template, params: m.params, language: m.language });
    return { sent: true, providerId: r.id };
  }
  const r = await mailer.sendMail({ to: m.to, subject: m.subject, html: m.html });
  if (r && r.error) throw Object.assign(new Error(r.error), { permanent: !!r.permanent });
  if (r && r.skipped) return { skipped: true, reason: 'Email is not configured' };
  return { sent: true, providerId: (r && r.messageId) || null };
}

async function processOutbox(limit) {
  const mdb = await db.getDB();
  const col = mdb.collection('outbox');
  for (let i = 0; i < (limit || 20); i++) {
    const claimed = await col.findOneAndUpdate(
      { status: 'pending', next_attempt_at: { $lte: nowIso() } },
      { $set: { status: 'sending', claimed_at: nowIso() } },
      { sort: { next_attempt_at: 1 }, returnDocument: 'after' });
    const m = claimed && (claimed.value !== undefined ? claimed.value : claimed);
    if (!m || !m._id) break;
    const attempts = (m.attempts || 0) + 1;
    try {
      const r = await deliver(m);
      if (r.skipped) await col.updateOne({ _id: m._id }, { $set: { status: 'skipped', skip_reason: r.reason, attempts } });
      else await col.updateOne({ _id: m._id }, { $set: { status: 'sent', sent_at: nowIso(), provider_id: r.providerId || null, attempts }, $unset: { last_error: '', failed_at: '' } });
    } catch (err) {
      const permanent = isPermanentFailure(err);
      const giveUp = permanent || attempts >= MAX_ATTEMPTS;
      console.error(`[outbox] ${m.channel} ${m.event} to ${m.order_code || m.to} failed (attempt ${attempts}${permanent ? ', permanent' : ''}):`, err.message);
      const backoffMin = Math.min(60, Math.pow(2, attempts)); // 2,4,8,16,32 min
      await col.updateOne({ _id: m._id }, { $set: giveUp
        ? { status: 'failed', attempts, last_error: String(err.message).slice(0, 500), failed_at: nowIso(), permanent_failure: permanent }
        : { status: 'pending', attempts, last_error: String(err.message).slice(0, 500), next_attempt_at: new Date(Date.now() + backoffMin * 60000).toISOString() } });
    }
  }
  // Release rows stuck in 'sending' (e.g. server restarted mid-send) after 10 minutes.
  await col.updateMany({ status: 'sending', claimed_at: { $lt: new Date(Date.now() - 600000).toISOString() } }, { $set: { status: 'pending' } });
}

// Fire-and-forget nudge so a message goes out within seconds instead of waiting for the next minute tick.
function kick() { setImmediate(() => processOutbox(5).catch((e) => console.error('[outbox] kick failed:', e.message))); }

// Admin retry: puts a failed/skipped message back in the queue (attempts reset). Never touches sent messages.
async function retry(id) {
  if (!/^[a-f0-9]{24}$/i.test(String(id || ''))) return { error: 'Message not found.' };
  const mdb = await db.getDB();
  const r = await mdb.collection('outbox').updateOne({ _id: new db.ObjectId(id), status: { $in: ['failed', 'skipped'] } },
    { $set: { status: 'pending', attempts: 0, next_attempt_at: nowIso(), retried_at: nowIso() } });
  return r.matchedCount ? { ok: true } : { error: 'Only failed or skipped messages can be retried.' };
}

async function retryAllFailed() {
  const mdb = await db.getDB();
  const r = await mdb.collection('outbox').updateMany({ status: 'failed' }, { $set: { status: 'pending', attempts: 0, next_attempt_at: nowIso(), retried_at: nowIso() } });
  return { count: r.modifiedCount != null ? r.modifiedCount : r.matchedCount || 0 };
}

// WhatsApp delivery receipts (from Meta's webhook). Status only ever moves forward: sent < delivered < read.
// A 'failed' receipt always wins, because Meta is saying the message did not reach the phone.
async function applyWhatsAppStatus(providerId, status, errorText, timestampIso) {
  if (!providerId) return false;
  const mdb = await db.getDB();
  const col = mdb.collection('outbox');
  const row = await col.findOne({ channel: 'whatsapp', provider_id: providerId });
  if (!row) return false;
  if (status === 'failed') {
    await col.updateOne({ _id: row._id }, { $set: { status: 'failed', last_error: String(errorText || 'Meta reported the message as failed').slice(0, 500), failed_at: timestampIso || nowIso(), permanent_failure: true } });
    return true;
  }
  if (!RANK[status]) return false;                       // 'sent' (accepted) maps to our own 'sent'
  const cur = RANK[row.status] || 0;
  if (RANK[status] <= cur) return true;                  // out-of-order or repeated receipt: ignore
  const set = { status };
  set[status + '_at'] = timestampIso || nowIso();
  await col.updateOne({ _id: row._id }, { $set: set });
  return true;
}

// One row per event with the email and WhatsApp side by side (for the admin Notifications page).
function groupByEvent(rows) {
  const map = new Map();
  rows.forEach((r) => {
    const key = r.event_id || String(r._id);
    if (!map.has(key)) map.set(key, { eventId: key, event: r.event || r.kind, orderCode: r.order_code, createdAt: r.created_at, email: null, whatsapp: null });
    const g = map.get(key);
    g[r.channel === 'whatsapp' ? 'whatsapp' : 'email'] = Object.assign({}, r, { id: String(r._id) });
    if (r.created_at < g.createdAt) g.createdAt = r.created_at;
  });
  return Array.from(map.values()).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

async function listEvents({ orderCode, onlyProblems, limit }) {
  const mdb = await db.getDB();
  const q = {};
  if (orderCode) q.order_code = orderCode;
  if (onlyProblems) q.status = { $in: ['failed', 'skipped'] };
  const rows = await mdb.collection('outbox').find(q).sort({ created_at: -1 }).limit(limit || 300).toArray();
  return groupByEvent(rows);
}

async function failedCount() {
  const mdb = await db.getDB();
  return mdb.collection('outbox').countDocuments({ status: 'failed' });
}

module.exports = { enqueueMail, enqueueWhatsApp, processOutbox, kick, retry, retryAllFailed, applyWhatsAppStatus, groupByEvent, listEvents, failedCount, isPermanentFailure, newEventId, cleanParam };
