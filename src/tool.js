import { inspect } from './inspect.js';

export const toolName = 'inspect_output';

/** Look up a host-issued ID only. Never open paths supplied as tool arguments. */
export function inspector(catalog, options) {
  return {
    name: toolName,
    description: 'Inspect a saved tool result from this session. Use info, lines (startLine/endLine inclusive, 1-based), tail (count), search (literal query), or slice (start, length in Unicode code points, 0-based, over the whole saved text). Set maxColumns to explicitly shorten each returned line. A line wider than the configured limit is replaced with a marker naming its byte size, plus the whole-text codepoint of a search match as slice.start.',
    parameters: {
      type: 'object',
      required: ['id', 'action'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Opaque ID from a CONTEXT_GUARD_OVERFLOW notice.' },
        action: { type: 'string', enum: ['info', 'lines', 'tail', 'search', 'slice'] },
        startLine: { type: 'integer' }, endLine: { type: 'integer' },
        count: { type: 'integer' }, maxColumns: { type: 'integer' },
        start: { type: 'integer' }, length: { type: 'integer' }, query: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text }],
    },
    async execute(args, exec) {
      const owner = exec.agent?.session.header.id;
      if (!owner || typeof args?.id !== 'string') throw new Error('Use an output ID from this session.');
      exec.signal.throwIfAborted();
      let text;
      try {
        text = await catalog.read(owner, args.id);
      } catch {
        throw new Error('Saved output could not be read. Check local spill storage.');
      }
      exec.signal.throwIfAborted();
      if (text === undefined) throw new Error('Output unavailable, expired or changed. Use a current ID from this session.');
      return inspect(text, args, options.maxBytes, options.maxLineBytes, options.maxLines);
    },
  };
}
