// "View on wall" (artwork page) and "See how it will look" (order page): both use one shared room-wall component
// (views/partials/wall-scene.ejs). These tests check, without a browser:
//  - A5, A4, A3 and A2 are drawn to true scale in every room and every screen shape, and they never trigger a zoom-out
//  - the picture, frame and room sizing maths (paper sizes, portrait/landscape, frame moulding, crop or whole-picture)
//  - every room drawing is complete (each gradient / filter it refers to exists)
//  - both pages use the shared component, keep their size / frame / price wiring, and never rely on blob: images
//    (the site security policy blocks blob: images, so a blob: picture would show up broken on the live site)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const scene = read('views/partials/wall-scene.ejs');
const artwork = read('views/artwork-detail.ejs');
const order = read('views/order.ejs');
const preview = read('views/partials/frame-preview.ejs');

// Run the component's script in an empty page-like sandbox to reach its pure maths (nothing is drawn).
function loadEngine() {
  const m = scene.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'wall-scene.ejs has a script');
  const win = {};
  vm.runInNewContext(m[1], { window: win, document: {} });
  assert.ok(win.KKWall && win.KKWall.math && typeof win.KKWall.create === 'function', 'KKWall is exposed');
  return win.KKWall.math;
}
const M = loadEngine();
const plain = (x) => JSON.parse(JSON.stringify(x));
const SIZES = ['A5', 'A4', 'A3', 'A2'];

// What the page does for one size: the outer frame (paper + moulding) and the room camera for it.
function place(room, stageW, size, opts) {
  opts = opts || {};
  const r = M.rooms[room];
  const o = M.orient(M.parseDims(size), opts.aspect || 0);
  const g = M.frameGeom(o[0], o[1], !!opts.framed);
  const ab = r.base + r.gap;
  const cam = M.cameraFor(r, stageW, o[0] + 2 * g.m, o[1] + 2 * g.m, ab);
  return { cam, ow: o[0] + 2 * g.m, oh: o[1] + 2 * g.m, ab, ppc: stageW / cam.camW, view: M.viewFor(stageW), r };
}

test('paper sizes: A5 to A1 are the real sheet sizes in cm, and custom sizes are read from their label', () => {
  assert.deepEqual(plain(M.parseDims('A5')), [14.8, 21]);
  assert.deepEqual(plain(M.parseDims('a4')), [21, 29.7]);
  assert.deepEqual(plain(M.parseDims(' A3 ')), [29.7, 42]);
  assert.deepEqual(plain(M.parseDims('A2')), [42, 59.4]);
  assert.deepEqual(plain(M.parseDims('A1')), [59.4, 84.1]);
  assert.deepEqual(plain(M.parseDims('30x40 cm')), [30, 40]);
  assert.deepEqual(plain(M.parseDims('30 × 40')), [30, 40]);
  const inch = M.parseDims('12 x 16 in');
  assert.ok(Math.abs(inch[0] - 30.48) < 0.01 && Math.abs(inch[1] - 40.64) < 0.01);
  assert.equal(M.parseDims('Custom'), null);
  assert.equal(M.parseDims(''), null);
  assert.equal(M.parseDims(null), null);
  assert.equal(M.parseDims('2x3'), null);          // too small to be a picture
  assert.equal(M.parseDims('900x900'), null);      // too large to be a picture
});

test('the sheet follows the picture: tall photos hang tall, wide photos hang wide', () => {
  assert.deepEqual(plain(M.orient([21, 29.7], 0)), [21, 29.7]);        // no picture yet
  assert.deepEqual(plain(M.orient([21, 29.7], 0.75)), [21, 29.7]);     // portrait photo
  assert.deepEqual(plain(M.orient([21, 29.7], 1.0)), [21, 29.7]);      // square photo
  assert.deepEqual(plain(M.orient([21, 29.7], 1.5)), [29.7, 21]);      // landscape photo
  assert.deepEqual(plain(M.orient([29.7, 21], 0.75)), [21, 29.7]);     // the size label order does not matter
});

