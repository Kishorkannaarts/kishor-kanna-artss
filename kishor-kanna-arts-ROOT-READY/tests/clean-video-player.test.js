// The videos on the home page and the About page play "clean": no YouTube control bar, red progress line, title bar, logo,
// CC / settings / fullscreen buttons. YouTube only draws the picture; a layer of ours sits on top (tap = pause / play).
//  - Before: the YouTube player showed all of its own screen furniture while a video played.
//  - The real script is run here against a tiny pretend page and a pretend YouTube helper, then tapped through.
//  - The review videos (they need their own sound / controls) and the course lessons (they need the full YouTube player)
//    keep YouTube's own player on purpose.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SRC = read('views/partials/home/videos.ejs');
const SCRIPT = SRC.match(/<script>([\s\S]*?)<\/script>/)[1];
const STYLE = SRC.match(/<style>([\s\S]*?)<\/style>/)[1];

// One rule of the partial's own <style> block, as plain text (null when it is not there).
function rule(selector) {
  const css = STYLE.replace(/\/\*[\s\S]*?\*\//g, '');
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp('(?:^|\\})\\s*' + esc + '\\s*\\{([^}]*)\\}'));
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}

// ---------------------------------------------------------------- what the page is built from
test('the script is plain JavaScript and neither the script nor the style block holds template tags', () => {
  assert.doesNotThrow(() => new vm.Script(SCRIPT));
  assert.doesNotMatch(SCRIPT, /<%|%>/);
  assert.doesNotMatch(STYLE, /<%|%>/);
});

test('YouTube is asked to hide its buttons, progress line, title bar, logo, captions and fullscreen', () => {
  const lit = SCRIPT.match(/var CLEAN = (\{[^}]*\});/);
  assert.ok(lit, 'the CLEAN settings are missing');
  const clean = vm.runInNewContext('(' + lit[1] + ')');
  assert.equal(clean.controls, '0', 'no control bar: no progress line, CC, settings, fullscreen button or logo');
  assert.equal(clean.modestbranding, '1');
  assert.equal(clean.iv_load_policy, '3', 'no notes on top of the picture');
  assert.equal(clean.fs, '0');
  assert.equal(clean.disablekb, '1');
  assert.equal(clean.cc_load_policy, '0');
  assert.equal(clean.rel, '0', 'only this channel\'s videos if YouTube ever shows more');
  assert.equal(clean.playsinline, '1', 'plays inside the card on an iPhone');
});

test('the YouTube frame cannot be touched, so YouTube cannot pop its controls up on a tap or a hover', () => {
  assert.match(rule('.kk-vframe') || '', /pointer-events: none/);
  assert.match(rule('.kk-vframe.kk-vfree') || '', /pointer-events: auto/, 'only used when YouTube\'s helper never answered');
});

test('thumbnail and poster fill the box (the site-wide "never crop artwork" rule would leave cream bands on both sides)', () => {
  assert.match(rule('.video-card .video-facade img') || '', /object-fit: cover !important/);
  assert.match(fs.readFileSync(path.join(ROOT, 'public/css/upgrade.css'), 'utf8'), /\.card img[^{]*\{[^}]*object-fit: contain !important/,
    'this test explains why the override is needed: if that rule goes away, the override can too');
});

test('the poster covers the picture while it loads and while it is paused; the sound button only shows while playing muted', () => {
  assert.match(rule('.kk-vshield.is-loading .kk-vcover, .kk-vshield.is-paused .kk-vcover') || '', /opacity: 1/);
  assert.match(rule('.kk-vcover') || '', /opacity: 0/);
  assert.match(rule('.kk-vcover') || '', /pointer-events: none/, 'touches go to the tap button underneath');
  assert.match(rule('.kk-vsound') || '', /display: none/);
  assert.match(rule('.kk-vshield.is-muted:not(.is-loading):not(.is-paused) .kk-vsound') || '', /display: inline-flex/);
});

test('review videos and course lessons keep YouTube\'s own player', () => {
  const { videoEmbedUrl } = require('../services/helpers');
  assert.doesNotMatch(videoEmbedUrl('https://youtu.be/abcdefghijk'), /controls=0/);
  const files = ['views/partials/testimonial-card.ejs'];
  if (fs.existsSync(path.join(ROOT, 'services/courses.js'))) {            // (the course module is a separate update)
    const { lessonEmbedUrl } = require('../services/courses');
    if (typeof lessonEmbedUrl === 'function') assert.doesNotMatch(lessonEmbedUrl('https://youtu.be/abcdefghijk'), /controls=0/);
    files.push('views/learn.ejs');
  }
  for (const f of files) {
    if (!fs.existsSync(path.join(ROOT, f))) continue;
    assert.doesNotMatch(read(f), /kk-v|homeVid|controls=0/, f + ' must not use the clean player');
  }
});

// ---------------------------------------------------------------- the real script on a pretend page
function fakeClock() {
  let now = 0, seq = 0;
  const timers = new Map();
  const add = (fn, ms, every) => { const id = ++seq; timers.set(id, { fn, at: now + (ms || 0), every }); return id; };
  return {
    setTimeout: (fn, ms) => add(fn, ms, 0),
    setInterval: (fn, ms) => add(fn, ms, ms),
    clearTimeout: (id) => { timers.delete(id); },
    clearInterval: (id) => { timers.delete(id); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
        if (!next) break;
        now = next.t.at;
        if (next.t.every) next.t.at += next.t.every; else timers.delete(next.id);
        next.t.fn();
      }
      now = end;
    },
  };
}

