// The QR code maker (services/qr.js) and the signed picture links used in payment emails (services/qrlink.js).
//
// The QR maker was also checked once against a real QR reader (OpenCV): all 163 pictures made for every size from version 1 to 20, every
// error-correction level, the largest and "just too big" payloads, UTF-8 text, and real UPI payment links were read back correctly. The
// "golden" fingerprints below were taken from pictures that reader had confirmed, so any later change that breaks a code fails here.
// These tests then check the code WITHOUT any outside reader: a small, separate decoder re-reads the pictures from the squares
// (format information, mask, zig-zag order, de-interleaving, Reed-Solomon check) and must get the original text back.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const zlib = require('zlib');
const qr = require('../services/qr');
const qrlink = require('../services/qrlink');
const upi = require('../services/upi');

// ------------------------------------------------------------------ an independent reader, written from the standard
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
  11: [6, 30, 54], 12: [6, 32, 58], 13: [6, 34, 62], 14: [6, 26, 46, 66], 15: [6, 26, 48, 70], 16: [6, 26, 50, 74], 17: [6, 30, 54, 78],
  18: [6, 30, 56, 82], 19: [6, 30, 58, 86], 20: [6, 34, 62, 90] };
// [eccCodewordsPerBlock, blocks] per level L, M, Q, H for versions 1..20 (the standard's table; the encoder's own copy must agree)
const SPEC = {
  L: [[7, 1], [10, 1], [15, 1], [20, 1], [26, 1], [18, 2], [20, 2], [24, 2], [30, 2], [18, 4], [20, 4], [24, 4], [26, 4], [30, 4], [22, 6], [24, 6], [28, 6], [30, 6], [28, 7], [28, 8]],
  M: [[10, 1], [16, 1], [26, 1], [18, 2], [24, 2], [16, 4], [18, 4], [22, 4], [22, 5], [26, 5], [30, 5], [22, 8], [22, 9], [24, 9], [24, 10], [28, 10], [28, 11], [26, 13], [26, 14], [26, 16]],
  Q: [[13, 1], [22, 1], [18, 2], [26, 2], [18, 4], [24, 4], [18, 6], [22, 6], [20, 8], [24, 8], [28, 8], [26, 10], [24, 12], [20, 16], [30, 12], [24, 17], [28, 16], [28, 18], [26, 21], [30, 20]],
  H: [[17, 1], [28, 1], [22, 2], [16, 4], [22, 4], [28, 4], [26, 5], [26, 6], [24, 8], [28, 8], [24, 11], [28, 11], [22, 16], [24, 16], [24, 18], [30, 16], [28, 19], [28, 21], [26, 25], [28, 25]]
};
const LEVEL_OF = { 1: 'L', 0: 'M', 3: 'Q', 2: 'H' };

function gfMulSlow(a, b) { let r = 0; while (b) { if (b & 1) r ^= a; a <<= 1; if (a & 0x100) a ^= 0x11D; b >>= 1; } return r; }
function rsRemainder(data, n) {                 // polynomial long division by (x-1)(x-2)(x-4)... written the long way round
  let gen = [1];
  for (let i = 0, root = 1; i < n; i++, root = gfMulSlow(root, 2)) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= gfMulSlow(c, root); });
    gen = next;
  }
  const rem = data.concat(new Array(n).fill(0));
  for (let i = 0; i < data.length; i++) { const f = rem[i]; if (f) gen.forEach((c, j) => { rem[i + j] ^= gfMulSlow(c, f); }); }
  return rem.slice(data.length);
}

