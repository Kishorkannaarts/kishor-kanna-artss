// The Refer & Earn banner on the home page: services/refer.js (buildReferBanner), referral.js (referralSettingsFrom),
// views/partials/home/refer.ejs, the "refer" section in home-config.js, the home route and the note on the admin Referrals page.
// Checked without a browser:
//  - the banner always says what the admin saved (friend discount and reward), never a number typed into the page,
//    and there is no banner at all while both are 0
//  - it is a real Homepage Builder section: it sits right after the customer reviews, an older saved layout gets it in that same
//    place, and the admin's hide / move / rename choices are kept
//  - the home route gives it the numbers from the settings already loaded for the request (no extra database read, never an error)
//  - the template: balanced EJS tags, nothing the site security policy blocks, only website colours, phone-first layout
//  - rendered with the real template: both amounts, the right button words for visitors and for logged-in customers, safe escaping
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

// ---------------------------------------------------------------- pretend modules (so the real route and referral code can load)
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
const stubs = {
  cloudinary: { v2: { config() {}, uploader: { async upload() { return { secure_url: 'https://res.cloudinary.com/x/image/upload/v1/x.jpg' }; }, async destroy() {} }, url() {} } },
  multer: Object.assign(() => ({ single: () => (q, r, c) => c(), array: () => (q, r, c) => c(), fields: () => (q, r, c) => c() }), { memoryStorage: () => ({}) }),
  'express-rate-limit': () => (q, r, n) => n(),
  mongodb: {}, nodemailer: { createTransport: () => ({}) },
  bcryptjs: { hash: async () => 'hash', compare: async () => false, hashSync: () => 'hash', compareSync: () => false }
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : origLoad.call(this, request, parent, isMain); };

let settingsReads = 0;
const fakeDb = {
  ObjectId: class { },
  normalize: (d) => Array.isArray(d) ? d.map((x) => Object.assign({}, x, { id: String(x._id) })) : (d ? Object.assign({}, d, { id: String(d._id) }) : d),
  async find() { return []; }, async count() { return 0; }, async findOne() { return null; }, async findById() { return null; },
  async getArtTypes() { return ['Pencil Art']; }, async getSizes() { return ['A4']; }, async getOccasions() { return []; }, async getHowItWorks() { return []; },
  async getAllSettings() { settingsReads++; return {}; }, async setSetting() {}
};
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const { buildReferBanner, buildReferCopy } = require('../services/refer');
const { referralSettingsFrom } = require('../referral');
const homeConfig = require('../home-config');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const tpl = read('views/partials/home/refer.ejs');
const markup = (src) => src.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<%[\s\S]*?%>/g, '');

// ---------------------------------------------------------------- the words and amounts
test('the banner says what the admin settings say: a coupon with the friend discount and the reward', () => {
  const b = buildReferBanner({ rewardAmount: 200, discountPercent: 10 });
  assert.equal(b.eyebrow, 'Refer & Earn');
  assert.equal(b.line, 'Send your code to a friend who loves art.');
  assert.deepEqual(b.cells, [
    { label: 'Friend gets', value: '10%', suffix: 'OFF', note: 'on their first order' },
    { label: 'You earn', value: '₹200', suffix: '', note: 'wallet credit' }
  ]);
  assert.equal(b.href, '/refer-and-earn');
  assert.equal(b.cta, 'Get My Code');
  assert.equal(b.ctaLoggedIn, 'Share My Code');
});

test('change the settings and the banner changes with them (it never promises a number the site does not pay)', () => {
  const b = buildReferBanner({ rewardAmount: '500', discountPercent: '15' });
  const all = JSON.stringify(b);
  assert.match(all, /₹500/);
  assert.match(all, /15%/);
  assert.ok(!/₹200|10%/.test(all), 'no leftover default amount: ' + all);
  // the same two numbers the card and the page use
  const copy = buildReferCopy({ rewardAmount: '500', discountPercent: '15' });
  assert.equal(b.reward, copy.reward);
  assert.equal(b.discount, copy.discount);
});