function makeEl(tag) {
  const classes = new Set();
  const e = {
    tagName: String(tag).toUpperCase(), children: [], parentNode: null, style: {}, attrs: {}, listeners: {}, innerHTML: '', textContent: '', isConnected: true,
    classList: {
      add: (c) => { classes.add(c); }, remove: (c) => { classes.delete(c); }, contains: (c) => classes.has(c),
      toggle: (c, force) => { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); },
    },
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = e; e.children.push(c); return c; },
    removeChild(c) { const i = e.children.indexOf(c); if (i >= 0) e.children.splice(i, 1); c.parentNode = null; return c; },
    replaceChild(n, o) { if (n.parentNode) n.parentNode.removeChild(n); const i = e.children.indexOf(o); e.children.splice(i, 1, n); n.parentNode = e; o.parentNode = null; return o; },
    setAttribute(k, v) { e.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(e.attrs, k) ? e.attrs[k] : null; },
    addEventListener(t, f) { (e.listeners[t] = e.listeners[t] || []).push(f); },
    click() { (e.listeners.click || []).forEach((f) => f({ target: e })); },
  };
  Object.defineProperty(e, 'firstChild', { get: () => e.children[0] || null });
  Object.defineProperty(e, 'className', {
    get: () => [...classes].join(' '),
    set: (v) => { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
  });
  return e;
}

