// The Refer & Earn card and page (services/refer.js, views/partials/refer-card.ejs, views/refer.ejs) and the admin picture upload.
// Checked without a browser:
//  - the words always use the amounts the admin set (never a number typed into the page), whatever those amounts are
//  - the invite link, WhatsApp / email messages and the share text for a customer's code
//  - the picture setting only ever lets through safe links, and falls back to the card's own drawing
//  - the wiring: public page, account page, sitemap, footer and menu links, the admin upload route (admin only, picture
//    checked before saving, remove option), nothing the site security policy blocks (blob: pictures, inline on...= handlers),
//    EJS tags are balanced, and only website colour variables are used
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { FOCUS, rupees, percent, buildReferCopy, buildShare, pictureOf } = require('../services/refer');

// ---------------------------------------------------------------- amounts
test('rupees: whole amounts, paise and Indian digit grouping; nothing for zero or junk', () => {
  assert.equal(rupees(200), '₹200');
  assert.equal(rupees('200'), '₹200');
  assert.equal(rupees(199.5), '₹199.50');
  assert.equal(rupees(0.5), '₹0.50');
  assert.equal(rupees(1000), '₹1,000');
  assert.equal(rupees(125000), '₹1,25,000');
  assert.equal(rupees(1234567), '₹12,34,567');
  for (const bad of [0, -5, 'abc', '', null, undefined, NaN, Infinity]) assert.equal(rupees(bad), '', 'rupees(' + String(bad) + ')');
});

test('percent: tidy numbers, never above 100, nothing for zero or junk', () => {
  assert.equal(percent(10), '10%');
  assert.equal(percent('10'), '10%');
  assert.equal(percent(12.5), '12.5%');
  assert.equal(percent(250), '100%');
  for (const bad of [0, -1, 'x', '', null, undefined, NaN]) assert.equal(percent(bad), '', 'percent(' + String(bad) + ')');
});

// ---------------------------------------------------------------- the words
test('the card says what the admin settings say (reward and friend discount)', () => {
  const c = buildReferCopy({ rewardAmount: 200, discountPercent: 10 });
  assert.equal(c.title, 'Refer & Earn');
  assert.equal(c.tagline, 'Share the art. Earn Rewards!');
  assert.equal(c.line, 'Invite your friends: they get 10% OFF their first order and you earn ₹200 wallet credit.');
  assert.deepEqual(c.lineParts.filter((p) => p.b).map((p) => p.t), ['10% OFF', '₹200'], 'only the two amounts are bold');
  assert.equal(c.lineParts.map((p) => p.t).join(''), c.line);
  assert.deepEqual(c.steps.map((s) => s.icon), ['share', 'gift', 'wallet']);
  assert.equal(c.steps[1].title, 'Friend gets 10% off');
  assert.equal(c.steps[2].title, 'You earn ₹200');
  assert.match(c.steps[2].text, /₹200 is added to your wallet/);
  assert.equal(c.notes.length, 3);
});

test('change the settings and every sentence changes with them (the page never promises a number the site does not pay)', () => {
  const c = buildReferCopy({ rewardAmount: '500', discountPercent: '15' });
  const all = [c.line, ...c.steps.map((s) => s.title + ' ' + s.text), ...c.notes].join(' | ');
  assert.match(all, /₹500/);
  assert.match(all, /15%/);
  assert.ok(!/₹200|10%/.test(all), 'no leftover default amount: ' + all);
});

test('only a reward, only a discount, or neither: each reads naturally', () => {
  const r = buildReferCopy({ rewardAmount: 300, discountPercent: 0 });
  assert.equal(r.line, 'Invite your friends and earn ₹300 wallet credit when their first order is delivered.');
  assert.equal(r.steps[1].title, 'Friend joins');
  assert.equal(r.notes.length, 2);
  const d = buildReferCopy({ rewardAmount: 0, discountPercent: 20 });
  assert.equal(d.line, 'Invite your friends: they get 20% OFF their first order.');
  assert.equal(d.steps[2].title, 'Spread the art');
  const n = buildReferCopy({ rewardAmount: 0, discountPercent: 0 });
  assert.equal(n.line, 'Invite your friends to discover handmade art.');
  assert.equal(n.notes.length, 1);
  assert.equal(n.reward, ''); assert.equal(n.discount, '');
});

