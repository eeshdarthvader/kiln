import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toCsv } from '../src/csv.js';

const rows = [
  { name: 'Plain', note: 'ok', amount: 3 },
  { name: 'Comma, Inc', note: 'said "hi"', amount: 1.5 },
  { name: 'Multi\nline', note: '', amount: 0 },
];

test('hidden: header row, then one line per row, CRLF separated', () => {
  assert.equal(
    toCsv(rows, ['name', 'amount']),
    'name,amount\r\nPlain,3\r\n"Comma, Inc",1.5\r\n"Multi\nline",0\r\n',
  );
});

test('hidden: quotes are doubled and missing values are empty', () => {
  assert.equal(
    toCsv([rows[1], { name: 'x' }], ['note', 'amount']),
    'note,amount\r\n"said ""hi""",1.5\r\n,\r\n',
  );
});

test('hidden: no columns is an error', () => {
  assert.throws(() => toCsv(rows, []), TypeError);
});
