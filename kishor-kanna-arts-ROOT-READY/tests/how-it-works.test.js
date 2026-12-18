// The "How It Works" page (opened from the More menu, styled like the Portfolio page) and the three places a video can be shown.
//  - Admin > Videos: every video has three tick-boxes: the How It Works page, the Home page and the Artist (About) page.
//    A video saved before the boxes existed has no ticks yet: it shows on all three until its boxes are saved. Nothing ticked = hidden
//    everywhere (kept, not deleted). A new video starts on the How It Works page only.
//  - The home row shows the newest 12 ticked Home, the About page the newest 6 ticked Artist (and able to play), the new page the newest 12.
//  - /how-it-works: the five steps (the same words as the home page strip), two buttons and a standing grid of videos
//    (no sliding, no repeated cards, no auto-start). It never fails for lack of videos or steps.
//  - The "More" menu gets a How It Works link on its own until the admin saves the menu in Site Layout; the footer, the home steps strip
//    and the sitemap link to the page too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/public', 'routes/admin/catalog', 'routes/admin/content', 'routes/admin/core']);
const { mongo, call, ADMIN } = H;
const fakeDb = require('../db');                       // the harness's stand-in database (the routes use this very object)
const vp = require('../services/video-places');
const lc = require('../layout-config');
const homeConfig = require('../home-config');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ALL = ['how', 'home', 'artist'];
const STEPS = [1, 2, 3, 4, 5].map((n) => ({ title: 'Step title ' + n, text: 'Step text ' + n }));
fakeDb.getHowItWorks = async () => STEPS;

const YT = (id) => 'https://youtu.be/' + id;           // plays inside the page
const IG = 'https://www.instagram.com/reel/abc123/';   // cannot play inside the page: the card is a "Watch Video" button
let seq = 0;
// A saved video. `show_on` left out = saved before the boxes existed. Newer videos are created later (the lists are newest first).
function vid(title, show_on, link, extra) {
  seq += 1;
  const d = { _id: 'bbbbbbbbbbbbbbbbbbbb' + String(1000 + seq), title, video_url: link || YT('abcdefg' + String(1000 + seq)), created_at: new Date(Date.UTC(2026, 0, 1, 0, seq)).toISOString() };
  if (show_on !== undefined) d.show_on = show_on;
  return Object.assign(d, extra || {});
}
const titles = (list) => list.map((v) => v.title);
const homeVideos = async () => (await call('GET /')).rendered.data.videos;
const aboutVideos = async () => (await call('GET /about')).rendered.data.videos;
const howPage = async () => (await call('GET /how-it-works')).rendered;

// ---------------------------------------------------------------- the places a video can show on (services/video-places.js)
test('the three places, in a fixed order, each with a plain label and a limit', () => {
  assert.deepEqual(vp.PLACES, ALL);
  assert.deepEqual(vp.LABELS, { how: 'How It Works page', home: 'Home page', artist: 'Artist page' });
  assert.equal(vp.HOME_LIMIT, 12);
  assert.equal(vp.ARTIST_LIMIT, 6);
  assert.equal(vp.HOW_LIMIT, 12);
});

test('clean: only real places, each once, always in the fixed order', () => {
  assert.deepEqual(vp.clean(['artist', 'home', 'how']), ALL);
  assert.deepEqual(vp.clean(['home', 'home', 'how', 'home']), ['how', 'home']);
  assert.deepEqual(vp.clean(['artist', 'bogus', 'HOME', ' how', '']), ['artist']);       // unknown, wrong-case and padded values are dropped
  assert.deepEqual(vp.clean('home'), ['home']);                                          // one tick sent by a form arrives as plain text
  assert.deepEqual(vp.clean('bogus'), []);
});

test('clean: nothing, or something odd, gives an empty list and never throws', () => {
  [undefined, null, '', [], {}, 0, 5, true, [null], [undefined], [{}], [['how']], { how: 1 }, { 0: 'how' }].forEach((x) => assert.deepEqual(vp.clean(x), [], 'for ' + JSON.stringify(x)));
  assert.deepEqual(vp.clean([null, 'how', undefined, {}, 7]), ['how']);
});

test('an older video (no saved ticks) is on all three places; a saved empty list means hidden everywhere; unknown values are ignored', () => {
  assert.deepEqual(vp.placesOf({ title: 'Old' }), ALL);
  assert.deepEqual(vp.placesOf({ show_on: undefined }), ALL);
  assert.deepEqual(vp.placesOf({ show_on: null }), ALL);
  assert.deepEqual(vp.placesOf({ show_on: [] }), []);
  assert.deepEqual(vp.placesOf({ show_on: ['artist', 'how'] }), ['how', 'artist']);
  assert.deepEqual(vp.placesOf({ show_on: ['bogus', 'home'] }), ['home']);
  assert.deepEqual(vp.placesOf({ show_on: ['bogus'] }), []);
});

test('something that is not a video is shown nowhere (and nothing throws)', () => {
  [null, undefined, 'text', 5, true].forEach((x) => { assert.deepEqual(vp.placesOf(x), []); ALL.forEach((p) => assert.equal(vp.isShownOn(x, p), false)); });
  assert.deepEqual(vp.forPlace([null, 'x', 5, { title: 'Real' }], 'how').map((v) => v.title), ['Real']);
});

test('the list of places handed back is a copy: changing it cannot change the real list', () => {
  const a = vp.placesOf({ title: 'Old' });
  a.push('bogus'); a.length = 0;
  assert.deepEqual(vp.placesOf({ title: 'Old' }), ALL);
  assert.deepEqual(vp.PLACES, ALL);
  const b = vp.placesOf({ show_on: ['how'] }); b.push('home');
  assert.deepEqual(vp.placesOf({ show_on: ['how'] }), ['how']);
});

test('isShownOn follows the ticks, and an unknown place is never shown', () => {
  const v = { show_on: ['home'] };
  assert.equal(vp.isShownOn(v, 'home'), true);
  assert.equal(vp.isShownOn(v, 'how'), false);
  assert.equal(vp.isShownOn(v, 'artist'), false);
  assert.equal(vp.isShownOn({}, 'artist'), true);
  assert.equal(vp.isShownOn({}, 'footer'), false);
});

test('forPlace keeps the order it was given, applies the limit, and leaves the list it was given alone', () => {
  const list = [{ t: 1, show_on: ['how'] }, { t: 2, show_on: ['home'] }, { t: 3 }, { t: 4, show_on: [] }, { t: 5, show_on: ['how', 'home'] }, { t: 6, show_on: ['how'] }];
  const copy = JSON.parse(JSON.stringify(list));
  assert.deepEqual(vp.forPlace(list, 'how').map((v) => v.t), [1, 3, 5, 6]);
  assert.deepEqual(vp.forPlace(list, 'home').map((v) => v.t), [2, 3, 5]);
  assert.deepEqual(vp.forPlace(list, 'artist').map((v) => v.t), [3]);
  assert.deepEqual(vp.forPlace(list, 'how', 2).map((v) => v.t), [1, 3]);             // the first ones (the newest, in the pages' lists)
  assert.deepEqual(vp.forPlace(list, 'how', 4).map((v) => v.t), [1, 3, 5, 6]);
  assert.deepEqual(vp.forPlace(list, 'how', 100).map((v) => v.t), [1, 3, 5, 6]);
  assert.deepEqual(vp.forPlace(list, 'how', 0).map((v) => v.t), [1, 3, 5, 6]);       // no limit given
  assert.deepEqual(vp.forPlace(list, 'how', undefined).map((v) => v.t), [1, 3, 5, 6]);
  assert.deepEqual(list, copy);
  assert.deepEqual(vp.forPlace(list, 'nowhere'), []);
});

test('forPlace with no list, or a list that is not one, gives an empty list', () => {
  [undefined, null, 'text', 5, {}, { length: 3 }].forEach((x) => assert.deepEqual(vp.forPlace(x, 'how'), []));
  assert.deepEqual(vp.forPlace([], 'how'), []);
});

