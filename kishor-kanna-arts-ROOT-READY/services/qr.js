// A small QR code maker that lives inside the website, so no extra package has to be installed.
// It writes standard QR codes (byte mode, versions 1 to 20, error-correction levels L / M / Q / H) that every phone camera and
// every UPI app can scan. It is used to show the customer a QR code that already contains the amount and the order ID.
//
//   encode(text, { level: 'M' })      -> { version, size, modules }   (modules[y][x] is true for a dark square)
//   toSvg(qr, { border })             -> an SVG picture as text (used on the payment page)
//   toPng(qr, { scale, border })      -> a PNG picture as a Buffer (used in emails, where SVG is not shown)
//
// The method follows the QR code standard (ISO/IEC 18004). The tests scan the pictures back with a real QR reader.
'use strict';

const zlib = require('zlib');

const MAX_VERSION = 20;
const LEVELS = { L: 0, M: 1, Q: 2, H: 3 };
const FORMAT_BITS = [1, 0, 3, 2];   // the 2-bit code of L, M, Q, H inside the format information

// For each level (L, M, Q, H) and version: error-correction codewords per block, and the number of blocks (index 0 is not used).
const ECC_PER_BLOCK = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28]
];
const BLOCKS = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25]
];

// ---------------------------------------------------------------- error correction (Reed-Solomon over GF(256))
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
(function fillTables() {
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11D; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
const mul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];

function divisorFor(degree) {
  const r = new Array(degree).fill(0); r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < r.length; j++) { r[j] = mul(r[j], root); if (j + 1 < r.length) r[j] ^= r[j + 1]; }
    root = mul(root, 2);
  }
  return r;
}
function remainderOf(data, divisor) {
  const r = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ r.shift(); r.push(0);
    divisor.forEach((coef, i) => { r[i] ^= mul(coef, factor); });
  }
  return r;
}

// ---------------------------------------------------------------- sizes
function rawDataModules(ver) {
  let n = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const align = Math.floor(ver / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (ver >= 7) n -= 36;
  }
  return n;
}
const dataCodewords = (ver, lv) => Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[lv][ver] * BLOCKS[lv][ver];
const countBits = (ver) => ver <= 9 ? 8 : 16;

// ---------------------------------------------------------------- building the picture
function alignmentPositions(ver) {
  if (ver === 1) return [];
  const n = Math.floor(ver / 7) + 2, size = ver * 4 + 17;
  const step = Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}

function makeBits(bytes, ver, lv) {
  const capacityBits = dataCodewords(ver, lv) * 8;
  const bits = [];
  const put = (value, count) => { for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(0x4, 4); put(bytes.length, countBits(ver));
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacityBits - bits.length));
  put(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xEC; bits.length < capacityBits; pad ^= 0xEC ^ 0x11) put(pad, 8);
  const out = new Array(bits.length / 8).fill(0);
  bits.forEach((bit, i) => { out[i >>> 3] |= bit << (7 - (i & 7)); });
  return out;
}

// Splits the data into blocks, adds the error-correction codewords and interleaves them, as the standard requires.
function withErrorCorrection(data, ver, lv) {
  const blocks = BLOCKS[lv][ver], eccLen = ECC_PER_BLOCK[lv][ver];
  const raw = Math.floor(rawDataModules(ver) / 8);
  const shortBlocks = blocks - raw % blocks, shortLen = Math.floor(raw / blocks);
  const divisor = divisorFor(eccLen);
  const parts = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const dat = data.slice(k, k + shortLen - eccLen + (i < shortBlocks ? 0 : 1)); k += dat.length;
    const ecc = remainderOf(dat, divisor);
    if (i < shortBlocks) dat.push(0);        // a placeholder so every block has the same length while interleaving
    parts.push({ dat, ecc });
  }
  const out = [];
  for (let i = 0; i < parts[0].dat.length; i++) parts.forEach((p, j) => { if (i !== shortLen - eccLen || j >= shortBlocks) out.push(p.dat[i]); });
  for (let i = 0; i < eccLen; i++) parts.forEach((p) => out.push(p.ecc[i]));
  return out;
}

function Grid(ver) {
  const size = ver * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFn = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) { modules[y][x] = dark; fixed[y][x] = true; } };
  return { size, modules, fixed, setFn };
}

const bit = (value, i) => ((value >>> i) & 1) !== 0;

function drawFunctionPatterns(g, ver, lv) {
  const { size, setFn } = g;
  for (let i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }                   // timing lines
  [[3, 3], [size - 4, 3], [3, size - 4]].forEach(([x, y]) => {                                                // three finder squares
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); setFn(x + dx, y + dy, d !== 2 && d !== 4); }
  });
  const al = alignmentPositions(ver);
  al.forEach((ax, i) => al.forEach((ay, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  drawFormat(g, lv, 0);                                                                                        // reserves the format squares
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    const bits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3); setFn(a, b, bit(bits, i)); setFn(b, a, bit(bits, i)); }
  }
}

function drawFormat(g, lv, mask) {
  const { size, setFn } = g;
  const data = (FORMAT_BITS[lv] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  for (let i = 0; i <= 5; i++) setFn(8, i, bit(bits, i));
  setFn(8, 7, bit(bits, 6)); setFn(8, 8, bit(bits, 7)); setFn(7, 8, bit(bits, 8));
  for (let i = 9; i < 15; i++) setFn(14 - i, 8, bit(bits, i));
  for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, bit(bits, i));
  for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, bit(bits, i));
  setFn(8, size - 8, true);                                                                                    // the one square that is always dark
}

