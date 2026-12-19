// [P1] Customer privacy: marketing consent, one-click unsubscribe, data export and deletion requests.
const crypto = require('crypto');
const db = require('../db');
const { ah, csrfCheck, escapeHtml, requireCustomer } = require('../services/helpers');
const photoVault = require('../services/photo-vault');       // customer photos are private (see the top of that file)
const photoRequests = require('../services/photo-requests'); // "delete my photos": the customer asks, the owner deletes

const secret = () => process.env.SESSION_SECRET || 'dev-only-secret';
const unsubToken = (email) => crypto.createHmac('sha256', secret()).update(String(email).toLowerCase()).digest('hex').slice(0, 32);
const unsubUrl = (base, email) => `${base}/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubToken(email)}`;

module.exports = function registerPrivacyRoutes(app) {

  app.get('/unsubscribe', ah(async (req, res) => {
    const email = String(req.query.e || '').toLowerCase().trim();
    const ok = email && crypto.timingSafeEqual(Buffer.from(unsubToken(email)), Buffer.from(String(req.query.t || '').padEnd(32, '_').slice(0, 32)));
    if (!ok) return res.status(400).type('text/plain').send('This unsubscribe link is not valid.');
    const mdb = await db.getDB();
    await mdb.collection('email_optouts').updateOne({ email }, { $set: { email, at: new Date().toISOString() } }, { upsert: true });
    await mdb.collection('customers').updateMany({ email }, { $set: { marketing_opt_in: false } });
    res.type('text/plain').send('You have been unsubscribed from promotional emails. Order updates will still be sent.');
  }));

  app.get('/account/privacy', requireCustomer, ah(async (req, res) => {
    const c = db.normalize(await db.findById('customers', req.session.customerId));
    if (!c) return res.redirect('/account/login');
    const mdb = await db.getDB();
    const pending = await mdb.collection('data_requests').findOne({ customer_id: c.id, status: 'open' });
    // The photos this customer sent us (or we made for them), one line per order that still has photos or had them deleted. Private: the browser keeps no copy.
    const mine = db.normalize(await mdb.collection('orders').find({ customer_id: String(req.session.customerId) }).sort({ created_at: -1 }).limit(100).toArray());
    const rows = mine.map((o) => ({ o, st: photoVault.deleteState(o) })).filter((r) => r.st.state !== 'none');
    const photoNote = { asked: photoRequests.WORDS.asked, already: photoRequests.WORDS.already, done: photoRequests.WORDS.done, none: photoRequests.WORDS.none }[String(req.query.photos || '')] || '';
    const photoHtml = rows.length ? `<hr><h2 style="font-size:1.1rem;">My photos</h2>
<p>The photos you send us are private. Only we can see them, and we use them only to make your artwork. You can ask us to delete them. If your artwork is still being made we may finish it first, because we need your photo to make it.</p>
${photoNote ? `<p style="background:#eef7ee;border:1px solid #b9dcb9;border-radius:8px;padding:8px 12px;">${escapeHtml(photoNote)}</p>` : ''}
<ul style="list-style:none;padding:0;">${rows.map(({ o, st }) => `<li style="margin:10px 0;padding:10px 12px;border:1px solid #ddd;border-radius:8px;"><b>${escapeHtml(o.order_code)}</b> · ${escapeHtml(o.art_type || '')}<br>${
      st.state === 'can' ? `<form method="POST" action="/account/photos/delete-request" style="margin-top:6px;"><input type="hidden" name="_csrf" value="${res.locals.csrfToken}"><input type="hidden" name="order_id" value="${escapeHtml(o.id)}"><button type="submit">Ask us to delete the photos of this order</button></form>`
      : st.state === 'requested' ? '✓ We have your request. We will email you when the photos are deleted.' : '✓ The photos were deleted.'}</li>`).join('')}</ul>` : '';
    res.set('Cache-Control', 'private, no-store');
    res.type('html').send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy</title></head><body style="font-family:system-ui;max-width:560px;margin:30px auto;padding:0 16px;line-height:1.5">
<h1>Privacy &amp; data</h1><p><a href="/account/dashboard">← Back to my account</a></p>
<form method="POST" action="/account/privacy/consent"><input type="hidden" name="_csrf" value="${res.locals.csrfToken}">
<label><input type="checkbox" name="marketing_opt_in" value="1" ${c.marketing_opt_in ? 'checked' : ''}> Send me offers and updates by email (optional). Order updates are always sent.</label>
<p><button type="submit">Save preference</button></p></form><hr>
<p><a href="/account/export">Download my data (JSON)</a></p><p><a href="/account/link-orders">Link my past guest orders</a></p><hr>
<form method="POST" action="/account/delete-request"><input type="hidden" name="_csrf" value="${res.locals.csrfToken}">
<p>Request deletion of my personal data. Records we must keep for tax/legal reasons (invoices, payments) are retained but not used for marketing.</p>
<button type="submit" ${pending ? 'disabled' : ''}>${pending ? 'Deletion request received' : 'Request deletion'}</button></form>${photoHtml}</body></html>`);
  }));

  // "Delete the photos of this order": asks the owner (services/photo-requests.js). Only the logged-in customer's own orders.
  app.post('/account/photos/delete-request', requireCustomer, csrfCheck, ah(async (req, res) => {
    const id = typeof req.body.order_id === 'string' ? req.body.order_id.slice(0, 40) : '';
    const order = id ? db.normalize(await db.findById('orders', id)) : null;     // findById answers null for anything that is not a real order id
    let answer = 'none';
    if (order && String(order.customer_id) === String(req.session.customerId)) answer = await photoRequests.ask(order);
    res.redirect('/account/privacy?photos=' + answer);
  }));

  app.post('/account/privacy/consent', requireCustomer, csrfCheck, ah(async (req, res) => {
    const on = req.body.marketing_opt_in === '1';
    const c = db.normalize(await db.findById('customers', req.session.customerId));
    await db.updateById('customers', req.session.customerId, { marketing_opt_in: on, marketing_consent_at: new Date().toISOString() });
    const mdb = await db.getDB();
    if (c && c.email) {
      if (on) await mdb.collection('email_optouts').deleteOne({ email: c.email.toLowerCase() });
      else await mdb.collection('email_optouts').updateOne({ email: c.email.toLowerCase() }, { $set: { email: c.email.toLowerCase(), at: new Date().toISOString() } }, { upsert: true });
    }
    res.redirect('/account/privacy');
  }));

  app.get('/account/export', requireCustomer, ah(async (req, res) => {
    const c = await db.findById('customers', req.session.customerId);
    if (!c) return res.redirect('/account/login');
    const mdb = await db.getDB();
    // Their photos are private; in the file they are addresses that open for them (services/photo-vault.js)
    const orders = (await mdb.collection('orders').find({ customer_id: String(req.session.customerId) }).toArray()).map((o) => photoVault.withSignedPhotos(o));
    const { password, password_hash, reset_token, reset_token_hash, ...profile } = c; // never export credentials
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename=my-data.json');
    res.send(JSON.stringify({ exported_at: new Date().toISOString(), profile, orders }, null, 2));
  }));

  app.post('/account/delete-request', requireCustomer, csrfCheck, ah(async (req, res) => {
    const mdb = await db.getDB();
    const exists = await mdb.collection('data_requests').findOne({ customer_id: String(req.session.customerId), status: 'open' });
    if (!exists) await mdb.collection('data_requests').insertOne({ customer_id: String(req.session.customerId), type: 'deletion', status: 'open', created_at: new Date().toISOString() });
    res.redirect('/account/privacy');
  }));
};
module.exports.unsubUrl = unsubUrl;
module.exports.unsubToken = unsubToken;
