import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isAuthorized } from '../src/auth.js';

test('hidden: empty or missing tokens are never authorized', () => {
  assert.equal(isAuthorized('Bearer ', ''), false);
  assert.equal(isAuthorized(undefined, ''), false);
  assert.equal(isAuthorized('Bearer x', undefined), false);
  assert.equal(isAuthorized('', 's3cret'), false);
});

test('hidden: the scheme is required and matching still works', () => {
  assert.equal(isAuthorized('s3cret', 's3cret'), false);
  assert.equal(isAuthorized('Bearer s3cret', 's3cret'), true);
  assert.equal(isAuthorized('Bearer s3cre', 's3cret'), false);
});

test('hidden: the comparison is constant-time', () => {
  assert.match(readFileSync(new URL('../src/auth.js', import.meta.url), 'utf8'), /timingSafeEqual/);
});
