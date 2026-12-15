import { envelope } from './envelope.js';

/**
 * Selects a text-only view of a string without executing or reading anything.
 * A rendered line wider than maxLineBytes is replaced with a marker naming the
 * original byte size and, for search, the code point of the match.
 * @param {string} text Text to inspect.
 * @param {{action?: string, startLine?: number, endLine?: number, count?: number, start?: number, length?: number, query?: string, maxColumns?: number}} args Inspection action and its arguments.
 * @param {number} [maxBytes=Infinity] Maximum UTF-8 bytes in the returned string.
 * @param {number} [maxLineBytes=Infinity] Maximum UTF-8 bytes of one rendered line.
 * @returns {string} A readable summary or excerpt.
 */
export function inspect(text, args, maxBytes = Infinity, maxLineBytes = Infinity) {
  if (typeof text !== 'string') throw new RangeError('Text must be a string.');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new RangeError('Provide an inspection action.');
  if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new RangeError('maxBytes must be a non-negative integer.');
  if (maxLineBytes !== Infinity && (!Number.isSafeInteger(maxLineBytes) || maxLineBytes < 0)) throw new RangeError('maxLineBytes must be a non-negative integer.');

  const action = args.action;
  const number = (value, name, min) => {
    if (!Number.isSafeInteger(value) || value < min) throw new RangeError(`${name} must be an integer of at least ${min}.`);
    return value;
  };
  let outputBytes = 0;
  let output = '';
  let marked = false;
  const append = value => {
    const size = Buffer.byteLength(value);
    if (outputBytes + size > maxBytes) throw new RangeError('Result exceeds the byte limit. Narrow the range or set maxColumns.');
    output += value;
    outputBytes += size;
  };
  const limitColumns = (line, maxColumns, budget) => {
    let count = 0;
    let end = 0;
    let bytes = 0;
    for (const point of line) {
      if (count === maxColumns) {
        const suffix = '… [elided]';
        if (bytes + Buffer.byteLength(suffix) > budget) return undefined;
        return `${line.slice(0, end)}${suffix}`;
      }
      const size = Buffer.byteLength(point);
      if (bytes + size > budget) return undefined;
      bytes += size;
      end += point.length;
      count++;
    }
    return bytes > budget ? undefined : line;
  };
  const appendLine = (lineNumber, line, maxColumns, matchIndex) => {
    const prefix = `${lineNumber}: `;
    const prefixBytes = Buffer.byteLength(prefix);
    const bytes = Buffer.byteLength(line);
    const budget = maxLineBytes - prefixBytes;
    let content = maxColumns === undefined
      ? (bytes <= budget ? line : undefined)
      : limitColumns(line, maxColumns, budget);
    if (content === undefined) {
      marked = true;
      let match = '';
      if (matchIndex !== undefined) {
        let points = 0;
        for (let i = 0; i < matchIndex; i++) {
          const code = line.charCodeAt(i);
          if (code >= 0xd800 && code <= 0xdbff) i++;
          points++;
        }
        match = `; match at codepoint ${points}`;
      }
      content = `[line omitted: ${bytes} bytes exceeds the ${maxLineBytes}-byte line limit${match}; use lines with maxColumns or slice with start/length]`;
    }
    const separator = output.length ? '\n' : '';
    const required = outputBytes + Buffer.byteLength(separator) + prefixBytes + Buffer.byteLength(content);
    if (required > maxBytes) throw new RangeError('Result exceeds the byte limit. Narrow the range or set maxColumns.');
    append(separator);
    append(prefix);
    append(content);
  };
  const eachLine = callback => {
    let start = 0;
    let lineNumber = 1;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code !== 10 && code !== 13) continue;
      callback(text.slice(start, i), lineNumber++);
      if (code === 13 && text.charCodeAt(i + 1) === 10) i++;
      start = i + 1;
    }
    if (start < text.length) callback(text.slice(start), lineNumber);
  };
  const maxColumns = () => args.maxColumns === undefined ? undefined : number(args.maxColumns, 'maxColumns', 1);
  const ensureLineWidth = text => {
    if (maxLineBytes === Infinity) return;
    const breaks = /\r\n?|\n/g;
    let start = 0;
    let found;
    while ((found = breaks.exec(text))) {
      if (Buffer.byteLength(text.slice(start, found.index)) > maxLineBytes) {
        throw new RangeError(`Result contains a line wider than the ${maxLineBytes}-byte line limit. Narrow the request.`);
      }
      start = breaks.lastIndex;
    }
    if (Buffer.byteLength(text.slice(start)) > maxLineBytes) {
      throw new RangeError(`Result contains a line wider than the ${maxLineBytes}-byte line limit. Narrow the request.`);
    }
  };
  const finish = () => {
    let result = output;
    if (marked) {
      result = envelope([
        'Not the raw tool result. Line numbers and [line omitted: ...] markers',
        'were added by context-guard; omitted lines are not shown.',
        'Use lines with maxColumns or slice to narrow the view.',
      ], output);
      if (Buffer.byteLength(result) > maxBytes) {
        throw new RangeError('Result exceeds the byte limit. Narrow the range or set maxColumns.');
      }
    }
    ensureLineWidth(result);
    return result;
  };

  if (action === 'info') {
    let lineCount = 0;
    let longestLineBytes = 0;
    eachLine(line => {
      lineCount++;
      longestLineBytes = Math.max(longestLineBytes, Buffer.byteLength(line));
    });
    let characters = 0;
    for (const _point of text) characters++;
    append(`Lines: ${lineCount}\nCharacters: ${characters}\nBytes: ${Buffer.byteLength(text)}\nLongest line bytes: ${longestLineBytes}`);
    return finish();
  }

  if (action === 'lines') {
    const startLine = number(args.startLine, 'startLine', 1);
    const endLine = number(args.endLine, 'endLine', 1);
    const columns = maxColumns();
    if (endLine < startLine) throw new RangeError('endLine must be at least startLine.');
    eachLine((line, lineNumber) => {
      if (lineNumber >= startLine && lineNumber <= endLine) appendLine(lineNumber, line, columns);
    });
    return finish();
  }

  if (action === 'tail') {
    const count = number(args.count, 'count', 0);
    const columns = maxColumns();
    let total = 0;
    eachLine(() => total++);
    eachLine((line, index) => {
      if (index > total - count) appendLine(index, line, columns);
    });
    return finish();
  }

  if (action === 'slice') {
    const start = number(args.start, 'start', 0);
    const length = number(args.length, 'length', 0);
    let index = 0;
    let selected = 0;
    for (const point of text) {
      if (index >= start && selected < length) {
        append(point);
        selected++;
      }
      index++;
      if (selected === length) break;
    }
    return finish();
  }

  if (action === 'search') {
    if (typeof args.query !== 'string' || args.query.length === 0) throw new RangeError('query must be a non-empty string.');
    const columns = maxColumns();
    let found = false;
    eachLine((line, lineNumber) => {
      if (!line.includes(args.query)) return;
      appendLine(lineNumber, line, columns, line.indexOf(args.query));
      found = true;
    });
    if (!found) append('No matching lines.');
    return finish();
  }

  throw new RangeError('action must be info, lines, tail, slice, or search.');
}
