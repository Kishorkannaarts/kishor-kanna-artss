// Fixes from the full-site check (every page, phone and laptop). What is locked in here:
//  - one way to write money everywhere (₹1,500), including payment notes, emails and the chatbot
//  - page variables (title, description, picture, breadcrumbs, active tab) can no longer leak from one visitor's page to the next
//  - layout rules: why-choose-us cards, gallery, contact page, account pages, tracking page, short rows of cards, footer signup
//  - the old duplicate countries file now points to the real one
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const listViews = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? listViews(path.join(dir, e.name)) : e.name.endsWith('.ejs') ? [path.join(dir, e.name)] : []);

// ---------------------------------------------------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------------------------------------------------
const { inr, amountOf, groupIndian } = require('../services/money');

test('money: every amount is written the same way, with Indian digit grouping', () => {
  const cases = [
    [1500, '₹1,500'], ['1500', '₹1,500'], ['₹ 1,500', '₹1,500'], ['Rs. 2500', '₹2,500'], ['INR 999', '₹999'], ['800/-', '₹800'],
    [0, '₹0'], [999, '₹999'], [199.5, '₹199.50'], [125000, '₹1,25,000'], [1234567, '₹12,34,567'], [-500, '-₹500'],
  ];
  cases.forEach(([input, want]) => assert.equal(inr(input), want, JSON.stringify(input)));
});

test('money: nothing to show stays empty, and text that is not an amount is left as typed', () => {
  [null, undefined, '', '   ', NaN].forEach((v) => assert.equal(inr(v), '', String(v)));
  assert.equal(inr('On request'), 'On request');
  assert.equal(inr('From ₹999'), 'From ₹999');
  assert.equal(inr(1e15), String(1e15));   // not a real price: left exactly as it is, never printed as a garbled number
  assert.ok(Number.isNaN(amountOf('abc')));
  assert.equal(groupIndian('1234567'), '12,34,567');
  assert.equal(groupIndian('123'), '123');
});

