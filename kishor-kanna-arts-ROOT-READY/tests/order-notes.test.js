// Private notes on orders (services/order-notes.js, the note box on the Orders page).
//   * a few words only the owner can see; saved in their OWN collection, never on the order, so no customer page, e-mail, invoice or label can show one
//   * at most 1000 characters; an empty note removes it; a request with no text at all changes nothing
//   * saving brings the owner back to the same place on the Orders page; every change is written in the activity log (without the words)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/admin/orders']);
const { mongo, call, ADMIN } = H;
const notes = require('../services/order-notes');
const dashboard = require('../services/dashboard');
const { ORDER_STATUSES } = require('../services/helpers');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function ejsProblems(text) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => text.slice(0, i).split('\n').length;
  while ((m = re.exec(text))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}

const order = (n, over) => Object.assign({ _id: 'o' + n, order_code: 'KKA-' + (3000 + n), name: 'Customer ' + n, phone: '', email: '', art_type: 'Portrait', size: 'A3', status: 'Received', estimated_price: 5000, created_at: '2026-12-17T09:00:00+05:30' }, over || {});
function world(rows) { mongo.reset(); mongo.settings({ site_name: 'KKA' }); mongo.seed('orders', rows || [order(1), order(2)]); }
const stored = () => mongo.all('order_notes');
const post = (id, body, session) => call('POST /admin/orders/:id/note', { params: { id }, body, session: session === undefined ? ADMIN : session });
const MARK = 'WANTS-IT-BEFORE-DIWALI-7731';

// ---------------------------------------------------------------- what is kept
test('a note is plain text: line breaks kept, hidden control characters and stray blank lines removed', () => {
  assert.equal(notes.clean('  Call after 6 pm  '), 'Call after 6 pm');
  assert.equal(notes.clean('line one\r\nline two\rline three'), 'line one\nline two\nline three');
  assert.equal(notes.clean('a\n\n\n\n\nb'), 'a\n\nb', 'no more than one blank line in a row');
  assert.equal(notes.clean('a\n\n\nb'), 'a\n\nb', 'three line breaks become two');
  assert.equal(notes.clean('a\n\nb'), 'a\n\nb', 'one blank line is kept');
  assert.equal(notes.clean('a\nb'), 'a\nb');
  assert.equal(notes.clean('a\u0000b\u0007c\u001Bd\u007Fe'), 'abcde');
  assert.equal(notes.clean('tab\there'), 'tab\there', 'a tab is fine');
  assert.equal(notes.clean('<b>bold</b> & "quotes"'), '<b>bold</b> & "quotes"', 'kept as typed: it is written safely when shown');
  assert.equal(notes.clean('வணக்கம் 🎨 ₹500'), 'வணக்கம் 🎨 ₹500');
  [undefined, null, 5, {}, [], ['a'], true].forEach((v) => assert.equal(notes.clean(v), '', String(v)));
  assert.equal(notes.clean('   \n \t \n  '), '');
});

test('a note holds at most 1000 characters, and never ends in spaces after being cut', () => {
  assert.equal(notes.MAX_LENGTH, 1000);
  assert.equal(notes.clean('x'.repeat(1000)).length, 1000);
  assert.equal(notes.clean('x'.repeat(1001)).length, 1000);
  assert.equal(notes.clean('x'.repeat(5000)).length, 1000);
  assert.equal(notes.clean('x'.repeat(999) + ' tail'), 'x'.repeat(999), 'cut at 1000 leaves a space at the end, which is dropped');
  assert.equal(notes.tidy('x'.repeat(1001)).length, 1001, 'tidy alone does not cut');
});

// ---------------------------------------------------------------- saving
test('the first note is kept under the order\'s own number, with when it was written', async () => {
  world();
  const r = await notes.save('o1', '  Wants it before Diwali  ', { now: Date.parse('2026-12-18T10:00:00Z') });
  assert.deepEqual(r, { ok: true, cleared: false, length: 22, cut: false });
  assert.deepEqual(stored(), [{ _id: 'o1', order_id: 'o1', note: 'Wants it before Diwali', created_at: '2026-12-18T10:00:00.000Z', updated_at: '2026-12-18T10:00:00.000Z' }]);
});