test('frame: none means no moulding, a frame grows with the sheet, and is always slimmer than the picture', () => {
  assert.deepEqual(plain(M.frameGeom(21, 29.7, false)), { m: 0, mt: 0 });
  let last = 0;
  for (const s of SIZES) {
    const o = M.orient(M.parseDims(s), 0), g = M.frameGeom(o[0], o[1], true);
    assert.ok(g.m > last, s + ' frame is wider than the one before');
    assert.ok(g.m < o[0] * 0.2, s + ' frame stays slim');
    assert.ok(g.mt > 0 && g.mt < o[0] * 0.15, s + ' has a thin white mat');
    last = g.m;
  }
});

test('crop or whole picture: a photo near the sheet shape fills it, a very different shape stays whole on white paper', () => {
  assert.equal(M.fitMode(0.7, 0), 'cover');          // no picture yet
  assert.equal(M.fitMode(0.707, 0.75), 'cover');     // portrait photo on A-size paper
  assert.equal(M.fitMode(0.707, 1.0), 'contain');    // square photo on a tall sheet: do not cut the faces off
  assert.equal(M.fitMode(1.414, 0.75), 'contain');   // tall photo on a wide sheet
  assert.equal(M.fitMode(1.414, 1.5), 'cover');      // landscape photo on a wide sheet
});

test('A5, A4, A3 and A2 never zoom the room: every screen shape, both ways up, with and without a frame', () => {
  for (const room of Object.keys(M.rooms)) {
    for (const stageW of [260, 300, 354, 420, 469, 470, 592, 760, 1100]) {
      for (const framed of [false, true]) {
        for (const aspect of [0.75, 1.0, 1.5]) {
          for (const s of SIZES) {
            const p = place(room, stageW, s, { framed, aspect });
            assert.equal(p.cam.z, 1, `${room} stage ${stageW}px ${s} ${framed ? 'framed' : 'plain'} aspect ${aspect}: no zoom`);
          }
        }
      }
    }
  }
});

test('one scale for every size in a room, so A5 to A2 can be compared side by side', () => {
  for (const room of Object.keys(M.rooms)) {
    for (const stageW of [354, 592]) {
      const px = SIZES.map(s => { const p = place(room, stageW, s, { framed: true }); return p.ow * p.ppc; });
      const camW = SIZES.map(s => place(room, stageW, s, { framed: true }).cam.camW);
      assert.ok(camW.every(w => w === camW[0]), `${room} ${stageW}px: the same camera for every size`);
      for (let i = 1; i < px.length; i++) assert.ok(px[i] > px[i - 1] * 1.2, `${room} ${stageW}px: ${SIZES[i]} is clearly bigger than ${SIZES[i - 1]}`);
    }
  }
});

test('on a phone A5 is still easy to see, and A2 is never bigger than the wall', () => {
  for (const room of Object.keys(M.rooms)) {
    const a5 = place(room, 340, 'A5'), a2 = place(room, 340, 'A2', { framed: true });
    assert.ok(a5.ow * a5.ppc >= 30, `${room}: A5 is at least 30 px wide on a 340 px wide picture`);
    assert.ok(a2.ow * a2.ppc < 340 * 0.5, `${room}: A2 takes less than half of the width`);
  }
});

test('the frame always hangs inside the room picture (never off the top, never down onto the furniture)', () => {
  for (const room of Object.keys(M.rooms)) {
    for (const stageW of [340, 592]) {
      for (const s of SIZES.concat(['A1'])) {
        for (const aspect of [0.75, 1.5]) {
          const p = place(room, stageW, s, { framed: true, aspect });
          const camH = p.cam.camW * p.cam.aspect;                      // height of the picture, in cm
          const top = p.ab + p.oh;                                      // top edge, cm above the floor
          assert.ok(top <= p.r.yb + camH + 0.001, `${room} ${stageW}px ${s} ${aspect}: top of the frame is in the picture`);
          assert.ok(p.ab >= p.r.base, `${room} ${s}: hangs above the furniture`);
          assert.ok(p.ow <= p.cam.camW - 4, `${room} ${stageW}px ${s} ${aspect}: fits across the wall`);
        }
      }
    }
  }
});

test('very large pieces (A1, custom) zoom out gently so they still fit', () => {
  const big = place('living', 340, 'A1', { framed: true });
  assert.ok(big.cam.z > 1 && big.cam.z <= 1.9);
  const huge = place('living', 340, '200x300 cm');
  assert.equal(huge.cam.z, 1.9);                                      // capped
});