test('money: the website, the chatbot, the order notes and the emails all use the shared helper', () => {
  const server = read('server.js');
  assert.match(server, /app\.locals\.inr\s*=\s*require\('\.\/services\/money'\)\.inr/);

  const chatbot = read('chatbot.js');
  assert.match(chatbot, /require\('\.\/services\/money'\)/);
  assert.ok(!/\bRs\.?\s*\$\{|'Rs |"Rs |`Rs /.test(chatbot), 'the chatbot must not write prices as "Rs …"');

  // payment notes / emails / notices: no hand-written "₹${amount}" any more
  ['notify.js', 'referral.js', 'routes/orders.js', 'routes/admin/orders.js', 'services/courses.js', 'routes/admin/fulfilment.js'].forEach((f) => {
    const src = read(f);
    assert.ok(!/₹\$\{/.test(src), f + ' still writes a rupee amount by hand');
  });
  assert.match(read('notify.js'), /require\('\.\/services\/money'\)/);
  assert.match(read('referral.js'), /require\('\.\/services\/money'\)/);
  assert.match(read('routes/academy.js'), /require\('\.\.\/services\/money'\)/);
});

test('money: public pages use the helper instead of printing a raw stored price', () => {
  // A stored price like "1500" must show as ₹1,500. These pages print prices that come straight from the database.
  ['views/partials/home/featured.ejs', 'views/partials/home/styles.ejs', 'views/account/wishlist.ejs', 'views/partials/footer.ejs',
    'views/track-order.ejs', 'views/order.ejs', 'views/artwork-detail.ejs', 'views/refer.ejs', 'views/account/referrals.ejs',
    'views/partials/account-nav.ejs'].forEach((f) => {
    const src = read(f);
    assert.match(src, /\binr\b/, f + ' should use the shared money helper');
    assert.ok(!/₹<%=\s*[a-zA-Z_.\[\]']*(price|amount|balance|advance)[a-zA-Z_.\[\]']*\s*%>/.test(src), f + ' prints a raw price');
  });
  // the shop filter labels use the same style
  const portfolio = read('views/portfolio.ejs');
  assert.ok(portfolio.includes('₹999 – ₹1,499') && portfolio.includes('₹1,499 – ₹2,499') && portfolio.includes('₹2,499+'));
});

// ---------------------------------------------------------------------------------------------------------------------
// Page variables must not leak from one request to the next
// ---------------------------------------------------------------------------------------------------------------------
test('leak: why resetting works - a name that already exists on the page data is assigned there, not on the whole server', () => {
  // EJS runs a template inside `with (data) { ... }` in sloppy mode, exactly like this.
  const render = new Function('locals', 'with (locals) { pageTitle = "A page"; } return locals;');
  delete globalThis.pageTitle;
  render({});                                              // the name is missing: the assignment creates a server-wide global
  assert.equal(globalThis.pageTitle, 'A page');
  delete globalThis.pageTitle;
  const data = { pageTitle: undefined };                   // pre-declared (what server.js now does for every request)
  render(data);
  assert.equal(globalThis.pageTitle, undefined);
  assert.equal(data.pageTitle, 'A page');
});

test('leak: server.js clears every page variable at the start of each request', () => {
  const server = read('server.js');
  const m = /const PAGE_VARS = \[([^\]]*)\];/.exec(server);
  assert.ok(m, 'PAGE_VARS list is missing');
  const names = m[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean).sort();
  assert.deepEqual(names, ['active', 'activeTab', 'crumbs', 'pageDescription', 'pageImage', 'pageTitle']);
  assert.match(server, /PAGE_VARS\.forEach\(\(k\) => \{ res\.locals\[k\] = undefined; \}\);/);
  // it happens before the settings are loaded (the first thing the global middleware does)
  assert.ok(server.indexOf('PAGE_VARS.forEach') < server.indexOf('res.locals.settings'), 'the reset must come first');
});

test('leak: no template assigns to an undeclared name other than the six page variables', () => {
  const allowed = new Set(['pageTitle', 'pageDescription', 'pageImage', 'crumbs', 'activeTab', 'active']);
  const problems = [];
  listViews(path.join(ROOT, 'views')).forEach((file) => {
    const src = fs.readFileSync(file, 'utf8');
    const re = /<%(?![=\-#%])([\s\S]*?)%>/g;
    let m;
    while ((m = re.exec(src))) {
      // comments do not count ("showType = name the art type ..." inside a // comment)
      const body = m[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1');
      const st = /(?:^|;|\{|\})\s*([A-Za-z_$][\w$]*)\s*=(?![=>])/g;
      let s;
      while ((s = st.exec(body))) {
        const name = s[1];
        if (allowed.has(name)) continue;
        const esc = name.replace(/\$/g, '\\$');
        const declared = new RegExp('(?:\\bvar|\\blet|\\bconst)\\s+(?:[^;=()]*,\\s*)?' + esc + '\\b').test(src)
          || new RegExp('function\\s*\\w*\\s*\\([^)]*\\b' + esc + '\\b').test(src)
          || new RegExp('(?:\\(|,)\\s*' + esc + '\\s*(?:,|\\)\\s*=>)').test(src);
        if (!declared) problems.push(path.relative(ROOT, file) + ' assigns to undeclared "' + name + '"');
      }
    }
  });
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------------------------------
const css = read('public/css/reference-layout.css');

test('layout: the stylesheet is balanced and the new version is what every page asks for', () => {
  assert.equal(css.split('{').length, css.split('}').length, 'unbalanced braces in reference-layout.css');
  const header = read('views/partials/header.ejs');
  const v = /reference-layout\.css\?v=(\d+)/.exec(header);
  assert.ok(v && Number(v[1]) >= 6, 'bump ?v= when reference-layout.css changes, or phones keep the old file');
});

test('layout: "why choose us" shows two cards per row on a phone (and an odd last card fills the row)', () => {
  // the rule must sit inside a phone-width block (no other @media starts in between)
  const block = /@media\(max-width:700px\)\{(?:(?!@media)[\s\S])*?\.grid-why \.why-card,\.grid-why\[data-count\] \.why-card\{flex:0 0 calc\(50% - 5px\);min-width:0\}/.exec(css);
  assert.ok(block, 'two-per-row rule is missing');
  assert.match(css, /\.grid-why \.why-card:last-child:nth-child\(odd\)\{flex-basis:100%\}/);
});

test('layout: customer gallery page - photos keep their shape in 2 / 3 / 4 / 5 columns', () => {
  const page = read('views/gallery-public.ejs');
  assert.match(page, /\.gallery-grid \{ display:block; column-count:2;/);     // the shared stylesheet makes it a grid of squares otherwise
  assert.match(page, /aspect-ratio:auto;/);
  assert.match(page, /min-width:640px\) \{ \.gallery-grid \{ column-count:3;/);
  assert.match(page, /min-width:960px\) \{ \.gallery-grid \{ column-count:4;/);
  assert.match(page, /min-width:1200px\) \{ \.gallery-grid \{ column-count:5;/);
});

test('layout: contact page - short rows with classes (not a fragile inline-style hack), cards beside the form on a laptop', () => {
  const page = read('views/contact.ejs');
  assert.match(page, /class="contact-layout"/);
  assert.match(page, /class="card contact-card reveal"/);
  assert.ok(!/align-items:center/.test(page), 'the cards must not depend on an inline style');
  // an empty phone / email setting must not make an empty card
  assert.match(page, /if \(settings\.contact_phone\)/);
  assert.match(page, /if \(settings\.contact_email\)/);
  assert.match(css, /\.contact-card\{flex-direction:row;/);
  assert.match(css, /@media\(min-width:900px\)\{\.contact-layout\{grid-template-columns:minmax\(0,5fr\) minmax\(0,6fr\)/);
});

test('layout: every My Account page sits inside the normal page width, with a swipe row of tabs on a phone', () => {
  ['addresses', 'dashboard', 'forgot-password', 'gift-reminders-account', 'login', 'notifications', 'profile', 'referrals', 'reset-password', 'signup', 'wishlist'].forEach((f) => {
    assert.match(read('views/account/' + f + '.ejs'), /<section class="section account-section">/, f);
  });
  assert.match(css, /\.account-section\{max-width:var\(--content-max,1280px\);margin-left:auto;margin-right:auto;padding-left:24px;padding-right:24px/);
  assert.match(css, /\.account-nav\{flex-wrap:nowrap;overflow-x:auto/);
  assert.match(css, /\.account-header > div:first-child\{flex-wrap:wrap;row-gap:4px\}/);
  // the tab you are on is brought into view
  assert.match(read('views/partials/account-nav.ejs'), /n\.scrollLeft = /);
});

test('layout: a short row of cards (one to three) stays centred instead of leaving an empty gap on one side', () => {
  assert.match(css, /\.grid-3:has\(> :last-child:nth-child\(1\)\)[^{]*\{max-width:400px;margin-left:auto;margin-right:auto\}/);
  assert.match(css, /\.grid-3:has\(> :last-child:nth-child\(2\)\)[^{]*\{max-width:820px;margin-left:auto;margin-right:auto\}/);
  assert.match(css, /\.grid-4:has\(> :last-child:nth-child\(3\)\)\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\);max-width:900px/);
  // a lone last card (3 studio photos on a phone) is the same size as the others, even when a photo has its own width
  assert.match(css, /\.grid-4>:last-child:nth-child\(odd\)\{grid-column:1\/-1;justify-self:center;width:calc\(50% - var\(--grid-gap,14px\)\/2\);max-width:calc\(50% - var\(--grid-gap,14px\)\/2\)\}/);
  // the course grids use the same rule
  assert.match(css, /\.ac-grid:has\(> :last-child:nth-child\(1\)\)/);
  assert.match(css, /\.mc-grid:has\(> :last-child:nth-child\(2\)\)/);
  // home "Most Loved" and home gallery: the last, shorter row is centred (laptop and tablet)
  assert.match(css, /#featured \.grid-arts,#gallery \.gallery-grid\{display:flex;flex-wrap:wrap;justify-content:center\}/);
});

test('layout: tighter header and section spacing', () => {
  assert.match(css, /:root\{--header-h:66px\}/);
  assert.match(css, /\.section\{padding:40px 0\}/);
  assert.match(css, /@media\(max-width:700px\)\{\.section\{padding:22px 0\}\}/);
});

test('layout: the tracking page folds its search box away once an order is found', () => {
  const page = read('views/track-order.ejs');
  assert.match(page, /var _found = !!\(typeof searched !== 'undefined' && searched && typeof order !== 'undefined' && order\);/);
  assert.match(page, /<details class="track-another"><summary>Track a different order<\/summary>/);
  assert.match(page, /if \(!_found\) \{ %><p class="sub reveal">Enter your Order ID/);
  // the form fields are still in the page either way
  assert.match(page, /name="order_code"/);
  assert.match(page, /name="phone"/);
  assert.match(css, /\.track-another>summary::after/);
  // the form is a child of a column-flex card with auto side margins, so without a width it shrank to ~230px
  assert.match(read('public/css/style.css'), /\.card-body \{[^}]*display: flex;[^}]*flex-direction: column;/);
  assert.match(read('public/css/style.css'), /\.track-form \{ max-width: 480px; margin: 0 auto; \}/);
  assert.match(css, /\.track-form\{width:100%\}/);
});

test('layout: the footer leaves out its signup on a home page that already has one', () => {
  const footer = read('views/partials/footer.ejs');
  assert.match(footer, /const _homeHasNl = \(typeof currentPath !== 'undefined' && currentPath === '\/'\) && homeConfig\.getSections\(settings\)\.some\(function \(s\) \{ return s\.key === 'newsletter' && s\.visible; \}\);/);
  assert.match(footer, /<% if \(!_homeHasNl\) \{ %>\s*<div class="kk-f-col kk-f-nlcol">/);
  assert.match(footer, /class="kk-f-main<%= _homeHasNl \? ' kk-f-nonl' : '' %>"/);
  assert.match(css, /\.kk-f-main\.kk-f-nonl\{grid-template-columns:1\.6fr \.9fr 1\.1fr 1\.5fr\}/);
  // empty contact settings do not leave empty icon rows in the footer
  assert.match(footer, /if \(settings\.contact_phone\) \{ %><div>/);
  // the signup form itself is still there for every other page
  assert.match(footer, /action="\/newsletter"/);
});

test('layout: the home newsletter section is what the footer looks for', () => {
  const homeConfig = require('../home-config');
  const sections = homeConfig.getSections({});
  const nl = sections.find((s) => s.key === 'newsletter');
  assert.ok(nl && nl.visible, 'the default home page has a visible newsletter section');
  const hidden = homeConfig.getSections({ home_sections_json: JSON.stringify(sections.map((s) => s.key === 'newsletter' ? { ...s, visible: false } : s)) });
  assert.equal(hidden.find((s) => s.key === 'newsletter').visible, false);
});

test('layout: on a laptop the Shop filter panel follows the scroll (sticky was switched off by overflow-x: hidden)', () => {
  // The base rule already says "position: sticky", but overflow-x: hidden on both html and body turns it off.
  assert.match(read('public/css/style.css'), /\.shop-sidebar \{\s*position: sticky;/);
  const rule = css.match(/@media\(min-width:801px\)\{\s*html:has\(#shopToolbar\),body:has\(#shopToolbar\)\{overflow-x:clip\}([\s\S]*?)\n\}/);
  assert.ok(rule, 'laptop-width rule that switches the page to overflow-x: clip exists');
  assert.match(rule[1], /html:has\(#shopToolbar\) \.site-header\{position:relative\}/, 'the header keeps scrolling away as before');
  assert.match(rule[1], /\.shop-sidebar\{top:16px;max-height:calc\(100vh - 32px\);overflow-y:auto/, 'panel sticks near the top and scrolls inside itself on short screens');
  assert.match(read('views/portfolio.ejs'), /id="shopToolbar"/);
  // the course page's enrol card has the same problem and gets the same fix
  assert.match(read('views/course-detail.ejs'), /\.cd-side \{[^}]*position:sticky; top:90px;[^}]*\}/);
  const cd = css.match(/@media\(min-width:860px\)\{\s*html:has\(\.cd-side\),body:has\(\.cd-side\)\{overflow-x:clip\}([\s\S]*?)\n\}/);
  assert.ok(cd, 'course page rule exists');
  assert.match(cd[1], /html:has\(\.cd-side\) \.site-header\{position:relative\}/);
  assert.match(cd[1], /\.cd-grid \.cd-side\{top:16px\}/, 'more specific than the inline rule, so it wins');
});

test('layout: the About page cards - award text lines up with its title', () => {
  const page = read('views/about.ejs');
  assert.match(page, /class="sub" style="margin:4px 0 0; text-align:left; max-width:none;"/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------------------------------------------------
test('duplicate: the shop prints "Frame & delivery are added when you order." once above the cards, not on every card', () => {
  const page = read('views/portfolio.ejs');
  assert.equal(page.split('Frame &amp; delivery are added when you order.').length - 1, 1);
  const noteAt = page.indexOf('class="shop-note"');
  assert.ok(noteAt > -1 && noteAt < page.indexOf('id="shopGrid"'), 'the note comes before the grid');
  assert.ok(!/spp-note/.test(page));
  // phones: the price box shows only the price (the card title already says the art type and size)
  assert.match(css, /\.spp-selected > span:first-child\{display:none\}/);
});

test('duplicate: the old root countries.js is the same list as services/countries.js', () => {
  assert.equal(require('../countries'), require('../services/countries'));
  assert.ok(read('countries.js').split('\n').length < 8, 'countries.js should only point to services/countries.js');
});
