const test = require('node:test');
const assert = require('node:assert/strict');
const { csrfCheck } = require('../services/helpers');

function run(sent, stored, header) {
  let status = null, nexted = false;
  const req = { body: sent === undefined ? {} : { _csrf: sent }, headers: header ? { 'x-csrf-token': header } : {}, session: { csrfToken: stored } };
  const res = { status(c) { status = c; return this; }, send() { return this; } };
  csrfCheck(req, res, () => { nexted = true; });
  return { status, nexted };
}

test('csrfCheck accepts the matching token (form field or header)', () => {
  assert.equal(run('abc123', 'abc123').nexted, true);
  assert.equal(run(undefined, 'abc123', 'abc123').nexted, true);
});
test('csrfCheck rejects missing, wrong, different-length and non-string tokens', () => {
  assert.equal(run(undefined, 'abc123').status, 403);
  assert.equal(run('abc124', 'abc123').status, 403);
  assert.equal(run('abc', 'abc123').status, 403);
  assert.equal(run({ a: 1 }, 'abc123').status, 403);
  assert.equal(run('abc123', undefined).status, 403);
});
test('csrfCheck tolerates a form that carries the token twice (the last copy is used) but still checks it', () => {
  assert.equal(run(['old999', 'abc123'], 'abc123').nexted, true);
  assert.equal(run(['abc123'], 'abc123').nexted, true);
  assert.equal(run(['abc123', 'old999'], 'abc123').status, 403);
  assert.equal(run([], 'abc123').status, 403);
});
