// Order workflow for the manual-UPI payment flow. Pure and dependency-free (unit-testable without a database).
//
// The new customer-facing workflow lives in `order.flow_status`. The older `order.status` field is kept in
// step through LEGACY_MAP so the dashboard, production queue and tracking page keep working unchanged.

const STATUSES = [
  'Order Placed', 'Awaiting Admin Confirmation', 'Advance Payment Pending', 'Advance Payment Verification',
  'Advance Payment Confirmed', 'Artwork in Production', 'Artwork Completed', 'Balance Payment Pending',
  'Balance Payment Verification', 'Fully Paid', 'Packing', 'Shipped', 'Delivered',
  'Order Cancelled', 'Payment Rejected', 'Refund Initiated', 'Refund Completed'
];

const TRANSITIONS = {
  'Order Placed':                 ['Awaiting Admin Confirmation', 'Order Cancelled'],
  'Awaiting Admin Confirmation':  ['Advance Payment Pending', 'Order Cancelled'],
  'Advance Payment Pending':      ['Advance Payment Verification', 'Order Cancelled'],
  // Back to Pending when the verified amount was only part of what was due (the shortfall is then collected).
  'Advance Payment Verification': ['Advance Payment Confirmed', 'Advance Payment Pending', 'Payment Rejected', 'Order Cancelled'],
  // Advance confirmed -> production, or straight to Fully Paid when the advance already covers the whole order.
  'Advance Payment Confirmed':    ['Artwork in Production', 'Fully Paid', 'Order Cancelled'],
  'Artwork in Production':        ['Artwork Completed', 'Order Cancelled'],
  'Artwork Completed':            ['Balance Payment Pending', 'Order Cancelled'],
  'Balance Payment Pending':      ['Balance Payment Verification', 'Order Cancelled'],
  'Balance Payment Verification': ['Fully Paid', 'Balance Payment Pending', 'Payment Rejected', 'Order Cancelled'],
  // A rejected payment can be resubmitted (back to the matching Verification state) or the order cancelled.
  'Payment Rejected':             ['Advance Payment Verification', 'Balance Payment Verification', 'Order Cancelled'],
  'Fully Paid':                   ['Packing', 'Refund Initiated'],
  'Packing':                      ['Shipped'],
  'Shipped':                      ['Delivered'],
  'Delivered':                    [],
  'Order Cancelled':              ['Refund Initiated'],
  'Refund Initiated':             ['Refund Completed'],
  'Refund Completed':             []
};

// Old `status` values the rest of the site understands. null = leave the old value alone.
const LEGACY_MAP = {
  'Order Placed': 'Received', 'Awaiting Admin Confirmation': 'Received',
  'Advance Payment Pending': 'Confirmed', 'Advance Payment Verification': 'Confirmed', 'Payment Rejected': 'Confirmed',
  'Advance Payment Confirmed': 'In Progress', 'Artwork in Production': 'In Progress',
  'Artwork Completed': 'Completed', 'Balance Payment Pending': 'Completed', 'Balance Payment Verification': 'Completed',
  'Fully Paid': null,
  'Packing': 'Packing', 'Shipped': 'Shipped', 'Delivered': 'Delivered',
  'Order Cancelled': 'Cancelled', 'Refund Initiated': 'Cancelled', 'Refund Completed': 'Cancelled'
};

function legacyStatusFor(flowStatus, currentLegacy) {
  if (flowStatus === 'Fully Paid') {
    // Keep the customer-approval states if the artwork was already approved; otherwise show Completed.
    return ['Artwork Sent - Awaiting Confirmation', 'Customer Confirmed'].includes(currentLegacy) ? currentLegacy : 'Completed';
  }
  return LEGACY_MAP[flowStatus] || currentLegacy;
}

// Orders created before this workflow have no flow_status. Derive one so they can continue.
function deriveFlowStatus(order) {
  if (!order) return 'Order Placed';
  if (order.flow_status && STATUSES.includes(order.flow_status)) return order.flow_status;
  switch (order.status) {
    case 'Received': return 'Awaiting Admin Confirmation';
    case 'Confirmed': return 'Advance Payment Pending';
    case 'In Progress': return 'Artwork in Production';
    case 'Completed': case 'Artwork Sent - Awaiting Confirmation': case 'Customer Confirmed':
      return order.balance_paid ? 'Fully Paid' : 'Artwork Completed';
    case 'Packing': return 'Packing';
    case 'Shipped': return 'Shipped';
    case 'Delivered': return 'Delivered';
    case 'Cancelled': return 'Order Cancelled';
    default: return 'Awaiting Admin Confirmation';
  }
}