test('only a discount, only a reward: one coupon box, nothing about the other', () => {
  const d = buildReferBanner({ rewardAmount: 0, discountPercent: 15 });
  assert.deepEqual(d.cells.map((c) => c.label), ['Friend gets']);
  assert.ok(!/₹|earn/i.test(JSON.stringify(d.cells)), JSON.stringify(d.cells));
  const r = buildReferBanner({ rewardAmount: 500, discountPercent: 0 });
  assert.deepEqual(r.cells.map((c) => c.label), ['You earn']);
  assert.equal(r.cells[0].value, '₹500');
  assert.ok(!/%|friend gets/i.test(JSON.stringify(r.cells)), JSON.stringify(r.cells));
});

test('nothing to promise (both 0, junk or missing): no banner at all', () => {
  assert.equal(buildReferBanner({ rewardAmount: 0, discountPercent: 0 }), null);
  assert.equal(buildReferBanner({ rewardAmount: 'abc', discountPercent: -5 }), null);
  assert.equal(buildReferBanner({}), null);
  assert.equal(buildReferBanner(null), null);
  assert.equal(buildReferBanner(undefined), null);
});

test('big amounts read naturally (Indian digit grouping) and the discount never goes above 100%', () => {
  const b = buildReferBanner({ rewardAmount: 125000, discountPercent: 250 });
  assert.equal(b.cells[0].value, '100%');
  assert.equal(b.cells[1].value, '₹1,25,000');
});

// ---------------------------------------------------------------- reading the amounts from settings that are already loaded
test('referralSettingsFrom: the same rules as the saved admin settings (defaults, 0 is a real choice, limits)', () => {
  assert.deepEqual(referralSettingsFrom({}), { rewardAmount: 200, discountPercent: 10 }, 'nothing saved: the defaults');
  assert.deepEqual(referralSettingsFrom(undefined), { rewardAmount: 200, discountPercent: 10 });
  assert.deepEqual(referralSettingsFrom(null), { rewardAmount: 200, discountPercent: 10 });
  assert.deepEqual(referralSettingsFrom({ referral_reward_amount: '0', referral_discount_percent: '0' }), { rewardAmount: 0, discountPercent: 0 }, '0 stays 0');
  assert.deepEqual(referralSettingsFrom({ referral_reward_amount: '500', referral_discount_percent: '15' }), { rewardAmount: 500, discountPercent: 15 });
  assert.deepEqual(referralSettingsFrom({ referral_reward_amount: 'abc', referral_discount_percent: '' }), { rewardAmount: 200, discountPercent: 10 }, 'unreadable: the defaults');
  assert.deepEqual(referralSettingsFrom({ referral_reward_amount: '-50', referral_discount_percent: '250' }), { rewardAmount: 0, discountPercent: 100 }, 'never above 100% or below 0');
});

test('the saved-settings reader and the loaded-settings reader agree (one rule, two doors)', async () => {
  const referral = require('../referral');
  assert.deepEqual(await referral.getReferralSettings(), referralSettingsFrom({}));
});

// ---------------------------------------------------------------- a real Homepage Builder section
const keys = (list) => list.map((s) => s.key);

test('the banner is registered and sits right after the customer reviews by default', () => {
  const k = keys(homeConfig.getSections({}));
  assert.equal(k[k.indexOf('reviews') + 1], 'refer');
  const def = homeConfig.SECTION_DEFS.find((d) => d.key === 'refer');
  assert.ok(def, 'in SECTION_DEFS');
  assert.equal(def.label, 'Refer & Earn banner');
  assert.ok(def.hasHead && !def.hasSub && !def.hasBtn, 'only the big line is editable; the amounts come from Admin > Referrals & Wallet');
  assert.match(def.info, /Referrals & Wallet/);
  const sec = homeConfig.getSections({}).find((s) => s.key === 'refer');
  assert.equal(sec.type, 'builtin');
  assert.equal(sec.visible, true);
  assert.equal(sec.heading, buildReferCopy({}).tagline, 'the same line the Refer & Earn page uses');
});

