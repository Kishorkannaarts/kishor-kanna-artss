// referral.js
// Referral + wallet rewards system.
//
// How it works:
//   1. Every customer gets a unique referral_code the moment they sign up.
//   2. They share a link like  https://yoursite.in/account/signup?ref=CODE
//   3. A friend who signs up through that link is linked to them
//      (customer.referred_by = referrer's id) and a row is added to the
//      `referrals` collection with status 'pending'.
//   4. When that friend's FIRST order is marked "Delivered" in the admin
//      panel, the referrer is credited a wallet reward (see
//      referral_reward_amount in Settings) and the referral row is marked
//      'rewarded'. The referred friend also gets an automatic discount on
//      their first order (see referral_discount_percent in Settings).
//   5. Wallet balance can be redeemed against any future order.
//
// This file is intentionally self-contained (same pattern as mailer.js /
// notify.js) so it can be required from server.js with a single line.

const db = require('./db');
const { inr } = require('./services/money');
const mailer = require('./mailer');

// ---------- Settings (with sensible defaults if admin hasn't set them) ----------
// The reward and the friend discount, read from a settings object that is already loaded (no database call), so a page that
// has the settings in hand (like the home page) can use exactly the same rules as everything else.
function referralSettingsFrom(settings) {
  const s = settings || {};
  // 0 is a real choice (it switches that part off). Only a missing or unreadable value falls back to the default.
  const read = (v, fallback) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fallback; };
  return {
    rewardAmount: Math.max(0, read(s.referral_reward_amount, 200)),
    discountPercent: Math.min(100, Math.max(0, read(s.referral_discount_percent, 10)))
  };
}

async function getReferralSettings() {
  return referralSettingsFrom(await db.getAllSettings());
}

// ---------- Referral code generation ----------
function makeCandidateCode(name) {
  const base = String(name || 'FRIEND').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4) || 'FRND';
  const rand = Math.floor(1000 + Math.random() * 9000); // 4 digits
  return `${base}${rand}`;
}

// Generates a referral code that isn't already in use. Extremely unlikely to
// collide (4 letters + 4 digits), but we check anyway since it must be unique.
async function generateUniqueReferralCode(name) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = makeCandidateCode(name);
    const existing = await db.findOne('customers', { referral_code: code });
    if (!existing) return code;
  }
  // Fallback: timestamp-based, effectively guaranteed unique.
  return `FRND${Date.now().toString().slice(-6)}`;
}

// A customer who signed up before referral codes existed gets one the first time they open a
// Refer & Earn page. Returns the customer (reloaded, with the code on it).
async function ensureReferralCode(customer) {
  if (!customer || customer.referral_code) return customer;
  const code = await generateUniqueReferralCode(customer.name);
  await db.updateById('customers', customer.id, { referral_code: code });
  return db.normalize(await db.findById('customers', customer.id));
}

