import { createCatalog } from './catalog.js';
import { envelope } from './envelope.js';
import { inspector, toolName } from './tool.js';
import { measure } from './budget.js';
import { preflight } from './preflight.js';

const DEFAULTS = Object.freeze({
  preflight: true,
  maxLineBytes: 4096,
  maxBytes: 24576,
  maxLines: 400,
  maxTokens: 6000,
  maxTurnTokens: 16000,
  maxSessionBytes: 256 * 1024 * 1024,
  maxGlobalBytes: 1024 * 1024 * 1024,
  ttlHours: 24,
});
export const name = 'context-guard';
export const inject = Object.freeze(['tools']);
const CONFIG_KEYS = new Set(['tools', ...Object.keys(DEFAULTS)]);

/** Validate the plugin configuration before registering any effects. */
function resolveConfig(config) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('context-guard config must be an object');
  }
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.has(key)) throw new TypeError(`unknown context-guard config key: ${key}`);
  }

  const resolved = { ...DEFAULTS, ...config };
  if (typeof resolved.preflight !== 'boolean') {
    throw new TypeError('context-guard preflight must be a boolean');
  }
  for (const key of Object.keys(DEFAULTS).filter(key => key !== 'preflight')) {
    if (!Number.isSafeInteger(resolved[key]) || resolved[key] < 1) {
      throw new TypeError(`context-guard ${key} must be a positive safe integer`);
    }
  }
  if (config.tools !== undefined
    && (!Array.isArray(config.tools)
      || config.tools.some(name => typeof name !== 'string' || !name.trim() || name !== name.trim())
      || new Set(config.tools).size !== config.tools.length)) {
    throw new TypeError('context-guard tools must be an array of unique non-empty tool names');
  }
  return {
    ...resolved,
    tools: config.tools === undefined ? undefined : new Set(config.tools),
  };
}

function block(message) {
  return {
    kind: 'block',
    feedback: [{ type: 'text', text: message }],
    info: { name: 'ContextGuardError', code: 'CONTEXT_GUARD_BLOCKED' },
  };
}

/** DSH's message price includes tool framing. Minimal profiles may omit the meter. */
function estimate(ctx, exec, content, isError) {
  const meter = ctx.get('tokenMeter');
  if (meter) return meter.estimateMessage({
    role: 'tool', source: { kind: 'tool', callId: exec.callId },
    toolCallId: exec.callId, content, isError,
  });
  return content.reduce((n, block) => n + 4 + Math.ceil(block.text.length / 4), 4);
}

function stats(text) {
  let lines = 0;
  let longest = 0;
  let start = 0;
  const breaks = /\r\n?|\n/g;
  while (start < text.length) {
    const end = breaks.exec(text);
    longest = Math.max(longest, Buffer.byteLength(text.slice(start, end?.index ?? text.length)));
    lines++;
    if (!end) break;
    start = breaks.lastIndex;
  }
  return `${lines} ${lines === 1 ? 'line' : 'lines'}, longest line ${longest} bytes`;
}