// n videos in the row (the script adds one copy of the set for the loop, so 2 videos = 4 cards). opts.io: the row can "scroll into view";
// opts.grid: the standing grid of the How It Works page instead of the sliding row; opts.noApi: YouTube's helper script never loads; opts.stubbornSound: "turn the sound on" is ignored (an iPhone may do that).
function boot(n = 2, opts = {}) {
  const clock = fakeClock();
  const opened = [], players = [], ioList = [];
  const L = { cardW: 0, gap: 20, x: 0 };          // the row's geometry: 0-wide cards = "not on screen yet" (the script then does not repeat them)

  function makeCard(i) {
    const card = makeEl('div'); card.className = 'video-card';
    const wrap = makeEl('div'); wrap.className = 'video-facade'; card.appendChild(wrap);
    const btn = makeEl('button'); btn.className = 'video-thumb-btn';
    btn.setAttribute('data-embed', 'https://www.youtube.com/embed/vid' + i + '?loop=1&playlist=vid' + i + '&autoplay=1&mute=0&playsinline=1&rel=0&enablejsapi=1');
    btn.setAttribute('data-title', 'Video ' + i);
    const img = makeEl('img'); img.setAttribute('src', 'https://i.ytimg.com/vi/vid' + i + '/hqdefault.jpg');
    btn.appendChild(img); wrap.appendChild(btn);
    btn.closest = (sel) => (sel === '.video-card' ? card : sel === '.video-thumb-btn' ? btn : null);
    btn.querySelector = (sel) => (sel === 'img' ? img : null);
    card.btn = btn; card.wrap = wrap; card.vid = i;
    card.querySelector = (sel) => {
      if (!/video-thumb-btn/.test(sel) || btn.parentNode !== wrap) return null;
      if (/:not\(\[data-played\]\)/.test(sel) && btn.getAttribute('data-played')) return null;
      if (/:not\(\[data-bad\]\)/.test(sel) && btn.getAttribute('data-bad')) return null;
      return btn;
    };
    card.cloneNode = () => makeCard(i);
    card.getBoundingClientRect = () => ({ width: L.cardW, left: track.children.indexOf(card) * (L.cardW + L.gap) + rowX() });
    card.offsetLeft = 0; card.offsetWidth = 300;
    return card;
  }
  const track = makeEl('div');
  const rowX = () => { const mm = /^translateX\((-?[\d.]+)px\)$/.exec(track.style.transform || ''); return mm ? parseFloat(mm[1]) : L.x; };
  for (let i = 0; i < n; i++) track.appendChild(makeCard(i));
  track.querySelectorAll = (sel) => (sel === '.video-card' ? track.children.slice() : []);
  track.querySelector = (sel) => (/video-thumb-btn/.test(sel) && track.children.length ? track.children[0].querySelector('.video-thumb-btn') : null);
  const marquee = makeEl('div'); marquee.clientWidth = 1440; marquee.contains = () => false; marquee.getBoundingClientRect = () => ({ left: 0 });
  if (opts.grid) marquee.setAttribute('data-layout', 'grid');      // the How It Works page: the same cards, standing still in a grid
  marquee.querySelector = () => {
    for (const c of track.children) for (const k of c.wrap.children) if (k.tagName === 'IFRAME' && /^homeVid/.test(k.id)) return k;
    return null;
  };
  const document = {
    getElementById: (id) => (id === 'videosMarquee' ? marquee : id === 'videosTrack' ? track : null),
    addEventListener() {}, head: { appendChild() {} }, createElement: makeEl,
  };

  class Player {
    constructor(id, o) { this.id = id; this.events = o.events; this.state = -1; this.muted = false; this.time = 12.7; this.calls = []; players.push(this); }
    getPlayerState() { return this.state; }
    playVideo() { this.calls.push('play'); }
    pauseVideo() { this.calls.push('pause'); }                 // (the real helper reports "paused" a moment later: tests call emit(2) themselves)
    mute() { this.muted = true; this.calls.push('mute'); }
    unMute() { this.calls.push('unMute'); if (!opts.stubbornSound) this.muted = false; }
    isMuted() { return this.muted; }
    getCurrentTime() { return this.time; }
    setVolume() {}
    destroy() { this.calls.push('destroy'); }
    emit(s) { this.state = s; this.events.onStateChange({ data: s, target: this }); }
    ready() { this.events.onReady({ target: this }); }
  }
  const YT = opts.noApi ? undefined : { Player };
  const window = { screen: { width: 1440, height: 900 }, YT, open: (u) => { opened.push(u); } };
  const ctx = {
    document, window, screen: window.screen, YT, URL, location: { href: 'http://x/', origin: 'http://x' },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    getComputedStyle: () => ({ columnGap: '20px', animationDuration: '42s', transform: rowX() ? 'matrix(1, 0, 0, 1, ' + rowX() + ', 0)' : 'none' }),
  };
  if (opts.io) {
    ctx.IntersectionObserver = class { constructor(cb) { this.cb = cb; ioList.push(this); } observe() {} disconnect() {} };
    window.IntersectionObserver = ctx.IntersectionObserver;
  }
  vm.runInNewContext(SCRIPT, ctx);

  const frameOf = (i) => track.children[i].wrap.children.find((k) => k.tagName === 'IFRAME');
  const shieldOf = (i) => track.children[i].wrap.children.find((k) => /kk-vshield/.test(k.className));
  return {
    clock, track, marquee, opened, players, frameOf, shieldOf,
    card: (i) => track.children[i],
    tap: (i) => { track.children[i].btn.parentNode === track.children[i].wrap && marquee.listeners.click.forEach((f) => f({ target: track.children[i].btn })); },
    scrollIntoView: () => ioList.forEach((io) => io.cb([{ isIntersecting: true }])),
    // cards that really have a width, laid out side by side; the row is currently shifted by x pixels
    layout: (cardW, x) => { L.cardW = cardW; L.x = x; track.offsetWidth = track.children.length * (cardW + L.gap); },
    rowAt: () => track.style.transform,
    params: (f) => Object.fromEntries(new URL(f.src).searchParams),
    shown: (i) => { const s = shieldOf(i); return s ? { loading: s.classList.contains('is-loading'), paused: s.classList.contains('is-paused'), muted: s.classList.contains('is-muted') } : null; },
    // a video that is playing normally
    startPlaying: (idx, which) => { const pl = players[idx]; pl.ready(); pl.emit(3); pl.emit(1); return pl; },
  };
}