test('a second note replaces the first: one note per order, the first date kept, the new date written', async () => {
  world();
  await notes.save('o1', 'first', { now: Date.parse('2026-12-18T10:00:00Z') });
  const r = await notes.save('o1', 'second', { now: Date.parse('2026-12-19T11:30:00Z') });
  assert.equal(r.ok, true); assert.equal(stored().length, 1);
  assert.deepEqual([stored()[0].note, stored()[0].created_at, stored()[0].updated_at], ['second', '2026-12-18T10:00:00.000Z', '2026-12-19T11:30:00.000Z']);
  await notes.save('o2', 'other order');
  assert.deepEqual(stored().map((d) => [d._id, d.note]).sort(), [['o1', 'second'], ['o2', 'other order']]);
});

test('an empty note removes the note (and removing a note that is not there is fine)', async () => {
  world();
  await notes.save('o1', 'something'); await notes.save('o2', 'other');
  assert.deepEqual(await notes.save('o1', '   \n '), { ok: true, cleared: true, length: 0, cut: false });
  assert.deepEqual(stored().map((d) => d._id), ['o2']);
  assert.deepEqual(await notes.save('o1', ''), { ok: true, cleared: true, length: 0, cut: false });
  assert.deepEqual(stored().map((d) => d._id), ['o2']);
});

test('when no text was sent at all, nothing is touched, so a broken request can never wipe a note', async () => {
  world();
  await notes.save('o1', 'keep me');
  for (const v of [undefined, null, 5, {}, ['x'], true]) assert.deepEqual(await notes.save('o1', v), { ok: false, reason: 'NO_TEXT' }, String(v));
  assert.deepEqual(stored().map((d) => d.note), ['keep me']);
  for (const id of [undefined, null, '']) assert.deepEqual(await notes.save(id, 'text'), { ok: false, reason: 'NO_ORDER' }, String(id));
  assert.equal(stored().length, 1);
});

test('a note that is too long is cut and the answer says so; exactly 1000 characters is not "too long"', async () => {
  world();
  let r = await notes.save('o1', 'y'.repeat(1500));
  assert.equal(r.ok, true); assert.equal(r.cut, true); assert.equal(r.length, 1000); assert.equal(stored()[0].note.length, 1000);
  r = await notes.save('o1', 'y'.repeat(1000)); assert.equal(r.cut, false);
  r = await notes.save('o1', 'y'.repeat(1000) + '     \n\n   '); assert.equal(r.cut, false, 'spaces at the end are not text');
  r = await notes.save('o1', 'y'.repeat(1001)); assert.equal(r.cut, true);
});

test('two notes saved at the very same moment leave one note and no error', async () => {
  world();
  const results = await Promise.all([notes.save('o1', 'one'), notes.save('o1', 'two'), notes.save('o1', 'three')]);
  assert.ok(results.every((r) => r.ok)); assert.equal(stored().length, 1); assert.ok(['one', 'two', 'three'].includes(stored()[0].note));
});

test('a real database problem is not hidden: it is raised, nothing is half-saved', async () => {
  world();
  mongo.failNext('order_notes', 'insertOne', 1);
  await assert.rejects(() => notes.save('o1', 'text'), /pretend database failure/);
  assert.equal(stored().length, 0);
  mongo.clearFaults();
  await notes.save('o1', 'text');
  mongo.failNext('order_notes', 'updateOne', 1);
  await assert.rejects(() => notes.save('o1', 'newer'), /pretend database failure/);
  assert.equal(stored()[0].note, 'text', 'the old note is still there');
});