function readBack(modules) {
  const size = modules.length, ver = (size - 17) / 4;
  assert.ok(Number.isInteger(ver) && ver >= 1 && ver <= 20, 'size is a valid QR size');
  const at = (x, y) => (modules[y][x] ? 1 : 0);
  // format information, both copies, must agree and pass the BCH check
  let f1 = 0, f2 = 0;
  const p1 = []; for (let i = 0; i <= 5; i++) p1.push([8, i]); p1.push([8, 7], [8, 8], [7, 8]); for (let i = 9; i < 15; i++) p1.push([14 - i, 8]);
  p1.forEach(([x, y], i) => { f1 |= at(x, y) << i; });
  const p2 = []; for (let i = 0; i < 8; i++) p2.push([size - 1 - i, 8]); for (let i = 8; i < 15; i++) p2.push([8, size - 15 + i]);
  p2.forEach(([x, y], i) => { f2 |= at(x, y) << i; });
  assert.equal(f1, f2, 'both copies of the format information agree');
  const fmt = f1 ^ 0x5412, d5 = fmt >> 10;
  let rem = d5; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  assert.equal(((d5 << 10) | rem), fmt, 'the format information passes its error check');
  const level = LEVEL_OF[d5 >> 3], mask = d5 & 7;
  assert.equal(at(8, size - 8), 1, 'the always-dark square is dark');
  // which squares are patterns (not data)
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < size && y < size) fn[y][x] = true; };
  mark(0, 0, 9, 9); mark(size - 8, 0, 8, 9); mark(0, size - 8, 9, 8);        // three finders + separators + format squares
  mark(6, 0, 1, size); mark(0, 6, size, 1);                                    // timing lines
  const al = ALIGN[ver];
  al.forEach((ax, i) => al.forEach((ay, j) => { if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) return; mark(ax - 2, ay - 2, 5, 5); }));
  if (ver >= 7) { mark(size - 11, 0, 3, 6); mark(0, size - 11, 6, 3); }
  // finder squares look right
  [[0, 0], [size - 7, 0], [0, size - 7]].forEach(([x0, y0]) => { for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) { const edge = x === 0 || y === 0 || x === 6 || y === 6, core = x >= 2 && x <= 4 && y >= 2 && y <= 4; assert.equal(at(x0 + x, y0 + y), (edge || core) ? 1 : 0, 'finder square'); } });
  for (let i = 8; i < size - 8; i++) { assert.equal(at(6, i), i % 2 === 0 ? 1 : 0, 'timing column'); assert.equal(at(i, 6), i % 2 === 0 ? 1 : 0, 'timing row'); }
  // read the data squares in the standard's zig-zag order, undoing the mask
  const flip = [(i, j) => (i + j) % 2 === 0, (i) => i % 2 === 0, (i, j) => j % 3 === 0, (i, j) => (i + j) % 3 === 0,
    (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0, (i, j) => (i * j) % 2 + (i * j) % 3 === 0,
    (i, j) => ((i * j) % 2 + (i * j) % 3) % 2 === 0, (i, j) => ((i + j) % 2 + (i * j) % 3) % 2 === 0][mask];
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = up ? size - 1 - v : v;
      if (!fn[y][x]) bits.push(at(x, y) ^ (flip(y, x) ? 1 : 0));
    }
  }
  const raw = [];
  for (let i = 0; i + 7 < bits.length; i += 8) raw.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  // split into blocks, check every Reed-Solomon remainder, and collect the data
  const [eccLen, blocks] = SPEC[level][ver - 1];
  const total = raw.length, shortBlocks = blocks - total % blocks, shortLen = Math.floor(total / blocks);
  const dataLens = Array.from({ length: blocks }, (_, b) => shortLen - eccLen + (b < shortBlocks ? 0 : 1));
  const blk = dataLens.map(() => ({ data: [], ecc: [] }));
  let k = 0;
  for (let i = 0; i < Math.max(...dataLens); i++) blk.forEach((b, j) => { if (i < dataLens[j]) b.data.push(raw[k++]); });
  for (let i = 0; i < eccLen; i++) blk.forEach((b) => { b.ecc.push(raw[k++]); });
  blk.forEach((b, j) => assert.deepEqual(rsRemainder(b.data, eccLen), b.ecc, `block ${j} passes its Reed-Solomon check`));
  const data = [].concat(...blk.map((b) => b.data));
  const stream = data.map((b) => b.toString(2).padStart(8, '0')).join('');
  assert.equal(stream.slice(0, 4), '0100', 'byte mode');
  const cc = ver <= 9 ? 8 : 16, n = parseInt(stream.slice(4, 4 + cc), 2);
  const bytes = []; for (let i = 0; i < n; i++) bytes.push(parseInt(stream.slice(4 + cc + i * 8, 12 + cc + i * 8), 2));
  return { text: Buffer.from(bytes).toString('utf8'), level, mask, version: ver };
}