test('tapping a thumbnail starts a clean YouTube frame with our own tap layer above it', () => {
  const p = boot();
  p.tap(0);
  const f = p.frameOf(0), shield = p.shieldOf(0);
  const q = p.params(f);
  for (const [k, v] of Object.entries({ controls: '0', modestbranding: '1', iv_load_policy: '3', fs: '0', disablekb: '1', cc_load_policy: '0', rel: '0', playsinline: '1' })) {
    assert.equal(q[k], v, k);
  }
  assert.equal(q.autoplay, '1'); assert.equal(q.enablejsapi, '1'); assert.equal(q.origin, 'http://x');
  assert.equal(q.mute, '0', 'a tap is permission to play with sound');
  assert.equal(q.loop, undefined); assert.equal(q.playlist, undefined);
  assert.equal(f.tabIndex, -1, 'the frame cannot be tabbed to');
  assert.ok(f.classList.contains('kk-vframe') && !f.classList.contains('kk-vfree'));
  assert.deepEqual(shield.children.map((c) => c.className), ['kk-vtap', 'kk-vcover', 'kk-vsound']);
  assert.deepEqual(p.shown(0), { loading: true, paused: false, muted: false }, 'poster with a spinner while it loads');
  assert.equal(p.card(0).wrap.children.indexOf(f) < p.card(0).wrap.children.indexOf(shield), true, 'our layer is above the frame');
  assert.equal(p.marquee.classList.contains('playing'), true, 'the slide stops while a video plays');
});

test('the poster fades only once the video is really playing, plus a moment for its first picture', () => {
  const p = boot();
  p.tap(0);
  const pl = p.players[0];
  pl.ready(); pl.emit(3);
  p.clock.advance(2000);
  assert.equal(p.shown(0).loading, true, 'still buffering: poster stays');
  pl.emit(1);
  p.clock.advance(300);
  assert.equal(p.shown(0).loading, true, 'just started: YouTube\'s start screen may still be up');
  p.clock.advance(300);
  assert.deepEqual(p.shown(0), { loading: false, paused: false, muted: false });
});

test('tapping the picture pauses and plays, with the poster hiding YouTube\'s paused screen', () => {
  const p = boot();
  p.tap(0);
  const pl = p.startPlaying(0); p.clock.advance(600);
  const tap = p.shieldOf(0).children[0];
  tap.click();
  assert.ok(pl.calls.includes('pause'));
  assert.deepEqual(p.shown(0), { loading: false, paused: true, muted: false }, 'poster with a play button, up at once (not after YouTube reports it)');
  pl.emit(2);
  assert.deepEqual(p.shown(0), { loading: false, paused: true, muted: false });
  tap.click();
  assert.equal(pl.calls.filter((c) => c === 'play').length, 1);
  assert.equal(p.shown(0).loading, true, 'spinner while it restarts');
  pl.emit(1); p.clock.advance(400);
  assert.deepEqual(p.shown(0), { loading: false, paused: false, muted: false });
});

