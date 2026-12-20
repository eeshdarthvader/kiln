import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAuthorized } from '../src/auth.js';
import { totals } from '../src/report.js';
import { slugify } from '../src/slug.js';

test('slugify lowercases', () => {
  assert.equal(slugify('Hello'), 'hello');
});

test('isAuthorized accepts the configured token', () => {
  assert.equal(isAuthorized('Bearer s3cret', 's3cret'), true);
  assert.equal(isAuthorized('Bearer nope', 's3cret'), false);
});

test('totals sums by category', () => {
  assert.deepEqual(
    totals([
      { category: 'a', amount: 1 },
      { category: 'a', amount: 2 },
    ]),
    { a: 3 },
  );
});
