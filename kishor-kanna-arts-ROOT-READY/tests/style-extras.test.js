// Art style pages (/art/<style>): questions that belong to one style, and "Make it a gift" occasion links.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/public', 'routes/admin/content']);
const { mongo, call, ADMIN } = H;
const fakeDb = require('../db');
const extras = require('../services/style-extras');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const TYPES = ['Graphite Pencil Art', 'Charcoal Art', 'Watercolour Art'];
const OCC = [['Birthday', '🎂'], ['Anniversary', '💞'], ['Wedding', '💍'], ['Corporate Gifts', '🎁']].map(([name, emoji]) => ({ name, emoji }));
fakeDb.getArtTypes = async () => TYPES;
fakeDb.getSizes = async () => ['A4', 'A3'];
fakeDb.getOccasions = async () => OCC;
const slug = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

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

const F = (q, a, art_type, n) => ({ _id: 'f' + (n || q.length), question: q, answer: a, art_type, created_at: new Date(2026, 0, n || q.length) });
function seed(faqs, photos) {
  mongo.reset();
  mongo.seed('services', [{ _id: 's1', title: 'Charcoal Art', prices: { A4: '3000' }, created_at: new Date() }, { _id: 's2', title: 'Graphite Pencil Art', prices: { A4: '2500' }, created_at: new Date() }]);
  mongo.seed('faqs', faqs || []);
  mongo.seed('portfolio_items', photos || []);
}
const page = async (s) => (await call('GET /art/:slug', { params: { slug: s } })).rendered.data;

// ---------------------------------------------------------------- helpers
test('a style on an FAQ is accepted only if it is on the shop list, spelled as the list spells it; anything else means "everywhere"', () => {
  assert.equal(extras.cleanFaqStyle('charcoal art', TYPES), 'Charcoal Art');
  assert.equal(extras.cleanFaqStyle('  CHARCOAL ART ', TYPES), 'Charcoal Art');
  assert.equal(extras.cleanFaqStyle('Pizza Art', TYPES), '');
  assert.equal(extras.cleanFaqStyle('', TYPES), '');
  assert.equal(extras.cleanFaqStyle(undefined, TYPES), '');
  assert.equal(extras.cleanFaqStyle(['Charcoal Art'], TYPES), '', 'a list or object from a crafted request is not a style');
  assert.equal(extras.cleanFaqStyle({ $ne: '' }, TYPES), '');
  assert.equal(extras.cleanFaqStyle('Charcoal Art', null), '');
});

test('"everywhere" questions are the ones with no style (missing, empty or blank); Home and About show only those', () => {
  const list = [F('a', 'x', undefined, 1), F('b', 'x', '', 2), F('c', 'x', '   ', 3), F('d', 'x', 'Charcoal Art', 4), { question: '', answer: 'x' }, null];
  assert.deepEqual(extras.generalFaqs(list).map(f => f.question), ['a', 'b', 'c']);
  assert.deepEqual(extras.generalFaqs(list, 2).map(f => f.question), ['a', 'b']);
  assert.deepEqual(extras.generalFaqs(null), []);
});

test('a question or an answer made only of spaces is not shown (Home, About and the How It Works page), but real ones next to it are', () => {
  const list = [F('   ', 'answer', '', 1), F('question', '   ', '', 2), F('\n\t', 'answer', '', 3), F('question', '\n', '', 4), F('  real  ', ' also real ', '', 5), { question: 0, answer: 'x' }, { question: 'q', answer: null }];
  assert.deepEqual(extras.generalFaqs(list).map(f => f.question), ['  real  ']);
  assert.deepEqual(extras.generalFaqs([{ question: 'q', answer: 'a' }, { question: ' ', answer: 'a' }], 1).map(f => f.question), ['q']);
});

