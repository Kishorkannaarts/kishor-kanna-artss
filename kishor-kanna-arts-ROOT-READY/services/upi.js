// Manual UPI payment configuration: pure, dependency-free helpers (unit-testable without a database).
// All money is handled in MINOR units (paise) as integers, matching services/ledger.js.

const UPI_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,255}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
const IFSC_RE = /\b[A-Za-z]{4}0[A-Za-z0-9]{6}\b/;
const BANK_ACCOUNT_RE = /(a\/c|acct?\.?|account)\s*(no\.?|number|num|#)?\s*[:\-]?\s*\d{9,18}/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const DEFAULTS = {
  upi_id: '',
  payee_name: 'Kishor Kanna Arts',
  qr_url: '',
  qr_mode: 'dynamic',        // 'dynamic' = a QR made for each payment with the amount and order ID already filled in; 'static' = the admin's own uploaded QR image
  advance_mode: 'percent',   // 'percent' | 'fixed'
  advance_percent: 50,       // used when advance_mode === 'percent' (default only until admin changes it)
  advance_fixed_minor: 0,    // used when advance_mode === 'fixed'
  instructions: 'Pay the exact amount shown using the QR code or UPI ID. Use your Order ID as the payment note. After paying, submit the UTR / reference number and a screenshot on your order page.',
  contact_phone: '',
  contact_email: '',
  original_hold_hours: 48,   // hours a ready-made original stays reserved for a customer who was sent payment details (1 to 720)
  notify_events: {}          // { event: true|false } overrides; empty = built-in defaults (see messages.js)
};

const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/\r\n/g, '\n').trim().slice(0, max);

function isValidUpiId(v) { return UPI_ID_RE.test(String(v || '').trim()); }

// True when the text looks like bank-account details, which must never be shown publicly.
function looksLikeBankDetails(text) {
  const t = String(text || '');
  return IFSC_RE.test(t) || BANK_ACCOUNT_RE.test(t);
}

// Validates admin form input. Returns { errors: [], value: <normalised config> }.
// Blank UPI ID is allowed (admin enters it later) but the config is then "not ready".
function normalizeConfig(input) {
  const b = input || {};
  const errors = [];
  const value = Object.assign({}, DEFAULTS);

  value.upi_id = clean(b.upi_id, 100).toLowerCase();
  if (value.upi_id && !isValidUpiId(value.upi_id)) errors.push('UPI ID looks wrong. It should look like name@bank (for example kishor@okhdfcbank).');

  value.payee_name = clean(b.payee_name, 60) || DEFAULTS.payee_name;
  value.qr_mode = b.qr_mode === 'static' ? 'static' : 'dynamic';

  value.advance_mode = b.advance_mode === 'fixed' ? 'fixed' : 'percent';
  if (value.advance_mode === 'percent') {
    const pct = parseFloat(String(b.advance_percent == null ? '' : b.advance_percent).replace(/[^0-9.]/g, ''));
    if (!(pct > 0 && pct <= 100)) errors.push('Advance percentage must be more than 0 and at most 100.');
    else value.advance_percent = Math.round(pct * 100) / 100; // up to 2 decimals
  } else {
    const rupees = parseFloat(String(b.advance_fixed == null ? '' : b.advance_fixed).replace(/[^0-9.]/g, ''));
    if (!(rupees > 0)) errors.push('Fixed advance amount must be more than 0.');
    else value.advance_fixed_minor = Math.round(rupees * 100);
  }

  if (b.notify_form) {
    value.notify_events = {};
    require('./messages').EVENTS.forEach(function (ev) { value.notify_events[ev] = b['notify_' + ev] === '1' || b['notify_' + ev] === 'on'; });
  }
  // How long an original artwork is held for the customer after the order is confirmed. Blank = the default.
  const holdRaw = String(b.original_hold_hours == null ? '' : b.original_hold_hours).trim();
  if (holdRaw) {
    const hold = Number(holdRaw);
    if (!(Number.isInteger(hold) && hold >= 1 && hold <= 720)) errors.push('Reservation time for original artworks must be a whole number of hours, from 1 to 720.');
    else value.original_hold_hours = hold;
  }
  value.instructions = clean(b.instructions, 1500) || DEFAULTS.instructions;
  value.contact_phone = clean(b.contact_phone, 30);
  value.contact_email = clean(b.contact_email, 120);
  if (value.contact_phone && value.contact_phone.replace(/\D/g, '').length < 8) errors.push('Contact phone number looks too short.');
  if (value.contact_email && !EMAIL_RE.test(value.contact_email)) errors.push('Contact email looks wrong.');

  [['Payment instructions', value.instructions], ['Payee name', value.payee_name]].forEach(function (f) {
    if (looksLikeBankDetails(f[1])) errors.push(f[0] + ' seems to contain bank account details. Bank details must not be shown to customers. Use the UPI ID or QR code only.');
  });

  return { errors, value };
}

