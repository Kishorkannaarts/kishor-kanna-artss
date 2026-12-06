// services/refer.js
// The words, share links and picture settings for the Refer & Earn card and page.
// Pure functions (no database, no network), so they can be tested on their own.
//
// The amounts always come from the admin's referral settings (Admin > Referrals & Wallet),
// so the page can never promise a reward that the site does not actually pay.

// Which part of the picture stays visible when the frame crops it (Admin > Referrals & Wallet).
const FOCUS = { top: '18%', center: '50%', bottom: '82%' };

function positive(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// 1234567 -> "12,34,567" (Indian digit grouping, without relying on the server's locale data)
function groupIndian(digits) {
  const s = String(digits);
  if (s.length <= 3) return s;
  return s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + s.slice(-3);
}

// 200 -> "₹200", 199.5 -> "₹199.50", 125000 -> "₹1,25,000", 0 / junk -> ""
function rupees(v) {
  const n = positive(v);
  if (!n) return '';
  const cents = Math.round(n * 100);
  const whole = Math.floor(cents / 100);
  const frac = cents % 100;
  return '₹' + groupIndian(whole) + (frac ? '.' + String(frac).padStart(2, '0') : '');
}

// 10 -> "10%", 12.5 -> "12.5%", 250 -> "100%", 0 / junk -> ""
function percent(v) {
  const n = Math.min(100, positive(v));
  if (!n) return '';
  return String(Math.round(n * 10) / 10) + '%';
}

// Everything the card and page say, worked out from the two numbers the admin sets.
//   cfg = { rewardAmount, discountPercent }
function buildReferCopy(cfg) {
  const reward = rupees(cfg && cfg.rewardAmount);
  const discount = percent(cfg && cfg.discountPercent);

  // The sentence under the tagline, in pieces so the amounts can be shown in bold.
  let parts;
  if (reward && discount) {
    parts = [{ t: 'Invite your friends: they get ' }, { t: discount + ' OFF', b: true }, { t: ' their first order and you earn ' }, { t: reward, b: true }, { t: ' wallet credit.' }];
  } else if (reward) {
    parts = [{ t: 'Invite your friends and earn ' }, { t: reward, b: true }, { t: ' wallet credit when their first order is delivered.' }];
  } else if (discount) {
    parts = [{ t: 'Invite your friends: they get ' }, { t: discount + ' OFF', b: true }, { t: ' their first order.' }];
  } else {
    parts = [{ t: 'Invite your friends to discover handmade art.' }];
  }

  const steps = [
    { icon: 'share', title: 'Share your code', text: 'Send your code or invite link to a friend who loves art.' },
    discount
      ? { icon: 'gift', title: 'Friend gets ' + discount + ' off', text: 'They sign up with your code and the discount is applied to their first order.' }
      : { icon: 'gift', title: 'Friend joins', text: 'They create an account with your code.' },
    reward
      ? { icon: 'wallet', title: 'You earn ' + reward, text: 'Once their first order is delivered, ' + reward + ' is added to your wallet.' }
      : { icon: 'wallet', title: 'Spread the art', text: 'Every friend you bring helps more people find handmade art.' }
  ];

  const notes = [];
  if (discount) notes.push("Your friend's discount applies once, to their first order after they sign up with your code.");
  if (reward) notes.push('Your reward is added to your wallet after your friend\'s first order is delivered. Tick "Use my wallet balance" at checkout to spend it.');
  notes.push('Your code never changes, so you can share it as often as you like.');

  return {
    title: 'Refer & Earn',
    tagline: 'Share the art. Earn Rewards!',
    reward, discount,
    lineParts: parts,
    line: parts.map(p => p.t).join(''),
    steps, notes
  };
}

// The slim banner on the home page (views/partials/home/refer.ejs): a small coupon-style box and a button that opens the
// Refer & Earn page. It uses the same two numbers as the card and the page, so it can never promise something the site does
// not pay. When both are 0 there is nothing to promise, so this returns null and the home page leaves the banner out.
//   cfg = { rewardAmount, discountPercent }
function buildReferBanner(cfg) {
  const reward = rupees(cfg && cfg.rewardAmount);
  const discount = percent(cfg && cfg.discountPercent);
  if (!reward && !discount) return null;
  const cells = [];
  if (discount) cells.push({ label: 'Friend gets', value: discount, suffix: 'OFF', note: 'on their first order' });
  if (reward) cells.push({ label: 'You earn', value: reward, suffix: '', note: 'wallet credit' });
  return {
    eyebrow: 'Refer & Earn',
    line: 'Send your code to a friend who loves art.',
    cells,
    href: '/refer-and-earn',
    cta: 'Get My Code',                 // a visitor who is not logged in
    ctaLoggedIn: 'Share My Code',       // a logged-in customer (the page shows their own code and the share buttons)
    reward, discount
  };
}

// The invite link and ready-made messages for one customer's code.
//   o = { code, siteUrl, siteName, discountPercent }
function buildShare(o) {
  const code = String((o && o.code) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  if (!code) return null;
  const base = String((o && o.siteUrl) || '').replace(/\/+$/, '');
  const siteName = String((o && o.siteName) || 'this art studio').replace(/\s+/g, ' ').trim().slice(0, 80) || 'this art studio';
  const discount = percent(o && o.discountPercent);
  const link = base + '/account/signup?ref=' + encodeURIComponent(code);
  const text = 'I love the hand-made art at ' + siteName + '. Sign up with my code ' + code + (discount ? ' and get ' + discount + ' off your first order.' : '.');
  return {
    code, link, text,
    title: siteName,
    whatsapp: 'https://wa.me/?text=' + encodeURIComponent(text + ' ' + link),
    email: 'mailto:?subject=' + encodeURIComponent('A gift from ' + siteName) + '&body=' + encodeURIComponent(text + '\n\n' + link)
  };
}

// The picture the admin uploaded (or nothing, in which case the card draws its own illustration).
// Only https links or links on this site are accepted (never "javascript:" or "data:" links).
function pictureOf(settings) {
  const s = settings || {};
  const raw = String(s.refer_image_url == null ? '' : s.refer_image_url).trim();
  const url = raw.length <= 500 && /^(\/(?!\/)|https:\/\/)\S+$/i.test(raw) ? raw : '';   // too long = not ours, never cut short
  const focus = Object.prototype.hasOwnProperty.call(FOCUS, s.refer_image_focus) ? s.refer_image_focus : 'top';
  return { url, focus, pos: FOCUS[focus] };
}

module.exports = { FOCUS, rupees, percent, buildReferCopy, buildReferBanner, buildShare, pictureOf };
