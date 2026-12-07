// One way to write an amount of money everywhere on the website: ₹1,500 (Indian digit grouping).
// Before this, the same price showed as "₹1500" on one page and "₹1,500" on the next, and some payment lines had no ₹ at all.
//
//   inr(1500)        -> "₹1,500"
//   inr('1500')      -> "₹1,500"
//   inr('₹ 1,500')   -> "₹1,500"      (the admin may type the amount with the symbol or commas)
//   inr('Rs. 2500')  -> "₹2,500"
//   inr(199.5)       -> "₹199.50"
//   inr(0)           -> "₹0"
//   inr(125000)      -> "₹1,25,000"
//   inr('')/inr(null)-> ""            (nothing to show)
//   inr('On request')-> "On request"  (text that is not an amount is left exactly as typed)
//
// The grouping is written by hand (not toLocaleString) so it is the same on every server, even one without full locale data.

// 1234567 -> "12,34,567"
function groupIndian(digits) {
  const s = String(digits);
  if (s.length <= 3) return s;
  return s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + s.slice(-3);
}

// The number inside whatever was typed or stored, or NaN when there is no amount in it.
function amountOf(v) {
  if (typeof v === 'number') return v;
  if (v == null) return NaN;
  const t = String(v).trim();
  if (!t) return NaN;
  // Only plain amounts count: digits with optional commas / one decimal point, with an optional ₹ / Rs / INR in front.
  const m = /^(?:₹|rs\.?|inr)?\s*(-?\d[\d,]*(?:\.\d+)?)\s*(?:\/-)?$/i.exec(t);
  return m ? parseFloat(m[1].replace(/,/g, '')) : NaN;
}

function inr(v) {
  const n = amountOf(v);
  if (!Number.isFinite(n)) return (v == null || typeof v === 'number') ? '' : String(v).trim();
  if (Math.abs(n) >= 1e12) return String(v).trim();   // not a real price; never print a garbled number
  const cents = Math.round(Math.abs(n) * 100);
  const whole = Math.floor(cents / 100);
  const frac = cents % 100;
  return (n < 0 && cents ? '-' : '') + '₹' + groupIndian(whole) + (frac ? '.' + String(frac).padStart(2, '0') : '');
}

module.exports = { inr, amountOf, groupIndian };