function rnd(seed) { let s = seed; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; }
const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~:/?#[]@!$&()*+,;=%';
const randomText = (r, n) => Array.from({ length: n }, () => ALPHABET[Math.floor(r() * ALPHABET.length)]).join('');

// ------------------------------------------------------------------ the tests
test('every version and level reads back exactly: format, mask, error-correction and text', () => {
  const r = rnd(7);
  for (const level of ['L', 'M', 'Q', 'H']) for (let v = 1; v <= 20; v++) {
    for (const len of [Math.max(1, qr.capacityBytes(v, level)), Math.max(1, Math.floor(qr.capacityBytes(v, level) / 2))]) {
      const text = randomText(r, len);
      const q = qr.encode(text, { level });
      const back = readBack(q.modules);
      assert.equal(back.text, text, `v${v}${level} text`);
      assert.equal(back.level, level);
      assert.ok(back.version <= v, 'never a bigger version than needed');
    }
  }
});

test('a real UPI payment link reads back, and the version fits the data', () => {
  const link = upi.buildUpiUri({ upiId: 'kishorkannaarts@okaxis', payeeName: 'Kishor Kanna Arts', amountMinor: 250000, orderCode: 'KKA-840217-ZH91E' });
  assert.equal(link, 'upi://pay?pa=kishorkannaarts%40okaxis&pn=Kishor%20Kanna%20Arts&am=2500.00&cu=INR&tn=KKA-840217-ZH91E');
  const q = qr.encode(link);
  assert.equal(readBack(q.modules).text, link);
  assert.ok(q.version <= 7, 'a UPI link needs a small, easy-to-scan code (version ' + q.version + ')');
});

test('text that is not plain English is stored as UTF-8 and reads back', () => {
  const text = 'Kishor Kanna கலை ₹2,500 ✓';
  assert.equal(readBack(qr.encode(text).modules).text, text);
});

test('golden fingerprints: pictures that a real QR reader confirmed stay exactly the same', () => {
  const fp = (t, l) => { const q = qr.encode(t, { level: l }); return `${q.version}/${q.mask}/` + crypto.createHash('sha256').update(q.modules.map((row) => row.map((v) => (v ? 1 : 0)).join('')).join('')).digest('hex').slice(0, 16); };
  const link = 'upi://pay?pa=kishorkannaarts%40okaxis&pn=Kishor%20Kanna%20Arts&am=2500.00&cu=INR&tn=KKA-840217-ZH91E';
  assert.equal(fp(link, 'M'), '6/2/b9afb18251207f60');
  assert.equal(fp(link, 'L'), '5/2/5396fa2f4b40175a');
  assert.equal(fp(link, 'H'), '10/6/c94487427f66811a');
  assert.equal(fp('upi://pay?pa=a@b&am=1.00&cu=INR', 'M'), '3/2/6f3d79875319017f');
  assert.equal(fp('HELLO WORLD', 'Q'), '1/2/2c2623fbdec38005');
  assert.equal(fp('x'.repeat(200), 'M'), '10/2/c8294f9a437b1546');
  assert.equal(fp('y'.repeat(500), 'L'), '15/2/419dabad2a98a9e5');
});

test('the encoder tables agree with the standard (checked by a size sweep)', () => {
  // the largest text each version holds must be exactly what the standard says: data codewords minus the 4-bit mode and the count field
  const rawModules = (v) => { let n = (16 * v + 128) * v + 64; if (v >= 2) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v >= 7) n -= 36; } return n; };
  ['L', 'M', 'Q', 'H'].forEach((level) => SPEC[level].forEach(([ecc, blocks], i) => {
    const v = i + 1, dataCw = Math.floor(rawModules(v) / 8) - ecc * blocks;
    assert.equal(qr.capacityBytes(v, level), Math.floor((dataCw * 8 - 4 - (v <= 9 ? 8 : 16)) / 8), `capacity v${v}${level}`);
  }));
  // well-known capacities from the standard (byte mode)
  assert.equal(qr.capacityBytes(1, 'L'), 17); assert.equal(qr.capacityBytes(1, 'M'), 14); assert.equal(qr.capacityBytes(1, 'Q'), 11); assert.equal(qr.capacityBytes(1, 'H'), 7);
  assert.equal(qr.capacityBytes(5, 'M'), 84); assert.equal(qr.capacityBytes(10, 'M'), 213); assert.equal(qr.capacityBytes(10, 'L'), 271);
  assert.equal(qr.capacityBytes(20, 'L'), 858);
});

