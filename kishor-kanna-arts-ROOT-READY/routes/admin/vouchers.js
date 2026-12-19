// Gift vouchers, owner side: check a payment and send the code, send it again, say a payment was not found, cancel a voucher, and switch the
// whole feature on or off. The money rules are in services/vouchers.js. Nothing here is automatic: a voucher only gets its code when the owner
// presses "Payment received", after checking the bank.
const db = require('../../db');
const mailer = require('../../mailer');
const audit = require('../../services/audit');
const vouchers = require('../../services/vouchers');
const { ah, csrfCheck, requireAdmin } = require('../../services/helpers');

const ID = /^[a-f0-9]{24}$/;
const FILTERS = { check: 'payment_submitted', unpaid: 'awaiting_payment', active: 'active', used: 'redeemed', cancelled: 'void' };
const RANK = { payment_submitted: 0, awaiting_payment: 1, active: 2, redeemed: 3, void: 4 };
const LABEL = { payment_submitted: 'Payment to check', awaiting_payment: 'Not paid yet', active: 'Ready', redeemed: 'Used', void: 'Cancelled' };
const BADGE = { payment_submitted: 'badge-new', awaiting_payment: 'badge-new', active: 'badge-ok', redeemed: 'badge-ok', void: 'badge-new' };
const siteBase = () => String(process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
const outcome = (r) => (r && r.sent ? 'sent' : (r && r.error ? 'failed' : 'skipped'));
const back = (res, notice, warn) => res.redirect('/admin/vouchers' + (notice ? '?notice=' + encodeURIComponent(notice) + (warn ? '&warn=1' : '') : ''));

// E-mails the voucher to the buyer (and to the person it is for, when the buyer asked for that). Never throws; the outcome is kept on the voucher.
async function sendVoucherEmails(v) {
  const settings = await db.getAllSettings();
  const ctx = { siteName: settings.site_name || 'our shop', redeemUrl: siteBase() ? siteBase() + '/gift-vouchers/redeem' : '' };
  const out = { buyer: 'skipped', recipient: 'none' };
  try { const m = vouchers.buyerEmail(v, ctx); out.buyer = outcome(await mailer.sendMail({ to: v.buyer_email, subject: m.subject, html: m.html })); }
  catch (e) { out.buyer = 'failed'; console.error('[vouchers] buyer e-mail failed:', e && e.message); }
  if (v.send_to_recipient && v.recipient_email) {
    try { const m = vouchers.recipientEmail(v, ctx); out.recipient = outcome(await mailer.sendMail({ to: v.recipient_email, subject: m.subject, html: m.html })); }
    catch (e) { out.recipient = 'failed'; console.error('[vouchers] recipient e-mail failed:', e && e.message); }
  }
  try {
    const at = new Date().toISOString();
    await (await db.getDB()).collection('gift_vouchers').updateOne({ _id: v._id }, { $set: { emails: out, emailed_at: at }, $push: { history: { at, action: 'emailed', by: 'system', note: 'buyer: ' + out.buyer + (out.recipient !== 'none' ? ', recipient: ' + out.recipient : '') } } });
  } catch (e) { console.error('[vouchers] could not note the e-mail result:', e && e.message); }
  return out;
}
const emailNote = (out) => (out.buyer === 'sent' ? 'The code was e-mailed to the buyer' + (out.recipient === 'sent' ? ' and to the person it is for.' : '.') + (out.recipient === 'failed' ? ' The e-mail to the person it is for did not go.' : '')
  : 'The voucher is ready, but the e-mail to the buyer did not go (' + (out.buyer === 'skipped' ? 'e-mail is not set up' : 'it failed') + '). The buyer can still see the code on their payment page. You can press "Send e-mail again" later.');

module.exports = function registerAdminVoucherRoutes(app) {
  app.get('/admin/vouchers', requireAdmin, ah(async (req, res) => {
    const asked = typeof req.query.show === 'string' ? req.query.show : '';
    const show = Object.prototype.hasOwnProperty.call(FILTERS, asked) ? asked : 'all';
    const filter = show === 'all' ? {} : { status: FILTERS[show] };
    const [rows, ...counts] = await Promise.all([
      db.find('gift_vouchers', filter, { created_at: -1 }, 300).then(db.normalize),
      ...Object.keys(FILTERS).map((k) => db.count('gift_vouchers', { status: FILTERS[k] }))
    ]);
    const nowMs = Date.now();
    const list = rows.sort((a, b) => (RANK[a.status] - RANK[b.status]) || String(b.created_at).localeCompare(String(a.created_at))).map((v) => Object.assign({}, v, {
      label: LABEL[v.status] || v.status, badge: BADGE[v.status] || 'badge-new', step: vouchers.nextStep(v, nowMs),
      expired: v.status === 'active' && String(v.expires_at || '') <= new Date(nowMs).toISOString(),
      emailProblem: v.status === 'active' && !!v.emails && v.emails.buyer !== 'sent',
      stuck: v.status === 'redeemed' && !v.credited_at
    }));
    const countOf = {}; Object.keys(FILTERS).forEach((k, i) => { countOf[k] = counts[i]; });
    res.render('admin/vouchers', {
      active: 'vouchers', vouchers: list, show, counts: countOf, enabled: (await db.getSetting('gift_vouchers')) === 'on', siteUrlSet: !!siteBase(), inr: vouchers.inr,
      notice: String(req.query.notice || '').slice(0, 400), noticeWarn: req.query.warn === '1'
    });
  }));

  // On / off for the whole feature (off = the customer pages say "page not found" and no menu link shows).
  app.post('/admin/vouchers/switch', requireAdmin, csrfCheck, ah(async (req, res) => {
    const on = req.body && req.body.on === '1';
    await db.setSetting('gift_vouchers', on ? 'on' : 'off');
    audit.log(req, 'vouchers.switch', 'setting', 'gift_vouchers', { on });
    back(res, on ? 'Gift vouchers are now ON. Customers can buy them from the Gift Vouchers page.' : 'Gift vouchers are now OFF. The page is hidden. Vouchers already sold still work.');
  }));

  // The owner checked the bank and the money is there: the voucher gets its code and the e-mail goes out.
  app.post('/admin/vouchers/:id/paid', requireAdmin, csrfCheck, ah(async (req, res) => {
    if (!ID.test(req.params.id)) return back(res, 'That voucher was not found.', true);
    const r = await vouchers.markPaid(req.params.id, req.session.adminUser, req.body && req.body.note);
    if (!r.ok) return back(res, r.reason === 'ALREADY_DONE' ? 'This voucher was already marked as paid. Nothing was changed.' : (r.reason === 'NOT_FOUND' ? 'That voucher was not found.' : 'The code could not be made. Please try again.'), true);
    audit.log(req, 'vouchers.paid', 'gift_voucher', req.params.id, { amount: r.voucher.amount });
    const out = await sendVoucherEmails(r.voucher);
    back(res, vouchers.inr(r.voucher.amount) + ' voucher is ready (' + r.voucher.code + '). ' + emailNote(out), out.buyer !== 'sent');
  }));

  app.post('/admin/vouchers/:id/resend', requireAdmin, csrfCheck, ah(async (req, res) => {
    if (!ID.test(req.params.id)) return back(res, 'That voucher was not found.', true);
    const v = await (await db.getDB()).collection('gift_vouchers').findOne({ _id: new db.ObjectId(req.params.id) });
    if (!v || v.status !== 'active') return back(res, 'Only a voucher that is ready can be e-mailed again.', true);
    const out = await sendVoucherEmails(v);
    audit.log(req, 'vouchers.resend', 'gift_voucher', req.params.id, out);
    back(res, emailNote(out), out.buyer !== 'sent');
  }));

  app.post('/admin/vouchers/:id/not-received', requireAdmin, csrfCheck, ah(async (req, res) => {
    if (!ID.test(req.params.id)) return back(res, 'That voucher was not found.', true);
    const r = await vouchers.notReceived(req.params.id, req.session.adminUser, req.body && req.body.note);
    if (!r.ok) return back(res, r.reason === 'REASON_REQUIRED' ? 'Please write what the buyer should check (for example: "amount was different").' : (r.reason === 'NOT_FOUND' ? 'That voucher was not found.' : 'This voucher is not waiting for a payment check any more.'), true);
    audit.log(req, 'vouchers.not-received', 'gift_voucher', req.params.id, {});
    back(res, 'The buyer will see that the payment was not found and can send the reference again.');
  }));

  app.post('/admin/vouchers/:id/void', requireAdmin, csrfCheck, ah(async (req, res) => {
    if (!ID.test(req.params.id)) return back(res, 'That voucher was not found.', true);
    const r = await vouchers.voidVoucher(req.params.id, req.session.adminUser, req.body && req.body.note);
    if (!r.ok) return back(res, r.reason === 'REASON_REQUIRED' ? 'Please write why you are cancelling this voucher.' : (r.reason === 'NOT_FOUND' ? 'That voucher was not found.' : 'This voucher can no longer be cancelled (it was already used or cancelled).'), true);
    audit.log(req, 'vouchers.void', 'gift_voucher', req.params.id, { amount: r.voucher.amount });
    back(res, 'The voucher was cancelled. If the buyer paid, please refund them yourself.');
  }));
};
