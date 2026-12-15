import { envelope, wrapLines } from './envelope.js';

/**
 * Selects a text-only view of a string without executing or reading anything.
 * A rendered line wider than maxLineBytes is replaced with a marker naming the
 * original byte size and, for search, the text-wide code point of the match.
 * @param {string} text Text to inspect.
 * @param {{action?: string, startLine?: number, endLine?: number, count?: number, start?: number, length?: number, query?: string, maxColumns?: number}} args Inspection action and its arguments.
 * @param {number} [maxBytes=Infinity] Maximum UTF-8 bytes in the returned string.
 * @param {number} [maxLineBytes=Infinity] Maximum UTF-8 bytes of one rendered line.
 * @param {number} [maxLines=Infinity] Maximum lines in the returned string.
 * @returns {string} A readable summary or excerpt.
 */
export function inspect(text, args, maxBytes = Infinity, maxLineBytes = Infinity, maxLines = Infinity) {
  if (typeof text !== 'string') throw new RangeError('Text must be a string.');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new RangeError('Provide an inspection action.');
  if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new RangeError('maxBytes must be a non-negative integer.');
  if (maxLineBytes !== Infinity && (!Number.isSafeInteger(maxLineBytes) || maxLineBytes < 0)) throw new RangeError('maxLineBytes must be a non-negative integer.');
  if (maxLines !== Infinity && (!Number.isSafeInteger(maxLines) || maxLines < 0)) throw new RangeError('maxLines must be a non-negative integer.');

  const action = args.action;
  const number = (value, name, min) => {
    if (!Number.isSafeInteger(value) || value < min) throw new RangeError(`${name} must be an integer of at least ${min}.`);
    return value;
  };
  let outputBytes = 0;
  let output = '';
  let outputLines = 0;
  const append = value => {
    const size = Buffer.byteLength(value);
    if (outputBytes + size > maxBytes) throw new RangeError('Result exceeds the byte limit. Narrow the range or set maxColumns.');
    output += value;
    outputBytes += size;
  };
  const appendBodyLine = (lineText, limits) => {
    const separator = output ? '\n' : '';
    const add = Buffer.byteLength(separator) + Buffer.byteLength(lineText);
    if (outputBytes + add > limits.bytes) throw new RangeError('Result exceeds the byte limit. Narrow the range or set maxColumns.');
    if (outputLines + 1 > limits.lines) throw new RangeError('Result exceeds the line limit. Narrow the range or set maxColumns.');
    output += separator + lineText;
    outputBytes += add;
    outputLines++;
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
  const markerContent = (lineNumber, bytes, offset, budget) => {
    const where = offset === undefined ? '' : `; match at slice.start ${offset}`;
    const shortWhere = offset === undefined ? '' : `; slice ${offset}`;
    const candidates = [
      `[line omitted: ${bytes} bytes exceeds the ${maxLineBytes}-byte line limit${where}; use lines with maxColumns or slice with start/length]`,
      `[line omitted: ${bytes} bytes exceeds the ${maxLineBytes}-byte line limit${where}; use maxColumns or slice]`,
      `[line omitted: ${bytes} bytes${where}; use maxColumns or slice]`,
      `[line omitted: ${bytes} bytes${where}]`,
      `[omitted ${bytes} bytes${shortWhere}]`,
      `[omitted ${bytes}B${shortWhere}]`,
      `[omitted${shortWhere}]`,
      '[omitted]',
    ];
    for (const candidate of candidates) {
      if (Buffer.byteLength(candidate) <= budget) return candidate;
    }
    throw new RangeError(`Line ${lineNumber} cannot fit an omission marker within the ${maxLineBytes}-byte line limit.`);
  };
  const renderLine = (lineNumber, line, columns, matchIndex, lineStart) => {
    const prefix = `${lineNumber}: `;
    const prefixBytes = Buffer.byteLength(prefix);
    const budget = maxLineBytes - prefixBytes;
    const bytes = Buffer.byteLength(line);
    let content = columns === undefined
      ? (bytes <= budget ? line : undefined)
      : limitColumns(line, columns, budget);
    let marked = false;
    if (content === undefined) {
      marked = true;
      let offset;
      if (matchIndex !== undefined) {
        offset = lineStart ?? 0;
        for (let i = 0; i < matchIndex; i++) {
          const code = line.charCodeAt(i);
          if (code >= 0xd800 && code <= 0xdbff) i++;
          offset++;
        }
      }
      content = markerContent(lineNumber, bytes, offset, budget);
    }
    return { text: prefix + content, marked };
  };
  const wouldMark = (lineNumber, line, columns) => {
    const budget = maxLineBytes - Buffer.byteLength(`${lineNumber}: `);
    if (columns === undefined) return Buffer.byteLength(line) > budget;
    return limitColumns(line, columns, budget) === undefined;
  };
  const eachLine = callback => {
    let start = 0;
    let lineNumber = 1;
    let lineStart = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code !== 10 && code !== 13) continue;
      const line = text.slice(start, i);
      callback(line, lineNumber++, lineStart);
      for (const _point of line) lineStart++;
      if (code === 13 && text.charCodeAt(i + 1) === 10) {
        i++;
        lineStart += 2;
      } else {
        lineStart += 1;
      }
      start = i + 1;
    }
    if (start < text.length) callback(text.slice(start), lineNumber, lineStart);
  };
  const countLines = value => {
    let count = 0;
    let start = 0;
    const breaks = /\r\n?|\n/g;
    while (start < value.length) {
      count++;
      if (!breaks.exec(value)) break;
      start = breaks.lastIndex;
    }
    return count;
  };
  const maxColumns = () => args.maxColumns === undefined ? undefined : number(args.maxColumns, 'maxColumns', 1);
  const markerWarning = [
    'Not the raw tool result. Line numbers and [line omitted: ...] markers',
    'were added by context-guard; omitted lines are not shown.',
    'Use lines with maxColumns or slice to narrow the view.',
  ];
  let markerEnvelope;
  const prepareEnvelope = () => {
    if (markerEnvelope) return markerEnvelope;
    const wrapped = wrapLines(markerWarning, maxLineBytes);
    const scaffold = [
      '[CONTEXT_GUARD_WARNING]',
      ...wrapped,
      '[/CONTEXT_GUARD_WARNING]',
      '<guarded_output>',
      '',
      '</guarded_output>',
    ].join('\n');
    markerEnvelope = {
      wrapped,
      bytes: Buffer.byteLength(scaffold),
      lines: countLines(scaffold) - 1,
    };
    return markerEnvelope;
  };
  const bodyLimits = willMark => {
    if (!willMark) return { bytes: maxBytes, lines: maxLines };
    const { bytes, lines } = prepareEnvelope();
    return { bytes: maxBytes - bytes, lines: maxLines - lines };
  };
  const ensureLineWidth = value => {
    if (maxLineBytes === Infinity) return;
    const breaks = /\r\n?|\n/g;
    let start = 0;
    let found;
    while ((found = breaks.exec(value))) {
      if (Buffer.byteLength(value.slice(start, found.index)) > maxLineBytes) {
        throw new RangeError(`Result contains a line wider than the ${maxLineBytes}-byte line limit. Narrow the request.`);
      }
      start = breaks.lastIndex;
    }
    if (Buffer.byteLength(value.slice(start)) > maxLineBytes) {
      throw new RangeError(`Result contains a line wider than the ${maxLineBytes}-byte line limit. Narrow the request.`);
    }
  };
  const finish = isMarked => {
    let result = output;
    if (isMarked) {
      const { wrapped } = prepareEnvelope();
      result = envelope(wrapped, output, Infinity);
    }
    if (Buffer.byteLength(result) > maxBytes) throw new RangeError('Result exceeds the byte limit. Narrow the range or set maxColumns.');
    if (maxLines !== Infinity && countLines(result) > maxLines) throw new RangeError('Result exceeds the line limit. Narrow the range or set maxColumns.');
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
    return finish(false);
  }

  if (action === 'lines') {
    const startLine = number(args.startLine, 'startLine', 1);
    const endLine = number(args.endLine, 'endLine', 1);
    const columns = maxColumns();
    if (endLine < startLine) throw new RangeError('endLine must be at least startLine.');
    let willMark = false;
    eachLine((line, lineNumber) => {
      if (!willMark && lineNumber >= startLine && lineNumber <= endLine && wouldMark(lineNumber, line, columns)) willMark = true;
    });
    const limits = bodyLimits(willMark);
    let marked = false;
    eachLine((line, lineNumber, lineStart) => {
      if (lineNumber < startLine || lineNumber > endLine) return;
      const rendered = renderLine(lineNumber, line, columns, undefined, lineStart);
      if (rendered.marked) marked = true;
      appendBodyLine(rendered.text, limits);
    });
    return finish(marked);
  }

  if (action === 'tail') {
    const count = number(args.count, 'count', 0);
    const columns = maxColumns();
    let total = 0;
    eachLine(() => total++);
    let willMark = false;
    eachLine((line, lineNumber) => {
      if (!willMark && lineNumber > total - count && wouldMark(lineNumber, line, columns)) willMark = true;
    });
    const limits = bodyLimits(willMark);
    let marked = false;
    eachLine((line, lineNumber, lineStart) => {
      if (lineNumber <= total - count) return;
      const rendered = renderLine(lineNumber, line, columns, undefined, lineStart);
      if (rendered.marked) marked = true;
      appendBodyLine(rendered.text, limits);
    });
    return finish(marked);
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
    return finish(false);
  }

  if (action === 'search') {
    if (typeof args.query !== 'string' || args.query.length === 0) throw new RangeError('query must be a non-empty string.');
    const columns = maxColumns();
    let willMark = false;
    eachLine((line, lineNumber) => {
      if (!willMark && line.includes(args.query) && wouldMark(lineNumber, line, columns)) willMark = true;
    });
    const limits = bodyLimits(willMark);
    let found = false;
    let marked = false;
    eachLine((line, lineNumber, lineStart) => {
      if (!line.includes(args.query)) return;
      found = true;
      const rendered = renderLine(lineNumber, line, columns, line.indexOf(args.query), lineStart);
      if (rendered.marked) marked = true;
      appendBodyLine(rendered.text, limits);
    });
    if (!found) appendBodyLine('No matching lines.', bodyLimits(false));
    return finish(marked);
  }

  throw new RangeError('action must be info, lines, tail, slice, or search.');
}