test('counts: how many videos are on each place (an older video counts on all three)', () => {
  assert.deepEqual(vp.counts([]), { how: 0, home: 0, artist: 0 });
  assert.deepEqual(vp.counts(undefined), { how: 0, home: 0, artist: 0 });
  assert.deepEqual(vp.counts([{}, { show_on: ['how'] }, { show_on: ['how', 'home'] }, { show_on: [] }]), { how: 3, home: 2, artist: 1 });
});

// ---------------------------------------------------------------- Home page row and About page row
test('home page: the row shows the videos ticked Home and the older ones without ticks, newest first; never the hidden or other-page ones', async () => {
  mongo.reset();
  mongo.seed('videos', [
    vid('Old one', undefined),
    vid('Only how', ['how']),
    vid('Home and how', ['how', 'home']),
    vid('Only artist', ['artist']),
    vid('Hidden', []),
    vid('Home only', ['home'], IG)
  ]);
  const v = await homeVideos();
  assert.deepEqual(titles(v), ['Home only', 'Home and how', 'Old one']);
  assert.equal(v[0].embed_url, null, 'a link that cannot play inside the page stays (its card is a Watch Video button)');
  assert.match(v[1].embed_url, /^https:\/\/www\.youtube\.com\/embed\/abcdefg1003\?/);
  assert.equal(v[0].video_url, IG);
});

test('home page: at most 12 videos, the newest ones', async () => {
  mongo.reset();
  const rows = [];
  for (let i = 1; i <= 14; i++) rows.push(vid('Home ' + i, ['home']));
  mongo.seed('videos', rows);
  const v = await homeVideos();
  assert.equal(v.length, 12);
  assert.deepEqual(titles(v), ['Home 14', 'Home 13', 'Home 12', 'Home 11', 'Home 10', 'Home 9', 'Home 8', 'Home 7', 'Home 6', 'Home 5', 'Home 4', 'Home 3']);
});

test('home page: with no videos ticked for it, the row is empty (the page still opens)', async () => {
  mongo.reset();
  mongo.seed('videos', [vid('Only how', ['how']), vid('Hidden', [])]);
  assert.deepEqual(await homeVideos(), []);
  mongo.reset();
  assert.deepEqual(await homeVideos(), []);
});

test('About page: the videos ticked Artist and the older ones, only those that can play inside the page, newest first', async () => {
  mongo.reset();
  mongo.seed('videos', [
    vid('Old one', undefined),
    vid('Only how', ['how']),
    vid('Artist one', ['artist']),
    vid('Artist on Instagram', ['artist'], IG),
    vid('Home only', ['home']),
    vid('Hidden', [])
  ]);
  assert.deepEqual(titles(await aboutVideos()), ['Artist one', 'Old one']);
});

test('About page: at most 6 videos, the newest ones that can play', async () => {
  mongo.reset();
  const rows = [];
  for (let i = 1; i <= 8; i++) rows.push(vid('Artist ' + i, ['artist']));
  rows.push(vid('Artist on Instagram', ['artist'], IG));            // the newest of all, but it cannot play inside the page: it is skipped, not counted
  mongo.seed('videos', rows);
  assert.deepEqual(titles(await aboutVideos()), ['Artist 8', 'Artist 7', 'Artist 6', 'Artist 5', 'Artist 4', 'Artist 3']);
});

// ---------------------------------------------------------------- the How It Works page (route)
test('/how-it-works: shows the five steps and the videos ticked How It Works (plus older ones), newest first', async () => {
  mongo.reset();
  const rows = [
    vid('Old one', undefined),
    vid('How one', ['how']),
    vid('Only home', ['home']),
    vid('Only artist', ['artist']),
    vid('Hidden', []),
    vid('How on Instagram', ['how', 'artist'], IG),
    vid('How and home', ['home', 'how'])
  ];
  const newest = rows[rows.length - 1];
  mongo.seed('videos', rows);
  const r = await howPage();
  assert.equal(r.view, 'how-it-works');
  assert.deepEqual(r.data.steps, STEPS);
  assert.deepEqual(titles(r.data.videos), ['How and home', 'How on Instagram', 'How one', 'Old one']);
  assert.equal(r.data.videos[1].embed_url, null, 'a link that cannot play inside the page still comes through (Watch Video button)');
  assert.equal(r.data.videos[0].embed_url.split('?')[0], 'https://www.youtube.com/embed/' + newest.video_url.split('/').pop());
});

test('/how-it-works: at most 12 videos, the newest ones', async () => {
  mongo.reset();
  const rows = [];
  for (let i = 1; i <= 15; i++) rows.push(vid('How ' + i, ['how']));
  mongo.seed('videos', rows);
  const v = (await howPage()).data.videos;
  assert.equal(v.length, 12);
  assert.equal(v[0].title, 'How 15');
  assert.equal(v[11].title, 'How 4');
});

test('/how-it-works: still opens with no videos, with only hidden ones, or with the steps missing', async () => {
  mongo.reset();
  let r = await howPage();
  assert.equal(r.view, 'how-it-works');
  assert.deepEqual(r.data.videos, []);
  mongo.seed('videos', [vid('Only home', ['home']), vid('Hidden', [])]);
  r = await howPage();
  assert.deepEqual(r.data.videos, []);
  fakeDb.getHowItWorks = async () => [];
  try {
    r = await howPage();
    assert.equal(r.view, 'how-it-works');
    assert.deepEqual(r.data.steps, []);
  } finally { fakeDb.getHowItWorks = async () => STEPS; }
});

test('the sitemap lists the How It Works page', async () => {
  const xml = (await call('GET /sitemap.xml')).sent;
  assert.match(xml, /<url><loc>https:\/\/shop\.test\/how-it-works<\/loc><lastmod>\d{4}-\d\d-\d\d<\/lastmod><changefreq>monthly<\/changefreq><priority>0\.6<\/priority><\/url>/);
});

// ---------------------------------------------------------------- the page itself (the real templates, rendered)
// A tiny stand-in for EJS: <% code %>, <%= escaped %>, <%- raw %>, <%# comment %>, and include() that reads the real partial files.
// The site header, footer and breadcrumbs need the whole site around them, so those three are replaced by a marker comment.
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function renderEjs(src, locals) {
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
const STUBBED = /^partials\/(?:header|footer|breadcrumbs|sidebar|page-help)$/;
function renderView(view, locals) {
  const all = Object.assign({ pageTitle: '', pageDescription: '', crumbs: null, active: '', safeJson: (v) => JSON.stringify(v) }, locals);
  all.locals = all;
  all.include = (name, data) => (STUBBED.test(name) ? '<!--' + name + '-->' : renderEjs(read('views/' + name + '.ejs'), Object.assign({}, all, data || {})));
  return { html: renderEjs(read('views/' + view + '.ejs'), all), vars: all };
}
const PAGE_VIDEOS = (n) => { const out = []; for (let i = 1; i <= n; i++) out.push({ title: 'Clip ' + i, video_url: YT('abcdefg' + i), embed_url: 'https://www.youtube.com/embed/abcdefg' + i + '?loop=1&autoplay=1&mute=1' }); return out; };
const countOf = (html, re) => (html.match(re) || []).length;

test('the page: the title, the five steps numbered in order, the two buttons, and the video grid', () => {
  const { html, vars } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: PAGE_VIDEOS(3) });
  assert.equal(vars.pageTitle, 'How It Works');
  assert.match(vars.pageDescription, /KKA turns your photo into a hand-made portrait/);
  assert.match(html, /<h1 class="section-title"[^>]*>How It Works<\/h1>/);
  assert.match(html, /<p class="sub"[^>]*>From Your Photo to a Masterpiece<\/p>/, 'the line under the title is the one set for this section in the Homepage Builder');
  const steps = html.match(/<li class="hiw-step">[\s\S]*?<\/li>/g);
  assert.equal(steps.length, 5);
  steps.forEach((s, i) => {
    assert.match(s, new RegExp('<span class="hiw-num" aria-hidden="true">' + (i + 1) + '</span>'));
    assert.match(s, new RegExp('<b>Step title ' + (i + 1) + '</b><span>Step text ' + (i + 1) + '</span>'));
  });
  assert.match(html, /<a class="btn btn-primary" href="\/order">Start your portrait<\/a>/);
  assert.match(html, /<a class="btn btn-outline" href="\/our-portfolio">See our portfolio<\/a>/);
  assert.ok(html.indexOf('hiw-steps') < html.indexOf('id="videos"'), 'the steps come first, then the videos');
  assert.equal(countOf(html, /<div class="video-card">/g), 3, 'one card per video: nothing repeated by the page');
  assert.match(html, /<div class="videos-marquee" id="videosMarquee" data-layout="grid">/);
  assert.match(html, /<section class="section section-tint" id="videos">/);
  assert.match(html, /<h2>Watch the Art Come Alive<\/h2>/);
  assert.match(html, /<!--partials\/header-->/);
  assert.match(html, /<!--partials\/footer-->/);
});

