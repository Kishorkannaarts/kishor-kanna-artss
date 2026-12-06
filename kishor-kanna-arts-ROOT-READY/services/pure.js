// Dependency-free helpers (unit-testable without a database).
const toMinor = (rupees) => Math.round(parseFloat(String(rupees || '0').replace(/[^0-9.]/g, '')) * 100) || 0;

// Real image signatures (not just the browser-supplied MIME type).
function looksLikeImage(buf) {
  if (!buf || buf.length < 12) return false;
  const b = buf;
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return true;                                   // JPEG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return true;                  // PNG
  if (b.slice(0, 3).toString('ascii') === 'GIF') return true;                                          // GIF
  if (b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') return true; // WebP
  return false;
}

// Why a commission may not be dispatched yet (null = OK). An authorised override is recorded, not implied.
function dispatchBlocked(order) {
  if (!order || order.order_type === 'original') return null;
  if (order.dispatch_override && order.dispatch_override.reason) return null;
  const missing = [];
  if (order.final_artwork_image && !order.customer_confirmed) missing.push('customer has not approved the artwork');
  return missing.length ? missing.join('; ') : null;
}

// Refund maths from the LEDGER (not the mutable order price).
function computeRefund({ paidMinor, refundedMinor, feePercent, feeApplies }) {
  const remaining = Math.max(0, (paidMinor || 0) - (refundedMinor || 0));
  const fee = feeApplies ? Math.min(remaining, Math.round(remaining * (feePercent || 0) / 100)) : 0;
  return { feeMinor: fee, refundableMinor: Math.max(0, remaining - fee) };
}
// A number the admin typed into a settings box. Blank or not-a-number gives `fallback`; any real number is kept
// (0 is a real answer, never "missing") and held between `min` and `max`.
function cleanNumber(raw, { fallback = 0, min = 0, max = Infinity, decimals = 2 } = {}) {
  const n = parseFloat(String(raw === undefined || raw === null ? '' : raw).replace(/,/g, ''));
  if (!Number.isFinite(n)) return fallback;
  const f = Math.pow(10, decimals);
  return Math.min(max, Math.max(min, Math.round(n * f) / f));
}

module.exports = { toMinor, looksLikeImage, dispatchBlocked, computeRefund, cleanNumber };