// ---------------------------------------------------------------- reading
test('the notes for a page of orders come back together, keyed by order, and orders without a note are left out', async () => {
  world();
  await notes.save('o1', 'one'); await notes.save('o3', 'three');
  assert.deepEqual(Object.keys(await notes.forOrders(['o1', 'o2', 'o3'])).sort(), ['o1', 'o3']);
  const got = await notes.forOrders(['o1', 'o1', '', null, undefined, 'o9']);
  assert.deepEqual(got, { o1: { note: 'one', updated_at: got.o1.updated_at } }); assert.match(got.o1.updated_at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(await notes.forOrders([]), {}); assert.deepEqual(await notes.forOrders(undefined), {}); assert.deepEqual(await notes.forOrders('o1'), {}); assert.deepEqual(await notes.forOrders([null, '']), {});
  assert.deepEqual(Object.keys(await notes.forOrders([1, 'o1'])), ['o1'], 'ids are compared as text');
  mongo.seed('order_notes', [{ _id: 'o5', order_id: 'o5', note: '' }, { _id: 'o6', order_id: 'o6' }, { _id: '7', order_id: '7', note: 'seven' }]);
  assert.deepEqual(await notes.forOrders(['o5', 'o6']), {}, 'an empty record is no note');
  assert.deepEqual(Object.keys(await notes.forOrders([7])), ['7'], 'a number is looked up as its text');
});

test('the notes for a whole page are asked for in ONE question to the database, with each order named once; no orders, no question', async () => {
  world();
  await notes.save('o1', 'one');
  const dbm = require('../db'), real = dbm.getDB; const asked = [];
  dbm.getDB = async () => { const d = await real(); return { collection: (name) => { const c = d.collection(name); return Object.assign({}, c, { find: (...a) => { if (name === 'order_notes') asked.push(a[0]); return c.find(...a); } }); } }; };
  try {
    await notes.forOrders(['o1', 'o2', 'o3', 'o4', 'o5']);
    assert.equal(asked.length, 1);
    await notes.forOrders(['o1', 'o1', '', null, undefined, 'o2', 7]);
    assert.equal(asked.length, 2); assert.deepEqual(asked[1], { _id: { $in: ['o1', 'o2', '7'] } }, 'each order once, no blanks, numbers as text');
    await notes.forOrders([]); await notes.forOrders(['', null, undefined]); await notes.forOrders(undefined);
    assert.equal(asked.length, 2, 'nothing to look up, nothing asked');
  } finally { dbm.getDB = real; }
});

test('notes are found by the order number they are kept under', async () => {
  world();
  mongo.seed('order_notes', [{ _id: 'o1', order_id: 'something-else', note: 'kept under o1', updated_at: '2026-12-18T10:00:00.000Z' }]);
  assert.deepEqual(await notes.forOrders(['o1']), { o1: { note: 'kept under o1', updated_at: '2026-12-18T10:00:00.000Z' } });
});

// ---------------------------------------------------------------- where the owner lands afterwards
const URL_OPTS = { statuses: ORDER_STATUSES, cards: dashboard.SHOW_LABELS };
test('after saving, the owner comes back to the same search, status, month, card, sort and page, at the same order', () => {
  const body = { q: 'meena', status: 'Confirmed', show: 'ship', month: '2026-12', sort: 'oldest', page: '3', note: 'ignored' };
  const url = notes.listUrl(body, Object.assign({ code: 'KKA-3001', notice: 'Saved.' }, URL_OPTS));
  const [pathPart, hash] = url.split('#');
  assert.equal(hash, 'o-KKA-3001'); assert.ok(pathPart.startsWith('/admin/orders?'));
  assert.deepEqual([...new URLSearchParams(pathPart.split('?')[1]).entries()].sort(), [['month', '2026-12'], ['notice', 'Saved.'], ['page', '3'], ['q', 'meena'], ['show', 'ship'], ['sort', 'oldest'], ['status', 'Confirmed']]);
  assert.equal(notes.listUrl({}, URL_OPTS), '/admin/orders'); assert.equal(notes.listUrl(null, URL_OPTS), '/admin/orders'); assert.equal(notes.listUrl(undefined, undefined), '/admin/orders');
});

test('only known words are carried back: nothing typed in the form can send the owner anywhere else', () => {
  const url = (body, extra) => notes.listUrl(body, Object.assign({}, URL_OPTS, extra));
  assert.equal(url({ status: 'Hacked', show: 'constructor', month: '2026-13', sort: 'sideways', page: 'x' }), '/admin/orders');
  assert.equal(url({ show: '__proto__' }), '/admin/orders'); assert.equal(url({ show: 'toString' }), '/admin/orders');
  assert.equal(url({ q: '  asha  ' }), '/admin/orders?q=asha', 'spaces around the search are ignored');
  assert.equal(url({ month: '2026-12 ' }), '/admin/orders?month=2026-12', 'spaces around are ignored'); assert.equal(url({ month: '2026-1' }), '/admin/orders');
  assert.equal(url({ q: ['a'], status: ['Received'], show: ['ship'], month: ['2026-12'], sort: ['oldest'], page: ['3'] }), '/admin/orders', 'lists and objects are ignored');
  assert.equal(url({ q: { a: 1 }, status: { $ne: 'x' } }), '/admin/orders');
  for (const p of ['0', '1', '-3', '1.5x', '', ' ', 'NaN', '10000', '99999999']) assert.equal(url({ page: p }), '/admin/orders', 'page ' + p);
  assert.equal(url({ page: '2' }), '/admin/orders?page=2'); assert.equal(url({ page: ' 9999 ' }), '/admin/orders?page=9999');
  assert.equal(url({ status: 'Received' }, { statuses: [] }), '/admin/orders', 'no list of statuses, none accepted');
  assert.equal(url({ show: 'ship' }, { cards: null }), '/admin/orders');
  assert.equal(url({ q: 'x'.repeat(300) }).length, '/admin/orders?q='.length + 100, 'the search words are kept short');
});

test('words typed by the owner cannot add other settings or jump to another address', () => {
  const u = notes.listUrl({ q: 'a&status=Shipped#frag?x=1' }, Object.assign({ code: 'KKA-1' }, URL_OPTS));
  assert.ok(u.startsWith('/admin/orders?q=a%26status%3DShipped%23frag%3Fx%3D1'), u); assert.ok(u.endsWith('#o-KKA-1'));
  assert.equal([...new URLSearchParams(u.split('#')[0].split('?')[1]).keys()].join(), 'q');
  for (const c of ['', undefined, null, 'KKA 1', 'KKA/1', 'KKA<1>', '../x', 'a#b', 'x'.repeat(41), 'KKA-1\n']) assert.ok(!notes.listUrl({}, Object.assign({ code: c }, URL_OPTS)).includes('#'), JSON.stringify(c));
  assert.ok(notes.listUrl({}, Object.assign({ code: 'x'.repeat(40) }, URL_OPTS)).endsWith('#o-' + 'x'.repeat(40)));
  assert.equal(notes.listUrl({}, Object.assign({ notice: 'n'.repeat(500) }, URL_OPTS)).length, '/admin/orders?notice='.length + 200);
  assert.equal(notes.listUrl({}, Object.assign({ warn: true }, URL_OPTS)), '/admin/orders?warn=1');
  assert.equal(notes.listUrl({}, Object.assign({ warn: false, notice: '' }, URL_OPTS)), '/admin/orders');
  for (const hostile of ['//evil.test', 'https://evil.test', '/\\evil.test']) assert.ok(notes.listUrl({ q: hostile, status: hostile, show: hostile }, URL_OPTS).startsWith('/admin/orders'));
});

// ---------------------------------------------------------------- the route
test('saving a note: it is kept for that order, the order itself is untouched, and the owner is brought back to it', async () => {
  world();
  const before = JSON.stringify(mongo.get('orders', 'o1'));
  const r = await post('o1', { note: '  ' + MARK + '  ' });
  assert.equal(stored().length, 1); assert.equal(stored()[0]._id, 'o1'); assert.equal(stored()[0].note, MARK);
  assert.equal(JSON.stringify(mongo.get('orders', 'o1')), before, 'the order record has not changed at all');
  assert.equal(JSON.stringify(mongo.get('orders', 'o2')), JSON.stringify(order(2)));
  assert.equal(r.redirected, '/admin/orders?notice=Private+note+saved.+Only+you+can+see+it.#o-KKA-3001');
  assert.ok([302, 303].includes(r.redirectStatus), 'a normal "go back to the page" answer, never one that sends the form again');
});

test('no field of any order ever holds a note; nothing but the Orders page and the backup mentions where notes are kept', async () => {
  world();
  await post('o1', { note: MARK });
  mongo.all('orders').forEach((o) => assert.ok(!JSON.stringify(o).includes(MARK), 'order ' + o._id));
  const allowed = new Set(['services/order-notes.js', 'routes/admin/orders.js', 'services/backup.js']);
  const found = [];
  const walk = (dir) => fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true }).forEach((e) => {
    const rel = dir ? dir + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!['node_modules', 'tests', 'public', '.git'].includes(e.name)) walk(rel); return; }
    if (/\.(js|ejs)$/.test(e.name) && /order[_-]notes/.test(read(rel))) found.push(rel);
  });
  walk('');
  assert.deepEqual(found.filter((f) => !allowed.has(f)), [], 'no customer page, e-mail, invoice, label or message can read a private note');
  assert.ok(found.includes('services/order-notes.js') && found.includes('routes/admin/orders.js'));
});