test('when a video ends the card goes back to its thumbnail (no YouTube end screen) and the next video starts; each card plays once', () => {
  const p = boot();
  p.tap(0);
  const first = p.startPlaying(0); p.clock.advance(600);
  first.emit(0);
  assert.deepEqual(p.card(0).wrap.children, [p.card(0).btn], 'only the thumbnail is left in the box');
  assert.equal(p.card(0).btn.getAttribute('data-played'), '1');
  assert.ok(first.calls.includes('destroy'));
  assert.equal(p.players.length, 2, 'the next video started by itself');
  assert.ok(p.frameOf(1) && p.params(p.frameOf(1)).mute === '0', 'with the same sound setting');
  for (let i = 1; i < 4; i++) { p.startPlaying(i); p.clock.advance(600); p.players[i].emit(0); }
  assert.equal(p.players.length, 4, 'every card played once, then it stops');
  assert.equal(p.card(0).wrap.children.length + p.card(1).wrap.children.length + p.card(2).wrap.children.length + p.card(3).wrap.children.length, 4, 'four thumbnails, nothing else');
  p.tap(0);
  assert.equal(p.players.length, 5, 'a finished video can be tapped to watch again');
});

test('a video YouTube refuses to play comes back as a thumbnail that opens it on YouTube', () => {
  const p = boot();
  p.tap(0);
  p.players[0].ready();
  p.players[0].events.onError({ data: 150 });
  const b = p.card(0).btn;
  assert.deepEqual(p.card(0).wrap.children, [b]);
  assert.equal(b.getAttribute('data-bad'), '1');
  assert.equal(b.getAttribute('data-watch'), 'https://www.youtube.com/watch?v=vid0');
  assert.equal(b.children.find((c) => c.className === 'kk-vwatch').textContent, 'Watch on YouTube');
  assert.equal(p.players.length, 1, 'the next video is not started after a tap that failed');
  p.tap(0);
  assert.deepEqual(p.opened, ['https://www.youtube.com/watch?v=vid0']);
  assert.equal(p.players.length, 1, 'no second attempt inside the page');
});

test('a video that fails while the chain is running is skipped, and never tried again', () => {
  const p = boot();
  p.tap(0);
  const a = p.startPlaying(0); p.clock.advance(600);
  a.emit(0);                                   // video 1 (card 1) starts by itself
  p.players[1].ready(); p.players[1].events.onError({ data: 101 });
  assert.equal(p.card(1).btn.getAttribute('data-bad'), '1');
  assert.equal(p.players.length, 3, 'the chain moved on to card 2');
  assert.ok(p.frameOf(2));
});

test('only one video plays at a time', () => {
  const p = boot();
  p.tap(0);
  const a = p.startPlaying(0); p.clock.advance(600);
  p.tap(1);
  assert.ok(a.calls.includes('destroy'));
  assert.deepEqual(p.card(0).wrap.children, [p.card(0).btn], 'the first card is a thumbnail again');
  assert.ok(p.frameOf(1) && !p.frameOf(0));
  a.emit(0);                                   // a stray "ended" from the stopped video must not start anything
  assert.equal(p.players.length, 2);
});

test('a video that starts by itself is muted and shows a small "tap for sound" button; turning sound on carries to the next video', () => {
  const p = boot(2, { io: true });
  p.scrollIntoView();
  const f = p.frameOf(0);
  assert.equal(p.params(f).mute, '1');
  assert.equal(p.params(f).autoplay, '1');
  const pl = p.startPlaying(0); p.clock.advance(600);
  assert.ok(pl.calls.includes('play'), 'the helper is asked to play once it is ready');
  assert.deepEqual(p.shown(0), { loading: false, paused: false, muted: true });
  assert.match(p.shieldOf(0).children[2].innerHTML, /Tap for sound/);
  p.shieldOf(0).children[2].click();
  assert.ok(pl.calls.includes('unMute'));
  assert.equal(p.shown(0).muted, false);
  assert.ok(!pl.calls.includes('pause'), 'turning the sound on does not pause');
  pl.emit(0);
  assert.equal(p.params(p.frameOf(1)).mute, '0');
});

test('a muted video that ends hands "muted" on to the next one', () => {
  const p = boot(2, { io: true });
  p.scrollIntoView();
  const pl = p.startPlaying(0); p.clock.advance(600);
  pl.emit(0);
  assert.equal(p.params(p.frameOf(1)).mute, '1');
});

test('if the browser blocks the sound, the video is started muted instead of leaving a dead player', () => {
  const p = boot();
  p.tap(0);
  const pl = p.players[0];
  pl.ready();
  pl.events.onAutoplayBlocked({ target: pl });
  assert.ok(pl.calls.includes('mute') && pl.calls.includes('play'));
  assert.equal(p.shown(0).muted, true);
});

