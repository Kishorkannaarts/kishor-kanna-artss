// Referral rewards, the wallet and discounts: the real code in referral.js, run against a pretend database.
// What these tests protect:
//  - the referrer is paid ONCE when the friend's order is delivered, even if "Delivered" is tapped twice at the same moment
//  - the reward is ADDED to the wallet (never a stale "old balance + reward" that wipes out money spent a moment ago)
//  - a failed payment leaves the referral waiting, so the next "Delivered" tap pays it
//  - a cancelled order gives its wallet credit and its coupon use back, once only; a re-opened order takes them again
//  - the friend's first-order discount is not "used up" by an order that was cancelled
//  - one function decides which discount an order gets (and why), and it matches the rule the order page shows
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { createFakeMongo } = require('./fake-mongo');

// A clock that moves on by one millisecond every time it is read, so no two writes ever share a timestamp
// (otherwise a repeated write could look like "nothing changed" by luck, and hide a double payment).
const RealDate = Date;
let tick = 0;
global.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.UTC(2026, 11, 6, 10, 0, 0) + (++tick)); }
  static now() { return RealDate.UTC(2026, 11, 6, 10, 0, 0) + (++tick); }
};

const mail = [];
const stubs = { mongodb: {}, nodemailer: { createTransport: () => ({}) } };
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

const mongo = createFakeMongo();
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: mongo.db };
const mailerPath = require.resolve('../mailer');
require.cache[mailerPath] = { id: mailerPath, filename: mailerPath, loaded: true, exports: { sendMail: (m) => { mail.push(m); return Promise.resolve({ sent: true }); }, isConfigured: () => true } };

const referral = require('../referral');

function world() {
  mongo.reset(); mail.length = 0;
  mongo.settings({ site_name: 'Kishor Kanna Arts', referral_reward_amount: '200', referral_discount_percent: '10' });
  mongo.seed('customers', [
    { _id: 'rita', name: 'Rita', email: 'rita@example.com', wallet_balance: 500, referral_code: 'RITA1111' },
    { _id: 'fay', name: 'Fay', email: 'fay@example.com', wallet_balance: 0, referred_by: 'rita' },
    { _id: 'lone', name: 'Lone', email: 'lone@example.com', wallet_balance: 0 }
  ]);
  mongo.seed('referrals', [{ _id: 'ref1', referrer_id: 'rita', referred_id: 'fay', referred_name: 'Fay', referred_email: 'fay@example.com', status: 'pending', rewarded_at: null }]);
  mongo.seed('orders', []);
  mongo.seed('coupons', []);
  mongo.seed('wallet_transactions', []);
}
const wallet = (id) => mongo.get('customers', id).wallet_balance;
const refRow = () => mongo.get('referrals', 'ref1');
const credits = (reason) => mongo.all('wallet_transactions').filter((t) => t.reason === reason);

// ---------------------------------------------------------------- the reward
test('reward: the referrer is paid when the friend\'s order is delivered, and told by email', async () => {
  world();
  await referral.rewardIfEligible('fay');
  assert.equal(wallet('rita'), 700);
  assert.equal(refRow().status, 'rewarded');
  assert.equal(refRow().reward_amount, 200);
  assert.ok(refRow().rewarded_at);
  assert.equal(credits('referral_reward').length, 1);
  assert.equal(credits('referral_reward')[0].amount, 200);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, 'rita@example.com');
  assert.match(mail[0].subject, /₹200/);
});

test('reward: "Delivered" tapped three times at the same moment pays ONCE', async () => {
  world();
  await Promise.all([referral.rewardIfEligible('fay'), referral.rewardIfEligible('fay'), referral.rewardIfEligible('fay')]);
  assert.equal(wallet('rita'), 700, 'one reward, not three');
  assert.equal(credits('referral_reward').length, 1);
  assert.equal(mail.length, 1, 'one email');
});