test('the activity log says a note was written or removed and how long it was, never what it said', async () => {
  world();
  await post('o1', { note: MARK }); await post('o1', { note: 'a different note, longer than before' }); await post('o1', { note: '' });
  const log = mongo.all('audit_log').filter((a) => /^order\.note/.test(a.action));
  assert.deepEqual(log.map((a) => [a.action, a.entity, a.entity_id, a.details.length]), [['order.note', 'order', 'o1', MARK.length], ['order.note', 'order', 'o1', 36], ['order.note_removed', 'order', 'o1', 0]]);
  assert.equal(log[0].actor, 'kishor');
  assert.ok(!JSON.stringify(mongo.all('audit_log')).includes(MARK), 'the words are not in the log');
});

test('an empty box removes the note, and the owner is told', async () => {
  world();
  await post('o1', { note: MARK });
  const r = await post('o1', { note: '   ' });
  assert.equal(stored().length, 0); assert.equal(r.redirected, '/admin/orders?notice=The+private+note+was+removed.#o-KKA-3001');
});

test('a too long note is saved cut short and the owner is warned', async () => {
  world();
  const r = await post('o1', { note: 'z'.repeat(1200) });
  assert.equal(stored()[0].note.length, 1000);
  assert.equal(r.redirected, '/admin/orders?notice=The+private+note+was+saved%2C+but+it+was+longer+than+1000+characters%2C+so+the+end+was+left+off.&warn=1#o-KKA-3001');
});

