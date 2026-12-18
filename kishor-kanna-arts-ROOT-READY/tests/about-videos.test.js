// The "Watch Us Work" videos on the About / Meet the Artist page.
//  - The bug: the About page built its own video cards but used the class name "video-card", which the home page's sliding
//    video row styles as a fixed-width card laid out side by side. On phones each video and its title ended up in a row,
//    cut off at the right. The About page now shows the same video row as the home page (one place to look after).
//  - That row used to leave empty space at the end of the slide on laptops when there were only a few videos
//    (the live site has two). It now repeats the cards until the slide always has enough to show.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const PARTIAL = 'views/partials/home/videos.ejs';

const viewFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? (e.name === 'node_modules' ? [] : viewFiles(path.join(dir, e.name))) : e.name.endsWith('.ejs') ? [path.join(dir, e.name)] : []);

test('the About page shows the home page video row instead of its own cards', () => {
  const about = read('views/about.ejs');
  assert.match(about, /include\('partials\/home\/videos',/);
  assert.match(about, /heading:\s*'Watch Us Work'/);
  assert.match(about, /tint:\s*false/, 'plain background, so the About sections keep alternating');
  assert.doesNotMatch(about, /<iframe/, 'the About page must not build its own video frames');
  assert.doesNotMatch(about, /class="video-card"/);
});

test('"video-card" (a fixed-width slide card) is used only inside the home video row', () => {
  const offenders = viewFiles(path.join(ROOT, 'views'))
    .filter((f) => path.relative(ROOT, f).replace(/\\/g, '/') !== PARTIAL)
    .filter((f) => /class="[^"]*\bvideo-card\b/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(ROOT, f));
  assert.deepEqual(offenders, []);
});

test('the video row keeps its tinted background on the home page and drops it when asked', () => {
  const src = read(PARTIAL);
  assert.match(src, /class="section<%= \(typeof tint === 'undefined' \|\| tint\) \? ' section-tint' : '' %>" id="videos"/);
});

// ---- the "fill the row" logic, run against a tiny pretend page ----
function slideScript() {
  const src = read(PARTIAL);
  const found = src.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(found, 'the video row script is missing');
  assert.doesNotMatch(found[1], /<%/, 'the script must be plain JavaScript');
  return found[1];
}

function runSlide({ n, cardW = 340, gap = 20, viewW = 1440, screenW = 1440, screenH = 900, layout = null }) {
  const makeCard = () => ({ getBoundingClientRect: () => ({ width: cardW }), cloneNode() { return makeCard(); } });
  const track = {
    children: [], style: {},
    appendChild(c) { this.children.push(c); },
  };
  for (let i = 0; i < n; i++) track.children.push(makeCard());
  const marquee = { clientWidth: viewW, getAttribute: (k) => (k === 'data-layout' ? layout : null), addEventListener() {}, classList: { add() {}, remove() {} }, contains: () => false };
  const document = {
    getElementById: (id) => (id === 'videosMarquee' ? marquee : id === 'videosTrack' ? track : null),
    addEventListener() {}, head: { appendChild() {} }, createElement: () => ({}),
  };
  const window = { screen: { width: screenW, height: screenH } };          // no IntersectionObserver here: the auto-start is skipped
  vm.runInNewContext(slideScript(), {
    document, window, screen: window.screen, URL, setTimeout, location: { href: 'http://x/', origin: 'http://x' },
    getComputedStyle: () => ({ columnGap: gap + 'px', animationDuration: '42s', transform: 'none' }),
  });
  return track;
}

test('two videos on a laptop are repeated until the slide can never run out of cards', () => {
  const t = runSlide({ n: 2 });                        // 1440px screen, 340px cards, 20px gap
  assert.equal(t.children.length, 12, 'a set of 6 cards (3 x 2 videos), plus one copy of the set for the loop');
  assert.equal(t.style.animationDuration, '126s', 'three times the cards, three times the time: the slide keeps its usual speed');
});

test('two videos on a phone still repeat enough for a phone turned sideways', () => {
  const t = runSlide({ n: 2, cardW: 300, viewW: 390, screenW: 390, screenH: 844 });
  assert.equal(t.children.length, 8);
  assert.equal(t.style.animationDuration, '84s');
});

test('many videos are not repeated (nothing changes for a full row)', () => {
  const t = runSlide({ n: 12 });
  assert.equal(t.children.length, 24, '12 videos + one copy for the loop, as before');
  assert.equal(t.style.animationDuration, undefined, 'the usual speed stays untouched');
});

test('a row that is not on screen yet (cards measure 0 wide) is not repeated', () => {
  const t = runSlide({ n: 2, cardW: 0 });
  assert.equal(t.children.length, 4);
  assert.equal(t.style.animationDuration, undefined);
});

test('one video on a huge screen is repeated at most 8 times', () => {
  const t = runSlide({ n: 1, viewW: 20000, screenW: 20000, screenH: 10000 });
  assert.equal(t.children.length, 16);
});

test('in the standing grid (How It Works page) no card is repeated and the slide speed is not touched', () => {
  const t = runSlide({ n: 2, layout: 'grid' });
  assert.equal(t.children.length, 2, 'two videos, two cards');
  assert.equal(t.style.animationDuration, undefined);
  const wide = runSlide({ n: 2, layout: 'grid', cardW: 300, viewW: 390, screenW: 390, screenH: 844 });
  assert.equal(wide.children.length, 2, 'also on a phone');
  assert.equal(runSlide({ n: 2, layout: null }).children.length, 12, 'while the sliding row still repeats its cards (see the test above)');
});
