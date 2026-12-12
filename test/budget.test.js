import test from 'node:test';
import assert from 'node:assert/strict';
import { measure as inspectBlocks } from '../src/budget.js';

const measure = (input, limits) => inspectBlocks(typeof input === 'string' ? [{ type: 'text', text: input }] : input, limits);
const limits = { maxLineBytes: 100, maxBytes: 100, maxLines: 10 };

test('allows content at each limit', () => {
  assert.equal(measure('abc', { maxLineBytes: 3, maxBytes: 3, maxLines: 1 }), undefined);
});

test('counts UTF-8 bytes rather than UTF-16 code units', () => {
  assert.deepEqual(measure('é', { maxLineBytes: 1, maxBytes: 20, maxLines: 1 }), {
    metric: 'maxLineBytes', limit: 1, observed: 2,
  });
  assert.deepEqual(measure('😀', { maxLineBytes: 4, maxBytes: 3, maxLines: 1 }), {
    metric: 'maxBytes', limit: 3, observed: 4,
  });
});

test('treats CRLF, CR, and LF as line breaks without a trailing empty line', () => {
  assert.equal(measure('a\r\nb\rc\n', { ...limits, maxLineBytes: 1, maxLines: 3 }), undefined);
  assert.deepEqual(measure('a\nb\nc', { ...limits, maxLines: 2 }), {
    metric: 'maxLines', limit: 2, observed: 3,
  });
});

test('concatenates text blocks and ignores non-text blocks', () => {
  const content = [
    { type: 'text', text: 'ab' },
    { type: 'image', data: 'ignored' },
    { type: 'text', text: 'cd' },
  ];
  assert.deepEqual(measure(content, { maxLineBytes: 3, maxBytes: 20, maxLines: 1 }), {
    metric: 'maxLineBytes', limit: 3, observed: 4,
  });
});

test('does not let split blocks bypass total byte or line limits', () => {
  assert.deepEqual(measure([
    { type: 'text', text: '12' }, { type: 'text', text: '34' },
  ], { maxLineBytes: 10, maxBytes: 3, maxLines: 10 }), {
    metric: 'maxBytes', limit: 3, observed: 4,
  });
  assert.deepEqual(measure([
    { type: 'text', text: 'a\r' }, { type: 'text', text: '\nb' },
  ], { maxLineBytes: 10, maxBytes: 10, maxLines: 1 }), {
    metric: 'maxLines', limit: 1, observed: 2,
  });
});

test('counts a UTF-8 surrogate pair split across text blocks as four bytes', () => {
  const content = [{ type: 'text', text: '\ud83d' }, { type: 'text', text: '\ude00' }];
  assert.deepEqual(measure(content, { maxLineBytes: 3, maxBytes: 20, maxLines: 1 }), {
    metric: 'maxLineBytes', limit: 3, observed: 4,
  });
  assert.deepEqual(measure(content, { maxLineBytes: 4, maxBytes: 3, maxLines: 1 }), {
    metric: 'maxBytes', limit: 3, observed: 4,
  });
});

test('empty input has zero lines', () => {
  assert.equal(measure([], { ...limits, maxLines: 0 }), undefined);
});
