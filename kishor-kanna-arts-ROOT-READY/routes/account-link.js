// [P1] Link past guest orders to an account ONLY after the account email is verified by a one-time code.
// Collision safe: orders already attached to any customer are never touched.
const crypto = require('crypto');
const db = require('../db');
const mailer = require('../mailer');
const { trackLimiter } = require('../services/limiters');
const { ah, csrfCheck, escapeHtml, requireCustomer } = require('../services/helpers');

const hash = (cid, code) => crypto.createHash('sha256').update(`${cid}:${code}:${process.env.SESSION_SECRET || 'dev'}`).digest('hex');
const unlinked = { $or: [{ customer_id: { $exists: false } }, { customer_id: null }, { customer_id: '' }] };
const guestFilter = (email) => ({ $and: [{ $expr: { $eq: [{ $toLower: { $ifNull: ['$email', ''] } }, email] } }, unlinked] });

module.exports = function registerAccountLinkRoutes(app) {
  const shell = (res, body) => res.type('html').send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link my orders</title></head><body style="font-family:system-ui;max-width:560px;margin:30px auto;padding:0 16px;line-height:1.5"><h1>Link my past orders</h1><p><a href="/account/dashboard">← Back to my account</a></p>${body}</body></html>`);
  const csrf = (res) => `<input type="hidden" name="_csrf" value="${res.locals.csrfToken}">`;

  app.get('/account/link-orders', requireCustomer, ah(async (req, res) => {
    const c = db.normalize(await db.findById('customers', req.session.customerId));
    if (!c) return res.redirect('/account/login');
    const mdb = await db.getDB();
    const n = await mdb.collection('orders').countDocuments(guestFilter(String(c.email).toLowerCase()));
    const msg = req.query.msg ? `<p><b>${escapeHtml(req.query.msg)}</b></p>` : '';
    if (!n) return shell(res, `${msg}<p>No unlinked guest orders were found for ${escapeHtml(c.email)}.</p>`);
    shell(res, `${msg}<p>We found <b>${n}</b> past order(s) placed as a guest with <b>${escapeHtml(c.email)}</b>. To protect your privacy we first verify this email.</p>
      <form method="POST" action="/account/link-orders/send">${csrf(res)}<button type="submit">Email me a verification code</button></form>
      <form method="POST" action="/account/link-orders/verify" style="margin-top:12px;">${csrf(res)}<input name="code" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required placeholder="6-digit code"> <button type="submit">Verify &amp; link</button></form>`);
  }));

  app.post('/account/link-orders/send', requireCustomer, trackLimiter, csrfCheck, ah(async (req, res) => {
    const c = db.normalize(await db.findById('customers', req.session.customerId));
    if (!c) return res.redirect('/account/login');
    const mdb = await db.getDB();
    const prev = await mdb.collection('link_otps').findOne({ customer_id: c.id });
    if (prev && Date.now() - new Date(prev.sent_at).getTime() < 60000) return res.redirect('/account/link-orders?msg=' + encodeURIComponent('Please wait a minute before requesting another code.'));
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await mdb.collection('link_otps').updateOne({ customer_id: c.id }, { $set: { customer_id: c.id, code_hash: hash(c.id, code), attempts: 0, sent_at: new Date().toISOString(), expires_at: new Date(Date.now() + 10 * 60000).toISOString() } }, { upsert: true });
    await mailer.sendMail({ to: c.email, subject: 'Your order-linking code', html: `<p>Your verification code is <b style="font-size:20px;letter-spacing:3px;">${code}</b>. It expires in 10 minutes. If you did not request it, ignore this email.</p>` });
    res.redirect('/account/link-orders?msg=' + encodeURIComponent('Code sent to your account email.'));
  }));

  app.post('/account/link-orders/verify', requireCustomer, trackLimiter, csrfCheck, ah(async (req, res) => {
    const c = db.normalize(await db.findById('customers', req.session.customerId));
    if (!c) return res.redirect('/account/login');
    const mdb = await db.getDB();
    const rec = await mdb.collection('link_otps').findOne({ customer_id: c.id });
    const back = (m) => res.redirect('/account/link-orders?msg=' + encodeURIComponent(m));
    if (!rec || new Date(rec.expires_at) < new Date()) return back('That code has expired. Request a new one.');
    if ((rec.attempts || 0) >= 5) return back('Too many attempts. Request a new code.');
    if (rec.code_hash !== hash(c.id, String(req.body.code || '').trim())) { await mdb.collection('link_otps').updateOne({ _id: rec._id }, { $inc: { attempts: 1 } }); return back('That code is not correct.'); }
    await mdb.collection('link_otps').deleteOne({ _id: rec._id });
    const email = String(c.email).toLowerCase();
    const r = await mdb.collection('orders').updateMany(guestFilter(email), { $set: { customer_id: c.id, linked_at: new Date().toISOString() } });
    await mdb.collection('customers').updateOne({ _id: new db.ObjectId(c.id) }, { $set: { email_verified: true, email_verified_at: new Date().toISOString() } });
    back(`Linked ${r.modifiedCount} order(s) to your account.`);
  }));
};