test('a request with no note text changes nothing and says it was not saved', async () => {
  world();
  await post('o1', { note: 'keep me' });
  for (const body of [{}, { note: undefined }, { note: ['a', 'b'] }, { note: { $set: 'x' } }]) {
    const r = await post('o1', body);
    assert.deepEqual(stored().map((d) => d.note), ['keep me'], JSON.stringify(body));
    assert.equal(r.redirected, '/admin/orders?notice=The+note+was+not+saved.+Please+try+again.&warn=1#o-KKA-3001');
  }
});

test('an order that does not exist: nothing is saved and the owner lands on the list with a warning', async () => {
  world();
  const r = await post('nope', { note: 'text', q: 'meena', page: '2' });
  assert.equal(stored().length, 0);
  assert.equal(r.redirected, '/admin/orders?q=meena&page=2&notice=That+order+was+not+found.&warn=1');
});

test('the list as it was is carried through: search, status, month, card, sort and page', async () => {
  world();
  const r = await post('o1', { note: 'x', q: 'asha', status: 'Received', month: '2026-12', show: 'ship', sort: 'oldest', page: '2' });
  const qs = new URLSearchParams(r.redirected.split('#')[0].split('?')[1]);
  assert.deepEqual([...qs.entries()].filter(([k]) => k !== 'notice').sort(), [['month', '2026-12'], ['page', '2'], ['q', 'asha'], ['show', 'ship'], ['sort', 'oldest'], ['status', 'Received']]);
});