test('the page: the title and description can be changed in Admin > SEO', () => {
  const { vars } = renderView('how-it-works', { settings: { site_name: 'KKA', seo_how_title: 'Order steps', seo_how_description: 'Own words.' }, homeConfig, steps: STEPS, videos: [] });
  assert.equal(vars.pageTitle, 'Order steps');
  assert.equal(vars.pageDescription, 'Own words.');
});

test('the page: the headings follow the Homepage Builder, and hiding those sections there does not hide the page', () => {
  const sections = homeConfig.getSections({}).map((s) => ({ key: s.key, visible: false, heading: s.key === 'how' ? 'Our simple steps' : (s.key === 'videos' ? 'Watch us work' : s.heading), sub: s.key === 'videos' ? 'Made slowly, by hand' : s.sub, btn: s.btn, btnUrl: s.btnUrl }));
  const { html } = renderView('how-it-works', { settings: { site_name: 'KKA', home_sections_json: JSON.stringify(sections) }, homeConfig, steps: STEPS, videos: PAGE_VIDEOS(1) });
  assert.match(html, /<p class="sub"[^>]*>Our simple steps<\/p>/);
  assert.match(html, /<h2>Watch us work<\/h2>/);
  assert.match(html, /<p class="sub">Made slowly, by hand<\/p>/);
  assert.equal(countOf(html, /<li class="hiw-step">/g), 5);
  assert.equal(countOf(html, /<div class="video-card">/g), 1);
});

test('the page: words typed by the artist are shown as plain text, never as page code', () => {
  const steps = STEPS.map((s, i) => (i === 0 ? { title: '<img src=x onerror=alert(1)>', text: '<script>alert(2)</script>' } : s));
  const videos = [{ title: '"><script>alert(3)</script>', video_url: IG, embed_url: null }];
  const { html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps, videos });
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<script>alert('));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
  assert.ok(html.includes('&quot;&gt;&lt;script&gt;alert(3)&lt;/script&gt;'));
});

test('the page: a video that cannot play inside the page is a Watch Video button that opens the link in a new tab', () => {
  const { html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: [{ title: 'Behind the scenes', video_url: IG, embed_url: null }].concat(PAGE_VIDEOS(1)) });
  assert.equal(countOf(html, /<div class="video-card">/g), 2);
  assert.match(html, /<div class="video-fallback">\s*<a class="btn btn-outline" href="https:\/\/www\.instagram\.com\/reel\/abc123\/" target="_blank" rel="noopener">Watch Video<\/a>/);
  assert.equal(countOf(html, /class="video-thumb-btn"/g), 1, 'the playable one shows its thumbnail button');
});

test('the page: with no videos the video section is left out, and with no steps the step list is left out (the buttons stay)', () => {
  let { html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: [] });
  assert.ok(!html.includes('id="videos"'));
  assert.ok(!html.includes('<script>'), 'the player script is only sent when there is a video');
  assert.equal(countOf(html, /<li class="hiw-step">/g), 5);
  ({ html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: [], videos: PAGE_VIDEOS(1) }));
  assert.ok(!html.includes('<ol class="hiw-steps">'));
  assert.ok(html.includes('href="/order"') && html.includes('href="/our-portfolio"'));
  assert.equal(countOf(html, /<div class="video-card">/g), 1);
  ({ html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig }));      // nothing handed over at all
  assert.ok(html.includes('<h1'));
});

test('the three pages read every video, newest first, with no small limit, so a tick decides what shows (not the order the videos were added)', async () => {
  const asked = [];
  const realFind = fakeDb.find;
  fakeDb.find = async function (col, filter, sort, limit, ...rest) {
    if (col === 'videos') asked.push({ sort, limit });
    return realFind.call(fakeDb, col, filter, sort, limit, ...rest);
  };
  try {
    mongo.reset();
    await homeVideos(); await howPage(); await aboutVideos();
  } finally { fakeDb.find = realFind; }
  assert.equal(asked.length, 3, 'one read of the videos per page');
  asked.forEach((a) => {
    assert.deepEqual(a.sort, { created_at: -1 });
    assert.ok(!a.limit || a.limit >= 100, 'the limit on the read is ' + a.limit);
  });
});

test('the home page and the About page keep the sliding row (only this page asks for the standing grid)', () => {
  const sec = { heading: 'Watch', sub: '' };
  const marquee = (h) => /<div class="videos-marquee"[^>]*>/.exec(h)[0];
  const home = renderView('partials/home/videos', { videos: PAGE_VIDEOS(2), sec }).html;
  assert.equal(marquee(home), '<div class="videos-marquee" id="videosMarquee">');
  assert.ok(!/<div class="container">\s*<div class="videos-marquee"/.test(home));
  const grid = renderView('partials/home/videos', { videos: PAGE_VIDEOS(2), sec, layout: 'grid' }).html;
  assert.equal(marquee(grid), '<div class="videos-marquee" id="videosMarquee" data-layout="grid">');
  assert.match(grid, /<div class="container">\s*<div class="videos-marquee"/);
  assert.equal(marquee(renderView('partials/home/videos', { videos: PAGE_VIDEOS(2), sec, layout: 'wide' }).html), '<div class="videos-marquee" id="videosMarquee">');
  assert.match(read('views/about.ejs'), /include\('partials\/home\/videos'(?:(?!\)\s*%>)[\s\S])*\)/);
  assert.ok(!/layout: 'grid'/.test(read('views/about.ejs')) && !/layout: 'grid'/.test(read('views/index.ejs')));
});

