// Loads everything the Dashboard counts, in one place, so the Dashboard page and the morning summary e-mail always show the same numbers.
// (The counting rules themselves are in services/dashboard.js.)
const db = require('../db');
const dashboard = require('./dashboard');
const pricing = require('./pricing');
const { ORDER_STATUSES } = require('./helpers');

// now: a Date. pricingCfg: the shop's delivery-time settings (so late parcels can be found); the website page passes the one it already has.
// Returns { d, shop }: d is the Dashboard (see dashboard.buildDashboard), shop is the "shop at a glance" row.
async function load(now, pricingCfg) {
  const today = dashboard.istDay(now);
  // A side collection that fails to load must not take the whole Dashboard down: that number just shows 0.
  const safe = (p, fallback) => Promise.resolve(p).catch((e) => { console.error('[dashboard] could not load a number:', e && e.message); return fallback; });

  const [orders, ledgerRows, pendingPayments, unreadMessages, pendingReviews, pendingGallery, refundRequests, parcelClaims, failedEmails,
    artworks, customers, subscribers, leads, walletRows, offer, coupons, pendingVouchers, lastBackupAt] = await Promise.all([
    db.find('orders', {}, { created_at: -1 }).then(db.normalize),
    safe(db.find('payment_transactions', {}, { created_at: 1 }, 0, { order_id: 1, type: 1, amount_minor: 1, created_at: 1 }), []),
    safe(db.count('manual_payments', { status: 'awaiting' }), 0),                       // UPI payments waiting for your bank check
    safe(db.count('messages', { read: false }), 0),
    safe(db.count('testimonials', { approved: false }), 0),
    safe(db.count('gallery_photos', { approved: false }), 0),
    safe(db.count('refund_requests', { status: { $in: ['requested', 'approved'] } }), 0),
    safe(db.count('parcel_claims', { status: 'open' }), 0),
    safe(db.count('outbox', { status: 'failed' }), 0),
    safe(db.count('artworks'), 0),
    safe(db.count('customers'), 0),
    safe(db.count('newsletter'), 0),
    safe(db.find('leads', { status: { $nin: ['converted', 'lost'] } }, { follow_up_date: 1 }, 500, { follow_up_date: 1 }), []),
    safe(db.find('customers', { wallet_balance: { $gt: 0 } }, { created_at: -1 }, 0, { wallet_balance: 1 }), []),
    safe(db.findOne('offers', { active: true }, { created_at: -1 }), null),
    safe(db.find('coupons', {}, { created_at: -1 }), []),
    safe(db.count('gift_vouchers', { status: 'payment_submitted' }), 0),              // gift voucher payments waiting for your bank check
    safe(db.getSetting('last_backup_at'), '')                                          // when a backup was last saved (services/backup.js)
  ]);

  const extra = {
    pendingPayments, pendingVouchers, unreadMessages, pendingReviews, pendingGallery, failedEmails, lastBackupAt,
    refundWork: refundRequests + parcelClaims,
    leadsDue: leads.filter((l) => l.follow_up_date && dashboard.dayOnly(l.follow_up_date) && dashboard.dayOnly(l.follow_up_date) <= today).length
  };
  // rangeOf: the delivery days you typed for each customer's country group, so the Dashboard can tell which sent parcels are late.
  const d = dashboard.buildDashboard({ now, orders, ledgerRows, statuses: ORDER_STATUSES, extra, rangeOf: (o) => pricing.deliveryRange(pricingCfg, o.country) });

  // The "shop at a glance" row: things that are not tasks, but you want to know. Each one links to where you change it.
  const liveCoupons = coupons.filter((c) => c.active && (!c.expires_at || dashboard.dayOnly(c.expires_at) >= today) && (!c.max_uses || (c.used_count || 0) < c.max_uses)).length;
  const shop = {
    artworks, customers, subscribers, liveCoupons,
    walletOwed: Math.round(walletRows.reduce((sum, c) => sum + (parseFloat(c.wallet_balance) || 0), 0) * 100) / 100,
    offerTitle: offer ? String(offer.title || 'Live offer') : ''
  };
  return { d, shop };
}

module.exports = { load };