test('a style page lists that style\'s own questions first, then the everywhere ones, never another style\'s, at most 6', () => {
  const list = [F('g1', 'x', '', 1), F('own1', 'x', 'charcoal art', 2), F('other', 'x', 'Graphite Pencil Art', 3), F('g2', 'x', undefined, 4), F('own2', 'x', 'Charcoal Art ', 5)];
  assert.deepEqual(extras.faqsForStyle(list, 'Charcoal Art').map(f => f.question), ['own1', 'own2', 'g1', 'g2']);
  assert.deepEqual(extras.faqsForStyle(list, 'Watercolour Art').map(f => f.question), ['g1', 'g2']);
  const many = Array.from({ length: 12 }, (_, i) => F('q' + i, 'x', '', i + 1));
  assert.equal(extras.faqsForStyle(many, 'Charcoal Art').length, 6);
  assert.deepEqual(extras.faqsForStyle([F('', 'x', ''), F('q', '', '')], 'Charcoal Art'), [], 'a question or answer that is empty is skipped');
  assert.deepEqual(extras.faqsForStyle(undefined, 'Charcoal Art'), []);
  assert.deepEqual(extras.faqsForStyle([F('own', 'x', 'Charcoal Art')], ''), [], 'with no style name nothing style-specific leaks');
});

test('gift links: every occasion links to its own page; occasions with photos of this style ticked come first, most photos first', () => {
  const photos = [
    { category: 'Charcoal Art', occasion_tags: ['Wedding'] }, { category: 'Charcoal Art', occasion_tags: ['wedding', 'Anniversary'] },
    { category: 'Graphite Pencil Art', occasion_tags: ['Birthday', 'Birthday'] }, { category: 'charcoal art ', occasion_tags: ['Anniversary'] }, { category: 'Charcoal Art', occasion_tags: ['Anniversary'] }
  ];
  const out = extras.occasionLinks(OCC, photos, 'Charcoal Art', slug);
  assert.deepEqual(out.map(o => o.name), ['Anniversary', 'Wedding', 'Birthday', 'Corporate Gifts']);
  assert.deepEqual(out.map(o => o.has), [true, true, false, false]);
  assert.deepEqual(out.map(o => o.slug), ['anniversary', 'wedding', 'birthday', 'corporate-gifts']);
  assert.equal(out[0].emoji, '💞');
  assert.deepEqual(extras.occasionLinks(OCC, [], 'Charcoal Art', slug).map(o => o.name), ['Birthday', 'Anniversary', 'Wedding', 'Corporate Gifts'], 'no photos: the usual order');
  assert.equal(extras.occasionLinks(OCC, [], 'Charcoal Art', slug, 2).length, 2);
  assert.deepEqual(extras.occasionLinks(undefined, undefined, 'x', slug), []);
  assert.deepEqual(extras.occasionLinks([{ name: '  ' }, { name: '!!!' }, null], [], 'x', slug), []);
});

// ---------------------------------------------------------------- the style page
test('the style page gets its own questions, the everywhere ones, and gift links; another style\'s question is not on it', async () => {
  seed([F('How long does charcoal take?', 'About two weeks.', 'Charcoal Art', 1), F('Do you ship abroad?', 'Yes.', '', 2), F('Is graphite smudge-proof?', 'Sealed.', 'Graphite Pencil Art', 3)],
    [{ _id: 'p1', category: 'Charcoal Art', image_url: 'https://img.example/p.jpg', occasion_tags: ['Wedding'], created_at: new Date() }]);
  const d = await page('charcoal-art');
  assert.deepEqual(d.faqs.map(f => f.question), ['How long does charcoal take?', 'Do you ship abroad?']);
  assert.deepEqual(d.giftLinks.map(g => g.slug), ['wedding', 'birthday', 'anniversary', 'corporate-gifts']);
  const g = await page('graphite-pencil-art');
  assert.deepEqual(g.faqs.map(f => f.question), ['Is graphite smudge-proof?', 'Do you ship abroad?']);
});

test('a style page still opens if the questions or the occasions cannot be read, and shows nothing for them', async () => {
  seed([F('Q?', 'A.', '', 1)]);
  const realOcc = fakeDb.getOccasions;
  fakeDb.getOccasions = async () => { throw new Error('settings down'); };
  try {
    const r = await call('GET /art/:slug', { params: { slug: 'charcoal-art' } });
    assert.equal(r.rendered.view, 'art-style');
    assert.deepEqual(r.rendered.data.giftLinks, []);
    assert.equal(r.rendered.data.faqs.length, 1);
  } finally { fakeDb.getOccasions = realOcc; }
  const orig = fakeDb.find; // a failing questions lookup only
  fakeDb.find = async (col, ...rest) => { if (col === 'faqs') throw new Error('db down'); return orig.call(fakeDb, col, ...rest); };
  try {
    const r = await call('GET /art/:slug', { params: { slug: 'charcoal-art' } });
    assert.equal(r.rendered.view, 'art-style');
    assert.deepEqual(r.rendered.data.faqs, []);
  } finally { fakeDb.find = orig; }
});