test('phones get a tighter room than wide screens', () => {
  assert.deepEqual(plain(M.viewFor(354)), { w: 150, a: 1 });
  assert.deepEqual(plain(M.viewFor(469)), { w: 150, a: 1 });
  assert.deepEqual(plain(M.viewFor(470)), { w: 210, a: 0.76 });
  assert.deepEqual(plain(M.viewFor(900)), { w: 210, a: 0.76 });
});

test('every room is drawn completely: each gradient, glow and blur it refers to exists, and tags are balanced', () => {
  for (const [key, room] of Object.entries(M.rooms)) {
    const svg = room.svg('t-' + key + '-');
    assert.ok(svg.length > 2000, key + ' has a real drawing');
    const ids = new Set(Array.from(svg.matchAll(/\sid="([^"]+)"/g), m => m[1]));
    const refs = Array.from(svg.matchAll(/url\(#([^)]+)\)/g), m => m[1]);
    assert.ok(refs.length > 5, key + ' uses gradients');
    for (const r of refs) assert.ok(ids.has(r), `${key}: url(#${r}) is defined`);
    assert.equal(ids.size, Array.from(svg.matchAll(/\sid="([^"]+)"/g)).length, key + ': no duplicate ids');
    for (const tag of ['g', 'defs', 'linearGradient', 'radialGradient', 'filter']) {
      const open = (svg.match(new RegExp('<' + tag + '[\\s>]', 'g')) || []).length, close = (svg.match(new RegExp('</' + tag + '>', 'g')) || []).length;
      assert.equal(open, close, `${key}: <${tag}> opens ${open}, closes ${close}`);
    }
    assert.ok(!/undefined|NaN|\[object/.test(svg), key + ': no stray "undefined"/"NaN"');
  }
  // two copies on one page (artwork page + something else) must not clash on ids
  const a = M.rooms.living.svg('x1-'), b = M.rooms.living.svg('x2-');
  const idsA = new Set(Array.from(a.matchAll(/\sid="([^"]+)"/g), m => m[1]));
  assert.ok(Array.from(b.matchAll(/\sid="([^"]+)"/g), m => m[1]).every(i => !idsA.has(i)));
});

test('rooms: four to choose from, each with a real-world object to compare the size against', () => {
  assert.deepEqual(Object.keys(M.rooms).sort(), ['bed', 'hall', 'living', 'study']);
  for (const r of Object.values(M.rooms)) {
    assert.ok(r.name && /\d+ cm/.test(r.ref), r.name + ' names its reference object, e.g. "a 160 cm sofa"');
    assert.ok(r.base > 50 && r.gap > 5 && r.yb > 10, r.name + ' has a sensible hanging height');
  }
});

// ---------------- the pages that use it ----------------
test('artwork page: "View on wall" uses the shared component and is wired to the page\'s own size and frame buttons', () => {
  assert.match(artwork, /include\('partials\/wall-scene',\s*\{\s*wsId:\s*'pdWallScene'\s*\}\)/);
  assert.ok(!/pdWallSofa/.test(artwork), 'the old drawing is gone');
  assert.match(artwork, /id="pdWallToggle"[^>]*aria-controls="pdWallBox"/);
  assert.match(artwork, /id="pdWallBox"[^>]*display:\s*none/);
  assert.match(artwork, /#pdSizeOptions \.pd-size-btn/);                 // sizes come from the page's own picker
  assert.match(artwork, /#pdFrameOptions \.pd-size-btn/);
  assert.match(artwork, /pd:image/);                                      // the photo for the chosen size follows
  assert.match(artwork, /frameChoices/);
  assert.ok(/onSize:[\s\S]{0,200}clickPicker\(sizeBtns\(\)/.test(artwork), 'tapping a size in the view clicks the page\'s size button (price + Order link follow)');
  assert.ok(/onFrame:[\s\S]{0,200}clickPicker\(frameBtns\(\)/.test(artwork), 'tapping a frame choice in the view clicks the page\'s frame button');
  assert.ok(/function clickPicker[\s\S]{0,300}\.click\(\)/.test(artwork), 'clickPicker presses the page\'s own button');
  assert.ok(/sizeBtns\(\), function \(b\) \{ b\.addEventListener\('click'[\s\S]{0,120}ctl\.setSize/.test(artwork) || /sizeBtns\(\)[\s\S]{0,160}ctl\.setSize\(b\.dataset\.size\)/.test(artwork), 'the view follows the page\'s size buttons');
  // the original server-side size data the page used before is still there
  assert.match(artwork, /_waDigits/);
});

test('order page: "See how it will look" shows the customer\'s photo on the wall, to scale, with their size and frame choices', () => {
  assert.match(order, /include\('partials\/frame-preview'/);
  assert.match(preview, /include\('wall-scene',\s*\{\s*wsId:\s*'kfpScene'\s*\}\)/);
  for (const id of ['sizeSelect', 'frameSelect', 'facesSelect', 'artTypeSelect', 'previewImg', 'changePhotoBtn', 'priceDisplay']) {
    assert.ok(preview.includes("'" + id + "'"), 'listens to #' + id);
    assert.ok(order.includes('id="' + id + '"'), '#' + id + ' exists on the order page');
  }
  assert.ok(/onSize:[\s\S]{0,260}sizeSel\.value = k[\s\S]{0,120}dispatchEvent\(new Event\('change'/.test(preview), 'a size chip changes the form size (price follows)');
  assert.ok(/onFrame:[\s\S]{0,260}frameSel\.value[\s\S]{0,160}dispatchEvent\(new Event\('change'/.test(preview), 'a frame chip changes the form frame');
  assert.ok(/MutationObserver[\s\S]{0,200}priceDisplay|priceDisplay[\s\S]{0,400}MutationObserver/.test(preview), 'the total in the caption follows the price line');
  // only sizes the form can sell (an unpriced size is disabled in the form) are offered
  assert.ok(/o\.disabled\)\s*return/.test(preview), 'disabled (unpriced) sizes are not offered');
  assert.ok(/ctl\.setSizes\(/.test(preview), 'size chips follow the art type');
});

test('the order page photo preview is a data: picture (blob: pictures are blocked by the site security policy)', () => {
  assert.match(order, /previewImg\.src = compressedImageDataInput\.value \|\| URL\.createObjectURL\(file\)/);
  assert.ok(!/previewImg\.src = URL\.createObjectURL\(file\);/.test(order), 'no blob-only preview line');
});

test('security policy: the wall view never loads a blob: picture and has no inline event attributes', () => {
  for (const [name, src] of [['wall-scene', scene], ['frame-preview', preview], ['artwork-detail', artwork]]) {
    assert.ok(!/createObjectURL/.test(src), name + ': no createObjectURL');
    assert.ok(!/["'(]blob:/.test(src.replace(/<%#[\s\S]*?%>/g, '').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')), name + ': no blob: address');
    assert.ok(!/\son(click|change|input|load|error|keydown|pointerdown)\s*=/.test(src), name + ': no inline on... attributes (script-src-attr is none)');
  }
  // the customer's own room photo is read as a data: address
  assert.match(scene, /readAsDataURL/);
  assert.match(scene, /toDataURL\('image\/jpeg'/);
});

test('the component is safe to include twice on a page and stays quiet until used', () => {
  assert.match(scene, /if \(window\.KKWall\) return;/);                  // the script runs once even if two copies are included
  assert.match(scene, /id="<%= _wsId %>"/);                              // each copy has its own id
  assert.match(scene, /prefers-reduced-motion/);                         // no sliding for people who turn animation off
  assert.match(scene, /touch-action:\s*none/);                           // only used while moving your own photo
  assert.match(scene, /ResizeObserver/);
  // both pages create it only when needed: the artwork page when "View on wall" is first opened, the order page when a photo exists
  assert.match(artwork, /function mount\(\)/);
  assert.match(preview, /function mount\(\)/);
});

test('your own room photo: only pictures are accepted, and a photo that cannot be opened says so instead of doing nothing', () => {
  assert.match(scene, /class="kws-msg" role="status"/);
  assert.match(scene, /could not be opened/);
  assert.match(scene, /JPG or PNG/);
  assert.match(scene, /readAsDataURL/);                                   // read in the browser, never uploaded
  assert.ok(!/XMLHttpRequest|fetch\(|FormData|sendBeacon/.test(scene.replace(/\/\*[\s\S]*?\*\//g, '')), 'the room photo is never sent anywhere');
});

test('a slow older picture can never replace a newer one (quick taps on A5, A4, A3 with a photo per size)', () => {
  assert.match(scene, /var my = \+\+imgSeq/);
  assert.match(scene, /if \(my !== imgSeq\) return;/);
});