test('too much text is refused clearly, and a bad level too', () => {
  assert.throws(() => qr.encode('z'.repeat(qr.capacityBytes(20, 'M') + 1), { level: 'M' }), { code: 'QR_TOO_LONG' });
  assert.throws(() => qr.encode('abc', { level: 'X' }), /QR_BAD_LEVEL/);
});

test('PNG: valid file, correct checksums, and the squares inside match the code with a white border', () => {
  const q = qr.encode('upi://pay?pa=a@b&am=10.00&cu=INR&tn=KKA-1');
  const scale = 6, border = 4;
  const png = qr.toPng(q, { scale, border });
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const crcOf = (buf) => { let c = 0xFFFFFFFF; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); } return (c ^ 0xFFFFFFFF) >>> 0; };
  let pos = 8, ihdr = null; const idat = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos), type = png.toString('latin1', pos + 4, pos + 8), body = png.subarray(pos + 8, pos + 8 + len);
    assert.equal(png.readUInt32BE(pos + 8 + len), crcOf(png.subarray(pos + 4, pos + 8 + len)), type + ' checksum');
    if (type === 'IHDR') ihdr = body; if (type === 'IDAT') idat.push(body);
    pos += 12 + len;
  }
  assert.equal(pos, png.length, 'no stray bytes after the last chunk');
  const px = (q.size + border * 2) * scale;
  assert.equal(ihdr.readUInt32BE(0), px); assert.equal(ihdr.readUInt32BE(4), px);
  assert.equal(ihdr[8], 1, '1-bit'); assert.equal(ihdr[9], 0, 'greyscale');
  const raw = zlib.inflateSync(Buffer.concat(idat)), rowBytes = Math.ceil(px / 8);
  assert.equal(raw.length, (rowBytes + 1) * px);
  const dark = (x, y) => ((raw[y * (rowBytes + 1) + 1 + (x >>> 3)] >>> (7 - (x & 7))) & 1) === 0;
  for (let y = 0; y < px; y++) {
    assert.equal(raw[y * (rowBytes + 1)], 0, 'filter type 0');
    for (let x = 0; x < px; x++) {
      const mx = Math.floor(x / scale) - border, my = Math.floor(y / scale) - border;
      const want = my >= 0 && mx >= 0 && my < q.size && mx < q.size && q.modules[my][mx];
      if (dark(x, y) !== !!want) assert.fail(`pixel ${x},${y} differs`);
    }
  }
});

test('SVG: one path with a dark square for every dark module, and a 4-square border', () => {
  const q = qr.encode('upi://pay?pa=a@b&am=10.00&cu=INR');
  const svg = qr.toSvg(q, { label: 'UPI QR <code>' });
  const side = q.size + 8;
  assert.match(svg, new RegExp(`viewBox="0 0 ${side} ${side}"`));
  const squares = svg.match(/M\d+,\d+h1v1h-1z/g) || [];
  assert.equal(squares.length, q.modules.flat().filter(Boolean).length);
  assert.ok(!svg.includes('<code>'), 'the label cannot add markup');
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
});

// ------------------------------------------------------------------ the signed email picture links
const LINK = 'upi://pay?pa=kishorkannaarts%40okaxis&pn=Kishor%20Kanna%20Arts&am=2500.00&cu=INR&tn=KKA-1';

