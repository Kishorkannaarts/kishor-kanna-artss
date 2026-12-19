// A tiny EJS reader for the tests (not a test itself: the test runner only runs *.test.js). The real 'ejs' package is not installed where
// the tests run, so a view is read the way EJS reads it: <%= %> writes escaped text, <%- %> writes as it is, <% %> runs code, <%# %> is a
// comment, and include('partials/x', { ... }) reads another view. A name that a view uses without checking `typeof` stops the page with
// a ReferenceError, exactly as the real thing does, so a view that forgets to check is caught.
const fs = require('fs');
const path = require('path');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function compile(src) {
  let out = 'let __o="";', last = 0, m;
  const re = /<%([-=_#]?)([\s\S]*?)([-_]?)%>/g;
  while ((m = re.exec(src))) {
    out += '__o+=' + JSON.stringify(src.slice(last, m.index)) + ';';
    if (m[1] === '=') out += '__o+=__esc(' + m[2] + ');';
    else if (m[1] === '-') out += '__o+=(' + m[2] + ');';
    else if (m[1] === '#') { /* a comment */ }
    else out += m[2] + '\n';
    last = re.lastIndex;
    if (m[3] === '-' && src[last] === '\n') last += 1;
  }
  out += '__o+=' + JSON.stringify(src.slice(last)) + ';return __o;';
  return new Function('__esc', 'include', 'with(this){' + out + '}');
}

// render('/full/path/to/view.ejs', { ...locals }) -> the page as text
function render(file, locals) {
  const fn = compile(fs.readFileSync(file, 'utf8'));
  const include = (p, data) => {
    let f = path.resolve(path.dirname(file), p);
    if (!f.endsWith('.ejs')) f += '.ejs';
    return render(f, Object.assign({}, locals, data || {}));
  };
  return fn.call(locals || {}, esc, include);
}

module.exports = { render, esc };
