// [P0] Email one-time code gate for sensitive order-tracking actions (confirm / request changes).
const crypto = require('crypto');
const db = require('../db');
const mailer = require('../mailer');

const hash = (orderId, code) => crypto.createHash('sha256').update(`${orderId}:${code}:${process.env.SESSION_SECRET || 'dev'}`).digest('hex');
const maskEmail = (e) => { const [u, d] = String(e || '').split('@'); return u ? `${u.slice(0, 2)}${'*'.repeat(Math.max(1, u.length - 2))}@${d || ''}` : ''; };

function isVerified(req, orderCode) {
  const v = req.session && req.session.trackVerified;
  return !!(v && v[orderCode] && v[orderCode] > Date.now());
}

async function sendOtp(order, siteName) {
  const mdb = await db.getDB();
  const col = mdb.collection('track_otps');
  const prev = await col.findOne({ order_id: order.id });
  if (prev && prev.sent_at && Date.now() - new Date(prev.sent_at).getTime() < 60000) return { error: 'Please wait a minute before requesting another code.' };
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await col.updateOne({ order_id: order.id }, { $set: { order_id: order.id, code_hash: hash(order.id, code), attempts: 0,
    expires_at: new Date(Date.now() + 10 * 60000).toISOString(), sent_at: new Date().toISOString() } }, { upsert: true });
  const r = await mailer.sendMail({ to: order.email, subject: `Your verification code - ${order.order_code}`,
    html: `<p>Hi ${String(order.name || '').replace(/[<>&]/g, '')},</p><p>Your verification code is <b style="font-size:20px;letter-spacing:3px;">${code}</b>. It expires in 10 minutes.</p><p>If you didn't request this, you can ignore this email.</p><p>${siteName || ''}</p>` });
  return r && r.error ? { error: 'We could not send the email right now. Please try again shortly.' } : { ok: true };
}

async function verifyOtp(req, order, code) {
  const mdb = await db.getDB();
  const col = mdb.collection('track_otps');
  const rec = await col.findOne({ order_id: order.id });
  if (!rec || new Date(rec.expires_at) < new Date()) return { error: 'That code has expired. Please request a new one.' };
  if ((rec.attempts || 0) >= 5) return { error: 'Too many wrong attempts. Please request a new code.' };
  if (rec.code_hash !== hash(order.id, String(code || '').trim())) {
    await col.updateOne({ _id: rec._id }, { $inc: { attempts: 1 } });
    return { error: 'That code is not correct.' };
  }
  await col.deleteOne({ _id: rec._id });
  req.session.trackVerified = Object.assign({}, req.session.trackVerified, { [order.order_code]: Date.now() + 30 * 60000 });
  return { ok: true };
}
module.exports = { isVerified, sendOtp, verifyOtp, maskEmail };