test('the page file builds no video player of its own: it uses the shared one, in grid mode, once', () => {
  const src = read('views/how-it-works.ejs');
  assert.equal(countOf(src, /include\('partials\/home\/videos'/g), 1);
  assert.match(src, /include\('partials\/home\/videos', \{[^\n]*, layout: 'grid' \}\) %>/);
  assert.ok(!/<iframe|class="video-card"|<script/.test(src));
  assert.match(src, /settings\.seo_how_title/);
  assert.match(src, /settings\.seo_how_description/);
});

test('the shared player in grid mode: no clones, no sliding, no auto-start (the sliding row is untouched)', () => {
  const src = read('views/partials/home/videos.ejs');
  assert.match(src, /var GRID = m\.getAttribute\('data-layout'\) === 'grid'/);
  assert.match(src, /if \(!GRID\) \{/);
  assert.match(src, /if \(!GRID && 'IntersectionObserver' in window\)/);
  assert.match(src, /\.videos-marquee\[data-layout="grid"\] \.videos-track \{[^}]*animation: none/);
  assert.match(src, /\.videos-marquee\[data-layout="grid"\] \.video-card \{[^}]*width: auto/);
  assert.match(src, /\.videos-marquee\[data-layout="grid"\] \.video-card \.card-body h3 \{ min-height: 0/);
  assert.match(src, /\.videos-marquee\[data-layout="grid"\] \{ overflow: visible;/);
  assert.match(src, /\.videos-marquee\[data-layout="grid"\] \.videos-track \{ display: grid; width: auto; animation: none; transform: none; grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(src, /@media \(min-width: 640px\) \{ \.videos-marquee\[data-layout="grid"\] \.videos-track \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(src, /@media \(min-width: 1000px\) \{ \.videos-marquee\[data-layout="grid"\] \.videos-track \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
});

// ---------------------------------------------------------------- the questions (FAQ) under the videos
// A question: `type` empty = "Everywhere" (Home, About, this page and every art style page); a style name = that style's page only.
let fseq = 0;
function faq(question, answer, type) {
  fseq += 1;
  return { _id: 'cccccccccccccccccccc' + String(1000 + fseq), question, answer, art_type: type || '', created_at: new Date(Date.UTC(2026, 1, 1, 0, fseq)).toISOString() };
}
const FAQ_STEPS_OK = async () => { const r = await howPage(); assert.equal(r.view, 'how-it-works'); assert.deepEqual(r.data.steps, STEPS); return r; };

test('/how-it-works: the questions are the "Everywhere" ones from Admin > FAQs, in the order added, the first 6; the total is handed over too', async () => {
  mongo.reset();
  mongo.seed('faqs', [faq('G1?', 'a1'), faq('S1?', 'as1', 'Charcoal Art'), faq('G2?', 'a2'), faq('G3?', 'a3'), faq('S2?', 'as2', 'Watercolour Art'), faq('G4?', 'a4'),
    faq('G5?', 'a5'), faq('G6?', 'a6'), faq('G7?', 'a7'), faq('G8?', 'a8')]);
  const r = await FAQ_STEPS_OK();
  assert.deepEqual(r.data.faqs.map((f) => f.question), ['G1?', 'G2?', 'G3?', 'G4?', 'G5?', 'G6?']);
  assert.deepEqual(r.data.faqs.map((f) => f.answer), ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
  assert.equal(r.data.faqTotal, 8, 'all the "Everywhere" questions are counted (a question for one style is not)');
});

test('/how-it-works: 6 questions are all shown with nothing more to see; 7 show 6 and the total says 7', async () => {
  mongo.reset();
  const rows = []; for (let i = 1; i <= 6; i++) rows.push(faq('Q' + i + '?', 'A' + i));
  mongo.seed('faqs', rows);
  let r = await howPage();
  assert.equal(r.data.faqs.length, 6);
  assert.equal(r.data.faqTotal, 6);
  mongo.seed('faqs', rows.concat([faq('Q7?', 'A7')]));
  r = await howPage();
  assert.deepEqual(r.data.faqs.map((f) => f.question), ['Q1?', 'Q2?', 'Q3?', 'Q4?', 'Q5?', 'Q6?']);
  assert.equal(r.data.faqTotal, 7);
});

test('/how-it-works: a question or an answer left empty is not shown and not counted', async () => {
  mongo.reset();
  mongo.seed('faqs', [faq('', 'An answer with no question'), faq('A question with no answer?', ''), faq('   ', 'Spaces only'), faq('Real question?', 'Real answer'), faq('Another?', '   ')]);
  const r = await howPage();
  assert.deepEqual(r.data.faqs.map((f) => f.question), ['Real question?']);
  assert.equal(r.data.faqTotal, 1);
});

test('/how-it-works: with no questions the page still opens, with an empty list and a total of 0', async () => {
  mongo.reset();
  const r = await FAQ_STEPS_OK();
  assert.deepEqual(r.data.faqs, []);
  assert.equal(r.data.faqTotal, 0);
  mongo.seed('faqs', [faq('Only for Charcoal?', 'Yes', 'Charcoal Art')]);
  const r2 = await howPage();
  assert.deepEqual(r2.data.faqs, [], 'a question for one style only does not show here');
  assert.equal(r2.data.faqTotal, 0);
});

test('/how-it-works: the questions are read oldest first, with room for more than the 6 shown (so style-only questions cannot push the "Everywhere" ones out)', async () => {
  const asked = [];
  const realFind = fakeDb.find;
  fakeDb.find = async function (col, filter, sort, limit, ...rest) {
    if (col === 'faqs') asked.push({ sort, limit });
    return realFind.call(fakeDb, col, filter, sort, limit, ...rest);
  };
  try { mongo.reset(); await howPage(); } finally { fakeDb.find = realFind; }
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].sort, { created_at: 1 });
  assert.ok(!asked[0].limit || asked[0].limit >= 60, 'the limit on the read is ' + asked[0].limit);
});

test('/how-it-works: if the questions cannot be read, the page still opens with its steps and videos, only without the questions', async () => {
  mongo.reset();
  mongo.seed('videos', [vid('How one', ['how'])]);
  const realFind = fakeDb.find;
  const broken = [async () => { throw new Error('the questions are not reachable'); }, async () => undefined, async () => null, async () => 'not a list', async () => ({ rows: [] })];
  try {
    for (const make of broken) {
      fakeDb.find = async function (col, ...rest) { if (col === 'faqs') return make(); return realFind.call(fakeDb, col, ...rest); };
      const r = await howPage();
      assert.equal(r.view, 'how-it-works');
      assert.deepEqual(r.data.steps, STEPS);
      assert.deepEqual(titles(r.data.videos), ['How one']);
      assert.deepEqual(r.data.faqs, []);
      assert.equal(r.data.faqTotal, 0);
    }
  } finally { fakeDb.find = realFind; }
});

test('the page: the questions come under the videos and above the footer, in the order given, as plain text, with the Builder heading', () => {
  const faqs = [{ question: 'How long does it take?', answer: 'About two weeks.' }, { question: '<b>Bold?</b>', answer: '<script>alert(4)</script>' }];
  const { html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: PAGE_VIDEOS(2), faqs, faqTotal: 2 });
  const items = html.match(/<details class="faq-home-item">[\s\S]*?<\/details>/g);
  assert.equal(items.length, 2);
  assert.match(items[0], /<summary>How long does it take\?<\/summary>\s*<p>About two weeks\.<\/p>/);
  assert.ok(!html.includes('<script>alert(4)') && !html.includes('<b>Bold?</b>'));
  assert.ok(html.includes('&lt;b&gt;Bold?&lt;/b&gt;') && html.includes('&lt;script&gt;alert(4)&lt;/script&gt;'));
  assert.match(html, /<section class="section[^"]*" id="faq">\s*<div class="container" style="max-width:760px;">\s*<h2>Frequently Asked Questions<\/h2>/);
  assert.ok(html.indexOf('id="videos"') < html.indexOf('id="faq"'), 'the questions are under the videos');
  assert.ok(html.indexOf('id="faq"') < html.indexOf('<!--partials/footer-->'), 'and above the footer');
  assert.equal(countOf(html, /id="faq"/g), 1);
});

test('the page: the questions\' heading follows the Homepage Builder (it has no line under it there), and hiding that section there does not hide them here', () => {
  const sections = homeConfig.getSections({}).map((s) => ({ key: s.key, visible: s.key === 'faq' ? false : true, heading: s.key === 'faq' ? 'Before you order' : s.heading, sub: s.sub, btn: s.btn, btnUrl: s.btnUrl }));
  const { html } = renderView('how-it-works', { settings: { site_name: 'KKA', home_sections_json: JSON.stringify(sections) }, homeConfig, steps: STEPS, videos: [], faqs: [{ question: 'Q?', answer: 'A.' }], faqTotal: 1 });
  assert.match(html, /<h2>Before you order<\/h2>\s*<details class="faq-home-item">/);
  assert.equal(countOf(html, /<details class="faq-home-item">/g), 1);
  const dflt = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: [], faqs: [{ question: 'Q?', answer: 'A.' }], faqTotal: 1 }).html;
  assert.match(dflt, /<h2>Frequently Asked Questions<\/h2>\s*<details class="faq-home-item">/);
});

test('the page: if the Homepage Builder has no entry for the steps, videos or questions, the page uses its own headings', () => {
  const noBuilder = { getSections: () => [] };
  const { html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig: noBuilder, steps: STEPS, videos: PAGE_VIDEOS(1), faqs: [{ question: 'Q?', answer: 'A.' }], faqTotal: 1 });
  assert.match(html, /<p class="sub"[^>]*>From Your Photo to a Masterpiece<\/p>/);
  assert.match(html, /<h2>Watch the Art Come Alive<\/h2>/);
  assert.match(html, /<h2>Frequently Asked Questions<\/h2>\s*<details class="faq-home-item">/);
  assert.equal(countOf(html, /<li class="hiw-step">/g), 5);
});

test('the page: the colours take turns (plain questions under the tinted videos; tinted questions when there are no videos)', () => {
  const faqs = [{ question: 'Q?', answer: 'A.' }];
  const withVideos = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: PAGE_VIDEOS(1), faqs, faqTotal: 1 }).html;
  assert.ok(withVideos.includes('<section class="section" id="faq">'));
  assert.ok(withVideos.includes('<section class="section section-tint" id="videos">'));
  const noVideos = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: [], faqs, faqTotal: 1 }).html;
  assert.ok(noVideos.includes('<section class="section section-tint" id="faq">'));
});

test('the page: the button to all the questions shows only when there are more than are shown, and goes to the About page list', () => {
  const six = [1, 2, 3, 4, 5, 6].map((n) => ({ question: 'Q' + n + '?', answer: 'A' + n }));
  const page = (extra) => renderView('how-it-works', Object.assign({ settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: [], faqs: six }, extra)).html;
  assert.match(page({ faqTotal: 9 }), /<a class="btn btn-outline btn-sm" href="\/about#faq">More Questions<\/a>/);
  assert.match(page({ faqTotal: 7 }), /href="\/about#faq">More Questions</);
  assert.ok(!page({ faqTotal: 6 }).includes('More Questions'), 'exactly the ones shown: nothing more to see');
  assert.ok(!page({ faqTotal: 3 }).includes('More Questions'));
  assert.ok(!page({}).includes('More Questions'), 'no total handed over: no button');
  assert.ok(!page({ faqTotal: '9' }).includes('More Questions'), 'only a real number counts');
});

test('the page: no Google FAQ markup on this page (Home and About already carry it; Google wants a repeated question marked up once)', () => {
  const { html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: PAGE_VIDEOS(1), faqs: [{ question: 'Q?', answer: 'A.' }], faqTotal: 1 });
  assert.ok(!html.includes('application/ld+json'));
  assert.ok(!html.includes('FAQPage'));
});