test('an older saved layout (made before the banner existed) gets it right after the reviews, keeping the admin order and hidden flags', () => {
  const older = homeConfig.getSections({}).filter((s) => s.key !== 'refer').map((s) => ({ key: s.key, visible: true, heading: s.heading, sub: s.sub, btn: s.btn, btnUrl: s.btnUrl }));
  const faq = older.splice(older.findIndex((s) => s.key === 'faq'), 1)[0];
  older.splice(older.findIndex((s) => s.key === 'reviews'), 0, faq);        // admin moved FAQ up, just before the reviews
  older.find((s) => s.key === 'styles').visible = false;                    // and hid Art styles
  const out = homeConfig.getSections({ home_sections_json: JSON.stringify(older) });
  const k = keys(out);
  assert.equal(k[k.indexOf('reviews') + 1], 'refer');
  assert.equal(out.find((s) => s.key === 'styles').visible, false);         // hidden stays hidden
  assert.equal(out.find((s) => s.key === 'refer').visible, true);
  assert.equal(new Set(k).size, k.length);                                  // nothing duplicated
  assert.ok(homeConfig.SECTION_DEFS.every((d) => k.includes(d.key)));       // nothing lost
  assert.deepEqual(k.filter((x) => x !== 'refer'), older.map((s) => s.key)); // everything else keeps the admin's order
});

test('the layout of the live site (its own order, a few sections never saved) gets the banner right after the reviews', () => {
  const live = ['hero', 'portfolio', 'styles', 'trust', 'promise', 'occasions', 'why', 'artist', 'how', 'videos', 'reviews', 'blog', 'faq', 'instagram', 'newsletter', 'cta']
    .map((key) => ({ key, visible: true, heading: 'x', sub: '' }));
  const k = keys(homeConfig.getSections({ home_sections_json: JSON.stringify(live) }));
  assert.equal(k[k.indexOf('reviews') + 1], 'refer');
  assert.equal(k[k.indexOf('refer') + 1], 'gallery', 'a section that was never saved joins in its own default place, the banner is not pushed to the end');
});

test('if the admin hid, moved or renamed the banner, it stays that way', () => {
  const base = homeConfig.getSections({}).map((s) => ({ key: s.key, visible: true, heading: s.heading, sub: s.sub, btn: s.btn, btnUrl: s.btnUrl }));
  const moved = base.filter((s) => s.key !== 'refer'); moved.splice(3, 0, { key: 'refer', visible: false, heading: 'Bring a friend', sub: '' });
  const out = homeConfig.getSections({ home_sections_json: JSON.stringify(moved) });
  assert.equal(keys(out).indexOf('refer'), 3);
  assert.equal(out.find((s) => s.key === 'refer').visible, false);
  assert.equal(out.find((s) => s.key === 'refer').heading, 'Bring a friend');
  // an empty heading falls back to the default wording, so the banner never has an empty title
  moved[3].heading = ''; moved[3].visible = true;
  assert.equal(homeConfig.getSections({ home_sections_json: JSON.stringify(moved) }).find((s) => s.key === 'refer').heading, 'Share the art. Earn Rewards!');
});