// Advance due for an order total. Never exceeds the total and never below 1 paisa when total > 0.
function computeAdvanceMinor(totalMinor, cfg) {
  const total = Math.max(0, Math.round(totalMinor || 0));
  if (!total) return 0;
  const c = Object.assign({}, DEFAULTS, cfg || {});
  let adv;
  if (c.advance_mode === 'fixed') adv = Math.round(c.advance_fixed_minor || 0);
  else adv = Math.round(total * Math.round((c.advance_percent || 0) * 100) / 10000);
  return Math.min(total, Math.max(1, adv));
}

// Outstanding balance = order total minus VERIFIED payments (never negative; overpayment is handled separately).
function computeBalanceMinor(totalMinor, verifiedPaidMinor) {
  return Math.max(0, Math.round(totalMinor || 0) - Math.round(verifiedPaidMinor || 0));
}

function isReady(cfg) { return !!(cfg && isValidUpiId(cfg.upi_id) && cfg.payee_name); }

// upi://pay deep link (customer taps to open their UPI app). Amount is in paise.
function buildUpiUri({ upiId, payeeName, amountMinor, orderCode }) {
  const q = new URLSearchParams();
  q.set('pa', upiId);
  q.set('pn', payeeName || '');
  if (amountMinor > 0) q.set('am', (amountMinor / 100).toFixed(2));
  q.set('cu', 'INR');
  if (orderCode) q.set('tn', orderCode);
  return 'upi://pay?' + q.toString().replace(/\+/g, '%20');
}

// On an iPhone there is no list of UPI apps to choose from (Android shows one by itself for a upi:// link), so the payment pages offer the
// three most used apps by name. Each app opens from its own address; everything after the "?" is the same payment (UPI ID, amount, order ID)
// as in the QR code. [] for anything that is not a UPI payment link.
const IOS_APPS = [
  { id: 'gpay', name: 'Google Pay', prefix: 'tez://upi/pay?' },
  { id: 'phonepe', name: 'PhonePe', prefix: 'phonepe://pay?' },
  { id: 'paytm', name: 'Paytm', prefix: 'paytmmp://pay?' }
];
function appLinks(upiUri) {
  const m = /^upi:\/\/pay\?(.+)$/.exec(String(upiUri || ''));
  return m ? IOS_APPS.map((a) => ({ id: a.id, name: a.name, href: a.prefix + m[1] })) : [];
}

// Only what a customer needs on their own payment page. Never includes anything else from the config.
function publicPaymentInfo(cfg) {
  if (!isReady(cfg)) return null;
  return { upi_id: cfg.upi_id, payee_name: cfg.payee_name, qr_url: cfg.qr_url || '', qr_mode: cfg.qr_mode === 'static' ? 'static' : 'dynamic', instructions: cfg.instructions,
    contact_phone: cfg.contact_phone || '', contact_email: cfg.contact_email || '' };
}

// The text inside the QR code for one payment: a UPI payment link with the amount and the order ID already filled in, so the customer
// only scans and pays (nothing to type, no wrong amounts). '' when the admin chose to show their own uploaded QR image instead.
function paymentQrText(info, amountMinor, orderCode) {
  if (!info || !info.upi_id || !(amountMinor > 0)) return '';
  if (info.qr_mode === 'static' && info.qr_url) return '';
  return buildUpiUri({ upiId: info.upi_id, payeeName: info.payee_name, amountMinor, orderCode });
}

// Masks a UPI ID for audit logs: ki***@okhdfcbank
function maskUpi(id) {
  const s = String(id || '');
  const at = s.indexOf('@');
  if (at < 1) return s ? '***' : '';
  return s.slice(0, Math.min(2, at)) + '***' + s.slice(at);
}

module.exports = { DEFAULTS, isValidUpiId, looksLikeBankDetails, normalizeConfig, computeAdvanceMinor, computeBalanceMinor, isReady, buildUpiUri, appLinks, publicPaymentInfo, paymentQrText, maskUpi };
