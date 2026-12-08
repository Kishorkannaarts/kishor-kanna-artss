const test = require('node:test');
const assert = require('node:assert/strict');
const upi = require('../services/upi');

test('UPI ID validation', () => {
  assert.equal(upi.isValidUpiId('kishor@okhdfcbank'), true);
  assert.equal(upi.isValidUpiId('kishor.kanna-1@ybl'), true);
  assert.equal(upi.isValidUpiId('kishor'), false);
  assert.equal(upi.isValidUpiId('@ybl'), false);
  assert.equal(upi.isValidUpiId('a b@ybl'), false);
});

test('blank UPI ID is accepted (admin enters it later) but config is not ready', () => {
  const r = upi.normalizeConfig({ upi_id: '', advance_mode: 'percent', advance_percent: '40' });
  assert.deepEqual(r.errors, []);
  assert.equal(upi.isReady(r.value), false);
  assert.equal(r.value.payee_name, 'Kishor Kanna Arts');
});

test('advance percentage is configurable and validated', () => {
  assert.equal(upi.normalizeConfig({ advance_mode: 'percent', advance_percent: '33.5' }).value.advance_percent, 33.5);
  assert.ok(upi.normalizeConfig({ advance_mode: 'percent', advance_percent: '0' }).errors.length);
  assert.ok(upi.normalizeConfig({ advance_mode: 'percent', advance_percent: '120' }).errors.length);
  assert.ok(upi.normalizeConfig({ advance_mode: 'fixed', advance_fixed: '' }).errors.length);
  assert.equal(upi.normalizeConfig({ advance_mode: 'fixed', advance_fixed: '500' }).value.advance_fixed_minor, 50000);
});

test('advance and balance calculations (paise, integers)', () => {
  assert.equal(upi.computeAdvanceMinor(200000, { advance_mode: 'percent', advance_percent: 50 }), 100000);
  assert.equal(upi.computeAdvanceMinor(200000, { advance_mode: 'percent', advance_percent: 33.33 }), 66660);
  assert.equal(upi.computeAdvanceMinor(30000, { advance_mode: 'fixed', advance_fixed_minor: 50000 }), 30000); // never above total
  assert.equal(upi.computeAdvanceMinor(0, { advance_mode: 'percent', advance_percent: 50 }), 0);
  assert.equal(upi.computeBalanceMinor(200000, 100000), 100000);
  assert.equal(upi.computeBalanceMinor(200000, 250000), 0);
  assert.ok(Number.isInteger(upi.computeAdvanceMinor(99999, { advance_mode: 'percent', advance_percent: 33.33 })));
});

test('bank account details are rejected from public text', () => {
  assert.equal(upi.looksLikeBankDetails('A/c no: 123456789012 IFSC SBIN0001234'), true);
  assert.equal(upi.looksLikeBankDetails('Account number 123456789012'), true);
  assert.equal(upi.looksLikeBankDetails('Call me on 9876543210 after paying'), false);
  const r = upi.normalizeConfig({ advance_mode: 'percent', advance_percent: 50, instructions: 'Pay to SBIN0001234 account 123456789012' });
  assert.ok(r.errors.some(e => /bank account/i.test(e)));
});

test('public payment info exposes only customer-facing fields and only when ready', () => {
  assert.equal(upi.publicPaymentInfo({ upi_id: '', payee_name: 'X' }), null);
  const info = upi.publicPaymentInfo({ upi_id: 'kk@ybl', payee_name: 'Kishor Kanna Arts', qr_url: 'u', instructions: 'i', advance_percent: 50, secret: 'no' });
  assert.deepEqual(Object.keys(info).sort(), ['contact_email', 'contact_phone', 'instructions', 'payee_name', 'qr_mode', 'qr_url', 'upi_id']);
  assert.equal(info.qr_mode, 'dynamic', 'the amount-filled QR is the default');
});

test('UPI deep link carries exact amount and order id; masking hides the ID', () => {
  const uri = upi.buildUpiUri({ upiId: 'k@ybl', payeeName: 'Kishor Kanna Arts', amountMinor: 123450, orderCode: 'KKA-1' });
  assert.match(uri, /^upi:\/\/pay\?/);
  assert.match(uri, /pa=k%40ybl/);
  assert.match(uri, /am=1234\.50/);
  assert.match(uri, /pn=Kishor%20Kanna%20Arts/);
  assert.equal(upi.maskUpi('kishor@ybl'), 'ki***@ybl');
});

test('iPhone app buttons: Google Pay, PhonePe and Paytm each open the same payment (UPI ID, amount, order ID) from their own address', () => {
  const uri = upi.buildUpiUri({ upiId: 'kishor@okaxis', payeeName: 'Kishor Kanna Arts', amountMinor: 250000, orderCode: 'KKA-1' });
  const links = upi.appLinks(uri);
  assert.deepEqual(links.map((l) => l.name), ['Google Pay', 'PhonePe', 'Paytm']);
  assert.deepEqual(links.map((l) => l.id), ['gpay', 'phonepe', 'paytm']);
  const query = uri.slice('upi://pay?'.length);
  assert.deepEqual(links.map((l) => l.href), ['tez://upi/pay?' + query, 'phonepe://pay?' + query, 'paytmmp://pay?' + query]);
  links.forEach((l) => { const p = new URLSearchParams(l.href.split('?')[1]); assert.deepEqual([p.get('pa'), p.get('am'), p.get('tn'), p.get('cu')], ['kishor@okaxis', '2500.00', 'KKA-1', 'INR']); });
});

test('iPhone app buttons are made only from a real UPI payment link', () => {
  ['', null, undefined, 'https://evil.test/', 'javascript:alert(1)', 'upi://collect?pa=x@y', 'upi://pay?', 'UPI://pay?pa=x@y', ' upi://pay?pa=x@y', 'phonepe://pay?pa=x@y'].forEach((bad) => assert.deepEqual(upi.appLinks(bad), [], 'refused: ' + bad));
  assert.equal(upi.appLinks('upi://pay?pa=x%40y&am=1.00').length, 3);
});