test('the page: with no questions there is no questions section at all (and nothing breaks when the list is missing)', () => {
  [undefined, [], null, 'text', {}].forEach((faqs) => {
    const { html } = renderView('how-it-works', { settings: { site_name: 'KKA' }, homeConfig, steps: STEPS, videos: PAGE_VIDEOS(1), faqs, faqTotal: 5 });
    assert.ok(!html.includes('id="faq"'), 'for ' + JSON.stringify(faqs));
    assert.ok(!html.includes('More Questions'));
    assert.equal(countOf(html, /<li class="hiw-step">/g), 5);
  });
});

test('the shared question block draws the Home page exactly as before when no switch is given: tinted, Google markup, More Questions button', () => {
  const faqs = [{ question: 'How long?', answer: 'Two weeks.' }, { question: 'Why "hand-drawn"?', answer: 'Because it is.' }];
  const { html } = renderView('partials/home/faq', { faqs, sec: { heading: 'Frequently Asked Questions', sub: '' } });
  assert.ok(html.includes('<section class="section section-tint" id="faq">'));
  assert.equal(countOf(html, /<details class="faq-home-item">/g), 2);
  assert.match(html, /<p style="text-align:center; margin-top:20px;"><a class="btn btn-outline btn-sm" href="\/about#faq">More Questions<\/a><\/p>/);
  const ld = /<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/.exec(html);
  assert.ok(ld, 'the Google markup is there');
  const data = JSON.parse(ld[1]);
  assert.equal(data['@type'], 'FAQPage');
  assert.deepEqual(data.mainEntity.map((q) => q.name), ['How long?', 'Why "hand-drawn"?']);
  assert.deepEqual(data.mainEntity.map((q) => q.acceptedAnswer.text), ['Two weeks.', 'Because it is.']);
  assert.ok(!renderView('partials/home/faq', { faqs: [], sec: { heading: 'X', sub: '' } }).html.includes('id="faq"'));
});

test('the shared question block: each switch changes only its own part', () => {
  const faqs = [{ question: 'Q?', answer: 'A.' }]; const sec = { heading: 'H', sub: 'S' };
  const draw = (extra) => renderView('partials/home/faq', Object.assign({ faqs, sec }, extra)).html;
  assert.ok(draw({ faqTint: false }).includes('<section class="section" id="faq">'));
  assert.ok(draw({ faqTint: false }).includes('application/ld+json') && draw({ faqTint: false }).includes('More Questions'));
  assert.ok(!draw({ faqSchema: false }).includes('application/ld+json'));
  assert.ok(draw({ faqSchema: false }).includes('section-tint') && draw({ faqSchema: false }).includes('More Questions'));
  assert.ok(!draw({ faqMore: false }).includes('More Questions'));
  assert.ok(draw({ faqMore: false }).includes('section-tint') && draw({ faqMore: false }).includes('application/ld+json'));
  assert.match(draw({}), /<h2>H<\/h2>\s*<p class="sub">S<\/p>/);
});

