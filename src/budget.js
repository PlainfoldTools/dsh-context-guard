/**
 * Check rendered text in order. UTF-16 length bounds UTF-8 size from below,
 * so even a multi-megabyte line can be refused before joining or encoding it.
 * @returns {{metric:string,limit:number,observed:number}|undefined} First breach.
 */
export function measure(content, { maxLineBytes, maxBytes, maxLines }) {
  const parts = [];
  let units = 0;
  for (const block of content) {
    if (block.type !== 'text' || !block.text) continue;
    units += block.text.length;
    if (units > maxBytes) return { metric: 'maxBytes', limit: maxBytes, observed: units };
    parts.push(block.text);
  }

  // Join before measuring so CRLF and surrogate pairs can span blocks.
  const text = parts.join('');
  const bytes = Buffer.byteLength(text);
  if (bytes > maxBytes) return { metric: 'maxBytes', limit: maxBytes, observed: bytes };

  let lines = 0;
  let start = 0;
  const breaks = /\r\n?|\n/g;
  while (start < text.length) {
    if (++lines > maxLines) return { metric: 'maxLines', limit: maxLines, observed: lines };
    const end = breaks.exec(text);
    const width = Buffer.byteLength(text.slice(start, end?.index ?? text.length));
    if (width > maxLineBytes) return { metric: 'maxLineBytes', limit: maxLineBytes, observed: width };
    if (!end) break;
    start = breaks.lastIndex;
  }
}