test('reward: tapped again later, or for a customer nobody referred, pays nothing', async () => {
  world();
  await referral.rewardIfEligible('fay');
  await referral.rewardIfEligible('fay');
  await referral.rewardIfEligible('lone');
  await referral.rewardIfEligible(null);
  await referral.rewardIfEligible(undefined);
  assert.equal(wallet('rita'), 700);
  assert.equal(mail.length, 1);
});

test('reward: it is ADDED to the wallet, so money spent a moment earlier is not lost', async () => {
  world();
  // Right after the reward code reads Rita's wallet (500), she pays ₹300 of it on another order.
  mongo.hooks.afterFindById = (name, id) => { if (name === 'customers' && id === 'rita') { mongo.get('customers', 'rita').wallet_balance -= 300; mongo.hooks.afterFindById = null; } };
  await referral.rewardIfEligible('fay');
  assert.equal(wallet('rita'), 500 - 300 + 200, 'the ₹300 she spent stays spent, and the ₹200 reward is added');
});

test('reward: the amount comes from the settings at that moment (and is saved on the row)', async () => {
  world();
  mongo.settings({ site_name: 'KKA', referral_reward_amount: '350', referral_discount_percent: '10' });
  await referral.rewardIfEligible('fay');
  assert.equal(wallet('rita'), 850);
  assert.equal(refRow().reward_amount, 350);
  assert.match(mail[0].subject, /₹350/);
});

test('reward: a reward set to 0 pays nothing and sends no "you earned ₹0" email', async () => {
  world();
  mongo.settings({ site_name: 'KKA', referral_reward_amount: '0', referral_discount_percent: '10' });
  await referral.rewardIfEligible('fay');
  assert.equal(wallet('rita'), 500);
  assert.equal(credits('referral_reward').length, 0);
  assert.equal(mail.length, 0);
  assert.equal(refRow().status, 'rewarded', 'the friend\'s first delivery has happened; it is not paid later if the setting changes');
});

test('reward: a referrer whose account is gone is skipped, and the row keeps waiting', async () => {
  world();
  mongo.seed('customers', [{ _id: 'fay', name: 'Fay', wallet_balance: 0, referred_by: 'gone' }]);
  mongo.seed('referrals', [{ _id: 'ref1', referrer_id: 'gone', referred_id: 'fay', status: 'pending' }]);
  await referral.rewardIfEligible('fay');
  assert.equal(refRow().status, 'pending');
  assert.equal(mail.length, 0);
});

test('reward: if the wallet cannot be credited, the row goes back to waiting and the next tap pays it', async () => {
  world();
  mongo.failNext('customers', 'updateOne');
  await assert.rejects(() => referral.rewardIfEligible('fay'), /pretend database failure/);
  assert.equal(refRow().status, 'pending');
  assert.equal(refRow().rewarded_at, null);
  assert.equal(refRow().reward_amount, undefined);
  assert.equal(wallet('rita'), 500);
  assert.equal(mail.length, 0);
  await referral.rewardIfEligible('fay');                    // the next tap
  assert.equal(wallet('rita'), 700);
  assert.equal(refRow().status, 'rewarded');
  assert.equal(mail.length, 1);
});

test('reward: a failed history note never blocks or undoes the payment', async () => {
  world();
  mongo.failNext('wallet_transactions', 'insertOne');
  await referral.rewardIfEligible('fay');
  assert.equal(wallet('rita'), 700);
  assert.equal(refRow().status, 'rewarded');
});

// ---------------------------------------------------------------- first-order discount
test('friend discount: only a referred customer with no real order yet gets it', async () => {
  world();
  const fay = () => mongo.db.normalize(mongo.get('customers', 'fay'));
  assert.equal(await referral.getFirstOrderDiscountPercent(fay()), 10);
  assert.equal(await referral.getFirstOrderDiscountPercent(mongo.db.normalize(mongo.get('customers', 'lone'))), 0, 'nobody referred them');
  assert.equal(await referral.getFirstOrderDiscountPercent(null), 0, 'not logged in');
  mongo.all('orders').push({ _id: 'o1', customer_id: 'fay', status: 'Received' });
  assert.equal(await referral.getFirstOrderDiscountPercent(fay()), 0, 'already ordered once');
});

