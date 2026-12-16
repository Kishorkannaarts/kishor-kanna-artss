// The Track Order page shows the stage the artist records in the Production Queue (Sketching, Main work, ...) and the
// "aiming to ship by" date we promised, inside the "In Progress" step. No emails are involved: the customer just looks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');
const { buildJourney, makingFor, MAKING } = require('../services/journey');

const H = boot(['routes/orders', 'routes/admin/production']);
const { mongo, call, ADMIN } = H;
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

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

const NOW = Date.UTC(2026, 11, 16, 5, 0, 0); // 16 Dec 2026, 10:30 in India
const order = (over) => Object.assign({ order_code: 'KKA-1-ABCDE', flow_status: 'Artwork in Production', size: 'A3', art_type: 'Graphite Pencil Art', created_at: '2026-12-10T09:00:00+05:30', flow_history: [] }, over || {});
const J = (o, now) => buildJourney(o, { now: now === undefined ? NOW : now });
const making = (o, now) => J(o, now).steps[2];
const date = (s) => (s.meta.find((m) => m.k === 'Aiming to ship by') || {}).v;

// ---------------------------------------------------------------- the stages
test('each stage the artist records shows as the right one of five stages, with earlier ones done and later ones to come', () => {
  const want = [['Sketching', 'Sketching', 1], ['Painting', 'Main work', 2], ['Detailing', 'Details', 3], ['Finishing / drying', 'Finishing', 4], ['Ready for QC', 'Final check', 5], ['QC passed', 'Final check', 5]];
  for (const [stage, label, n] of want) {
    const s = making(order({ production_stage: stage }));
    assert.ok(s.stage, stage);
    assert.equal(s.stage.label, label, stage);
    assert.equal(s.stage.number, n, stage);
    assert.equal(s.stage.total, 5);
    assert.deepEqual(s.stage.items.map((i) => i.label), ['Sketching', 'Main work', 'Details', 'Finishing', 'Final check']);
    assert.deepEqual(s.stage.items.map((i) => i.state), [0, 1, 2, 3, 4].map((i) => (i < n - 1 ? 'done' : (i === n - 1 ? 'current' : 'todo'))), stage);
    assert.equal(s.pill, label, 'the small label under the step shows the stage');
    assert.equal(s.title, 'Your artwork is being created');
    assert.ok(s.text.length > 20 && s.text === MAKING[n - 1].text, 'a sentence for this stage: ' + stage);
  }
});

test('"Not started", missing, unknown or odd values show no stage and the page reads as before', () => {
  for (const v of ['Not started', '', undefined, null, 'Dancing', 'painting', 7, ['Painting'], { $ne: 1 }]) {
    const s = making(order({ production_stage: v }));
    assert.equal(s.stage, undefined, JSON.stringify(v));
    assert.equal(s.pill, 'Creating');
    assert.equal(s.text, 'Our artist is working on your piece by hand, with full care.');
  }
  assert.equal(makingFor('Sketching').number, 1);
  assert.equal(makingFor(undefined), null);
});

test('a stage recorded while the flow still says "Advance Payment Confirmed" does not say "will start soon"', () => {
  const plain = making(order({ flow_status: 'Advance Payment Confirmed' }));
  assert.equal(plain.title, 'Starting your artwork');
  assert.equal(plain.pill, 'Starting');
  const s = making(order({ flow_status: 'Advance Payment Confirmed', production_stage: 'Sketching' }));
  assert.equal(s.title, 'Your artwork is being created');
  assert.equal(s.pill, 'Sketching');
  assert.ok(!/soon/.test(s.text));
});

test('the stage appears only while "In Progress" is the step that is happening now', () => {
  for (const flow of ['Order Placed', 'Advance Payment Pending', 'Advance Payment Verification']) {
    const s = making(order({ flow_status: flow, production_stage: 'Painting', ready_by_estimate: '2026-12-26' }));
    assert.equal(s.stage, undefined, flow);
    assert.equal(date(s), undefined, flow);
  }
  for (const flow of ['Artwork Completed', 'Balance Payment Pending', 'Packing', 'Shipped']) {
    const s = making(order({ flow_status: flow, production_stage: 'Painting', ready_by_estimate: '2026-12-26', final_artwork_image: 'https://x/f.jpg' }));
    assert.equal(s.stage, undefined, flow);
    assert.equal(date(s), undefined, flow);
  }
});

test('a ready-made original has nothing to wait for: no stage, no date', () => {
  const s = making(order({ order_type: 'original', production_stage: 'Painting', ready_by_estimate: '2026-12-26' }));
  assert.equal(s.stage, undefined);
  assert.equal(date(s), undefined);
  assert.equal(s.title, 'Getting your original ready');
});

// ---------------------------------------------------------------- the promised date
test('the promised date shows as "Aiming to ship by" while the artwork is being made', () => {
  assert.equal(date(making(order({ ready_by_estimate: '2026-12-26' }))), '26 Dec');
  assert.equal(date(making(order({ ready_by_estimate: '2026-12-26', production_stage: 'Painting' }))), '26 Dec', 'with a stage too');
  assert.equal(date(making(order({ ready_by_estimate: '2027-01-03' }))), '3 Jan 2027', 'the year is added when it is not this year');
  assert.equal(date(making(order({}))), undefined, 'old orders with no promise show none');
});