test('if the video does not get going, a play button replaces the spinner after 6 seconds', () => {
  const p = boot();
  p.tap(0);
  p.players[0].ready();
  p.clock.advance(5900);
  assert.equal(p.shown(0).loading, true);
  p.clock.advance(200);
  assert.deepEqual(p.shown(0), { loading: false, paused: true, muted: false });
});

test('if YouTube\'s helper never answers, our layer steps aside after 5 seconds so the plain frame still works', () => {
  const p = boot(2, { noApi: true });
  p.tap(0);
  p.clock.advance(4900);
  assert.ok(p.shieldOf(0));
  p.clock.advance(200);
  assert.equal(p.shieldOf(0), undefined);
  assert.ok(p.frameOf(0).classList.contains('kk-vfree'));
});

test('if YouTube forgets to tell us the video is playing or has ended, we still notice', () => {
  const p = boot();
  p.tap(0);
  const pl = p.players[0];
  pl.ready();
  pl.state = 1;                                // changed without an event
  p.clock.advance(1000);
  assert.deepEqual(p.shown(0), { loading: false, paused: false, muted: false });
  pl.state = 0;
  p.clock.advance(500);
  assert.deepEqual(p.card(0).wrap.children, [p.card(0).btn]);
  assert.equal(p.players.length, 2);
});

test('if the browser will not restart a paused video, the next tap starts a new frame at the same place', () => {
  const p = boot();
  p.tap(0);
  const pl = p.startPlaying(0); p.clock.advance(600);
  const tap = p.shieldOf(0).children[0];
  tap.click(); pl.emit(2);                     // paused
  tap.click();                                 // asks YouTube to play: nothing happens at all
  assert.equal(p.shown(0).loading, true);
  p.clock.advance(1400);
  assert.equal(p.shown(0).loading, true, 'a short wait first');
  p.clock.advance(200);
  assert.deepEqual(p.shown(0), { loading: false, paused: true, muted: false }, 'then a play button instead of a spinner that never ends');
  tap.click();                                 // this tap makes a new frame
  assert.equal(p.players.length, 2);
  assert.ok(pl.calls.includes('destroy'));
  const q = p.params(p.frameOf(0));
  assert.equal(q.start, '12', 'carries on where it was');
  assert.equal(q.mute, '0'); assert.equal(q.autoplay, '1'); assert.equal(q.controls, '0');
  assert.equal(p.shown(0).loading, true);
});

test('a slow restart (still buffering) is given the usual time and does not force a new frame', () => {
  const p = boot();
  p.tap(0);
  const pl = p.startPlaying(0); p.clock.advance(600);
  const tap = p.shieldOf(0).children[0];
  tap.click(); pl.emit(2);
  tap.click(); pl.emit(3);                     // buffering
  p.clock.advance(1600);
  assert.equal(p.shown(0).loading, true, 'still waiting, no play button yet');
  pl.emit(1); p.clock.advance(400);
  assert.deepEqual(p.shown(0), { loading: false, paused: false, muted: false });
  tap.click(); pl.emit(2); tap.click(); pl.emit(1); p.clock.advance(400);
  assert.equal(p.players.length, 1, 'pausing and playing again never needed a new frame');
});

test('if the browser will not turn the sound on, the next tap on the sound button starts a new frame with sound', () => {
  const p = boot(2, { io: true, stubbornSound: true });
  p.scrollIntoView();
  const pl = p.startPlaying(0); p.clock.advance(600);
  pl.muted = true;
  p.shieldOf(0).children[2].click();
  assert.ok(pl.calls.includes('unMute'));
  assert.equal(p.shown(0).muted, false, 'the button goes away at once');
  p.clock.advance(1000);
  assert.equal(p.shown(0).muted, true, 'and comes back: it did not work');
  p.shieldOf(0).children[2].click();
  assert.equal(p.players.length, 2);
  const q = p.params(p.frameOf(0));
  assert.equal(q.mute, '0'); assert.equal(q.start, '12'); assert.equal(q.autoplay, '1');
});

