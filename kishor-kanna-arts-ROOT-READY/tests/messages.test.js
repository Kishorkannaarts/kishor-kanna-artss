const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../services/messages');

const ctx = { orderCode: 'KKA-1', name: 'Asha <b>', siteName: 'Kishor Kanna Arts', payUrl: 'https://x.test/pay?order_code=KKA-1', trackUrl: 'https://x.test/track-order',
  stage: 'advance', amountMinor: 400000, totalMinor: 1000000, reason: 'No credit found',
  pay: { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', qr_url: 'https://img.test/qr.png', instructions: 'Pay exactly.', contact_phone: '9999999999' } };

test('every event builds an email and a WhatsApp message', () => {
  m.EVENTS.forEach(ev => {
    const r = m.buildMessage(ev, ctx);
    assert.ok(r && r.email.subject && r.email.html && r.whatsapp.template && Array.isArray(r.whatsapp.params), ev);
  });
  assert.equal(m.buildMessage('nope', ctx), null);
});

test('payment messages carry every required field', () => {
  ['advance_instructions', 'balance_request'].forEach(ev => {
    const r = m.buildMessage(ev, Object.assign({}, ctx, { stage: ev === 'advance_instructions' ? 'advance' : 'balance' }));
    const text = r.email.html;
    ['KKA-1', 'Asha', '₹4,000.00', 'kishor@okhdfcbank', 'Kishor Kanna Arts', 'UTR', 'https://x.test/pay?order_code=KKA-1', 'qr.png'].forEach(s => assert.ok(text.includes(s), ev + ' email missing ' + s));
    assert.ok(text.includes(ev === 'advance_instructions' ? 'Advance payment' : 'Balance payment'));
    const p = r.whatsapp.params.join('|');
    ['Asha', 'KKA-1', '₹4,000.00', 'kishor@okhdfcbank', 'Kishor Kanna Arts', 'https://x.test/pay'].forEach(s => assert.ok(p.includes(s), ev + ' whatsapp missing ' + s));
  });
});

test('customer-supplied text is HTML-escaped in emails', () => {
  const r = m.buildMessage('advance_instructions', ctx);
  assert.ok(!r.email.html.includes('Asha <b>'));
  assert.ok(r.email.html.includes('Asha &lt;b&gt;'));
});

test('WhatsApp params are single-line, never empty, and match the documented placeholder count', () => {
  m.EVENTS.forEach(ev => {
    const r = m.buildMessage(ev, Object.assign({}, ctx, { name: 'A\nB', reason: '', courier: '', trackingNumber: '', trackingUrl: '' }));
    r.whatsapp.params.forEach(p => { assert.ok(p.length > 0, ev); assert.ok(!/[\r\n\t]/.test(p), ev); });
    const text = m.WHATSAPP_TEMPLATE_TEXT[r.whatsapp.template];
    assert.ok(text, 'documented: ' + r.whatsapp.template);
    const max = Math.max(...(text.match(/\{\{(\d+)\}\}/g) || []).map(x => parseInt(x.replace(/\D/g, ''), 10)));
    assert.equal(r.whatsapp.params.length, max, ev + ' placeholder count');
  });
});

test('static QR instruction tells the customer to type the exact amount', () => {
  assert.ok(m.buildMessage('advance_instructions', ctx).email.html.includes('does not include the amount'));
});

test('rejection message includes reason and a way to resubmit', () => {
  const r = m.buildMessage('payment_rejected', ctx);
  assert.ok(r.email.html.includes('No credit found') && r.email.html.includes('pay?order_code'));
});

test('WhatsApp template texts follow Meta rules: sequential placeholders, none repeated, not at the start or end', () => {
  Object.entries(m.WHATSAPP_TEMPLATE_TEXT).forEach(([name, text]) => {
    const nums = (text.match(/\{\{(\d+)\}\}/g) || []).map(x => parseInt(x.replace(/\D/g, ''), 10));
    assert.deepEqual(nums, nums.map((_, i) => i + 1), name + ' placeholders must be {{1}}..{{n}} in order, each once');
    assert.ok(!/^\s*\{\{/.test(text) && !/\}\}\s*$/.test(text), name + ' must not start or end with a placeholder');
  });
});

test('by default only action, payment-received and shipping messages are sent; admin switches override', () => {
  const m = require('../services/messages');
  ['advance_instructions', 'payment_verified', 'balance_request', 'final_payment', 'payment_rejected', 'shipped'].forEach(e => assert.equal(m.eventEnabled({}, e), true, e));
  ['payment_submitted', 'production_started', 'delivered'].forEach(e => assert.equal(m.eventEnabled({}, e), false, e));
  assert.equal(m.eventEnabled({ notify_events: { delivered: true } }, 'delivered'), true);
  assert.equal(m.eventEnabled({ notify_events: { shipped: false } }, 'shipped'), false);
});

// ---------------------------------------------------------------- the payment emails (advance and remaining balance), with the QR code
const QR_URL = 'https://shop.test/pay/qr/abc.def.png';
const pay = { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', qr_url: '', instructions: 'Pay exactly.', contact_phone: '9999999999', contact_email: 'help@shop.test' };
const adv = (extra) => m.buildMessage('advance_instructions', Object.assign({ orderCode: 'KKA-1', name: 'Asha', siteName: 'Kishor Kanna Arts', payUrl: 'https://shop.test/pay?order_code=KKA-1', stage: 'advance', amountMinor: 400000, totalMinor: 1000000, pay, qrUrl: QR_URL }, extra));
const bal = (extra) => m.buildMessage('balance_request', Object.assign({ orderCode: 'KKA-1', name: 'Asha', siteName: 'Kishor Kanna Arts', payUrl: 'https://shop.test/pay?order_code=KKA-1', stage: 'balance', amountMinor: 250000, totalMinor: 1000000, receivedMinor: 750000, pay, qrUrl: QR_URL }, extra));

test('advance email: green tick, Order Confirmed, QR with the amount filled in, UPI ID, black submit button, beige note', () => {
  const { email } = adv();
  const h = email.html;
  assert.match(email.subject, /Advance payment for order KKA-1: ₹4,000\.00/);
  ['Order Confirmed!', '&#10003;', 'background:#2f9e5c', 'Your order <b>#KKA-1</b> is confirmed.', 'Please complete the advance payment to start production.',
    'Advance amount', '₹4,000.00', 'Scan &amp; Pay', 'src="' + QR_URL + '"', 'The amount and your order ID are already filled in', 'Or Pay using UPI ID', 'kishor@okhdfcbank',
    'Payment note: <b>KKA-1</b>', 'I Have Paid (Submit UTR)', 'href="https://shop.test/pay?order_code=KKA-1"', 'background:#111111',
    'After payment verification, we will start working on your artwork.', 'background:#f5ecd9', 'Order total ₹10,000.00', 'balance of ₹6,000.00', 'Need help? 9999999999 · help@shop.test']
    .forEach((s) => assert.ok(h.includes(s), 'advance email is missing: ' + s));
  assert.ok(!h.includes('does not include the amount'), 'the amount-filled QR needs no warning');
});

test('remaining balance email has its own QR with the remaining amount, like the advance email', () => {
  const { email } = bal();
  const h = email.html;
  assert.match(email.subject, /Balance payment for order KKA-1: ₹2,500\.00/);
  ['Artwork Ready!', 'Your artwork for order <b>#KKA-1</b> is ready.', 'Please pay the remaining balance to proceed with dispatch.', 'Remaining amount', '₹2,500.00',
    'Order total ₹10,000.00. Already paid ₹7,500.00.', 'Scan &amp; Pay', 'src="' + QR_URL + '"', 'Or Pay using UPI ID', 'I Have Paid (Submit UTR)',
    'After payment verification, we will pack and dispatch your artwork.', 'Balance payment']
    .forEach((s) => assert.ok(h.includes(s), 'balance email is missing: ' + s));
  assert.ok(!h.includes('start working on your artwork'), 'the balance email does not say production starts');
});

test('without the amount-filled QR the email falls back to the admin\'s own QR image, with the type-the-amount warning', () => {
  const h = adv({ qrUrl: '', pay: Object.assign({}, pay, { qr_url: 'https://img.test/own.png' }) }).email.html;
  assert.ok(h.includes('src="https://img.test/own.png"') && h.includes('does not include the amount') && h.includes('type exactly <b>₹4,000.00</b>'));
  assert.ok(!h.includes(QR_URL));
});

test('with no QR picture at all the email still shows the UPI ID and the button', () => {
  const h = adv({ qrUrl: '' }).email.html;
  assert.ok(!h.includes('<img'));
  assert.ok(h.includes('Pay using UPI ID') && !h.includes('Or Pay using UPI ID') && h.includes('kishor@okhdfcbank') && h.includes('I Have Paid (Submit UTR)'));
});

test('a ready-made original: full payment, reserved-until time in Indian time, and what happens if it is late', () => {
  const h = adv({ original: true, artworkTitle: 'Lion <i>King</i>', holdUntil: '2026-12-10T08:15:00.000Z', amountMinor: 900000, totalMinor: 900000 }).email.html;
  ['Full payment', 'Amount to pay', 'Lion &lt;i&gt;King&lt;/i&gt;', 'is now reserved for you until <b>10 Dec 2026, 1:45 pm IST</b>', 'Please pay the full amount to make this original artwork yours.',
    'Please pay before 10 Dec 2026, 1:45 pm IST, otherwise the reservation ends and the artwork goes back on sale.', 'we will pack and dispatch your original artwork']
    .forEach((s) => assert.ok(h.includes(s), 'original email is missing: ' + s));
  assert.ok(!h.includes('Lion <i>'), 'the artwork title is escaped');
  assert.ok(!h.includes('balance of'), 'no balance line for a full payment');
  const open = adv({ original: true, artworkTitle: 'Lion', amountMinor: 900000, totalMinor: 900000 }).email.html;
  assert.ok(open.includes('If the payment does not arrive in time, the reservation ends'));
});

test('payment email text from customers or admin settings cannot break the page', () => {
  const h = adv({ name: '<script>x</script>', pay: Object.assign({}, pay, { upi_id: 'a"b@c', payee_name: '<b>X</b>', instructions: '<img src=x onerror=1>' }), qrUrl: 'https://shop.test/q.png" onerror="1' }).email.html;
  assert.ok(!h.includes('<script>') && !h.includes('<img src=x') && !h.includes('<b>X</b>'));
  assert.ok(h.includes('&lt;script&gt;') && h.includes('a&quot;b@c'));
  assert.ok(!h.includes('q.png" onerror'), 'the picture address is escaped');
});

test('the WhatsApp text for the payment messages is unchanged by the new email design', () => {
  const a = adv().whatsapp, b = bal().whatsapp;
  assert.equal(a.template, 'kka_advance_instructions'); assert.equal(b.template, 'kka_balance_request');
  assert.deepEqual(a.params, ['Asha', 'KKA-1', 'Advance', '₹4,000.00', 'Kishor Kanna Arts', 'kishor@okhdfcbank', 'https://shop.test/pay?order_code=KKA-1']);
  assert.deepEqual(b.params, ['Asha', 'KKA-1', 'Balance', '₹2,500.00', 'Kishor Kanna Arts', 'kishor@okhdfcbank', 'https://shop.test/pay?order_code=KKA-1']);
});

test('istStamp shows Indian time, and nothing for a bad time', () => {
  assert.equal(m.istStamp('2026-12-08T18:30:00.000Z'), '9 Dec 2026, 12:00 am IST');
  assert.equal(m.istStamp('2026-12-08T06:29:00.000Z'), '8 Dec 2026, 11:59 am IST');
  assert.equal(m.istStamp('2026-12-08T06:30:00.000Z'), '8 Dec 2026, 12:00 pm IST');
  assert.equal(m.istStamp('not a time'), '');
  assert.equal(m.istStamp(undefined), '');
});