function placeData(g, codewords) {
  const { size, modules, fixed } = g;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert;
        if (!fixed[y][x] && i < codewords.length * 8) { modules[y][x] = bit(codewords[i >>> 3], 7 - (i & 7)); i++; }
      }
    }
  }
}

function applyMask(g, mask) {
  const { size, modules, fixed } = g;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let flip;
    switch (mask) {
      case 0: flip = (x + y) % 2 === 0; break;
      case 1: flip = y % 2 === 0; break;
      case 2: flip = x % 3 === 0; break;
      case 3: flip = (x + y) % 3 === 0; break;
      case 4: flip = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
      case 5: flip = x * y % 2 + x * y % 3 === 0; break;
      case 6: flip = (x * y % 2 + x * y % 3) % 2 === 0; break;
      default: flip = ((x + y) % 2 + x * y % 3) % 2 === 0;
    }
    if (!fixed[y][x] && flip) modules[y][x] = !modules[y][x];
  }
}

// The standard's four "how hard is this to scan" penalty rules. The mask with the lowest score is used.
function penalty(modules) {
  const size = modules.length;
  let score = 0;
  const line = (get) => {
    let run = 1;
    for (let i = 1; i < size; i++) {
      if (get(i) === get(i - 1)) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; } else run = 1;
    }
    const s = Array.from({ length: size }, (_, i) => get(i) ? '1' : '0').join('');
    let from = 0, at;
    for (const pat of ['00001011101', '10111010000']) { from = 0; while ((at = s.indexOf(pat, from)) !== -1) { score += 40; from = at + 1; } }
  };
  for (let y = 0; y < size; y++) line((x) => modules[y][x]);
  for (let x = 0; x < size; x++) line((y) => modules[y][x]);
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
    const c = modules[y][x];
    if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
  }
  let dark = 0;
  modules.forEach((r) => r.forEach((v) => { if (v) dark++; }));
  const total = size * size;
  score += Math.max(0, Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;   // 10 points for every 5% away from half dark
  return score;
}

// ---------------------------------------------------------------- the public functions
// text: any string (it is stored as UTF-8). level: 'L' | 'M' | 'Q' | 'H' (M by default: a good balance for a screen).
function encode(text, opts) {
  const o = opts || {};
  const lv = LEVELS[String(o.level || 'M').toUpperCase()];
  if (lv === undefined) throw new Error('QR_BAD_LEVEL');
  const bytes = Array.from(Buffer.from(String(text == null ? '' : text), 'utf8'));
  let ver = Math.max(1, Math.min(MAX_VERSION, o.minVersion | 0 || 1));
  for (; ; ver++) {
    if (ver > MAX_VERSION) { const e = new Error('QR_TOO_LONG'); e.code = 'QR_TOO_LONG'; throw e; }
    if (4 + countBits(ver) + bytes.length * 8 <= dataCodewords(ver, lv) * 8) break;
  }
  const codewords = withErrorCorrection(makeBits(bytes, ver, lv), ver, lv);
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const g = Grid(ver);
    drawFunctionPatterns(g, ver, lv);
    placeData(g, codewords);
    applyMask(g, mask);
    drawFormat(g, lv, mask);
    const p = penalty(g.modules);
    if (!best || p < best.p) best = { p, g, mask };
  }
  return { version: ver, size: best.g.size, mask: best.mask, level: String(o.level || 'M').toUpperCase(), modules: best.g.modules };
}

// An SVG picture: one path, so it stays small and sharp at any size. The border (quiet zone) is 4 squares, as the standard asks.
function toSvg(qr, opts) {
  const o = opts || {};
  const border = o.border == null ? 4 : o.border;
  const dark = o.dark || '#000000', light = o.light || '#ffffff';
  const side = qr.size + border * 2;
  const cmds = [];
  qr.modules.forEach((row, y) => row.forEach((on, x) => { if (on) cmds.push(`M${x + border},${y + border}h1v1h-1z`); }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges" role="img" aria-label="${String(o.label || 'QR code').replace(/[^\w .,:-]/g, '')}">` +
    `<rect width="100%" height="100%" fill="${light}"/><path d="${cmds.join('')}" fill="${dark}"/></svg>`;
}

// ---------------------------------------------------------------- PNG
let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); crcTable[n] = c >>> 0; }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

// A black-and-white PNG. scale = how many pixels one square is (8 is sharp on every phone), border = quiet zone in squares.
function toPng(qr, opts) {
  const o = opts || {};
  const scale = Math.max(1, Math.min(20, o.scale | 0 || 8));
  const border = o.border == null ? 4 : Math.max(0, o.border | 0);
  const px = (qr.size + border * 2) * scale;
  const rowBytes = Math.ceil(px / 8);
  const raw = Buffer.alloc((rowBytes + 1) * px, 0);       // each row starts with filter type 0
  for (let y = 0; y < px; y++) {
    const my = Math.floor(y / scale) - border;
    const base = y * (rowBytes + 1);
    raw[base] = 0;
    for (let x = 0; x < px; x++) {
      const mx = Math.floor(x / scale) - border;
      const dark = my >= 0 && mx >= 0 && my < qr.size && mx < qr.size && qr.modules[my][mx];
      if (!dark) raw[base + 1 + (x >>> 3)] |= 0x80 >>> (x & 7);   // 1-bit greyscale: 1 = white, 0 = black
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px, 0); ihdr.writeUInt32BE(px, 4); ihdr[8] = 1; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { encode, toSvg, toPng, MAX_VERSION, capacityBytes: (ver, level) => Math.floor((dataCodewords(ver, LEVELS[level || 'M']) * 8 - 4 - countBits(ver)) / 8) };