test('every built-in homepage section has its template (the home page includes partials/home/<key>)', () => {
  for (const d of homeConfig.SECTION_DEFS) assert.ok(fs.existsSync(path.join(__dirname, '..', 'views/partials/home/' + d.key + '.ejs')), 'missing views/partials/home/' + d.key + '.ejs');
  assert.match(read('views/index.ejs'), /include\('partials\/home\/' \+ sec\.key/);
});

// ---------------------------------------------------------------- the home route
const routes = {};
const fakeApp = { get: (p, ...h) => { routes['GET ' + p] = h; }, post: (p, ...h) => { routes['POST ' + p] = h; }, use() {} };
require('../routes/public')(fakeApp);

async function home(settings) {
  const out = { rendered: null };
  const res = { locals: { sizes: ['A4'], artTypes: ['Pencil Art'], siteUrl: 'https://shop.test', settings }, render(view, data) { out.rendered = { view, data }; }, redirect() {}, status() { return res; } };
  const chain = routes['GET /']; assert.ok(chain, 'GET / is registered');
  await new Promise((resolve, reject) => { const r = chain[chain.length - 1]({ query: {}, params: {}, body: {}, session: {} }, res, (e) => e ? reject(e) : resolve()); if (r && r.then) r.then(resolve, reject); else resolve(); });
  return out.rendered;
}

test('home route: the banner gets the amounts from the settings already loaded for the request, with no extra database read', async () => {
  const before = settingsReads;
  const r = await home({ referral_reward_amount: '500', referral_discount_percent: '15' });
  assert.equal(r.view, 'index');
  assert.deepEqual(r.data.referBanner.cells.map((c) => c.value), ['15%', '₹500']);
  assert.equal(settingsReads, before, 'the home page did not read the settings a second time');
});

test('home route: nothing saved gives the defaults; both 0 gives no banner; it never breaks the page', async () => {
  assert.deepEqual((await home({})).data.referBanner.cells.map((c) => c.value), ['10%', '₹200']);
  assert.equal((await home({ referral_reward_amount: '0', referral_discount_percent: '0' })).data.referBanner, null);
  assert.ok((await home(undefined)).data.referBanner, 'even with no settings object the page renders (defaults)');
});

test('home route: if anything about the banner ever goes wrong, the home page still shows (without the banner)', async () => {
  const referral = require('../referral');
  const real = referral.referralSettingsFrom; const realError = console.error; const logged = [];
  referral.referralSettingsFrom = () => { throw new Error('boom'); };      // for example an older referral.js that was never updated
  console.error = (m) => logged.push(m);
  let r;
  try { r = await home({}); } finally { referral.referralSettingsFrom = real; console.error = realError; }
  assert.equal(r.view, 'index', 'the page still renders');
  assert.equal(r.data.referBanner, null, 'just without the banner');
  assert.deepEqual(logged, ['Refer & Earn banner skipped: boom'], 'and the reason goes to the server log');
});

test('home route source: the banner is computed from res.locals.settings and handed to the home page', () => {
  const src = read('routes/public.js');
  assert.match(src, /try \{ referBanner = refer\.buildReferBanner\(referral\.referralSettingsFrom\(res\.locals\.settings\)\); \}\s*catch \(e\)/);
  assert.match(src, /res\.render\('index', \{[^}]*portfolioLink, referBanner \}\)/);
});

// ---------------------------------------------------------------- the template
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

test('the banner template and the admin page have balanced EJS tags', () => {
  assert.deepEqual(ejsProblems(tpl), [], 'views/partials/home/refer.ejs');
  assert.deepEqual(ejsProblems(read('views/admin/referrals.ejs')), [], 'views/admin/referrals.ejs');
  assert.deepEqual(ejsProblems('a <%= 1 %> b %> c'), ['line 1: stray "%>" in plain text'], 'the checker itself works');
});

test('nothing the site security policy blocks: no inline on...= handlers, no blob: addresses, no script at all', () => {
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(markup(tpl)), 'inline event handler');
  assert.ok(!/blob:/.test(tpl));
  assert.ok(!/<script/i.test(tpl), 'the banner is plain HTML and CSS: nothing to break, nothing to block');
});