test('odd or missing settings never print "NaN", "undefined" or "null"', () => {
  for (const cfg of [undefined, null, {}, { rewardAmount: 'abc', discountPercent: null }, { rewardAmount: -3, discountPercent: 'x' }, { rewardAmount: Infinity }]) {
    const c = buildReferCopy(cfg);
    const all = JSON.stringify(c);
    assert.ok(!/NaN|undefined|null/.test(all), JSON.stringify(cfg) + ' -> ' + all);
    assert.equal(c.steps.length, 3);
    assert.ok(c.line.length > 10);
  }
});

// ---------------------------------------------------------------- invite link and messages
test('invite link: signup page with ?ref=CODE, no double slash, shareable messages', () => {
  const s = buildShare({ code: 'PRIY4821', siteUrl: 'https://kishorkannaarts.com/', siteName: 'Kishor Kanna Arts', discountPercent: 10 });
  assert.equal(s.code, 'PRIY4821');
  assert.equal(s.link, 'https://kishorkannaarts.com/account/signup?ref=PRIY4821');
  assert.equal(s.title, 'Kishor Kanna Arts');
  assert.equal(s.text, 'I love the hand-made art at Kishor Kanna Arts. Sign up with my code PRIY4821 and get 10% off your first order.');
  assert.ok(s.whatsapp.startsWith('https://wa.me/?text='));
  assert.equal(decodeURIComponent(s.whatsapp.slice('https://wa.me/?text='.length)), s.text + ' ' + s.link);
  assert.ok(s.email.startsWith('mailto:?subject='));
  assert.match(decodeURIComponent(s.email), /subject=A gift from Kishor Kanna Arts&body=I love the hand-made art/);
  assert.ok(decodeURIComponent(s.email).endsWith('\n\n' + s.link));
});

