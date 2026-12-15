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

const markerEnvelope = body => [
  '[CONTEXT_GUARD_WARNING]',
  'Not the raw tool result. Line numbers and [line omitted: ...] markers',
  'were added by context-guard; omitted lines are not shown.',
  'Use lines with maxColumns or slice to narrow the view.',
  '[/CONTEXT_GUARD_WARNING]',
  '<guarded_output>',
  body,
  '</guarded_output>',
].join('\n');

test('lines replaces an oversized line with a marker and wraps it in a warning envelope', () => {
  const text = 'ok\n' + 'x'.repeat(500) + '\nfine';
  assert.equal(inspect(text, { action: 'lines', startLine: 1, endLine: 3 }, Infinity, 180),
    markerEnvelope('1: ok\n2: [line omitted: 500 bytes exceeds the 180-byte line limit; use lines with maxColumns or slice with start/length]\n3: fine'));
});

test('search markers report a slice-usable offset over the whole text', () => {
  const long = 'a'.repeat(20) + 'query' + 'b'.repeat(400);
  const text = `first\n${long}\nquery end`;
  assert.equal(inspect(text, { action: 'search', query: 'query' }, Infinity, 200),
    markerEnvelope('2: [line omitted: 425 bytes exceeds the 200-byte line limit; match at slice.start 26; use lines with maxColumns or slice with start/length]\n3: query end'));
  assert.equal(inspect(text, { action: 'slice', start: 26, length: 5 }), 'query');
});

test('search offsets are text-wide across CRLF and multibyte lines within a 128-byte line limit', () => {
  const text = '中文\r\n' + 'a'.repeat(200) + 'query';
  const result = inspect(text, { action: 'search', query: 'query' }, Infinity, 128);
  for (const line of result.split('\n')) assert.ok(Buffer.byteLength(line) <= 128, line);
  assert.match(result, /match at slice\.start 204/);
  assert.equal(inspect(text, { action: 'slice', start: 204, length: 5 }), 'query');
});

test('omission markers shrink to the configured line limit and keep the slice offset', () => {
  const text = 'aa\n' + 'x'.repeat(500) + 'query';
  const result = inspect(text, { action: 'search', query: 'query' }, Infinity, 64);
  for (const line of result.split('\n')) assert.ok(Buffer.byteLength(line) <= 64, line);
  assert.match(result, /match at slice\.start 503/);
  assert.equal(inspect(text, { action: 'slice', start: 503, length: 5 }), 'query');
});

test('an omitted line still fits when the marker must be shortened heavily', () => {
  const text = 'head\n' + 'x'.repeat(500);
  const result = inspect(text, { action: 'lines', startLine: 1, endLine: 2 }, Infinity, 48);
  for (const line of result.split('\n')) assert.ok(Buffer.byteLength(line) <= 48, line);
  assert.match(result, /line omitted: 500 bytes/);
});

test('envelope bytes and lines are reserved in the result budget', () => {
  const text = 'ok\n' + 'x'.repeat(500) + '\nfine';
  const args = { action: 'lines', startLine: 1, endLine: 3 };
  const result = inspect(text, args, Infinity, 200);
  const bytes = Buffer.byteLength(result);
  assert.equal(inspect(text, args, bytes, 200), result);
  assert.throws(() => inspect(text, args, bytes - 1, 200), /byte limit/);
  const lines = result.split('\n').length;
  assert.equal(inspect(text, args, Infinity, 200, lines), result);
  assert.throws(() => inspect(text, args, Infinity, 200, lines - 1), /line limit/);
});

test('maxColumns still shortens an oversized line when the rendering fits', () => {
  assert.equal(inspect('x'.repeat(500), { action: 'lines', startLine: 1, endLine: 1, maxColumns: 10 }, Infinity, 180),
    '1: xxxxxxxxxx… [elided]');
});

test('slice rejects a result line wider than the line limit', () => {
  assert.throws(() => inspect('x'.repeat(500), { action: 'slice', start: 0, length: 400 }, Infinity, 180),
    /line wider than the 180-byte line limit/);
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
  assert.throws(() => inspect('secret-value', { action: 'info' }, Infinity, -1), RangeError);
  assert.throws(() => inspect('secret-value', { action: 'info' }, Infinity, Infinity, -1), RangeError);
});
