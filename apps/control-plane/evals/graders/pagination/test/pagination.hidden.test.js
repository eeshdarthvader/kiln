import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paginate } from '../src/pagination.js';

const items = [1, 2, 3, 4, 5];

test('hidden: page 1 is the first page', () => {
  assert.deepEqual(paginate(items, 1, 2), [1, 2]);
  assert.deepEqual(paginate(items, 3, 2), [5]);
  assert.deepEqual(paginate(items, 4, 2), []);
});

test('hidden (follow-up): pages below 1 are a RangeError', () => {
  assert.throws(() => paginate(items, 0, 2), RangeError);
  assert.throws(() => paginate(items, -1, 2), RangeError);
});