/** Reuse DSH storage and keep successful canonical tool values intact. */
export function apply(ctx, config = {}) {
  const options = resolveConfig(config);
  const catalog = createCatalog(options);
  const turns = new WeakMap();
  const enabled = name => name === toolName || !options.tools || options.tools.has(name);
  ctx.tools.register(inspector(catalog, options));
  ctx.on('agent/pre-step', async ({ agent, turn }, next) => {
    const session = agent.session;
    if (turns.get(session)?.turn !== turn) turns.set(session, { turn, used: 0 });
    return next();
  });

  ctx.tools.guard(exec => {
    if (!options.preflight || !enabled(exec.name) || !['bash', 'pwsh'].includes(exec.name)) return;
    const reason = preflight(exec.arguments?.command);
    if (reason) return {
      reason: `Command was not run. ${reason}`,
      info: { name: 'ContextGuardError', code: 'CONTEXT_GUARD_DENIED' },
    };
  });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (!enabled(exec.name) || decision.kind !== 'accept' || Object.hasOwn(decision, 'value')
        || result.error?.info?.code === 'CONTEXT_GUARD_DENIED') return decision;
    const content = decision.content ?? result.content;
    const blocks = content.filter(block => block.type === 'text');
    if (!blocks.length) return decision;
    const session = exec.agent?.session;
    const turn = turns.get(session);
    const tokens = estimate(ctx, exec, blocks, result.isError);
    const exceeded = measure(blocks, options)?.metric
      ?? (tokens > options.maxTokens ? 'maxTokens' : undefined)
      ?? (turn && turn.used + tokens > options.maxTurnTokens ? 'maxTurnTokens' : undefined);
    if (!exceeded) {
      // Charge synchronously before another parallel result can see the same remainder.
      if (turn) turn.used += tokens;
      return decision;
    }

    const owner = session?.header.id;
    const path = exec.arguments?.file_path ?? exec.arguments?.path;
    const savedRead = owner && typeof path === 'string' && ['read', 'grep'].includes(exec.name)
      && catalog.hasPath(owner, path);
    const shellRead = owner && ['bash', 'pwsh'].includes(exec.name)
      && catalog.references(owner, exec.arguments?.command);
    if (exec.name === toolName || savedRead || shellRead) {
      const message = exceeded === 'maxTurnTokens'
        ? 'Turn text budget exhausted. Continue inspection in a later turn.'
        : 'Excerpt too large. Request fewer lines, set maxColumns or use a smaller slice. No new file created.';
      return block(envelope([
        'Not the raw tool result. context-guard did not return an excerpt;',
        `this request would exceed ${exceeded} (${options[exceeded]}).`,
        'Narrow the request or continue in a later turn.',
      ], message, options.maxLineBytes));
    }
    const status = result.isError ? 'Tool reported an error. Execution may have been attempted.' : 'Tool ran successfully.';
    const store = ctx.get('spillStore');
    const failed = reason => block(envelope([
      'Not the raw tool result. The tool output could not be shown or saved;',
      'the message below is a context-guard notice.',
    ], `${status} Output exceeded ${exceeded} (${options[exceeded]}). Full text unavailable: ${reason}. Do not retry automatically. Check side effects first.`, options.maxLineBytes));
    if (!owner || !store) return failed('missing session or DSH spill storage');
    const text = blocks.map(block => block.text).join('');
    let saved;
    try {
      saved = await catalog.find(owner, text) ?? await catalog.save(owner, text, () => store.saveText({
        owner: { sessionId: owner },
        source: { kind: 'tool', toolName: exec.name, callId: exec.callId, label: 'result' },
        suggestedName: 'context-guard.txt', content: text,
      }));
    } catch (error) {
      return failed(error?.message === 'spill catalog quota exceeded' ? 'spill quota exhausted' : 'storage failure');
    }
    const notice = [
      `[CONTEXT_GUARD_OVERFLOW] ${status} Exceeded ${exceeded} (${options[exceeded]}).`,
      `${saved.ref.bytes} bytes, ${stats(text)}, ~${tokens} tokens.`,
      `Full text saved to ${JSON.stringify(saved.ref.locator)}`,
      `Use inspect_output with id="${saved.id}" and action="info", "lines", "search", "tail" or "slice". Do not repeat the original call.`,
      ...(exceeded === 'maxTurnTokens' ? ['Turn budget exhausted. Inspect in a later turn.'] : []),
    ].join('\n');
    const replacement = [{ type: 'text', text: envelope([
      `Not the raw tool result. The tool output exceeded ${exceeded} (${options[exceeded]});`,
      'the text below is a context-guard notice, not the original output.',
      'Use inspect_output with the ID below to read the saved text.',
    ], notice, options.maxLineBytes) }];
    if (turn) turn.used += estimate(ctx, exec, replacement, result.isError);
    return { ...decision, content: [...replacement, ...content.filter(block => block.type !== 'text')] };
  });
}

export default { name, inject, apply };
