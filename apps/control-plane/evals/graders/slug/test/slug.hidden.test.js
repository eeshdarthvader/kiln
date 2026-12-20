import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify } from '../src/slug.js';

test('hidden: slugify collapses separators and trims them', () => {
  assert.equal(slugify('  Hello,   World!  '), 'hello-world');
  assert.equal(slugify('a--b__c'), 'a-b-c');
  assert.equal(slugify('Ünïcode Title'), 'unicode-title');
  assert.equal(slugify('---'), '');
});