test('friend discount: an order that was cancelled does not use it up', async () => {
  world();
  const fay = () => mongo.db.normalize(mongo.get('customers', 'fay'));
  mongo.all('orders').push({ _id: 'o1', customer_id: 'fay', status: 'Cancelled' });
  assert.equal(await referral.getFirstOrderDiscountPercent(fay()), 10, 'cancelled only: still her first real order');
  mongo.all('orders').push({ _id: 'o2', customer_id: 'fay', status: 'Delivered' });
  assert.equal(await referral.getFirstOrderDiscountPercent(fay()), 0, 'a real order exists now');
  mongo.all('orders').push({ _id: 'o3', customer_id: 'other', status: 'Received' });
});

test('friend discount: follows the setting; 0 means no friend discount; settings read safely', async () => {
  world();
  const fay = () => mongo.db.normalize(mongo.get('customers', 'fay'));
  mongo.settings({ referral_discount_percent: '15', referral_reward_amount: '250' });
  assert.equal(await referral.getFirstOrderDiscountPercent(fay()), 15);
  mongo.settings({ referral_discount_percent: '0', referral_reward_amount: '0' });
  assert.equal(await referral.getFirstOrderDiscountPercent(fay()), 0);
  assert.deepEqual(await referral.getReferralSettings(), { rewardAmount: 0, discountPercent: 0 }, '0 stays 0');
  mongo.settings({});
  assert.deepEqual(await referral.getReferralSettings(), { rewardAmount: 200, discountPercent: 10 }, 'nothing saved: the defaults');
  mongo.settings({ referral_discount_percent: 'abc', referral_reward_amount: '' });
  assert.deepEqual(await referral.getReferralSettings(), { rewardAmount: 200, discountPercent: 10 }, 'unreadable: the defaults');
  mongo.settings({ referral_discount_percent: '250', referral_reward_amount: '-40' });
  assert.deepEqual(await referral.getReferralSettings(), { rewardAmount: 0, discountPercent: 100 }, 'never above 100% or below 0');
});

// ---------------------------------------------------------------- which discount an order gets
test('pickDiscount: gives exactly what the order page rule gave before (coupon replaces; else the better of offer and friend)', () => {
  const old = (offer, friend, coupon) => { let d = Math.max(offer, friend); if (coupon) d = coupon.discount_percent; return d; };
  const pcts = [0, 5, 10, 15, 20, 25, 50];
  let checked = 0;
  for (const offer of pcts) for (const friend of pcts) for (const coupon of [null, { discount_percent: 5 }, { discount_percent: 30 }]) {
    const got = referral.pickDiscount({ offerDiscount: offer, referralDiscount: friend, coupon });
    assert.equal(got.percent, old(offer, friend, coupon), `offer ${offer} friend ${friend} coupon ${coupon && coupon.discount_percent}`);
    checked++;
  }
  assert.equal(checked, 147);
});

test('pickDiscount: says WHY (coupon, friend, offer or none), and a tie goes to the friend discount', () => {
  const p = (offer, friend, coupon) => referral.pickDiscount({ offerDiscount: offer, referralDiscount: friend, coupon });
  assert.deepEqual(p(20, 10, { discount_percent: 5 }), { percent: 5, source: 'coupon' }, 'a coupon replaces everything, even a bigger offer');
  assert.deepEqual(p(0, 10, null), { percent: 10, source: 'friend' });
  assert.deepEqual(p(10, 10, null), { percent: 10, source: 'friend' }, 'same number: it is the friend discount (as the order page says)');
  assert.deepEqual(p(20, 10, null), { percent: 20, source: 'offer' }, 'never added together');
  assert.deepEqual(p(0, 0, null), { percent: 0, source: null });
  assert.deepEqual(p(15, 0, null), { percent: 15, source: 'offer' });
});