test('signed QR link: the same link comes back, and only for UPI payment links', () => {
  process.env.SESSION_SECRET = 'a-test-secret-that-is-long-enough-for-anyone-12345';
  const token = qrlink.tokenFor(LINK);
  assert.ok(token && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token), 'safe to put in a web address');
  assert.equal(qrlink.textFrom(token), LINK);
  assert.equal(qrlink.textFrom(token + '.png'), LINK, 'the .png ending is optional');
  assert.equal(qrlink.pathFor(LINK), '/pay/qr/' + token + '.png');
  assert.equal(qrlink.urlFor(LINK, 'https://shop.test/'), 'https://shop.test/pay/qr/' + token + '.png');
  assert.equal(qrlink.urlFor(LINK, ''), '', 'an email needs a full address');
  assert.equal(qrlink.urlFor(LINK, 'shop.test'), '');
  // this can never become a "draw any QR" address
  ['https://evil.test/x', 'hello', '', null, undefined, 'upi://collect?pa=x', 'upi://pay'.padEnd(500, 'a') + '?x'].forEach((t) => assert.equal(qrlink.tokenFor(t), '', String(t).slice(0, 30)));
});

test('signed QR link: changing the amount, the UPI ID or the signature finds nothing', () => {
  process.env.SESSION_SECRET = 'a-test-secret-that-is-long-enough-for-anyone-12345';
  const token = qrlink.tokenFor(LINK);
  const [body, sig] = token.split('.');
  const forged = (text) => Buffer.from(text, 'utf8').toString('base64url') + '.' + sig;
  assert.equal(qrlink.textFrom(forged(LINK.replace('2500.00', '1.00'))), '', 'amount changed');
  assert.equal(qrlink.textFrom(forged(LINK.replace('okaxis', 'badbank'))), '', 'UPI ID changed');
  assert.equal(qrlink.textFrom(body + '.' + sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A')), '', 'signature changed');
  assert.equal(qrlink.textFrom(body), '', 'no signature');
  assert.equal(qrlink.textFrom(body + '.'), '');
  assert.equal(qrlink.textFrom('.' + sig), '');
  assert.equal(qrlink.textFrom('x'.repeat(5000)), '');
  assert.equal(qrlink.textFrom(null), '');
  // a link signed with another secret is not accepted
  process.env.SESSION_SECRET = 'a-different-secret-that-is-also-long-enough-6789';
  assert.equal(qrlink.textFrom(token), '');
  process.env.SESSION_SECRET = 'a-test-secret-that-is-long-enough-for-anyone-12345';
  assert.equal(qrlink.textFrom(token), LINK, 'and it works again with the right secret');
});

test('the payment QR holds the amount and the order ID, unless the admin chose their own image', () => {
  const info = { upi_id: 'kk@okaxis', payee_name: 'Kishor Kanna Arts', qr_url: '', qr_mode: 'dynamic' };
  const t = upi.paymentQrText(info, 250000, 'KKA-1');
  assert.match(t, /^upi:\/\/pay\?/); assert.match(t, /am=2500\.00/); assert.match(t, /tn=KKA-1/); assert.match(t, /pa=kk%40okaxis/);
  assert.equal(upi.paymentQrText(Object.assign({}, info, { qr_mode: 'static', qr_url: 'https://img/qr.png' }), 250000, 'KKA-1'), '', 'own image chosen');
  assert.match(upi.paymentQrText(Object.assign({}, info, { qr_mode: 'static', qr_url: '' }), 250000, 'KKA-1'), /^upi:/, 'own image chosen but none uploaded: draw one');
  assert.equal(upi.paymentQrText(info, 0, 'KKA-1'), '');
  assert.equal(upi.paymentQrText(null, 100, 'KKA-1'), '');
  const cfg = upi.normalizeConfig({ upi_id: 'a@b', advance_mode: 'percent', advance_percent: '50', qr_mode: 'static' });
  assert.equal(cfg.value.qr_mode, 'static');
  assert.equal(upi.normalizeConfig({ upi_id: 'a@b', advance_mode: 'percent', advance_percent: '50', qr_mode: 'weird' }).value.qr_mode, 'dynamic');
  assert.equal(upi.normalizeConfig({ upi_id: 'a@b', advance_mode: 'percent', advance_percent: '50' }).value.qr_mode, 'dynamic');
});