// ---------- Reading a code a friend typed ----------
// People type codes in lower case, with spaces or dashes, or paste the whole invite link. All of these work.
function cleanReferralCode(raw) {
  let s = String(raw === undefined || raw === null ? '' : raw).trim();
  const fromLink = /[?&]ref=([^&#\s]+)/i.exec(s);   // a whole invite link was pasted
  if (fromLink) s = fromLink[1];
  return s.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 20);
}

// The customer who owns a code, or null if there is no such code.
async function findReferrerByCode(raw) {
  const code = cleanReferralCode(raw);
  if (!code) return null;
  return (await db.findOne('customers', { referral_code: code })) || null;
}

// ---------- Linking a new signup to whoever referred them ----------
// Call this right after a new customer account is created. `refCode` is
// whatever came in on ?ref=CODE (signup page) or the referral form field.
async function linkReferralIfAny(newCustomer, refCode) {
  if (!refCode) return;
  const referrer = await findReferrerByCode(refCode);
  if (!referrer || referrer._id.toString() === newCustomer.id) return; // no self-referrals

  await db.updateById('customers', newCustomer.id, { referred_by: referrer._id.toString() });
  await db.insertOne('referrals', {
    referrer_id: referrer._id.toString(),
    referred_id: newCustomer.id,
    referred_name: newCustomer.name,
    referred_email: newCustomer.email,
    status: 'pending',
    rewarded_at: null
  });
}

// ---------- Discount for the referred customer's first order ----------
// Returns 0 if not eligible (not referred, or already placed an order before).
// An order that was cancelled does not count: that friend never really used the discount.
async function getFirstOrderDiscountPercent(customer) {
  if (!customer || !customer.referred_by) return 0;
  const priorOrders = await db.count('orders', { customer_id: customer.id, status: { $ne: 'Cancelled' } });
  if (priorOrders > 0) return 0;
  const { discountPercent } = await getReferralSettings();
  return discountPercent;
}

// ---------- Crediting the referrer once the referred friend's order is delivered ----------
// Call this whenever an order's status is changed to "Delivered".
// Safe to call any number of times, even at the same moment (a double tap on "Delivered"):
// the referral row is taken in ONE step, so the referrer is paid once and never twice.
async function rewardIfEligible(customerId) {
  if (!customerId) return;
  const pending = db.normalize(await db.findOne('referrals', { referred_id: customerId, status: 'pending' }));
  if (!pending) return; // this customer wasn't referred, or was already rewarded

  const { rewardAmount } = await getReferralSettings();
  const referrer = db.normalize(await db.findById('customers', pending.referrer_id));
  if (!referrer) return;

  const mdb = await db.getDB();
  const rowId = new db.ObjectId(pending.id);
  const amount = rewardAmount > 0 ? rewardAmount : 0;
  const taken = await mdb.collection('referrals').updateOne(
    { _id: rowId, status: 'pending' },
    { $set: { status: 'rewarded', rewarded_at: new Date().toISOString(), reward_amount: amount } });
  if (taken.modifiedCount !== 1) return; // another click got here first and is paying the reward
  if (!amount) return;                   // the admin set the reward to 0: nothing to pay, nothing to email

  try {
    // $inc, not "old balance + reward": the wallet may have been used at checkout a moment ago.
    await mdb.collection('customers').updateOne({ _id: new db.ObjectId(referrer.id) }, { $inc: { wallet_balance: amount } });
  } catch (err) {
    // Could not pay: put the row back so the next "Delivered" click tries again.
    await mdb.collection('referrals').updateOne({ _id: rowId }, { $set: { status: 'pending', rewarded_at: null }, $unset: { reward_amount: '' } }).catch(() => {});
    throw err;
  }
  await mdb.collection('wallet_transactions').insertOne({
    customer_id: referrer.id, type: 'credit', amount, reason: 'referral_reward', referral_id: pending.id, created_at: new Date().toISOString()
  }).catch(() => {});

  if (referrer.email) {
    const s = await db.getAllSettings();
    mailer.sendMail({
      to: referrer.email,
      subject: `You earned ${inr(amount)} in ${s.site_name} wallet credit! 🎉`,
      html: `Hi ${referrer.name},<br><br>Great news — your friend ${pending.referred_name || ''} just received their first order, ` +
        `so we've added <b>${inr(amount)}</b> to your ${s.site_name} wallet.<br><br>` +
        `Use it on your next order — just tick "Use my wallet balance" at checkout.<br><br>— ${s.site_name}`
    });
  }
}

// ---------- Giving back what a cancelled order had used ----------
// An order that used wallet credit and/or a coupon takes them the moment it is placed. If the order is
// then cancelled, the wallet amount goes back to the customer and the coupon gets its use back.
// Safe to call more than once (or at the same moment): each part is marked on the order the first time.
async function releaseOrderCredits(order) {
  const out = { wallet: 0, coupon: false };
  if (!order || !order.id) return out;
  const mdb = await db.getDB();
  const orderId = new db.ObjectId(order.id);
  const stamp = () => new Date().toISOString();

  const walletAmount = Number(order.wallet_used) || 0;
  if (walletAmount > 0 && order.customer_id) {
    const first = await mdb.collection('orders').updateOne({ _id: orderId, wallet_restored: { $ne: true } }, { $set: { wallet_restored: true, wallet_restored_at: stamp() } });
    if (first.modifiedCount === 1) {
      try {
        await mdb.collection('customers').updateOne({ _id: new db.ObjectId(order.customer_id) }, { $inc: { wallet_balance: walletAmount } });
      } catch (err) {
        await mdb.collection('orders').updateOne({ _id: orderId }, { $unset: { wallet_restored: '', wallet_restored_at: '' } }).catch(() => {});
        throw err;
      }
      out.wallet = walletAmount;
      await mdb.collection('wallet_transactions').insertOne({
        customer_id: order.customer_id, type: 'credit', amount: walletAmount, reason: 'order_cancelled', order_code: order.order_code, created_at: stamp()
      }).catch(() => {});
    }
  }

  if (order.coupon_code) {
    const first = await mdb.collection('orders').updateOne({ _id: orderId, coupon_released: { $ne: true } }, { $set: { coupon_released: true } });
    if (first.modifiedCount === 1) {
      try {
        await mdb.collection('coupons').updateOne({ code: order.coupon_code, used_count: { $gt: 0 } }, { $inc: { used_count: -1 } });
      } catch (err) {
        await mdb.collection('orders').updateOne({ _id: orderId }, { $unset: { coupon_released: '' } }).catch(() => {});
        throw err;
      }
      out.coupon = true;
    }
  }
  return out;
}

// The reverse: the admin moved a cancelled order back to an active status ("it was a mistake"), so the order
// needs its wallet credit and coupon use again. The wallet money is taken back only if the customer still has it;
// if they have already spent it, nothing is taken and `walletShort` says how much the admin should look at.
async function reclaimOrderCredits(order) {
  const out = { wallet: 0, walletShort: 0, coupon: false };
  if (!order || !order.id) return out;
  const mdb = await db.getDB();
  const orderId = new db.ObjectId(order.id);
  const stamp = () => new Date().toISOString();

  const walletAmount = Number(order.wallet_used) || 0;
  if (walletAmount > 0 && order.customer_id) {
    const first = await mdb.collection('orders').updateOne({ _id: orderId, wallet_restored: true }, { $unset: { wallet_restored: '', wallet_restored_at: '' } });
    if (first.modifiedCount === 1) {
      const putMarkerBack = () => mdb.collection('orders').updateOne({ _id: orderId }, { $set: { wallet_restored: true, wallet_restored_at: stamp() } }).catch(() => {});
      let took;
      try {
        took = await mdb.collection('customers').updateOne({ _id: new db.ObjectId(order.customer_id), wallet_balance: { $gte: walletAmount } }, { $inc: { wallet_balance: -walletAmount } });
      } catch (err) { await putMarkerBack(); throw err; }
      if (took.modifiedCount === 1) {
        out.wallet = walletAmount;
        await mdb.collection('wallet_transactions').insertOne({
          customer_id: order.customer_id, type: 'debit', amount: walletAmount, reason: 'order_reopened', order_code: order.order_code, created_at: stamp()
        }).catch(() => {});
      } else {
        await putMarkerBack();      // the credit stays with the customer, and a second Cancel cannot hand it back again
        out.walletShort = walletAmount;
      }
    }
  }

  if (order.coupon_code) {
    const first = await mdb.collection('orders').updateOne({ _id: orderId, coupon_released: true }, { $unset: { coupon_released: '' } });
    if (first.modifiedCount === 1) {
      try {
        await mdb.collection('coupons').updateOne({ code: order.coupon_code }, { $inc: { used_count: 1 } });
      } catch (err) {
        await mdb.collection('orders').updateOne({ _id: orderId }, { $set: { coupon_released: true } }).catch(() => {});
        throw err;
      }
      out.coupon = true;
    }
  }
  return out;
}

// ---------- Which discount an order gets, and why ----------
// One coupon replaces everything. Otherwise the better of the site-wide offer and the friend discount
// applies (never both added together). `source` is saved on the order so the admin can see why.
function pickDiscount({ offerDiscount, referralDiscount, coupon }) {
  if (coupon) return { percent: coupon.discount_percent, source: 'coupon' };
  const offer = Number(offerDiscount) || 0;
  const friend = Number(referralDiscount) || 0;
  if (friend > 0 && friend >= offer) return { percent: friend, source: 'friend' };
  if (offer > 0) return { percent: offer, source: 'offer' };
  return { percent: 0, source: null };
}

// ---------- Wallet redemption at checkout ----------
// Given the customer and the price after coupon/referral discount, works out
// how much wallet balance can actually be used (never more than they have,
// never more than the order is worth).
function calcWalletRedemption(customer, priceAfterDiscount, wantsToUseWallet) {
  if (!customer || !wantsToUseWallet || !priceAfterDiscount) return 0;
  const available = customer.wallet_balance || 0;
  return Math.max(0, Math.min(available, priceAfterDiscount));
}

module.exports = {
  getReferralSettings,
  referralSettingsFrom,
  generateUniqueReferralCode,
  ensureReferralCode,
  cleanReferralCode,
  findReferrerByCode,
  linkReferralIfAny,
  getFirstOrderDiscountPercent,
  rewardIfEligible,
  releaseOrderCredits,
  reclaimOrderCredits,
  pickDiscount,
  calcWalletRedemption
};
