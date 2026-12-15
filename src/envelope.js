/**
 * Splits one warning line into pieces no wider than maxLineBytes. Words stay
 * together when they fit; longer words split at code point boundaries.
 * @param {string} text Warning text.
 * @param {number} maxLineBytes Maximum UTF-8 bytes per output line.
 * @returns {string[]} Wrapped lines.
 */
export function wrapLine(text, maxLineBytes) {
  if (maxLineBytes === Infinity) return [text];
  const lines = [];
  let current = '';
  const flush = () => {
    if (!current) return;
    lines.push(current);
    current = '';
  };
  for (const word of text.split(' ')) {
    const candidate = current ? `${current} ${word}` : word;
    if (Buffer.byteLength(candidate) <= maxLineBytes) {
      current = candidate;
      continue;
    }
    flush();
    if (Buffer.byteLength(word) <= maxLineBytes) {
      current = word;
      continue;
    }
    let piece = '';
    for (const point of word) {
      if (piece && Buffer.byteLength(piece + point) > maxLineBytes) {
        lines.push(piece);
        piece = point;
      } else {
        piece += point;
      }
    }
    current = piece;
  }
  flush();
  return lines.length ? lines : [''];
}

/**
 * Wraps every warning line independently.
 * @param {string[]} lines Warning lines.
 * @param {number} maxLineBytes Maximum UTF-8 bytes per output line.
 * @returns {string[]} Wrapped lines.
 */
export function wrapLines(lines, maxLineBytes) {
  if (maxLineBytes === Infinity) return lines;
  return lines.flatMap(line => wrapLine(line, maxLineBytes));
}

/**
 * Wraps model-visible text that context-guard replaced or marked so the model
 * knows it is not the raw tool result.
 * @param {string[]} warning Lines explaining why the text is not raw.
 * @param {string} body Guarded text.
 * @param {number} [maxLineBytes=Infinity] Maximum UTF-8 bytes per warning line.
 * @returns {string} Envelope around the guarded text.
 */
export function envelope(warning, body, maxLineBytes = Infinity) {
  return [
    '[CONTEXT_GUARD_WARNING]',
    ...wrapLines(warning, maxLineBytes),
    '[/CONTEXT_GUARD_WARNING]',
    '<guarded_output>',
    body,
    '</guarded_output>',
  ].join('\n');
}