test('Home and About show only the everywhere questions', async () => {
  seed([F('General one', 'x', '', 1), F('Charcoal only', 'x', 'Charcoal Art', 2), F('General two', 'x', undefined, 3)]);
  assert.deepEqual((await call('GET /about', {})).rendered.data.faqs.map(f => f.question), ['General one', 'General two']);
  assert.deepEqual((await call('GET /', {})).rendered.data.faqs.map(f => f.question), ['General one', 'General two']);
});

// ---------------------------------------------------------------- admin
test('Admin > FAQs: the Add and Edit forms can limit a question to one art style; a made-up style or a crafted value means everywhere', async () => {
  seed([]);
  const list = await call('GET /admin/faqs', { session: ADMIN });
  assert.deepEqual(list.rendered.data.artTypes, TYPES);
  await call('POST /admin/faqs/add', { session: ADMIN, body: { question: 'Q1', answer: 'A1', art_type: 'charcoal art' } });
  await call('POST /admin/faqs/add', { session: ADMIN, body: { question: 'Q2', answer: 'A2', art_type: 'Pizza Art' } });
  await call('POST /admin/faqs/add', { session: ADMIN, body: { question: 'Q3', answer: 'A3' } });
  await call('POST /admin/faqs/add', { session: ADMIN, body: { question: 'Q4', answer: 'A4', art_type: { $ne: '' } } });
  assert.deepEqual(mongo.all('faqs').map(f => f.art_type), ['Charcoal Art', '', '', '']);
  const id = String(mongo.all('faqs')[2]._id);
  await call('POST /admin/faqs/:id/update', { session: ADMIN, params: { id }, body: { question: 'Q3b', answer: 'A3b', faq_form: '1', art_type: 'Watercolour Art' } });
  assert.equal(mongo.all('faqs')[2].art_type, 'Watercolour Art');
  assert.equal(mongo.all('faqs')[2].question, 'Q3b');
  await call('POST /admin/faqs/:id/update', { session: ADMIN, params: { id }, body: { question: 'Q3c', answer: 'A3c' } });
  assert.equal(mongo.all('faqs')[2].art_type, 'Watercolour Art', 'an old open page without the style box does not clear it');
  assert.equal(mongo.all('faqs')[2].question, 'Q3c');
  await call('POST /admin/faqs/:id/update', { session: ADMIN, params: { id }, body: { question: 'Q3d', answer: 'A3d', faq_form: '1', art_type: '' } });
  assert.equal(mongo.all('faqs')[2].art_type, '', 'choosing "Everywhere" clears it');
});

// ---------------------------------------------------------------- views
test('the style page view: well-formed, FAQ accordion with page data, gift links to /gifts/<slug>, theme colours only', () => {
  const v = read('views/art-style.ejs');
  assert.deepEqual(ejsProblems(v), []);
  assert.match(v, /<h2 class="as-h2">Make it a gift<\/h2>/);
  assert.match(v, /href="\/gifts\/<%= g\.slug %>"/);
  assert.match(v, /<h2 class="as-h2">Questions about <%= _name %><\/h2>/);
  assert.match(v, /<details>\s*<summary><%= f\.question %><\/summary>\s*<p><%= f\.answer %><\/p>/);
  assert.match(v, /"@type": "FAQPage"/);
  assert.match(v, /<%- safeJson\(/);
  assert.equal((v.match(/<h1\b/g) || []).length, 1);
  assert.doesNotMatch(v.replace(/var\([^)]*\)/g, ''), /#[0-9a-fA-F]{3,8}\b/, 'colours come from the site theme');
});

test('the admin FAQ page: well-formed, Show on box in both forms, the hidden marker, no fixed colours', () => {
  const v = read('views/admin/faqs.ejs');
  assert.deepEqual(ejsProblems(v), []);
  assert.equal((v.match(/name="art_type"/g) || []).length, 2, 'one box in Add, one in Edit');
  assert.match(v, /name="faq_form" value="1"/);
  assert.doesNotMatch(v, /#[0-9a-fA-F]{3,8}\b/);
});
