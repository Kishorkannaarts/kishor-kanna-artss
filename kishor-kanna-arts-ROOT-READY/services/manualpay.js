// Manual UPI payment rules: pure, dependency-free helpers (unit-testable without a database).
// All money is in MINOR units (paise) as integers, matching services/upi.js and services/ledger.js.

const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const STAGES = ['advance', 'balance'];

// UPI UTR / bank reference: letters and digits only, 8-22 characters (a normal UPI UTR is 12 digits).
// Spaces and dashes the customer may type are removed. Returns '' when it cannot be valid.
function normalizeUtr(raw) {
  const s = String(raw == null ? '' : raw).replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{8,22}$/.test(s) ? s : '';
}

// The real image type from the file signature (never from the browser-supplied MIME type).
// Payment screenshots may be JPEG, PNG or WebP only.
function sniffImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

// Returns an error message, or null when the screenshot is acceptable.
function validateScreenshot(file) {
  if (!file || !file.buffer || !file.buffer.length) return 'Please upload a screenshot of your payment.';
  if (file.buffer.length > MAX_SCREENSHOT_BYTES) return 'The screenshot is too large. Please upload an image under 5 MB.';
  if (!sniffImageType(file.buffer)) return 'The screenshot must be a JPG, PNG or WebP image.';
  return null;
}

// The order total in paise. An admin-set total wins; otherwise the price the customer saw at checkout.
function orderTotalMinor(order) {
  if (!order) return 0;
  if (Number.isFinite(order.order_total_minor) && order.order_total_minor > 0) return Math.round(order.order_total_minor);
  const n = parseFloat(String(order.estimated_price == null ? '' : order.estimated_price).replace(/[^0-9.]/g, ''));
  return n > 0 ? Math.round(n * 100) : 0;
}

// Sum of APPROVED payments (never pending or rejected ones), optionally for one stage.
function verifiedPaidMinor(payments, stage) {
  return (payments || []).reduce(function (sum, p) {
    if (p.status !== 'approved') return sum;
    if (stage && p.stage !== stage) return sum;
    return sum + (p.verified_minor || 0);
  }, 0);
}

// Where a stage stands: due, verified so far, still outstanding, any overpayment, and whether it is complete.
function stageStatus(payments, stage, dueMinor) {
  const due = Math.max(0, Math.round(dueMinor || 0));
  const paid = verifiedPaidMinor(payments, stage);
  const awaiting = (payments || []).some(function (p) { return p.stage === stage && p.status === 'awaiting_verification'; });
  return {
    dueMinor: due, paidMinor: paid,
    outstandingMinor: Math.max(0, due - paid),
    overpaidMinor: Math.max(0, paid - due),
    complete: due > 0 && paid >= due,
    awaitingVerification: awaiting
  };
}

// How a verified amount compares with what was asked for.
function classifyAmount(verifiedMinor, expectedMinor) {
  if (verifiedMinor === expectedMinor) return 'exact';
  return verifiedMinor < expectedMinor ? 'short' : 'over';
}

// Parses what the admin typed as the amount actually seen in the bank (rupees) into paise. 0 = invalid.
function parseRupeesToMinor(raw) {
  const s = String(raw == null ? '' : raw).replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return 0;
  return Math.round(parseFloat(s) * 100);
}

// Which stage is open for the customer right now (null = nothing to pay).
function openStage(order) {
  if (!order) return null;
  if (order.balance_due_minor > 0 && !order.balance_paid) return 'balance';
  if (order.advance_due_minor > 0 && !order.advance_paid) return 'advance';
  return null;
}

// Fully paid = verified money (net of refunds) covers the whole order total.
function isFullyPaid(totalMinor, netPaidMinor) {
  return totalMinor > 0 && netPaidMinor >= totalMinor;
}

// Why an order may not be dispatched for PAYMENT reasons (null = OK). Orders created before the manual
// UPI flow (no pay_flow marker) keep their historical behaviour so old records are never blocked retroactively.
function paymentBlocked(order, netPaidMinor) {
  if (!order || order.pay_flow !== 'manual_upi') return null;
  const total = orderTotalMinor(order);
  if (!total) return 'the order total has not been set';
  if (isFullyPaid(total, netPaidMinor)) return null;
  const left = total - netPaidMinor;
  return 'full payment is not verified yet (\u20B9' + (left / 100).toLocaleString('en-IN') + ' still to be verified)';
}

module.exports = { MAX_SCREENSHOT_BYTES, STAGES, normalizeUtr, sniffImageType, validateScreenshot, orderTotalMinor,
  verifiedPaidMinor, stageStatus, classifyAmount, parseRupeesToMinor, openStage, isFullyPaid, paymentBlocked };