test('a date that has already passed is not shown; today still is; India\'s calendar decides', () => {
  assert.equal(date(making(order({ ready_by_estimate: '2026-12-15' }))), undefined);
  assert.equal(date(making(order({ ready_by_estimate: '2026-12-16' }))), '16 Dec');
  const lateEvening = Date.UTC(2026, 11, 16, 19, 0, 0); // 17 Dec 00:30 in India
  assert.equal(date(making(order({ ready_by_estimate: '2026-12-16' }), lateEvening)), undefined, 'it is already the 17th in India');
  assert.equal(date(making(order({ ready_by_estimate: '2026-12-17' }), lateEvening)), '17 Dec');
});

test('anything that is not a real date is never shown', () => {
  for (const v of ['soon', '20261226', '12/26/2026', '2026-12-26T00:00:00Z', '2026-13-45', '', null, 20261226, ['2026-12-26'], { a: 1 }, '<b>2026-12-26</b>', ' 2026-12-26']) {
    assert.equal(date(making(order({ ready_by_estimate: v }))), undefined, JSON.stringify(v));
  }
});

test('odd orders never throw', () => {
  for (const o of [null, undefined, {}, [], 'x', 5, { production_stage: 'Painting' }, { ready_by_estimate: '2026-12-26' }, { flow_status: 'Artwork in Production', production_stage: {}, ready_by_estimate: {} }]) {
    assert.doesNotThrow(() => J(o), JSON.stringify(o));
  }
});

// ---------------------------------------------------------------- from the artist's save to the customer's page
test('the artist saves a stage in the Production Queue and the customer\'s journey shows it', async () => {
  mongo.reset();
  mongo.seed('orders', [{ _id: 'o1', order_code: 'KKA-9-ZZZZZ', name: 'Meera', phone: '9876543210', advance_paid: true, order_type: 'commission', flow_status: 'Artwork in Production',
    status: 'In Progress', ready_by_estimate: '2026-12-26', created_at: '2026-12-10T09:00:00+05:30', flow_history: [] }]);
  const before = making(mongo.all('orders')[0]);
  assert.equal(before.stage, undefined);
  const r = await call('POST /admin/orders/:id/production', { session: ADMIN, params: { id: 'o1' }, body: { production_stage: 'Detailing', due_date: '', assigned_to: '', delay_reason: '', production_notes: '' } });
  assert.match(r.redirected, /Saved/);
  const saved = mongo.all('orders')[0];
  assert.equal(saved.production_stage, 'Detailing');
  const s = making(saved);
  assert.equal(s.stage.number, 3);
  assert.equal(s.stage.label, 'Details');
  assert.equal(date(s), '26 Dec');
});

test('a placed order keeps its promised date, which the journey then shows', async () => {
  const rb = require('../services/ready-by');
  rb.clearCache();
  mongo.reset();
  mongo.seed('__settings', [{ site_name: 'KKA' }]);
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 1000 }, created_at: '2026-01-01' }]);
  const r = await call('POST /order', { body: {
    name: 'Meera', phone: '9876543210', email: 'm@example.com', checkout_token: 'jm-1', art_type: 'Graphite Pencil Art', size: 'A4', delivery_date: '', country: 'India',
    address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', notes: '',
    compressed_image_data: 'data:image/jpeg;base64,' + Buffer.from('reference-photo-jm-1-................').toString('base64') } });
  assert.ok(r.rendered.data.success, JSON.stringify(r.rendered.data.error));
  const saved = mongo.all('orders').find((o) => o.checkout_token === 'jm-1');
  assert.match(saved.ready_by_estimate, /^\d{4}-\d{2}-\d{2}$/);
  const s = buildJourney(Object.assign({}, saved, { flow_status: 'Artwork in Production' }), { now: Date.now() }).steps[2];
  assert.ok(date(s), 'the journey shows the promised date');
});

// ---------------------------------------------------------------- the pages
test('the page draws the stages and the artist is told customers see them', () => {
  const partial = read('views/partials/track-journey.ejs');
  assert.deepEqual(ejsProblems(partial), []);
  assert.match(partial, /s\.stage \|\| s\.note/, 'the extra block opens when there is a stage');
  assert.match(partial, /class="jr-stages"/);
  assert.match(partial, /aria-label="Making progress: /);
  assert.match(partial, /WORD\[m\.state\]/, 'each stage says done / in progress / coming up for screen readers');
  assert.match(partial, /\.jr-stages li\.is-current \.jr-sdot/);
  const css = partial.slice(partial.indexOf('/* ---- the making stages'), partial.indexOf('/* ---- cancelled'));
  assert.ok(css.length > 300, 'the stage styles are there');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'only site colour variables');
  const prod = read('views/admin/production.ejs');
  assert.deepEqual(ejsProblems(prod), []);
  assert.match(prod, /Customers see the stage you pick here on their Track Order page/);
});
