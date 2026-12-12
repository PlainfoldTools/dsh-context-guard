/**
 * Selects a text-only view of a string without executing or reading anything.
 * @param {string} text Text to inspect.
 * @param {{action?: string, startLine?: number, endLine?: number, count?: number, start?: number, length?: number, query?: string, maxColumns?: number}} args Inspection action and its arguments.
 * @param {number} [maxBytes=Infinity] Maximum UTF-8 bytes in the returned string.
 * @returns {string} A readable summary or excerpt.
 */
export function inspect(text, args, maxBytes = Infinity) {
  if (typeof text !== 'string') throw new RangeError('Text must be a string.');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new RangeError('Provide an inspection action.');
  if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new RangeError('maxBytes must be a non-negative integer.');

  const action = args.action;
  const number = (value, name, min) => {
    if (!Number.isSafeInteger(value) || value < min) throw new RangeError(`${name} must be an integer of at least ${min}.`);
    return value;
  };
  let outputBytes = 0;
  let output = '';
  const append = value => {
    const size = Buffer.byteLength(value);
    if (outputBytes + size > maxBytes) throw new RangeError('Result exceeds the byte limit. Narrow the range or set maxColumns.');
    output += value;
    outputBytes += size;
  };
  const appendLine = (lineNumber, line, maxColumns) => {
    const rendered = maxColumns === undefined ? line : limitColumns(line, maxColumns);
    const separator = output.length ? '\n' : '';
    const prefix = `${lineNumber}: `;
    const required = outputBytes + Buffer.byteLength(separator) + Buffer.byteLength(prefix) + Buffer.byteLength(rendered);
    if (required > maxBytes) throw new RangeError('Result exceeds the byte limit. Narrow the range or set maxColumns.');
    append(separator);
    append(prefix);
    append(rendered);
  };
  const limitColumns = (line, maxColumns) => {
    let count = 0;
    let end = 0;
    for (const point of line) {
      if (count === maxColumns) return `${line.slice(0, end)}… [elided]`;
      end += point.length;
      if (end > maxBytes) throw new RangeError('Request fewer columns.');
      count++;
    }
    return line;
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
    return output;
  }

  if (action === 'lines') {
    const startLine = number(args.startLine, 'startLine', 1);
    const endLine = number(args.endLine, 'endLine', 1);
    const columns = maxColumns();
    if (endLine < startLine) throw new RangeError('endLine must be at least startLine.');
    eachLine((line, lineNumber) => {
      if (lineNumber >= startLine && lineNumber <= endLine) appendLine(lineNumber, line, columns);
    });
    return output;
  }

  if (action === 'tail') {
    const count = number(args.count, 'count', 0);
    const columns = maxColumns();
    let total = 0;
    eachLine(() => total++);
    eachLine((line, index) => {
      if (index > total - count) appendLine(index, line, columns);
    });
    return output;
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
    return output;
  }

  if (action === 'search') {
    if (typeof args.query !== 'string' || args.query.length === 0) throw new RangeError('query must be a non-empty string.');
    const columns = maxColumns();
    let found = false;
    eachLine((line, lineNumber) => {
      if (!line.includes(args.query)) return;
      appendLine(lineNumber, line, columns);
      found = true;
    });
    if (!found) append('No matching lines.');
    return output;
  }

  throw new RangeError('action must be info, lines, tail, slice, or search.');
}