test('pickDiscount: odd inputs count as no discount (never NaN)', () => {
  for (const bad of [undefined, null, NaN, 'abc', '', {}]) {
    assert.deepEqual(referral.pickDiscount({ offerDiscount: bad, referralDiscount: bad, coupon: null }), { percent: 0, source: null });
  }
  assert.deepEqual(referral.pickDiscount({ offerDiscount: '20', referralDiscount: '10', coupon: null }), { percent: 20, source: 'offer' }, 'numbers typed as text still work');
});

// ---------------------------------------------------------------- cancelling gives things back
function orderWith(extra) {
  const o = Object.assign({ _id: 'o1', order_code: 'KKA-1', customer_id: 'rita', status: 'Received', wallet_used: 150, coupon_code: 'SAVE10' }, extra);
  mongo.seed('orders', [o]);
  return mongo.db.normalize(mongo.get('orders', 'o1'));
}

test('cancel: the wallet credit and the coupon use go back, and the order remembers it', async () => {
  world();
  mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE10', discount_percent: 10, max_uses: 5, used_count: 3, active: true }]);
  const back = await referral.releaseOrderCredits(orderWith());
  assert.deepEqual(back, { wallet: 150, coupon: true });
  assert.equal(wallet('rita'), 650);
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
  assert.equal(mongo.get('orders', 'o1').wallet_restored, true);
  assert.equal(mongo.get('orders', 'o1').coupon_released, true);
  assert.equal(credits('order_cancelled').length, 1);
  assert.equal(credits('order_cancelled')[0].amount, 150);
});

test('cancel: pressing Cancelled again, or twice at the same moment, gives back ONCE', async () => {
  world();
  mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE10', max_uses: 5, used_count: 3, active: true }]);
  const order = orderWith();
  await Promise.all([referral.releaseOrderCredits(order), referral.releaseOrderCredits(order), referral.releaseOrderCredits(order)]);
  assert.equal(wallet('rita'), 650, 'one give-back, not three');
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
  assert.equal(credits('order_cancelled').length, 1);
  const again = await referral.releaseOrderCredits(mongo.db.normalize(mongo.get('orders', 'o1')));
  assert.deepEqual(again, { wallet: 0, coupon: false });
  assert.equal(wallet('rita'), 650);
});

test('cancel: an order that used neither wallet nor coupon changes nothing (and writes nothing)', async () => {
  world();
  const before = mongo.calls.length;
  const back = await referral.releaseOrderCredits(orderWith({ wallet_used: 0, coupon_code: null }));
  assert.deepEqual(back, { wallet: 0, coupon: false });
  assert.equal(wallet('rita'), 500);
  assert.equal(mongo.calls.length, before);
  assert.deepEqual(await referral.releaseOrderCredits(null), { wallet: 0, coupon: false });
  assert.deepEqual(await referral.releaseOrderCredits({}), { wallet: 0, coupon: false });
});

test('cancel: a coupon-only order (guest) returns just the coupon use', async () => {
  world();
  mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE10', max_uses: 1, used_count: 1, active: true }]);
  const back = await referral.releaseOrderCredits(orderWith({ customer_id: null, wallet_used: 0 }));
  assert.deepEqual(back, { wallet: 0, coupon: true });
  assert.equal(mongo.get('coupons', 'c1').used_count, 0, 'the single use is available again');
});

test('cancel: a coupon count never goes below zero, and a deleted coupon does not break the cancel', async () => {
  world();
  mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE10', max_uses: 5, used_count: 0, active: true }]);
  await referral.releaseOrderCredits(orderWith({ wallet_used: 0 }));
  assert.equal(mongo.get('coupons', 'c1').used_count, 0);
  mongo.seed('coupons', []);
  const back = await referral.releaseOrderCredits(orderWith({ wallet_used: 0 }));
  assert.equal(back.coupon, true, 'nothing to give back to, but it did not fail');
});

test('cancel: wallet credit with no customer on the order is not paid to anyone', async () => {
  world();
  const back = await referral.releaseOrderCredits(orderWith({ customer_id: null, coupon_code: null }));
  assert.equal(back.wallet, 0);
  assert.equal(wallet('rita'), 500);
});

