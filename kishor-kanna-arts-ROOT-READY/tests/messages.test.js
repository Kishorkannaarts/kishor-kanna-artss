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
