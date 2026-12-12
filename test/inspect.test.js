import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from '../src/inspect.js';

test('info counts CRLF, CR, and LF separated lines and Unicode code points', () => {
  assert.equal(inspect('a\r\nb\rc\n😀', { action: 'info' }), 'Lines: 4\nCharacters: 8\nBytes: 11\nLongest line bytes: 4');
});

test('a trailing newline does not add a phantom line', () => {
  assert.equal(inspect('one\r\ntwo\n', { action: 'info' }), 'Lines: 2\nCharacters: 9\nBytes: 9\nLongest line bytes: 3');
  assert.equal(inspect('one\ntwo\n', { action: 'tail', count: 1 }), '2: two');
});

test('lines uses inclusive one-based line numbers and marks column elision', () => {
  assert.equal(inspect('one\r\ntw😀o\nthree', { action: 'lines', startLine: 2, endLine: 3, maxColumns: 3 }),
    '2: tw😀… [elided]\n3: thr… [elided]');
});

test('tail returns the requested final lines with their original numbers', () => {
  assert.equal(inspect('a\nb\nc', { action: 'tail', count: 2 }), '2: b\n3: c');
});

test('slice uses zero-based Unicode code point offsets', () => {
  assert.equal(inspect('A😀BC', { action: 'slice', start: 1, length: 2 }), '😀B');
});

test('search returns complete matching lines and marks elision when requested', () => {
  assert.equal(inspect('alpha query tail\nnope\nquery😀', { action: 'search', query: 'query', maxColumns: 7 }),
    '1: alpha q… [elided]\n3: query😀');
  assert.equal(inspect('nothing', { action: 'search', query: 'x' }), 'No matching lines.');
});

test('invalid inputs fail with concise RangeErrors without echoing supplied text', () => {
  for (const [text, args, maxBytes] of [
    [42, { action: 'info' }],
    ['secret-value', { action: 'lines', startLine: 0, endLine: 1 }],
    ['secret-value', { action: 'slice', start: 0, length: -1 }],
    ['secret-value', { action: 'search', query: '' }],
    ['secret-value', { action: 'unknown' }],
    ['secret-value', { action: 'info' }, 1],
  ]) {
    assert.throws(() => inspect(text, args, maxBytes), error => error instanceof RangeError && !error.message.includes('secret-value'));
  }
});