test('invite link: no code means no share; the code is cleaned; no discount means no "off" promise', () => {
  assert.equal(buildShare({ code: '', siteUrl: 'https://x.com' }), null);
  assert.equal(buildShare({ code: '  <>/ ', siteUrl: 'https://x.com' }), null);
  assert.equal(buildShare(undefined), null);
  assert.equal(buildShare({ code: ' a b/<c> ', siteUrl: 'https://x.com' }).code, 'abc');
  assert.equal(buildShare({ code: 'A'.repeat(40), siteUrl: 'https://x.com' }).code.length, 24);
  const plain = buildShare({ code: 'ABC123', siteUrl: 'https://x.com', siteName: '', discountPercent: 0 });
  assert.ok(!/ off /i.test(plain.text), plain.text);
  assert.equal(plain.title, 'this art studio');
  assert.equal(buildShare({ code: 'ABC123', siteUrl: 'https://x.com', siteName: 'S'.repeat(200) }).title.length, 80);
  // special characters in names are encoded, never left to break the link
  const odd = buildShare({ code: 'ABC123', siteUrl: 'https://x.com', siteName: 'Art & "Soul" <b>' });
  assert.ok(!/[&"<> ]/.test(odd.whatsapp.slice('https://wa.me/?text='.length)), 'whatsapp text is fully encoded');
});

// ---------------------------------------------------------------- the picture setting
test('picture: nothing set means the card draws its own illustration', () => {
  assert.deepEqual(pictureOf({}), { url: '', focus: 'top', pos: '18%' });
  assert.deepEqual(pictureOf(null), { url: '', focus: 'top', pos: '18%' });
  assert.deepEqual(pictureOf({ refer_image_url: '   ' }), { url: '', focus: 'top', pos: '18%' });
});

test('picture: only https links and links on this site are used', () => {
  assert.equal(pictureOf({ refer_image_url: 'https://res.cloudinary.com/x/image/upload/v1/kishor-kanna-arts/refer/a.jpg' }).url, 'https://res.cloudinary.com/x/image/upload/v1/kishor-kanna-arts/refer/a.jpg');
  assert.equal(pictureOf({ refer_image_url: '/public/images/refer.jpg' }).url, '/public/images/refer.jpg');
  assert.equal(pictureOf({ refer_image_url: '  https://x.com/a.jpg  ' }).url, 'https://x.com/a.jpg');
  for (const bad of ['javascript:alert(1)', 'data:image/svg+xml;base64,AAAA', '//evil.example/a.jpg', 'http://insecure.example/a.jpg', 'https://x.com/a b.jpg', 'ftp://x.com/a.jpg', 'x.jpg', '<img src=x>']) {
    assert.equal(pictureOf({ refer_image_url: bad }).url, '', bad);
  }
  assert.equal(pictureOf({ refer_image_url: 'https://x.com/' + 'a'.repeat(600) }).url, '', 'absurdly long links are dropped');
});

test('picture: the "keep this part visible" choice maps to a CSS position, with a safe default', () => {
  assert.deepEqual(FOCUS, { top: '18%', center: '50%', bottom: '82%' });
  for (const k of Object.keys(FOCUS)) assert.match(FOCUS[k], /^\d{1,3}%$/);
  assert.equal(pictureOf({ refer_image_focus: 'center' }).pos, '50%');
  assert.equal(pictureOf({ refer_image_focus: 'bottom' }).pos, '82%');
  assert.equal(pictureOf({ refer_image_focus: 'top' }).pos, '18%');
  assert.equal(pictureOf({ refer_image_focus: 'left; background: red' }).pos, '18%', 'unknown values never reach the stylesheet');
  assert.equal(pictureOf({ refer_image_focus: '__proto__' }).focus, 'top');
});

// ---------------------------------------------------------------- the wiring (read as text, like the other page tests)
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const publicRoutes = read('routes/public.js');
const adminRoutes = read('routes/admin/core.js');
const accountRoutes = read('routes/account.js');
const card = read('views/partials/refer-card.ejs');
const page = read('views/refer.ejs');
const account = read('views/account/referrals.ejs');
const adminView = read('views/admin/referrals.ejs');
const markup = (src) => src.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<%[\s\S]*?%>/g, '');

// EJS silently drops a stray "%>" in plain text, which would break the page on the live site: tags must strictly alternate.
function ejsProblems(src) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => src.slice(0, i).split('\n').length;
  while ((m = re.exec(src))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}

test('every Refer & Earn template has balanced EJS tags', () => {
  assert.deepEqual(ejsProblems(card), [], 'views/partials/refer-card.ejs');
  assert.deepEqual(ejsProblems(page), [], 'views/refer.ejs');
  assert.deepEqual(ejsProblems(account), [], 'views/account/referrals.ejs');
  assert.deepEqual(ejsProblems(adminView), [], 'views/admin/referrals.ejs');
  assert.deepEqual(ejsProblems('a <%= 1 %> b %> c'), ['line 1: stray "%>" in plain text'], 'the checker itself works');
});

test('public page: /refer-and-earn (and /refer) show the real settings, the real code and the admin picture', () => {
  assert.match(publicRoutes, /app\.get\('\/refer', \(req, res\) => res\.redirect\(301, '\/refer-and-earn'\)\)/);
  assert.match(publicRoutes, /app\.get\('\/refer-and-earn', ah\(/);
  assert.match(publicRoutes, /referral\.getReferralSettings\(\)/);
  assert.match(publicRoutes, /refer\.buildReferCopy\(\{ rewardAmount, discountPercent \}\)/);
  assert.match(publicRoutes, /referral\.ensureReferralCode\(customer\)/);
  assert.match(publicRoutes, /refer\.buildShare\(\{ code: customer\.referral_code, siteUrl: res\.locals\.siteUrl/);
  assert.match(publicRoutes, /picture: refer\.pictureOf\(res\.locals\.settings\)/);
  assert.match(publicRoutes, /res\.render\('refer', \{/);
  // only the logged-in customer's own code is ever shown
  assert.match(publicRoutes, /req\.session && req\.session\.customerId/);
  assert.match(publicRoutes, /\{ loc: '\/refer-and-earn', priority: '0\.5', changefreq: 'monthly' \}/, 'listed in the sitemap');
});

test('account page: same card, same words, same picture', () => {
  assert.match(accountRoutes, /refer\.buildReferCopy\(\{ rewardAmount, discountPercent \}\)/);
  assert.match(accountRoutes, /refer\.buildShare\(\{ code: customer\.referral_code, siteUrl: res\.locals\.siteUrl/);
  assert.match(accountRoutes, /res\.render\('account\/referrals', \{[^}]*copy, share, picture: refer\.pictureOf\(res\.locals\.settings\) \}\)/);
  assert.match(account, /include\('\.\.\/partials\/refer-card', \{[^}]*rfHeading: 'h2'/);
  assert.match(page, /include\('partials\/refer-card', \{[^}]*rfHeading: 'h1'/);
  assert.match(page, /rfNext: '\/refer-and-earn'/);
  assert.match(account, /rfNext: '\/account\/referrals'/);
});

test('a customer from before referral codes existed gets one when they open the page', () => {
  const referral = read('referral.js');
  assert.match(referral, /async function ensureReferralCode\(customer\)/);
  assert.match(referral, /if \(!customer \|\| customer\.referral_code\) return customer;/);
  assert.match(referral, /^\s*ensureReferralCode,$/m, 'exported');
});

test('admin picture upload: admin only, a real picture only, then saved, replaced or removed', () => {
  const i = adminRoutes.indexOf("app.post('/admin/referrals/picture'");
  assert.ok(i > 0, 'the route exists');
  const route = adminRoutes.slice(i, adminRoutes.indexOf("app.post('/admin/referrals/settings'"));
  assert.match(route, /^app\.post\('\/admin\/referrals\/picture', requireAdmin, /, 'login required before anything else');
  // multipart forms are read by multer first (the global CSRF check skips them), then the token is checked
  assert.ok(route.indexOf("memoryUpload.single('refer_image')") > 0 && route.indexOf("memoryUpload.single('refer_image')") < route.indexOf('csrfCheck'), 'picture is read, then the token is checked');
  assert.match(route, /if \(err\) return res\.redirect\('\/admin\/referrals\?picture=badfile'\)/);
  assert.match(route, /\['top', 'center', 'bottom'\]\.includes\(b\.refer_image_focus\) \? b\.refer_image_focus : 'top'/);
  assert.match(route, /b\.remove_picture === 'on'[\s\S]*setSetting\('refer_image_url', ''\)/);
  assert.match(route, /uploadImage\(req\.file, 'refer'\)/);
  assert.match(route, /setSetting\('refer_image_url', url\)/);
  assert.match(route, /INVALID_FILE_TYPE/);
  assert.match(route, /res\.redirect\('\/admin\/referrals\?picture=' \+ flag\)/);
  // the admin page hands the picture, the message and whether Cloudinary is set up to the view
  assert.match(adminRoutes, /picture: refer\.pictureOf\(res\.locals\.settings\),\s*pictureFlash: \['saved', 'failed', 'badfile'\]\.includes\(req\.query\.picture\) \? req\.query\.picture : '',\s*cloudinaryReady: !!process\.env\.CLOUDINARY_CLOUD_NAME/);
});

test('admin page: picture form posts a file, offers the three focus choices and a remove option', () => {
  const formTag = (adminView.match(/<form\b[^>]*action="\/admin\/referrals\/picture"[^>]*>/i) || [''])[0];
  assert.ok(formTag, 'the picture form exists');
  assert.match(formTag, /method="POST"/i);
  assert.match(formTag, /enctype="multipart\/form-data"/i, 'a form that carries a file');
  assert.match(adminView, /<input[^>]*type="file"[^>]*name="refer_image"[^>]*accept="image\//i);
  assert.match(adminView, /\[\['top','Top \(faces\)'\],\['center','Middle'\],\['bottom','Bottom'\]\]/, 'Top / Middle / Bottom');
  assert.match(adminView, /<input type="radio" name="refer_image_focus" value="<%= o\[0\] %>" <%= picture\.focus === o\[0\] \? 'checked' : '' %>>/, 'the saved choice is pre-selected');
  assert.match(adminView, /name="remove_picture"/);
  assert.match(adminView, /href="\/refer-and-earn"/);
  assert.match(adminView, /Cloudinary/i, 'tells the admin when picture storage is not set up');
  // the reward settings form is still there
  assert.match(adminView, /action="\/admin\/referrals\/settings"/);
});

// ---------------------------------------------------------------- what the site security policy allows
test('nothing the site security policy blocks: no blob: pictures, no inline on...= handlers', () => {
  for (const [name, src] of Object.entries({ card, page, account, adminView })) {
    assert.ok(!/blob:/.test(src), name + ' uses a blob: address');
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(markup(src)), name + ' has an inline event handler');
  }
  // copying and sharing are wired with listeners, and nothing is written into the page as HTML
  const script = card.slice(card.indexOf('<script>'));
  assert.match(script, /addEventListener\('click'/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(script), 'the card script never writes HTML');
});

test('copy and share: modern clipboard, old-browser fallback, the phone share sheet, and chips when there is none', () => {
  const script = card.slice(card.indexOf('<script>'));
  assert.match(script, /document\.currentScript/);
  assert.match(script, /navigator\.clipboard && window\.isSecureContext/);
  assert.match(script, /document\.execCommand && document\.execCommand\('copy'\)/);
  assert.match(script, /navigator\.share\(data\)/);
  assert.match(script, /err\.name !== 'AbortError'/, 'closing the share sheet is not treated as a failure');
  assert.match(script, /e\.key === 'Escape'/);
  assert.match(script, /aria-expanded/);
  assert.match(script, /Code copied!/);
  assert.match(script, /Invite link copied!/);
  // the script (and the copy / share buttons) only exist for a logged-in customer who has a code
  assert.match(card, /<% if \(_share\) \{ %>\s*<script>/);
  assert.match(card, /<button type="button" class="rf-dark" data-rf-copy="code">/);
  assert.match(card, /<button type="button" class="rf-share" data-rf-share aria-expanded="false">/);
});

test('logged out: a locked code box with Log in / Get My Code, and the way back is remembered', () => {
  assert.match(card, /class="rf-code is-locked"/);
  assert.match(card, /href="\/account\/login\?next=<%= _next %>"/);
  assert.match(card, /href="\/account\/signup\?next=<%= _next %>"/);
  assert.match(card, /const _next = encodeURIComponent\(/);
});

test('the heading: one h1 on the public page, an h2 inside the account', () => {
  assert.match(card, /const _tag = \(typeof rfHeading !== 'undefined' && rfHeading === 'h1'\) \? 'h1' : 'h2';/);
  assert.match(card, /<<%= _tag %> class="rf-title">/);
  assert.ok(!/<h1/i.test(markup(page)), 'the page template itself adds no second h1');
});

test('the picture: the admin photo when there is one, else the card draws its own; cropped by the chosen focus; light and dark', () => {
  assert.match(card, /_pic\.url \? \(\(typeof cld === 'function'\) \? cld\(_pic\.url, 'c_limit,w_1100'\) : _pic\.url\) : ''/);
  assert.match(card, /object-fit: cover; object-position: center var\(--rf-pos, 18%\)/);
  assert.match(card, /style="--rf-pos: <%= _pic\.pos %>;"/);
  assert.match(card, /<svg viewBox="0 0 600 400"[^>]*role="img"/, 'the built-in drawing');
  assert.match(card, /loading="lazy" decoding="async"/);
  assert.match(card, /\[data-theme="dark"\]|var\(--rf-bg\)/);
});

test('colours: only website colour variables (plus a few fixed shades inside the drawing and for old browsers)', () => {
  const css = (card.match(/<style>[\s\S]*?<\/style>/) || [''])[0] + card.slice(card.indexOf('<div class="rf-card">'));
  const stripped = css.replace(/var\(--[a-z0-9-]+,\s*[^)]*\)/g, 'var()').replace(/&#\d+;/g, '');
  const hex = [...new Set(stripped.match(/#[0-9a-fA-F]{3,8}\b/g) || [])];
  assert.deepEqual(hex.sort(), ['#000', '#2b1b13', '#f3e7c8'].sort(), 'unexpected fixed colours: ' + hex.join(' '));
  for (const v of ['--gold', '--accent', '--accent-dark', '--bg-primary', '--bg-secondary', '--text-primary', '--text-secondary', '--border-color', '--font-display', '--font-body']) {
    assert.ok(card.includes('var(' + v), 'card uses the website variable ' + v);
  }
});

test('the card is easy to find: footer link, default More menu link, and no dead links', () => {
  assert.match(read('views/partials/footer.ejs'), /href="\/refer-and-earn"[^>]*>Refer &amp; Earn<|href="\/refer-and-earn"[^>]*>Refer & Earn</);
  const layout = require('../layout-config');
  const more = layout.getNav({}).find((i) => i.type === 'dropdown');
  assert.ok(more, 'the default menu has a More dropdown');
  assert.ok(more.children.some((c) => c.label === 'Refer & Earn' && c.url === '/refer-and-earn'), JSON.stringify(more.children));
});

test('the page below the card: a stats strip for logged-in customers and the how-it-works steps come from the same words', () => {
  assert.match(page, /copy\.steps\.forEach|copy\.steps\.map/);
  assert.match(page, /copy\.notes/);
  assert.match(page, /\/account\/referrals/);
  assert.ok(!/₹\s?\d/.test(page + card + account), 'no rupee amount typed into the templates');
  assert.ok(!/\b\d{1,3}\s?% (off|OFF)/.test(page + card + account), 'no discount typed into the templates');
});