test('cancel: if the wallet cannot be credited, nothing is marked, so pressing Cancel again works', async () => {
  world();
  const order = orderWith({ coupon_code: null });
  mongo.failNext('customers', 'updateOne');
  await assert.rejects(() => referral.releaseOrderCredits(order), /pretend database failure/);
  assert.equal(mongo.get('orders', 'o1').wallet_restored, undefined);
  assert.equal(wallet('rita'), 500);
  const back = await referral.releaseOrderCredits(order);
  assert.equal(back.wallet, 150);
  assert.equal(wallet('rita'), 650);
});

// ---------------------------------------------------------------- re-opening takes them again
test('re-open: a cancelled order that comes back takes its wallet credit and coupon use again', async () => {
  world();
  mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE10', max_uses: 5, used_count: 3, active: true }]);
  await referral.releaseOrderCredits(orderWith());
  assert.equal(wallet('rita'), 650);
  const again = await referral.reclaimOrderCredits(mongo.db.normalize(mongo.get('orders', 'o1')));
  assert.deepEqual(again, { wallet: 150, walletShort: 0, coupon: true });
  assert.equal(wallet('rita'), 500, 'back to what it was while the order was live');
  assert.equal(mongo.get('coupons', 'c1').used_count, 3);
  assert.equal(mongo.get('orders', 'o1').wallet_restored, undefined);
  assert.equal(credits('order_reopened').length, 1);
  // and cancelling it once more works the same way again
  await referral.releaseOrderCredits(mongo.db.normalize(mongo.get('orders', 'o1')));
  assert.equal(wallet('rita'), 650);
  assert.equal(mongo.get('coupons', 'c1').used_count, 2);
});

test('re-open: two quick changes take it once; an order that never gave anything back takes nothing', async () => {
  world();
  mongo.seed('coupons', [{ _id: 'c1', code: 'SAVE10', max_uses: 5, used_count: 3, active: true }]);
  await referral.releaseOrderCredits(orderWith());
  const o = mongo.db.normalize(mongo.get('orders', 'o1'));
  await Promise.all([referral.reclaimOrderCredits(o), referral.reclaimOrderCredits(o)]);
  assert.equal(wallet('rita'), 500, 'taken once');
  assert.equal(mongo.get('coupons', 'c1').used_count, 3);
  const calm = await referral.reclaimOrderCredits(mongo.db.normalize(mongo.get('orders', 'o1')));
  assert.deepEqual(calm, { wallet: 0, walletShort: 0, coupon: false });
  assert.equal(wallet('rita'), 500);
  assert.deepEqual(await referral.reclaimOrderCredits(null), { wallet: 0, walletShort: 0, coupon: false });
});

test('re-open: if the customer already spent the returned credit, nothing is taken, the admin is told how much, and a later Cancel cannot hand it back twice', async () => {
  world();
  await referral.releaseOrderCredits(orderWith({ coupon_code: null }));
  mongo.get('customers', 'rita').wallet_balance = 40;            // she spent it in the meantime
  const again = await referral.reclaimOrderCredits(mongo.db.normalize(mongo.get('orders', 'o1')));
  assert.deepEqual(again, { wallet: 0, walletShort: 150, coupon: false });
  assert.equal(wallet('rita'), 40, 'never taken into the negative');
  assert.equal(mongo.get('orders', 'o1').wallet_restored, true, 'still remembered as already returned');
  const cancelAgain = await referral.releaseOrderCredits(mongo.db.normalize(mongo.get('orders', 'o1')));
  assert.equal(cancelAgain.wallet, 0, 'so cancelling again does not return it a second time');
  assert.equal(wallet('rita'), 40);
});

test('re-open: if taking the wallet credit fails, the order still remembers it was returned', async () => {
  world();
  await referral.releaseOrderCredits(orderWith({ coupon_code: null }));
  mongo.failNext('customers', 'updateOne');
  await assert.rejects(() => referral.reclaimOrderCredits(mongo.db.normalize(mongo.get('orders', 'o1'))), /pretend database failure/);
  assert.equal(mongo.get('orders', 'o1').wallet_restored, true);
  assert.equal(wallet('rita'), 650);
});
