// The customer-facing "artwork journey" for the order-tracking page.
//
// Pure (no database, no Express) so it can be unit-tested. It reads the real workflow state (`flow_status`,
// derived for orders that pre-date the workflow) and the time stamps in `flow_history`, and returns eight
// steps - each with a state, a date, a short message and the best photo we have for it.
//
// Why this exists: the old tracking page only looked at the legacy `status` field, which has no entry for
// "Packing" or "Shipped", so those orders showed "0% complete". Reading the workflow state fixes that.
const wf = require('./workflow');
const reviewLink = require('./review-link');
const arrival = require('./arrival');
const couriers = require('./couriers');

const STEPS = [
  { key: 'received',  label: 'Order Received' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'progress',  label: 'In Progress' },
  { key: 'ready',     label: 'Artwork Ready' },
  { key: 'approved',  label: 'Approved & Paid' },
  { key: 'packed',    label: 'Packed' },
  { key: 'shipped',   label: 'Shipped' },
  { key: 'delivered', label: 'Delivered' }
];
const TOTAL = STEPS.length;

// What the artist records in the Production Queue (Admin > Production Queue), in words for the customer. "Not started" (or anything else) shows nothing.
// Shown inside the "In Progress" step only, and never for a ready-made original, so the customer sees real progress with no extra emails.
const MAKING = [
  { label: 'Sketching',   stages: ['Sketching'],                  text: 'Our artist has started with the first sketch of your piece.' },
  { label: 'Main work',   stages: ['Painting'],                   text: 'Our artist is working on the main part of your piece by hand.' },
  { label: 'Details',     stages: ['Detailing'],                  text: 'Our artist is adding the fine details that bring it to life.' },
  { label: 'Finishing',   stages: ['Finishing / drying'],         text: 'Finishing touches are done and your piece is drying properly.' },
  { label: 'Final check', stages: ['Ready for QC', 'QC passed'],  text: 'Our artist is giving your piece a last careful check before showing you its photo.' }
];
// { number (1-based), total, label, text, items: [{ label, state: 'done' | 'current' | 'todo' }] } for a recorded stage, otherwise null.
function makingFor(stage) {
  const at = MAKING.findIndex((m) => m.stages.indexOf(typeof stage === 'string' ? stage : '') !== -1);
  if (at === -1) return null;
  return {
    number: at + 1, total: MAKING.length, label: MAKING[at].label, text: MAKING[at].text,
    items: MAKING.map((m, i) => ({ label: m.label, state: i < at ? 'done' : (i === at ? 'current' : 'todo') }))
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_OFFSET_MS = 330 * 60 * 1000;   // the shop and its customers are on Indian time (no daylight saving)

function toMs(v) {
  if (v === null || v === undefined || v === '') return null;
  const t = v instanceof Date ? v.getTime() : (typeof v === 'number' ? v : Date.parse(String(v)));
  return Number.isFinite(t) ? t : null;
}

// "6 Dec" (the year is added only when it is not the current year). Done by hand so it never depends on ICU data.
function fmtDate(ms, nowMs) {
  if (ms === null || ms === undefined) return null;
  const d = new Date(ms + IST_OFFSET_MS);
  if (isNaN(d.getTime())) return null;
  const now = new Date((nowMs === undefined || nowMs === null ? Date.now() : nowMs) + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + (y !== now.getUTCFullYear() ? ' ' + y : '');
}

function text(v, max) { return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 300); }
function httpUrl(v) { const s = text(v, 600); return /^https?:\/\/\S+$/i.test(s) ? s : ''; }

// Earliest time the order entered any of the given workflow statuses.
function firstAt(hist, statuses) {
  let best = null;
  for (let i = 0; i < hist.length; i++) {
    const h = hist[i];
    if (h && statuses.indexOf(h.to) !== -1) {
      const t = toMs(h.at);
      if (t !== null && (best === null || t < best)) best = t;
    }
  }
  return best;
}
const firstOf = (...vals) => { for (let i = 0; i < vals.length; i++) if (vals[i] !== null && vals[i] !== undefined) return vals[i]; return null; };
// The customer pressed "Confirm Artwork" (the confirm button sets both the flag and the old status together).
const approvedOf = (o) => !!(o.customer_confirmed || o.status === 'Customer Confirmed');

// Which step is "now". TOTAL means every step is done. `alert` marks a payment that was rejected.
function locate(o, flow, hist) {
  const reached = (s) => hist.some(h => h && h.to === s);
  const legacy = !o.flow_status;
  // Fully Paid can be reached before the artwork exists (a customer who prepaid the whole amount) - but a ready-made
  // original already exists, so it goes straight on to packing once it is paid.
  const artworkDone = legacy || o.order_type === 'original' || !!(o.final_artwork_image || approvedOf(o) || reached('Artwork Completed'));
  switch (flow) {
    case 'Order Placed': case 'Awaiting Admin Confirmation': return { current: 0 };
    case 'Advance Payment Pending': case 'Advance Payment Verification': return { current: 1 };
    case 'Advance Payment Confirmed': case 'Artwork in Production': return { current: 2 };
    case 'Artwork Completed': return { current: approvedOf(o) ? 4 : 3 };
    case 'Balance Payment Pending': case 'Balance Payment Verification': return { current: 4 };
    case 'Fully Paid': return { current: artworkDone ? 5 : 2 };
    case 'Packing': return { current: 5 };
    case 'Shipped': return { current: 6 };
    case 'Delivered': return { current: TOTAL };
    case 'Payment Rejected': {
      const stage = o.rejected_stage || (o.advance_paid ? 'balance' : 'advance');
      return { current: stage === 'balance' ? 4 : 1, alert: true };
    }
    default: return { current: 0 };
  }
}

// Wording for one step in one state. Kept short and warm; the same tone as the payment page.
function words(key, state, c) {
  const f = c.flow;
  switch (key) {
    case 'received':
      return state === 'done'
        ? { title: 'Order received', text: c.original ? 'We have your order for this original artwork.' : (c.hasRef ? 'We have your order and your reference photo.' : 'We have your order.') }
        : { title: "We've received your order", text: 'Thank you! We are checking the details and will confirm your order shortly.' };
    case 'confirmed':
      if (state === 'alert') return { title: 'Payment could not be verified', text: c.rejectNote || 'We could not find your payment. Please check the details and pay again so we can go ahead.' };
      if (state === 'done') return { title: 'Order confirmed', text: 'Your advance is confirmed and your place is reserved.' };
      if (state === 'current') return f === 'Advance Payment Verification'
        ? { title: 'Checking your payment', text: 'We received your payment details and are checking our bank. This usually takes a short while.' }
        : { title: 'Pay the advance to confirm', text: 'Your order is accepted. Please pay the advance to reserve your place and start your artwork.' };
      return { title: 'Order confirmation', text: 'Once we accept your order, a small advance reserves your place.' };
    case 'progress':
      if (c.original) {   // a ready-made original is already painted: nothing to wait for
        if (state === 'done') return { title: 'Ready-made original', text: 'This original was made by hand by our artist and is ready for you.' };
        if (state === 'current') return { title: 'Getting your original ready', text: 'We are checking your original artwork before it is packed.' };
        return { title: 'Ready-made original', text: 'This artwork is already made by hand, so there is no waiting for it to be painted.' };
      }
      if (state === 'done') return { title: 'Artwork created', text: 'Made by hand, with full care, by our artist.' };
      if (state === 'current') {
        if (c.making) return { title: 'Your artwork is being created', text: c.making.text };
        if (f === 'Advance Payment Confirmed') return { title: 'Starting your artwork', text: 'Your advance is confirmed. Your artwork will start soon.' };
        if (f === 'Fully Paid') return { title: 'Your artwork is being created', text: 'Payment complete. Thank you! Our artist is working on your piece by hand.' };
        return { title: 'Your artwork is being created', text: 'Our artist is working on your piece by hand, with full care.' };
      }
      return { title: 'Artwork in progress', text: 'After your order is confirmed, our artist starts your piece by hand.' };
    case 'ready':
      if (c.original && state !== 'current') return { title: 'Artwork ready', text: state === 'done' ? 'Your original artwork is ready.' : 'Your original artwork is already finished.' };
      if (state === 'done') return { title: 'Artwork ready', text: c.approved ? 'You saw the finished artwork and approved it.' : 'Your finished artwork was ready.' };
      if (state === 'current') return c.hasFinal
        ? { title: 'Your artwork is ready!', text: 'Please look at the photo and approve it, or ask for a small adjustment.' }
        : { title: 'Your artwork is finished', text: 'We are getting a photo of the finished piece ready for your approval.' };
      return { title: 'Artwork ready', text: 'We will send you a photo of the finished artwork to approve.' };
    case 'approved':
      if (state === 'alert') return { title: 'Payment could not be verified', text: c.rejectNote || 'We could not find your payment. Please check the details and pay again so we can pack your artwork.' };
      if (c.original && state === 'done') return { title: 'Paid', text: 'Thank you! Your original artwork is fully paid.' };
      if (c.original && state === 'todo') return { title: 'Payment', text: 'When your payment is complete, we pack your original artwork with care.' };
      if (state === 'done') return { title: 'Approved & paid', text: 'Thank you! Your artwork is approved and fully paid.' };
      if (state === 'current') {
        if (f === 'Balance Payment Pending') return { title: 'Final payment due', text: 'Your artwork is finished. Please pay the remaining balance and we will pack it right away.' };
        if (f === 'Balance Payment Verification') return { title: 'Checking your payment', text: 'We received your payment details and are checking our bank.' };
        return { title: 'Approved. Thank you!', text: 'We will send you the final payment details shortly.' };
      }
      return { title: 'Approval & final payment', text: 'After you approve the artwork, the remaining balance is paid and we pack it.' };
    case 'packed':
      if (state === 'done') return { title: 'Packed with care', text: 'Your artwork was wrapped and packed safely for its journey.' };
      if (state === 'current') return f === 'Fully Paid'
        ? { title: 'Getting ready to pack', text: 'Payment complete. Thank you! Your artwork is next in line for packing.' }
        : { title: 'Packing your artwork', text: 'We are wrapping it and packing it safely for its journey.' };
      return { title: 'Packed with care', text: 'Your artwork is wrapped and packed safely for its journey.' };
    case 'shipped':
      if (state === 'done') return { title: 'Shipped', text: c.courier ? 'Sent with ' + c.courier + '.' : 'Your parcel was sent.' };
      if (state === 'current') return { title: 'Your artwork is on its way', text: c.courier ? 'Sent with ' + c.courier + '. Use the details below to follow your parcel.' : 'Your parcel has been sent. We will share any tracking details here.' };
      return { title: 'On its way soon', text: 'We will share the courier and tracking details as soon as it ships.' };
    case 'delivered':
      if (state === 'done') return { title: 'Delivered. Enjoy your artwork!', text: 'We hope it brings you joy. We would love to see it on your wall.' };
      return { title: 'Delivered to your doorstep', text: c.preferred ? 'Preferred delivery date: ' + c.preferred + '.' : 'We will let you know as soon as it arrives.' };
    default: return { title: '', text: '' };
  }
}

// The few words shown under the step that is happening now.
function pillFor(key, state, c) {
  if (state === 'alert') return 'Pay again';
  if (state !== 'current') return '';
  switch (key) {
    case 'received': return 'Reviewing';
    case 'confirmed': return c.flow === 'Advance Payment Verification' ? 'Verifying' : 'Pay advance';
    case 'progress': return c.making ? c.making.label : (c.flow === 'Advance Payment Confirmed' ? 'Starting' : 'Creating');
    case 'ready': return c.hasFinal ? 'Your approval' : 'Finishing';
    case 'approved': return c.flow === 'Balance Payment Pending' ? 'Pay balance' : (c.flow === 'Balance Payment Verification' ? 'Verifying' : 'Approved');
    case 'packed': return c.flow === 'Fully Paid' ? 'Next up' : 'Packing';
    case 'shipped': return 'On the way';
    default: return '';
  }
}

// The artwork the customer picked from the shop (a ready-made original, or the artwork a commission is based on):
// { url, title }. Only a plain web or site address is accepted as the picture.
function pickChosen(c) {
  if (!c || typeof c !== 'object') return null;
  const url = text(c.url, 600);
  if (!/^(https?:\/\/|\/(?!\/))\S+$/i.test(url)) return null;
  return { url, title: text(c.title, 120) };
}

// opts: { now: ms (tests only), chosen: { url, title } - the artwork the customer picked, if any,
//         deliveryRange: { minDays, maxDays } - the delivery days typed for this customer's country group (services/pricing.js deliveryRange), if any }
function buildJourney(order, opts) {
  const o = order && typeof order === 'object' ? order : {};
  const nowMs = opts && opts.now !== undefined ? opts.now : Date.now();
  const flow = wf.deriveFlowStatus(o);
  const hist = Array.isArray(o.flow_history) ? o.flow_history : [];
  const legacy = !o.flow_status;
  const chosen = pickChosen(opts && opts.chosen);
  const isOriginal = o.order_type === 'original';

  const strip = {
    code: text(o.order_code, 60),
    label: [text(o.size, 40), text(o.art_type, 60)].filter(Boolean).join(' '),
    photo: o.final_artwork_image || o.progress_image || o.reference_image || (chosen ? chosen.url : null) || null
  };

  // ---- Cancelled / refunded orders: no timeline, a calm message instead ----
  const isRefund = flow === 'Refund Initiated' || flow === 'Refund Completed';
  const isCancelled = !isRefund && (flow === 'Order Cancelled' || o.status === 'Cancelled');
  if (isRefund) {
    return {
      mode: 'refund', flow, percent: 0, total: TOTAL, steps: [], strip,
      headline: flow === 'Refund Completed' ? 'Your refund is complete' : 'Your refund has been started',
      text: flow === 'Refund Completed'
        ? 'This order was cancelled and your refund is complete. If you have any questions, please contact us.'
        : 'This order was cancelled. We will update this page when your refund is complete. If you have any questions, please contact us.'
    };
  }
  if (isCancelled) {
    return {
      mode: 'cancelled', flow: 'Order Cancelled', percent: 0, total: TOTAL, steps: [], strip,
      headline: 'This order was cancelled',
      text: 'If you think this is a mistake, please contact us.'
    };
  }

  const pos = locate(o, flow, hist);
  const current = Math.max(0, Math.min(TOTAL, pos.current));
  const approved = approvedOf(o);
  const courier = text(o.courier_name, 60);
  const trackingNumber = text(o.tracking_number, 80);
  const trackingUrl = httpUrl(o.tracking_url);
  const autoTrack = couriers.trackingLink(courier, trackingNumber);   // the courier's own page; used only when the owner typed no link
  const packedPhoto = httpUrl(o.packed_photo);      // the photo of the packed parcel the owner added (Admin > Orders > More actions)
  const payUrl = '/pay?order_code=' + encodeURIComponent(o.order_code || '');
  const rejectNote = pos.alert ? text(o.last_reject_note, 240) : '';
  const progressNote = text(o.progress_note, 400);
  const prefMs = toMs(o.delivery_date);
  const preferred = prefMs === null ? text(o.delivery_date, 40) : fmtDate(prefMs, nowMs);
  // The artist's recorded stage, and the "ready to ship by" date we promised when the order was placed (services/ready-by.js). A date that has already passed is not shown.
  const making = isOriginal ? null : makingFor(o.production_stage);
  const todayIst = new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10);
  const promisedDay = typeof o.ready_by_estimate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.ready_by_estimate) && toMs(o.ready_by_estimate + 'T00:00:00Z') !== null && o.ready_by_estimate >= todayIst ? o.ready_by_estimate : '';
  const promised = isOriginal || !promisedDay ? '' : fmtDate(toMs(promisedDay + 'T00:00:00Z'), nowMs);
  const ctx = { flow, approved, courier, rejectNote, preferred, hasFinal: !!o.final_artwork_image, original: isOriginal, hasRef: !!o.reference_image, making };

  // When each step was reached (null when we do not know - e.g. orders from before the workflow).
  const when = {
    received: toMs(o.created_at),
    confirmed: firstOf(firstAt(hist, ['Advance Payment Confirmed']), toMs(o.advance_paid_at)),
    progress: firstOf(firstAt(hist, ['Artwork in Production']), firstAt(hist, ['Advance Payment Confirmed'])),
    ready: firstOf(firstAt(hist, ['Artwork Completed']), toMs(o.artwork_sent_at)),
    approved: firstOf(firstAt(hist, ['Fully Paid']), toMs(o.fully_paid_at), toMs(o.customer_confirmed_at)),
    packed: firstAt(hist, ['Packing']),
    shipped: arrival.shippedAtMs(o),   // the same moment the arrival date is counted from (services/arrival.js)
    delivered: firstOf(toMs(o.delivered_at), firstAt(hist, ['Delivered']))
  };
  // Real pictures first: the customer's own photo, the artist's progress photo, the finished artwork. A ready-made original
  // has no photo to wait for, so the artwork the customer picked shows on the first, third and fourth steps.
  const pickedPhoto = chosen ? { url: chosen.url, alt: 'The artwork you chose' } : null;
  const photos = {
    received: o.reference_image ? { url: o.reference_image, alt: 'The photo you sent us' } : pickedPhoto,
    progress: o.progress_image ? { url: o.progress_image, alt: 'Your artwork in progress' } : (isOriginal ? pickedPhoto : null),
    ready: o.final_artwork_image ? { url: o.final_artwork_image, alt: 'Your finished artwork' } : (isOriginal ? pickedPhoto : null)
  };

  const steps = STEPS.map((def, i) => {
    const state = i < current ? 'done' : (i === current ? (pos.alert ? 'alert' : 'current') : 'todo');
    const w = words(def.key, state, ctx);
    // Finished steps show when they happened; the step in progress shows when it began, if we know.
    const ms = (state === 'done' || state === 'current') ? when[def.key] : null;
    const step = {
      key: def.key, label: def.label, state, pill: pillFor(def.key, state, ctx),
      date: ms === null || ms === undefined ? '' : fmtDate(ms, nowMs) || '',
      title: w.title, text: w.text,
      photo: photos[def.key] || null, photoCaption: '', note: '', meta: [], action: null, action2: null
    };
    if (def.key === 'received' && chosen && chosen.title) {
      step.meta.push({ k: isOriginal ? 'You chose' : 'Based on', v: chosen.title });
    }
    if (def.key === 'progress' && state === 'current') {
      if (making) step.stage = making;
      if (promised) step.meta.push({ k: 'Aiming to ship by', v: promised });
    }
    if (def.key === 'packed' && (state === 'current' || state === 'done') && packedPhoto) {
      step.photo = { url: packedPhoto, alt: 'Your artwork, packed safely for its journey' };
    }
    if (def.key === 'progress' && (state === 'current' || state === 'done') && progressNote) {
      step.note = progressNote;
      const sent = fmtDate(toMs(o.progress_sent_at), nowMs);
      step.photoCaption = sent ? 'Update from ' + sent : '';
    }
    if (def.key === 'ready' && approved && o.customer_confirmed_at) {
      const a = fmtDate(toMs(o.customer_confirmed_at), nowMs);
      if (a) step.meta.push({ k: 'You approved it on', v: a });
    }
    if (def.key === 'shipped' && (state === 'current' || state === 'done')) {
      if (courier) step.meta.push({ k: 'Courier', v: courier });
      if (trackingNumber) step.meta.push({ k: 'Tracking no.', v: trackingNumber });
      // While the parcel is on its way: when it should arrive (the day it was sent plus the delivery days typed in Admin). Nothing when none were typed or the last day has passed.
      const due = state === 'current' ? arrival.expected(when.shipped, opts && opts.deliveryRange, nowMs) : null;
      if (due) step.meta.push({ k: 'Expected arrival', v: 'About ' + due.label });
      if (trackingUrl) step.action = { label: 'Track your parcel', href: trackingUrl, external: true };
      else if (autoTrack) step.action = { label: 'Track on ' + autoTrack.name, href: autoTrack.url, external: true };
    }
    // Buttons: payment and approval are the two things a customer may need to do.
    if (!legacy && (state === 'current' || state === 'alert') && ['Advance Payment Pending', 'Balance Payment Pending', 'Payment Rejected'].indexOf(flow) !== -1 && (def.key === 'confirmed' || def.key === 'approved')) {
      step.action = { label: 'Pay now', href: payUrl, external: false };
    }
    if (def.key === 'ready' && state === 'current' && !approved && o.final_artwork_image) {
      step.action = { label: 'Review & approve', href: '#artwork-review', external: false };
    }
    // Once it is delivered: a review first (the website's own "Leave a review" form), then sharing a photo.
    // The review button carries a signed code for THIS order (services/review-link.js), so the review is saved with the Verified tag.
    if (def.key === 'delivered' && state === 'done') {
      step.action = { label: 'Leave a review', href: reviewLink.hrefFor(o), external: false };
      step.action2 = { label: 'Share your photo', href: '/gallery', external: false };
    }
    return step;
  });

  const doneCount = Math.min(current, TOTAL);
  const percent = Math.max(0, Math.min(100, Math.round(((doneCount + (current < TOTAL ? 0.5 : 0)) / TOTAL) * 100)));
  return {
    mode: 'flow', flow, total: TOTAL, steps, percent,
    current: current < TOTAL ? current : -1,
    selected: current < TOTAL ? current : TOTAL - 1,
    alert: !!pos.alert, strip
  };
}

module.exports = { buildJourney, STEPS, TOTAL, MAKING, makingFor, fmtDate, toMs };