test('no amount is typed into the template: the numbers come from the settings', () => {
  assert.ok(!/₹\s?\d/.test(tpl) && !/&#8377;\s?\d/.test(tpl), 'no rupee amount typed in');
  assert.ok(!/\b\d{1,3}\s?% ?(off|OFF)/.test(tpl), 'no discount typed in');
  assert.match(tpl, /_rb\.cells\.forEach/);
  assert.match(tpl, /<%= c\.value %>/);
});

test('colours: only website colour variables (plus the soft gold fallback for old browsers)', () => {
  const css = (tpl.match(/<style>[\s\S]*?<\/style>/) || [''])[0];
  const stripped = css.replace(/var\(--[a-z0-9-]+,\s*[^)]*\)/g, 'var()');
  const hex = [...new Set(stripped.match(/#[0-9a-fA-F]{3,8}\b/g) || [])];
  assert.deepEqual(hex, ['#f3e7c8'], 'unexpected fixed colours: ' + hex.join(' '));
  for (const v of ['--gold', '--accent', '--accent-dark', '--bg-primary', '--bg-secondary', '--text-primary', '--text-secondary', '--border-color', '--font-display', '--font-body', '--color-gold-light']) {
    assert.ok(tpl.includes('var(' + v), 'uses the website variable ' + v);
  }
  assert.match(tpl, /\[data-theme="dark"\] \.rfb \{ --rfb-label: var\(--rfb-gold-2\); \}/, 'dark mode: small labels use the light gold (the red-brown is too dim on dark)');
});

test('phone first: one column by default, then wider layouts; the site heading rules cannot centre or space the title', () => {
  const css = (tpl.match(/<style>[\s\S]*?<\/style>/) || [''])[0];
  assert.match(css, /\.rfb-card \{[^}]*grid-template-areas: "copy" "ticket" "cta"/, 'phone: words, coupon, button, one under the other');
  assert.match(css, /@media \(min-width: 560px\)/);
  assert.match(css, /@media \(min-width: 900px\)/);
  assert.match(css, /@media \(min-width: 1100px\)/);
  assert.match(css, /\.rfb-btn \{[^}]*width: 100%;[^}]*min-height: 50px/, 'a full-width button with a thumb-sized height on phones');
  // ".section h2 { text-align: center }" and ".section h2:not(:has(+ .sub)) { margin-bottom: 32px }" are in the site stylesheet
  assert.match(css, /section\.section\.rfb-section \.rfb-title \{[^}]*margin: 0; text-align: left;/);
  assert.match(css, /section\.section\.rfb-section \{ padding: 22px 0; \}/, 'a slim section: no big empty bands above and below');
  assert.match(css, /\.rfb \*, \.rfb \*::before, \.rfb \*::after \{ box-sizing: border-box; \}/);
});

test('markup: a labelled section, the section heading is the h2, one button to the Refer & Earn page, the words come from the data', () => {
  assert.match(tpl, /<section class="section rfb-section" id="refer-banner" aria-labelledby="rfb-title">/);
  assert.match(tpl, /<h2 class="rfb-title" id="rfb-title"><%= sec\.heading %><\/h2>/);
  assert.match(tpl, /<a class="btn btn-gold rfb-btn" href="<%= _rb\.href %>">/, 'the site\'s own gold button');
  assert.match(tpl, /<%= _member \? _rb\.ctaLoggedIn : _rb\.cta %>/);
  assert.match(tpl, /<% if \(_rb\) \{ %>[\s\S]*<% \} %>\s*$/, 'nothing at all is written when there is no banner');
  assert.match(tpl, /aria-hidden="true"/, 'decorative icons are hidden from screen readers');
});

// ---------------------------------------------------------------- the template, rendered
// A tiny stand-in for EJS (the real one is not needed to run these tests): <% code %>, <%= escaped %> and <%- raw %>.
function renderEjs(src, locals) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let code = 'let __o="";'; let last = 0; let m;
  const re = /<%([-=_#]?)([\s\S]*?)([-_]?)%>/g;
  while ((m = re.exec(src))) {
    code += '__o+=' + JSON.stringify(src.slice(last, m.index)) + ';';
    if (m[1] === '=') code += '__o+=__esc(' + m[2] + ');'; else if (m[1] === '-') code += '__o+=(' + m[2] + ');'; else if (m[1] !== '#') code += m[2] + '\n';
    last = re.lastIndex;
  }
  code += '__o+=' + JSON.stringify(src.slice(last)) + ';return __o;';
  return new Function('__esc', 'with(this){' + code + '}').call(locals, esc);
}
test('home page: a section that cannot be drawn is skipped and logged, the rest of the page still shows, in the admin order', () => {
  const index = read('views/index.ejs');
  const make = (broken) => ({
    settings: {}, homeConfig, pageTitle: '', pageDescription: '',
    include(p, data) {
      if (p === 'partials/header') return '<HEADER>';
      if (p === 'partials/footer') return '<FOOTER>';
      if (broken && p === 'partials/home/' + broken) throw new Error('Could not find the include file ' + p);
      return '[' + (data && data.sec ? data.sec.key : p) + ']';
    }
  });
  const order = (html) => (html.match(/\[[a-z-]+\]/g) || []).map((x) => x.slice(1, -1));
  const visible = homeConfig.getSections({}).filter((x) => x.visible).map((x) => x.key);
  assert.deepEqual(order(renderEjs(index, make(null))), visible, 'every section, in order');
  const logged = []; const realError = console.error; console.error = (m) => logged.push(m);
  let html; try { html = renderEjs(index, make('refer')); } finally { console.error = realError; }
  assert.ok(html.indexOf('<HEADER>') === html.indexOf('<') && html.trim().endsWith('<FOOTER>'), 'header and footer are still there');
  assert.deepEqual(order(html), visible.filter((k) => k !== 'refer'), 'only the broken section is missing');
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^Home page section "refer" was skipped: Could not find the include file partials\/home\/refer$/);
});

const sec = (heading) => ({ key: 'refer', type: 'builtin', visible: true, heading: heading || 'Share the art. Earn Rewards!', sub: '' });
const text = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

test('rendered for a visitor: heading, both amounts and "Get My Code" linking to the Refer & Earn page', () => {
  const html = renderEjs(tpl, { sec: sec(), referBanner: buildReferBanner({ rewardAmount: 200, discountPercent: 10 }), isCustomer: false });
  assert.equal(text(html), 'Refer & Earn Share the art. Earn Rewards! Send your code to a friend who loves art. Friend gets 10% OFF on their first order You earn ₹200 wallet credit Get My Code');
  assert.match(html, /<a class="btn btn-gold rfb-btn" href="\/refer-and-earn">/);
  assert.equal((html.match(/<h2/g) || []).length, 1);
  assert.equal((html.match(/class="rfb-cell"/g) || []).length, 2);
});

test('rendered for a logged-in customer: the button says "Share My Code" (the page shows their own code)', () => {
  const html = renderEjs(tpl, { sec: sec(), referBanner: buildReferBanner({ rewardAmount: 200, discountPercent: 10 }), isCustomer: true });
  assert.match(text(html), /Share My Code$/);
  assert.ok(!/Get My Code/.test(html));
});

test('rendered with only one amount: one coupon box; with nothing to promise: nothing at all', () => {
  const one = renderEjs(tpl, { sec: sec(), referBanner: buildReferBanner({ rewardAmount: 500, discountPercent: 0 }), isCustomer: false });
  assert.equal((one.match(/class="rfb-cell"/g) || []).length, 1);
  assert.match(text(one), /You earn ₹500 wallet credit/);
  assert.ok(!/Friend gets/.test(one));
  assert.equal(renderEjs(tpl, { sec: sec(), referBanner: null, isCustomer: false }).trim(), '');
  assert.equal(renderEjs(tpl, { sec: sec() /* the home route sent nothing */ }).trim(), '');
});

test('rendered: whatever the admin types as the heading is escaped, never run as HTML', () => {
  const html = renderEjs(tpl, { sec: sec('<img src=x onerror=alert(1)> & "more"'), referBanner: buildReferBanner({ rewardAmount: 200, discountPercent: 10 }) });
  assert.ok(!/<img/.test(html));
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;more&quot;/);
});

// ---------------------------------------------------------------- the admin page
test('admin Referrals page tells the owner where the banner shows and how to move or hide it', () => {
  const view = read('views/admin/referrals.ejs');
  assert.match(view, /id="rfWhere"/);
  assert.match(view, /Refer &amp; Earn banner on your home page \(right after Customer Reviews\)/);
  assert.match(view, /href="\/admin\/homepage-builder"/);
  assert.match(view, /href="\/refer-and-earn"/);
  assert.match(read('routes/admin/content.js'), /app\.get\('\/admin\/homepage-builder'/, 'the page it links to exists');
});

test.after(() => { Module._load = origLoad; });
