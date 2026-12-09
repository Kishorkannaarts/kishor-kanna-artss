// The photo step of the order form. The site security policy (server.js) allows pictures from this site, data: and https: only, so a
// picture opened through a blob: address never loads. The order form used to open the customer's photo that way, so on the live site
// nothing was resized, no blur warning was shown, and a full-size phone photo (often 10 MB) was uploaded twice: once as the file
// and once as the hidden copy. This keeps the photo opening through a data: address.
// (A real browser run of this page with a 10 MB photo is in ACCEPTANCE_TESTS.md.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const page = fs.readFileSync(path.join(ROOT, 'views', 'order.ejs'), 'utf8');

// the text of one function in the page's script
function functionText(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' exists in the order form');
  let depth = 0, i = src.indexOf('{', start);
  const from = i;
  for (; i < src.length; i += 1) { if (src[i] === '{') depth += 1; else if (src[i] === '}') { depth -= 1; if (depth === 0) break; } }
  return src.slice(from, i + 1);
}

const imgSrc = (/imgSrc:\s*\[([^\]]*)\]/.exec(server) || [])[1] || '';

test('the security policy lets pictures in from this site, data: and https: (the reason a blob: picture cannot load)', () => {
  assert.match(imgSrc, /'self'/);
  assert.match(imgSrc, /data:/);
  assert.match(imgSrc, /https:/);
});

test('the order form opens the customer\'s photo through a data: address, not a blob: one', () => {
  const body = functionText(page, 'loadImageEl');
  assert.match(body, /fileToDataUrl\(file\)/, 'the photo is read into a data: address first');
  if (!/blob:/.test(imgSrc)) assert.ok(!/createObjectURL/.test(body), 'a blob: address would be blocked by the security policy, so the photo would never load');
  assert.match(body, /img\.src = url/);
});

test('the photo is resized and checked after it has loaded (the steps that stopped running when the photo could not be opened)', () => {
  const body = functionText(page, 'compressImage');
  assert.match(body, /await loadImageEl\(file\)/);
  assert.match(body, /computeSharpness\(img, w, h\)/, 'the blur check runs on the loaded photo');
  assert.match(body, /canvas\.toBlob\(res, 'image\/jpeg', quality\)/, 'a big photo is re-saved smaller');
  assert.match(page, /compressImage\(rawFile, 1900, 0\.82\)/, 'at most 1900 pixels wide, good quality');
  assert.ok(!/URL\.revokeObjectURL/.test(body), 'nothing is left to clean up: there is no blob: address any more');
});

test('a photo that cannot be opened still goes through as it is (an order is never lost because of the resize step)', () => {
  const body = functionText(page, 'compressImage');
  assert.match(body, /catch \(e\) \{\s*return \{ file, width: null, height: null, sharpness: null \};/);
});

// The order form's script also loads on the "order placed" page, where the form (and so its dropdowns) is not shown. Buying an original
// used to stop that script with "Cannot set properties of null (setting 'disabled')" on that page. The order was already saved and the
// number was shown, so the customer saw a normal page, but every later line of the script was skipped. It is guarded now.
test('the "order placed" page does not break after buying an original (the form is not shown there, so its dropdowns are missing)', () => {
  const line = page.split('\n').find((l) => /IS_ORIGINAL/.test(l) && /\.disabled\s*=\s*true/.test(l));
  assert.ok(line, 'the original-purchase lines that lock the type and size dropdowns are in the form script');
  assert.match(line, /IS_ORIGINAL && artTypeSelect\b/, 'the type dropdown is only touched when it is on the page');
  assert.match(line, /if \(sizeSelect\) sizeSelect\.disabled = true/, 'the size dropdown is only touched when it is on the page');
  // where the dropdowns come from: they are inside the form, which is only drawn when no order has just been placed
  const formStart = page.indexOf('<% } else { %>');
  assert.ok(formStart > 0 && formStart < page.indexOf('id="artTypeSelect"'), 'the type dropdown is inside the part that is skipped on the "order placed" page');
});
