// Admin: the payment verification queue. Every UPI payment submission waiting for a bank check, across all orders,
// plus the recent decisions (who decided, when, which amount). Approve/reject post to the per-order workflow routes.
const db = require('../../db');
const orderflow = require('../../services/orderflow');
const privateUpload = require('../../services/privateupload');
const { ah, requireAdmin } = require('../../services/helpers');

const money = (m) => '₹' + ((m || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

module.exports = function registerPaymentVerificationRoutes(app) {
  app.get('/admin/payment-verification', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const col = mdb.collection('manual_payments');
    const tab = req.query.tab === 'decided' ? 'decided' : 'pending';
    const rows = tab === 'pending'
      ? (await col.find({ status: 'awaiting' }).toArray()).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))   // oldest first
      : (await col.find({}).toArray()).filter(p => p.status !== 'awaiting')
          .sort((a, b) => String(b.verified_at || b.rejected_at || '').localeCompare(String(a.verified_at || a.rejected_at || ''))).slice(0, 100);
    const items = [];
    for (const p of rows) {
      const order = db.normalize(await db.findById('orders', p.order_id));
      items.push(Object.assign({}, p, {
        order, received: order ? await orderflow.receivedMinor(order) : 0, total: order ? orderflow.totalMinorOf(order) : 0,
        screenshot_link: privateUpload.signedScreenshotUrl(p.screenshot_url)
      }));
    }
    const pendingCount = tab === 'pending' ? items.length : await col.find({ status: 'awaiting' }).toArray().then(a => a.length);
    res.render('admin/payment-verification', { items, tab, pendingCount, money, ok: req.query.ok || '', err: req.query.err || '', csrfToken: res.locals.csrfToken });
  }));
};
module.exports.money = money;
