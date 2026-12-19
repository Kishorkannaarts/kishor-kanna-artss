// The backup file: a copy of everything important in the database, as one JSON file the owner downloads and keeps (Admin > Download Backup).
// This file decides WHAT goes in it and WHEN the Dashboard reminds the owner to save a new one. Nothing here talks to the web.

// Everything worth keeping if the database is ever lost: orders and what was paid for them, customers, vouchers, courses, and the website's own content.
// Left out on purpose: one-time login codes, the e-mail queue, the activity log and other records that are only useful for a few days.
const COLLECTIONS = [
  // orders, money and customers
  'orders', 'order_notes', 'payment_transactions', 'manual_payments', 'wallet_transactions', 'gift_vouchers', 'refund_requests', 'parcel_claims',
  'customers', 'addresses', 'referrals', 'leads', 'wishlist', 'gift_reminders', 'newsletter', 'email_optouts', 'data_requests', 'messages',
  // what the website shows
  'artworks', 'portfolio_items', 'services', 'videos', 'testimonials', 'coupons', 'offers', 'faqs', 'blocks', 'posts', 'gallery_photos', 'student_works',
  'instagram_gallery', 'blocked_dates', 'awards', 'timeline_milestones', 'studio_photos', 'category_cards', 'payment_config',
  // the academy
  'courses', 'course_batches', 'course_lessons', 'course_enrollments', 'course_reviews', 'course_certificates', 'course_attendance', 'course_waitlist'
];

// Fields that let someone sign in or reset a password. They are never written into the file.
const SECRETS = ['password_hash', 'reset_token_hash', 'reset_token', 'verify_token'];

const DUE_AFTER_DAYS = 7;        // the Dashboard asks for a new backup when the last one is this many days old (or there is none)

function stripSecrets(doc) {
  const x = Object.assign({}, doc);
  SECRETS.forEach((k) => { delete x[k]; });
  return x;
}

// Is a new backup due? lastBackupAt: when the last one was downloaded (a date written as text, or a Date); nowMs: the time now.
// Returns { due, never, days }: never = no backup was ever saved; days = whole days since the last one (null when never or when the clock is unknown).
function status(lastBackupAt, nowMs) {
  const t = (typeof lastBackupAt === 'string' && lastBackupAt) || lastBackupAt instanceof Date ? new Date(lastBackupAt).getTime() : NaN;
  if (!Number.isFinite(t)) return { due: true, never: true, days: null };
  if (!Number.isFinite(nowMs)) return { due: false, never: false, days: null };
  const days = Math.max(0, Math.floor((nowMs - t) / 86400000));
  return { due: days >= DUE_AFTER_DAYS, never: false, days };
}

// The whole file. db: the website's database helpers (find, normalize). o: { site (the shop's name), settings (all settings), now (ms) }.
// A collection that cannot be read is written as empty AND named in "problems", so a failed read can never pass for "nothing here".
async function build(db, o) {
  const opt = o || {};
  const out = { exported_at: new Date(Number.isFinite(opt.now) ? opt.now : Date.now()).toISOString(), site: opt.site || '', data: {}, problems: [] };
  for (const name of COLLECTIONS) {
    try {
      out.data[name] = db.normalize(await db.find(name, {}, { created_at: -1 })).map(stripSecrets);
    } catch (e) {
      out.data[name] = [];
      out.problems.push(name);
    }
  }
  out.data.settings = opt.settings || {};
  return out;
}

module.exports = { COLLECTIONS, SECRETS, DUE_AFTER_DAYS, stripSecrets, status, build };