// ---------------------------------------------------------------- sliding the row (no empty space at either end)
test('on a laptop the first video starts at the left of the row, not pushed to the middle with an empty gap on the left', () => {
  const p = boot(12, { io: true });
  p.layout(340, -80);                          // 1440px wide row, the first card is half cut off on the left
  p.scrollIntoView();
  assert.equal(p.rowAt(), 'translateX(16px)', 'the first card is brought into view and stops at the left edge of the row');
});

test('a card that is already fully in view is not moved', () => {
  const p = boot(12);
  p.layout(340, -80);
  p.tap(0); p.startPlaying(0); p.clock.advance(600); p.players[0].emit(0);      // the next card (second) is already on screen
  assert.equal(p.rowAt(), 'translateX(-80px)', 'the row stays where it is');
  assert.ok(p.frameOf(1), 'and the next video starts');
});

test('a card that is off to the right is brought to the middle', () => {
  const p = boot(12);
  p.layout(340, -80);
  p.tap(5); p.startPlaying(0); p.clock.advance(600); p.players[0].emit(0);      // card 6 starts at 6 x 360 - 80 = 2080px, off screen
  assert.equal(p.rowAt(), 'translateX(-1610px)', 'moved so that the card is in the middle (720 - 170 = 550px from the left)');
});

test('the row never slides so far that empty space shows at its right end', () => {
  const p = boot(12);
  p.layout(340, -80);                          // 24 cards, 8640px wide: the last position that still fills a 1440px row is -7200px
  p.tap(22); p.startPlaying(0); p.clock.advance(600); p.players[0].emit(0);     // the last card
  assert.equal(p.rowAt(), 'translateX(-7200px)');
});

test('on a phone the next video\'s card is brought to the middle of the screen', () => {
  const p = boot(6);
  p.marquee.clientWidth = 390;
  p.layout(300, 0);
  p.tap(0); p.startPlaying(0); p.clock.advance(600); p.players[0].emit(0);      // card 1 starts at 320px: off screen on a 390px phone
  assert.equal(p.rowAt(), 'translateX(-275px)', 'centred: 45px on each side');
});

// ---------------------------------------------------------------- the standing grid (How It Works page)
test('the grid: cards are not repeated and the slide is never set up', () => {
  const g = boot(3, { grid: true });
  assert.equal(g.track.children.length, 3, 'three videos, three cards');
  assert.equal(g.track.style.animationDuration, undefined, 'the slide speed is not touched');
  assert.equal(boot(3).track.children.length, 6, 'the sliding row still adds the second copy for its loop');
});

test('the grid: nothing starts by itself when the videos come into view', () => {
  const g = boot(3, { grid: true, io: true });
  g.scrollIntoView();
  assert.equal(g.players.length, 0);
  assert.equal(g.frameOf(0), undefined);
  const row = boot(3, { io: true });
  row.scrollIntoView();
  assert.equal(row.players.length, 1, 'the sliding row still starts its first video by itself');
});

test('the grid: a tapped video plays with sound; when it ends the next one does not start and the page does not move', () => {
  const g = boot(3, { grid: true });
  g.layout(340, -80);
  g.tap(0);
  assert.equal(g.params(g.frameOf(0)).mute, '0', 'a tap is permission to play with sound');
  const pl = g.startPlaying(0); g.clock.advance(600);
  pl.emit(0);
  assert.deepEqual(g.card(0).wrap.children, [g.card(0).btn], 'back to its thumbnail');
  assert.equal(g.card(0).btn.getAttribute('data-played'), '1');
  assert.equal(g.players.length, 1, 'the next video did not start: it may be far down the page');
  assert.equal(g.rowAt(), undefined, 'and nothing was slid');
  g.tap(0);
  assert.equal(g.players.length, 2, 'a finished video can be tapped to watch again');
});

test('the grid: still only one video plays at a time, and a refused video does not start the next', () => {
  const g = boot(3, { grid: true });
  g.tap(0);
  const a = g.startPlaying(0); g.clock.advance(600);
  g.tap(1);
  assert.ok(a.calls.includes('destroy'));
  assert.ok(g.frameOf(1) && !g.frameOf(0));
  g.players[1].ready(); g.players[1].events.onError({ data: 150 });
  assert.equal(g.card(1).btn.getAttribute('data-bad'), '1');
  assert.equal(g.players.length, 2, 'no chain after a failure');
});