test('the question boxes follow the page colours, so the questions can be read in dark mode (they used to be white boxes with light text)', () => {
  const src = read('views/partials/home/faq.ejs');
  assert.match(src, /#faq \.faq-home-item \{ background: var\(--bg-primary\); \}/);
  assert.match(src, /#faq \.faq-home-item summary \{ color: var\(--text-primary\); \}/);
  assert.match(src, /\[data-theme="dark"\] #faq \.faq-home-item \{ border: 1px solid var\(--border-color\); box-shadow: none; \}/);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src.split('</style>')[0]), 'no fixed colours in the rules');
  const css = read('public/css/style.css');
  assert.match(css, /\.faq-home-item \{ background: #fff;/, 'the old white rule is still in the style file (kept: browsers may have it saved), and the rules above win over it');
});

test('the page file draws the questions with the shared block, once, without the Google markup', () => {
  const src = read('views/how-it-works.ejs');
  assert.equal(countOf(src, /include\('partials\/home\/faq'/g), 1);
  assert.match(src, /include\('partials\/home\/faq', \{ faqs: _faqs, sec: \{[^\n]*\}, faqTint: !_videos\.length, faqSchema: false, faqMore: _faqTotal > _faqs\.length \}\)/);
  assert.ok(!/<details|faq-home-item|FAQPage/.test(src), 'no questions markup of its own');
  assert.match(src, /var _faqTotal = \(typeof faqTotal === 'number'\) \? faqTotal : 0;/);
});

test('Admin > FAQs tells the artist the questions also show on the How It Works page, and how many', () => {
  const src = read('views/admin/faqs.ejs');
  assert.match(src, /show on your Home page, your How It Works page, your About Us page and every art style page/);
  assert.match(src, /the Home and How It Works pages show the first 6; the About Us page shows all of them/);
  assert.ok(src.includes('Everywhere (Home, How It Works, About and every art style page)'));
});

// ---------------------------------------------------------------- Admin > Videos
const adminList = async (query) => (await call('GET /admin/videos', { session: ADMIN, query: query || {} })).rendered;

test('Admin > Videos: every video with the pages it shows on (older ones: all three) and how many are on each page', async () => {
  mongo.reset();
  mongo.seed('videos', [vid('Old', undefined), vid('Only how', ['how']), vid('Hidden', [])]);
  const r = await adminList();
  assert.equal(r.view, 'admin/videos');
  assert.deepEqual(titles(r.data.videos), ['Hidden', 'Only how', 'Old']);
  const by = (t) => r.data.videos.find((v) => v.title === t);
  assert.deepEqual(by('Old').places, ALL);
  assert.deepEqual(by('Only how').places, ['how']);
  assert.deepEqual(by('Hidden').places, []);
  assert.ok(r.data.videos.every((v) => v.id), 'each row has its id (the save and delete forms need it)');
  assert.deepEqual(r.data.counts, { how: 2, home: 1, artist: 1 });
  assert.deepEqual(r.data.places, ALL);
  assert.deepEqual(r.data.labels, vp.LABELS);
  assert.equal(r.data.saved, false);
  assert.equal(r.data.problem, false);
  assert.equal((await adminList({ saved: '1' })).data.saved, true);
  assert.equal((await adminList({ saved: 'yes' })).data.saved, false);
  assert.equal((await adminList({ problem: '1' })).data.problem, true);
  assert.equal((await adminList({ problem: '0' })).data.problem, false);
});

test('Admin > Videos: nobody who is not signed in as admin can open the page, add, change or delete a video', async () => {
  mongo.reset();
  const one = vid('Keep me', ['how']);
  mongo.seed('videos', [one]);
  let deleted = 0;
  const realDelete = fakeDb.deleteById;
  fakeDb.deleteById = async () => { deleted += 1; };
  try {
    let o = await call('GET /admin/videos');
    assert.equal(o.rendered, null);
    assert.match(o.redirected, /^\/admin\/login/);
    o = await call('POST /admin/videos/save', { body: { title: 'Sneaky', video_url: 'https://a.com/x', places_sent: '1', show_on: ['home'] } });
    assert.match(o.redirected, /^\/admin\/login/);
    o = await call('POST /admin/videos/:id/places', { params: { id: one._id }, body: { show_on: ['home'] } });
    assert.match(o.redirected, /^\/admin\/login/);
    o = await call('POST /admin/videos/:id/delete', { params: { id: one._id } });
    assert.match(o.redirected, /^\/admin\/login/);
  } finally { fakeDb.deleteById = realDelete; }
  assert.equal(deleted, 0);
  assert.equal(mongo.all('videos').length, 1);
  assert.deepEqual(mongo.all('videos')[0].show_on, ['how']);
});

const saveBody = (over) => Object.assign({ title: 'New video', video_url: YT('abcdefghijk'), places_sent: '1' }, over);
const save = (over) => call('POST /admin/videos/save', { session: ADMIN, body: saveBody(over) });

test('adding a video: the ticked pages are saved in the fixed order; unknown values are dropped', async () => {
  mongo.reset();
  let o = await save({ show_on: ['artist', 'how', 'bogus', 'how'] });
  assert.equal(o.redirected, '/admin/videos?saved=1');
  assert.deepEqual(mongo.all('videos').map((v) => [v.title, v.video_url, v.show_on]), [['New video', YT('abcdefghijk'), ['how', 'artist']]]);
  await save({ title: 'One tick', show_on: 'home' });                      // a single tick arrives as plain text
  assert.deepEqual(mongo.all('videos')[1].show_on, ['home']);
  await save({ title: 'All three', show_on: ['home', 'artist', 'how'] });
  assert.deepEqual(mongo.all('videos')[2].show_on, ALL);
});

test('adding a video with every box unticked keeps it, hidden everywhere for now', async () => {
  mongo.reset();
  const o = await save({ show_on: undefined });
  assert.equal(o.redirected, '/admin/videos?saved=1');
  assert.deepEqual(mongo.all('videos')[0].show_on, []);
  assert.deepEqual(await homeVideos(), []);
  assert.deepEqual((await howPage()).data.videos, []);
  assert.deepEqual(await aboutVideos(), []);
  assert.equal((await adminList()).data.videos.length, 1, 'still listed in Admin, so it can be ticked later');
});

test('adding a video from an old page that does not send the boxes: it goes on the How It Works page only', async () => {
  mongo.reset();
  const o = await save({ places_sent: undefined, show_on: ['home', 'artist'] });
  assert.equal(o.redirected, '/admin/videos?saved=1');
  assert.deepEqual(mongo.all('videos')[0].show_on, ['how']);
  await call('POST /admin/videos/save', { session: ADMIN, body: { title: 'Bare', video_url: YT('abcdefghijk') } });
  assert.deepEqual(mongo.all('videos')[1].show_on, ['how']);
});

test('adding a video needs a title and a full link; anything else is not saved and the artist is told', async () => {
  mongo.reset();
  const bad = [{ title: '' }, { title: '   ' }, { title: undefined }, { video_url: '' }, { video_url: undefined }, { video_url: '   ' },
    { video_url: 'javascript:alert(1)' }, { video_url: 'ftp://example.com/a.mp4' }, { video_url: 'youtube.com/watch?v=abc' }, { video_url: 'https://' },
    { video_url: 'https://a b.com' }, { video_url: 'https://a.com/' + 'x'.repeat(500) },
    { video_url: 'javascript:alert("https://a.com")' }, { video_url: 'see https://a.com/clip' }];
  for (const b of bad) {
    const o = await save(b);
    assert.equal(o.redirected, '/admin/videos?problem=1', 'for ' + JSON.stringify(b));
  }
  assert.equal(mongo.all('videos').length, 0);
});

test('adding a video: spaces are tidied, the title is cut at 120 letters, an http or capital-letter link is fine, a 500-letter link is the longest', async () => {
  mongo.reset();
  await save({ title: '  Charcoal   portrait\n time-lapse  ', video_url: '  HTTPS://WWW.YOUTUBE.COM/watch?v=abc  ', show_on: ['how'] });
  await save({ title: 'x'.repeat(200), video_url: 'http://example.com/clip.mp4', show_on: ['how'] });
  const longest = 'https://a.com/' + 'y'.repeat(486);
  assert.equal(longest.length, 500);
  await save({ title: 'Long link', video_url: longest, show_on: ['how'] });
  const rows = mongo.all('videos');
  assert.equal(rows.length, 3);
  assert.equal(rows[0].title, 'Charcoal portrait time-lapse');
  assert.equal(rows[0].video_url, 'HTTPS://WWW.YOUTUBE.COM/watch?v=abc');
  assert.equal(rows[1].title.length, 120);
  assert.equal(rows[1].video_url, 'http://example.com/clip.mp4');
  assert.equal(rows[2].video_url, longest);
});

test('saving the ticks of one video: exactly what is ticked is kept, in the fixed order; nothing valid ticked = hidden; the page goes back to the list', async () => {
  mongo.reset();
  const a = vid('A', undefined); const b = vid('B', ['how']);
  mongo.seed('videos', [a, b]);
  const places = (id, body) => call('POST /admin/videos/:id/places', { session: ADMIN, params: { id }, body });
  let o = await places(a._id, { show_on: ['artist', 'how', 'bogus'] });
  assert.equal(o.redirected, '/admin/videos?saved=1');
  assert.deepEqual(mongo.get('videos', a._id).show_on, ['how', 'artist']);
  assert.deepEqual(mongo.get('videos', b._id).show_on, ['how'], 'the other videos are untouched');
  await places(a._id, { show_on: 'home' });
  assert.deepEqual(mongo.get('videos', a._id).show_on, ['home']);
  await places(a._id, {});                                                                                    // every box unticked: the browser sends nothing
  assert.deepEqual(mongo.get('videos', a._id).show_on, []);
  await places(a._id, { show_on: ['bogus'] });
  assert.deepEqual(mongo.get('videos', a._id).show_on, []);
  assert.deepEqual(mongo.get('videos', a._id).title, 'A', 'only the ticks change');
});

test('an older video (no ticks yet) becomes a normal ticked one the first time its boxes are saved, and the pages follow at once', async () => {
  mongo.reset();
  const old = vid('Old', undefined);
  mongo.seed('videos', [old]);
  assert.deepEqual([titles(await homeVideos()), titles(await aboutVideos()), titles((await howPage()).data.videos)], [['Old'], ['Old'], ['Old']]);
  const places = (id, body) => call('POST /admin/videos/:id/places', { session: ADMIN, params: { id }, body });
  await places(old._id, { show_on: ['artist'] });
  assert.deepEqual([titles(await homeVideos()), titles(await aboutVideos()), titles((await howPage()).data.videos)], [[], ['Old'], []]);
  await places(old._id, { show_on: ['how', 'home'] });
  assert.deepEqual([titles(await homeVideos()), titles(await aboutVideos()), titles((await howPage()).data.videos)], [['Old'], [], ['Old']]);
});

test('deleting a video still removes it from the website and goes back to the list', async () => {
  mongo.reset();
  const calls = [];
  const realDelete = fakeDb.deleteById;
  fakeDb.deleteById = async (col, id) => { calls.push([col, id]); };
  try {
    const o = await call('POST /admin/videos/:id/delete', { session: ADMIN, params: { id: 'abc123' } });
    assert.equal(o.redirected, '/admin/videos');
  } finally { fakeDb.deleteById = realDelete; }
  assert.deepEqual(calls, [['videos', 'abc123']]);
});

test('Admin > Videos page: a tick-box per place for every video, ticked as saved, a hidden note, the add form starts on How It Works', () => {
  const videos = [
    { id: 'id1', title: 'Old <one>', video_url: YT('abcdefghijk'), places: ALL },
    { id: 'id2', title: 'Only home', video_url: YT('abcdefghijl'), places: ['home'] },
    { id: 'id3', title: 'Hidden one', video_url: YT('abcdefghijm'), places: [] }
  ];
  const view = (extra) => renderView('admin/videos', Object.assign({ videos, counts: { how: 1, home: 2, artist: 1 }, places: vp.PLACES, labels: vp.LABELS }, extra || {})).html;
  const html = view();
  const forms = html.match(/<form action="\/admin\/videos\/id\d\/places"[\s\S]*?<\/form>/g);
  assert.equal(forms.length, 3);
  const ticks = (f) => (f.match(/<input type="checkbox" name="show_on" value="(\w+)"[^>]*>/g) || []).map((x) => /value="(\w+)"/.exec(x)[1] + (/ checked>/.test(x) ? ':on' : ':off'));
  assert.deepEqual(ticks(forms[0]), ['how:on', 'home:on', 'artist:on']);
  assert.deepEqual(ticks(forms[1]), ['how:off', 'home:on', 'artist:off']);
  assert.deepEqual(ticks(forms[2]), ['how:off', 'home:off', 'artist:off']);
  forms.forEach((f) => { assert.ok(f.includes('>Save</button>')); assert.ok(f.includes('How It Works page') && f.includes('Home page') && f.includes('Artist page')); });
  assert.equal(countOf(html, /Hidden: not shown anywhere/g), 1);
  assert.ok(html.indexOf('Hidden: not shown anywhere') > html.indexOf('/admin/videos/id3/places'));
  assert.ok(html.includes('Old &lt;one&gt;') && !html.includes('Old <one>'), 'titles are shown as plain text');
  ['id1', 'id2', 'id3'].forEach((id) => assert.ok(html.includes('action="/admin/videos/' + id + '/delete"')));
  assert.match(html, /Showing now: <strong>1<\/strong> on How It Works, <strong>2<\/strong> on Home, <strong>1<\/strong> on Artist\./);
  const add = /<form class="admin-form" action="\/admin\/videos\/save"[\s\S]*?<\/form>/.exec(html)[0];
  assert.ok(add.includes('name="places_sent" value="1"'));
  assert.deepEqual(ticks(add), ['how:on', 'home:off', 'artist:off']);
  assert.ok(add.includes('name="title"') && add.includes('name="video_url"'));
  assert.ok(!html.includes('Saved.') && !html.includes('Please type a title'));
  assert.ok(view({ saved: true }).includes('✔ Saved.'));
  assert.ok(view({ problem: true }).includes('Please type a title and a full link that starts with https://'));
  assert.ok(!/No videos yet/.test(html));
  assert.ok(renderView('admin/videos', { videos: [], counts: vp.counts([]), places: vp.PLACES, labels: vp.LABELS }).html.includes('No videos yet.'));
});

test('Admin > Videos page: the tick-boxes keep their own width (the admin style makes plain inputs full width) and use the admin colours only', () => {
  const src = read('views/admin/videos.ejs');
  const boxes = src.split('\n').filter((l) => l.includes('type="checkbox"'));
  assert.equal(boxes.length, 2);        // the per-video box (drawn once per place) and the add form's (drawn once per place)
  boxes.forEach((b) => assert.match(b, /<input type="checkbox"[^\n]*style="width:auto;/));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(src), 'no fixed colours: the admin dark mode changes them');
  assert.ok(!/onclick=/.test(src));
});

// ---------------------------------------------------------------- the More menu
const label = (nav) => nav.map((i) => i.label);
const more = (nav) => nav.find((i) => i.type === 'dropdown' && /^more$/i.test(String(i.label).trim()));
const HOW = { label: 'How It Works', url: '/how-it-works' };
const countHow = (nav) => nav.filter((i) => /how-it-works/i.test(i.url || '')).length + nav.reduce((n, i) => n + (i.children || []).filter((c) => /how-it-works/i.test(c.url || '')).length, 0);

test('menu: the standard menu has How It Works first in More, with the other More links after it, and it is the same every time', () => {
  const nav = lc.getNav({});
  assert.deepEqual(more(nav).children.map((c) => c.label), ['How It Works', 'Prices', 'About Us', 'Blog', 'Refer & Earn', 'Track Order', 'Contact']);
  assert.deepEqual(more(nav).children[0], HOW);
  assert.equal(countHow(nav), 1);
  assert.deepEqual(lc.getNav({}), nav);
  assert.deepEqual(lc.defaultNav().find((i) => i.type === 'dropdown').children[0], HOW);
  assert.deepEqual(lc.recommendedNav().find((i) => i.label === 'More').children[0], HOW);
  assert.equal(countHow(lc.getNav({ nav_how_decided: '1', nav_items_json: JSON.stringify(lc.recommendedNav()) })), 1);
  assert.deepEqual(more(lc.recommendedNav()).children.slice(0, 2), [HOW, { label: 'Prices', url: '/prices' }]);
});

test('menu: a menu saved before the page existed gets the link at the top of More; the rest of the menu is untouched', () => {
  const saved = [{ type: 'link', label: 'Home', url: '/' }, { type: 'shop', label: 'Shop', url: '/portfolio' },
    { type: 'dropdown', label: 'More', children: [{ label: 'About Us', url: '/about' }, { label: 'Contact', url: '/contact' }] }];
  const nav = lc.getNav({ nav_items_json: JSON.stringify(saved), nav_portfolio_decided: '1', nav_prices_decided: '1' });
  assert.deepEqual(label(nav), ['Home', 'Shop', 'More']);
  assert.deepEqual(more(nav).children.map((c) => c.label), ['How It Works', 'About Us', 'Contact']);
  assert.equal(more(nav).children[0].url, '/how-it-works');
  assert.equal(countHow(nav), 1);
  const again = lc.getNav({ nav_items_json: JSON.stringify(saved), nav_portfolio_decided: '1', nav_prices_decided: '1' });
  assert.equal(countHow(again), 1, 'asking twice never adds a second link');
  const noKids = lc.getNav({ nav_items_json: JSON.stringify([{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: ' MORE ' }]), nav_portfolio_decided: '1', nav_prices_decided: '1' });
  assert.deepEqual(more(noKids).children.map((c) => c.label), ['How It Works'], 'a More menu with nothing inside gets the link, and the label is matched without caring about capitals or spaces');
});

test('menu: never a second link when the menu already has one (any label, top level or in any dropdown, relative or full address)', () => {
  const base = [{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'Contact', url: '/contact' }] }];
  const cases = [
    base.concat([{ type: 'link', label: 'Steps', url: '/how-it-works' }]),
    [base[0], { type: 'dropdown', label: 'More', children: [{ label: 'The steps', url: '/how-it-works/' }, { label: 'Contact', url: '/contact' }] }],
    [base[0], { type: 'dropdown', label: 'Learn', children: [{ label: 'Steps', url: '/how-it-works?x=1' }] }, base[1]],
    base.concat([{ type: 'link', label: 'Steps', url: 'https://kishor-kanna-artss.onrender.com/how-it-works#top' }]),
    base.concat([{ type: 'link', label: 'Steps', url: ' /HOW-IT-WORKS ' }])
  ];
  cases.forEach((c, i) => {
    const nav = lc.getNav({ nav_items_json: JSON.stringify(c), nav_portfolio_decided: '1', nav_prices_decided: '1' });
    assert.equal(countHow(nav), 1, 'case ' + i);
    assert.equal(nav.length, c.length, 'case ' + i);
  });
  const near = [base[0], { type: 'dropdown', label: 'More', children: [{ label: 'Other', url: '/how-it-works-more' }, { label: 'Other 2', url: '/blog/how-it-works' }] }];
  const nav = lc.getNav({ nav_items_json: JSON.stringify(near), nav_portfolio_decided: '1', nav_prices_decided: '1' });
  assert.deepEqual(more(nav).children.map((c) => c.label), ['How It Works', 'Other', 'Other 2'], 'other addresses that only look similar do not count');
});

test('menu: once the admin has saved the menu it is used exactly as saved (the link can be removed for good)', () => {
  const saved = [{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'Contact', url: '/contact' }] }];
  const nav = lc.getNav({ nav_items_json: JSON.stringify(saved), nav_portfolio_decided: '1', nav_how_decided: '1', nav_prices_decided: '1' });
  assert.deepEqual(more(nav).children.map((c) => c.label), ['Contact']);
  assert.equal(countHow(lc.getNav({ nav_how_decided: '1', nav_portfolio_decided: '1' })), 1, 'the standard menu already has it');
  assert.equal(countHow(lc.getNav({ nav_how_decided: '0', nav_items_json: JSON.stringify(saved), nav_portfolio_decided: '1' })), 1, 'only the saved value 1 counts');
});

test('menu: a menu with no "More" dropdown is left alone (the page is still linked from the home page and the footer)', () => {
  const run = (items) => lc.getNav({ nav_items_json: JSON.stringify(items), nav_portfolio_decided: '1', nav_prices_decided: '1' });
  assert.equal(countHow(run([{ type: 'link', label: 'Home', url: '/' }, { type: 'link', label: 'More', url: '/blog' }])), 0, 'a plain link called More is not a dropdown');
  assert.equal(countHow(run([{ type: 'link', label: 'Home', url: '/' }])), 0);
  const learn = run([{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'Learn', children: [{ label: 'Courses', url: '/courses' }] }]);
  assert.equal(countHow(learn), 0, 'other dropdowns are not touched');
  assert.deepEqual(learn[1].children.map((c) => c.label), ['Courses']);
  const near = run([{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'Learn more', children: [{ label: 'Courses', url: '/courses' }] }, { type: 'dropdown', label: 'More info', children: [] }]);
  assert.equal(countHow(near), 0, 'only a dropdown called More (and nothing longer) gets the link');
});

test('the menu link goes to the right place when a top-level "More" has other links first', () => {
  const nav = lc.getNav({ nav_items_json: JSON.stringify([{ type: 'dropdown', label: 'Learn', children: [{ label: 'Workshops', url: '/workshops' }] }, { type: 'dropdown', label: 'More', children: [{ label: 'Blog', url: '/blog' }] }]), nav_portfolio_decided: '1', nav_prices_decided: '1' });
  assert.equal(nav[0].children.length, 1);
  assert.deepEqual(nav[1].children.map((c) => c.label), ['How It Works', 'Blog']);
});

test('admin Site Layout: saving the menu marks it as the admin\'s own (a removed How It Works link stays removed); reset puts the automatic link back', async () => {
  mongo.reset();
  const navJson = JSON.stringify([{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'Contact', url: '/contact' }] }]);
  let o = await call('POST /admin/site-layout/save', { session: ADMIN, body: { nav_json: navJson, stats_json: '[]', promises_json: '[]', footer_json: '{}' } });
  assert.equal(o.redirected, '/admin/site-layout?saved=1');
  assert.equal(await mongo.db.getSetting('nav_how_decided'), '1');
  const settings = { nav_items_json: await mongo.db.getSetting('nav_items_json'), nav_how_decided: await mongo.db.getSetting('nav_how_decided'), nav_prices_decided: await mongo.db.getSetting('nav_prices_decided'), nav_portfolio_decided: await mongo.db.getSetting('nav_portfolio_decided') };
  assert.deepEqual(more(lc.getNav(settings)).children.map((c) => c.label), ['Contact']);
  o = await call('POST /admin/site-layout/reset', { session: ADMIN });
  assert.equal(o.redirected, '/admin/site-layout?reset=1');
  assert.equal(await mongo.db.getSetting('nav_how_decided'), '');
  assert.equal(await mongo.db.getSetting('nav_items_json'), '');
});

// ---------------------------------------------------------------- links to the page, and the SEO fields
test('the footer, the home page steps strip and the Admin menu help link to the page', () => {
  assert.match(read('views/partials/footer.ejs'), /<a href="\/how-it-works">How It Works<\/a>/);
  const strip = read('views/partials/home/how.ejs');
  assert.match(strip, /<a href="\/how-it-works"[^>]*>See how it works, step by step &rarr;<\/a>/);
  assert.match(read('views/admin/videos.ejs'), /<a href="\/how-it-works" target="_blank">How It Works page<\/a>/);
  assert.match(read('views/admin/partials/page-help.ejs'), /'videos': \{ what: 'Videos shown on your How It Works page, your homepage and your Artist \(About\) page\./);
});

test('Admin > SEO can set the page title and description, and they are saved', async () => {
  mongo.reset();
  const o = await call('POST /admin/seo/save', { session: ADMIN, body: { seo_how_title: 'Order steps', seo_how_description: 'How it works, in words.' } });
  assert.equal(o.redirected, '/admin/seo');
  assert.equal(await mongo.db.getSetting('seo_how_title'), 'Order steps');
  assert.equal(await mongo.db.getSetting('seo_how_description'), 'How it works, in words.');
  const view = read('views/admin/seo.ejs');
  assert.match(view, /name="seo_how_title" value="<%= settings\.seo_how_title %>"/);
  assert.match(view, /<textarea name="seo_how_description"/);
});

// ---------------------------------------------------------------- the templates are well formed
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

test('the new and changed templates have balanced template tags and declare every variable they use', () => {
  ['views/how-it-works.ejs', 'views/admin/videos.ejs', 'views/partials/home/videos.ejs', 'views/partials/home/how.ejs', 'views/partials/home/faq.ejs', 'views/admin/faqs.ejs', 'views/partials/footer.ejs', 'views/admin/seo.ejs'].forEach((f) => {
    assert.deepEqual(ejsProblems(read(f)), [], f);
  });
  const page = read('views/how-it-works.ejs');
  assert.match(page, /var _sec = function/);
  assert.match(page, /var _how = _sec\('how'\), _vid = _sec\('videos'\), _faqSec = _sec\('faq'\);/);
  assert.match(page, /var _steps = /);
  assert.match(page, /var _videos = /);
});