// ctx: { totalMinor, verifiedMinor, advanceDueMinor? }. Returns { ok: true } or { ok: false, reason }.
// advanceDueMinor is the advance frozen on the order when it was confirmed: production needs THAT much verified (at least 1 paisa).
function canTransition(from, to, ctx) {
  const c = ctx || {};
  if (!STATUSES.includes(to)) return { ok: false, reason: 'Unknown status.' };
  if (!(TRANSITIONS[from] || []).includes(to)) return { ok: false, reason: `An order cannot move from "${from}" to "${to}".` };
  const total = Math.max(0, c.totalMinor || 0);
  const verified = Math.max(0, c.verifiedMinor || 0);
  const fullyPaid = total > 0 && verified >= total;
  if (to === 'Fully Paid' && !fullyPaid) return { ok: false, reason: 'The full order amount has not been verified yet.' };
  if (to === 'Packing' && !fullyPaid) return { ok: false, reason: 'Packing needs the full payment to be verified first.' };
  if (to === 'Shipped' && !fullyPaid) return { ok: false, reason: 'Dispatch needs the full payment to be verified first.' };
  if (to === 'Artwork in Production') {
    const frozen = Math.round(c.advanceDueMinor || 0);
    const need = frozen > 0 ? (total > 0 ? Math.min(total, frozen) : frozen) : 1;
    if (verified < need) return { ok: false, reason: 'Production starts only after the advance payment is verified.' };
  }
  if (to === 'Balance Payment Pending' && fullyPaid) return { ok: false, reason: 'There is no balance left to collect.' };
  return { ok: true };
}

// Which payment stage a given flow status is waiting on (null if none).
function stageForStatus(flowStatus, rejectedStage) {
  if (flowStatus === 'Advance Payment Pending' || flowStatus === 'Advance Payment Verification') return 'advance';
  if (flowStatus === 'Balance Payment Pending' || flowStatus === 'Balance Payment Verification') return 'balance';
  if (flowStatus === 'Payment Rejected') return rejectedStage || null;
  return null;
}

// Statuses in which a customer may submit (or resubmit) a payment for a stage.
function canSubmitPayment(flowStatus, stage, rejectedStage) {
  if (stage === 'advance') return flowStatus === 'Advance Payment Pending' || (flowStatus === 'Payment Rejected' && rejectedStage === 'advance');
  if (stage === 'balance') return flowStatus === 'Balance Payment Pending' || (flowStatus === 'Payment Rejected' && rejectedStage === 'balance');
  return false;
}

// Where an order goes after the admin VERIFIES a payment. Money received decides, never the screenshot.
// advanceDueMinor is the advance frozen on the order when it was confirmed.
function decideAfterVerification({ stage, totalMinor, verifiedMinor, advanceDueMinor }) {
  const total = Math.max(0, totalMinor || 0), verified = Math.max(0, verifiedMinor || 0);
  const fullyPaid = total > 0 && verified >= total;
  if (stage === 'advance') {
    if (verified >= Math.min(total, advanceDueMinor || 0) && verified > 0) return fullyPaid ? 'Fully Paid' : 'Advance Payment Confirmed';
    return 'Advance Payment Pending';   // partial advance: ask for the rest
  }
  return fullyPaid ? 'Fully Paid' : 'Balance Payment Pending';
}

// Overpayment (minor units) to be refunded or credited by the admin; 0 if none.
function overpaidMinor(totalMinor, verifiedMinor) { return Math.max(0, (verifiedMinor || 0) - (totalMinor || 0)); }

module.exports = { decideAfterVerification, overpaidMinor, STATUSES, TRANSITIONS, LEGACY_MAP, legacyStatusFor, deriveFlowStatus, canTransition, stageForStatus, canSubmitPayment };