test('only the admin can save a note: a visitor is sent to the login page and nothing is kept', async () => {
  world();
  const r = await post('o1', { note: MARK }, {});
  assert.match(String(r.redirected), /\/admin\/login/); assert.equal(stored().length, 0);
  assert.match(read('routes/admin/orders.js'), /app\.post\('\/admin\/orders\/:id\/note', requireAdmin, csrfCheck, ah\(/, 'the admin login and the form check');
});

// ---------------------------------------------------------------- the Orders page
test('the Orders page hands each order its own note, and only the orders on the page are looked up', async () => {
  world([order(1), order(2), order(3)]);
  await notes.save('o1', 'for one'); await notes.save('o3', 'for three'); await notes.save('o9', 'for an order that is not here');
  const rows = (await call('GET /admin/orders', { session: ADMIN })).rendered.data.orders;
  assert.deepEqual(rows.map((o) => [o.id, o._note]).sort(), [['o1', 'for one'], ['o2', ''], ['o3', 'for three']]);
});

test('if the notes cannot be read the Orders page still opens, with no notes', async () => {
  world([order(1)]);
  await notes.save('o1', 'for one');
  const dbm = require('../db'), real = dbm.getDB;
  dbm.getDB = async () => { const d = await real(); return { collection: (name) => { const c = d.collection(name); return name !== 'order_notes' ? c : Object.assign({}, c, { find: () => { throw new Error('notes are unavailable'); } }); } }; };
  let r;
  try { r = await call('GET /admin/orders', { session: ADMIN }); } finally { dbm.getDB = real; }
  assert.equal(r.rendered.view, 'admin/orders'); assert.equal(r.rendered.data.orders[0]._note, ''); assert.equal(r.rendered.data.orders.length, 1);
});

function drawOrders(rows, locals) {
  const src = read('views/admin/orders.ejs').replace(/<%- include\('partials\/(sidebar|page-help)'\) %>/g, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-orders-')); const f = path.join(dir, 'page.ejs'); fs.writeFileSync(f, src);
  const base = { orders: rows, q: '', status: '', sort: 'newest', show: '', month: '', showText: '', statuses: ['Received', 'Confirmed'], statusTotals: { all: rows.length, Received: rows.length, Confirmed: 0 }, months: [], page: 1, pages: 1,
    totalMatching: rows.length, notice: '', noticeWarn: false, csrfToken: 'tok', statusBadgeClass: () => 'badge-new' };
  try { return render(f, Object.assign(base, locals)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const card = (o) => Object.assign({ id: 'o1', order_code: 'KKA-3001', name: 'Asha', phone: '', email: '', art_type: 'Portrait', size: 'A3', status: 'Received', _placed: '17 Dec 2026, 9:00 am' }, o || {});

test('an order with no note shows a small "Add a private note" line that opens a box', () => {
  const html = drawOrders([card()]);
  assert.ok(html.includes('<summary style="cursor:pointer; font-size:.82rem; color:var(--muted);">🔒 Add a private note</summary>'));
  assert.ok(!html.includes('class="oc-private"'), 'nothing to show yet');
  assert.ok(/<form action="\/admin\/orders\/o1\/note" method="POST"/.test(html));
  assert.ok(/<textarea name="note" rows="3" maxlength="1000" aria-label="Private note for KKA-3001" placeholder="Only you can see this\. Customers never do\."[^>]*><\/textarea>/.test(html));
  assert.ok(html.includes('>Save note</button>') && html.includes('Empty the box and save to remove the note.'));
});

test('an order with a note shows it (words written safely, line breaks kept) and offers to edit it', () => {
  const html = drawOrders([card({ _note: 'Call <b>after</b> 6 & "wrap" it\nfragile frame' })]);
  assert.ok(/<p class="oc-private" style="white-space:pre-wrap;[^"]*"[^>]*>🔒 Call &lt;b&gt;after&lt;\/b&gt; 6 &amp; &quot;wrap&quot; it\nfragile frame<\/p>/.test(html), 'shown, escaped, line breaks kept');
  assert.ok(html.includes('✏️ Edit private note') && !html.includes('🔒 Add a private note'));
  assert.ok(/<textarea [^>]*>Call &lt;b&gt;after&lt;\/b&gt; 6 &amp; &quot;wrap&quot; it\nfragile frame<\/textarea>/.test(html), 'the box holds the same words, escaped');
  assert.ok(!html.includes('<b>after</b>'));
  assert.ok(html.includes('title="Only you can see this note. Customers never do."'));
});

test('the note box remembers the list: hidden fields only for what is set, so saving comes back to the same place', () => {
  const hidden = (html) => [...html.matchAll(/<input type="hidden" name="(q|status|show|month|sort|page)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(hidden(drawOrders([card()])).filter(([k]) => k !== 'show' && k !== 'month'), [], 'a plain list needs none');
  const all = hidden(drawOrders([card()], { q: 'asha', status: 'Received', show: 'ship', month: '2026-12', sort: 'oldest', page: 3, pages: 5 }));
  ['q', 'status', 'show', 'month', 'sort', 'page'].forEach((k) => assert.ok(all.some(([n, val]) => n === k && val !== ''), k));
  assert.equal(all.find(([n]) => n === 'page')[1], '3'); assert.equal(all.find(([n]) => n === 'sort')[1], 'oldest');
  assert.ok(drawOrders([card()], { q: 'a"b' }).includes('name="q" value="a&quot;b"'), 'written safely');
  assert.ok(!/<input type="hidden" name="sort"/.test(drawOrders([card()], { sort: 'newest' })) && !/<input type="hidden" name="page"/.test(drawOrders([card()], { page: 1 })), 'the usual values are not carried');
});

test('every order on the page has its own note box pointing at itself', () => {
  const html = drawOrders([card({ id: 'o1', order_code: 'KKA-3001' }), card({ id: 'o2', order_code: 'KKA-3002', _note: 'second' })], { totalMatching: 2 });
  assert.ok(html.includes('action="/admin/orders/o1/note"') && html.includes('action="/admin/orders/o2/note"'));
  assert.equal((html.match(/name="note"/g) || []).length, 2);
  assert.ok(html.includes('id="o-KKA-3002"'), 'the card the owner is brought back to');
});

test('the note box follows the admin page rules: well formed, no fixed colours, no inline click handlers', () => {
  const v = read('views/admin/orders.ejs');
  assert.deepEqual(ejsProblems(v), []); assert.ok(!/\sonclick=/.test(v));
  const part = /<details class="note-edit"[\s\S]*?<\/details>/.exec(v)[0] + /<p class="oc-private"[^>]*>/.exec(v)[0];
  assert.ok(!/#[0-9a-fA-F]{3,6}\b/.test(part) && !/\b(rgb|rgba)\(/.test(part), 'colours come from the page theme, so dark mode works');
});

test('the Help for the Orders page tells the owner the notes are private', () => {
  assert.match(read('views/admin/partials/page-help.ejs'), /private note/i);
});
