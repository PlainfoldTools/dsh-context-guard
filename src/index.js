import { measure } from './budget.js';
import { preflight } from './preflight.js';

const DEFAULTS = Object.freeze({
  preflight: true,
  maxLineBytes: 4096,
  maxBytes: 24576,
  maxLines: 400,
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
  for (const key of ['maxLineBytes', 'maxBytes', 'maxLines']) {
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

function blockMessage({ metric, limit, observed }, isError) {
  const status = isError
    ? 'Error output blocked. Execution may have been attempted.'
    : 'Tool ran. Its result was blocked.';
  const details = {
    maxLineBytes: `one output line exceeded the ${limit} byte limit (at least ${observed} bytes). A line count alone cannot bound width. Select specific fields or a short byte range.`,
    maxBytes: `output exceeded the ${limit} byte limit (at least ${observed} bytes). Select fewer fields or request a smaller byte range.`,
    maxLines: `output exceeded the ${limit} line limit (at least ${observed} lines). Use counts, narrower filters or a smaller page.`,
  };
  return `${status} Reason: ${details[metric]} Do not retry automatically. Check for side effects first.`;
}

/** Cordis plugin that limits high-risk commands and oversized tool output. */
export function apply(ctx, config = {}) {
  const options = resolveConfig(config);
  if (ctx.tools === undefined || typeof ctx.tools.guard !== 'function') {
    throw new TypeError('context-guard requires the injected tools service');
  }

  ctx.tools.guard(exec => {
    if (!options.preflight
      || (exec.name !== 'bash' && exec.name !== 'pwsh')
      || (options.tools !== undefined && !options.tools.has(exec.name))) return undefined;
    const command = exec.arguments?.command;
    const reason = preflight(command);
    return reason === undefined ? undefined : {
      reason: `Command was denied before execution and was not run: ${reason}`,
      info: { name: 'ContextGuardError', code: 'CONTEXT_GUARD_DENIED' },
    };
  });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    if (result.error?.info?.code === 'CONTEXT_GUARD_DENIED') return next();
    if (options.tools !== undefined && !options.tools.has(exec.name)) return next();
    const exceeded = measure(result.content, options);
    if (exceeded === undefined) return next();
    return {
      kind: 'block',
      feedback: [{ type: 'text', text: blockMessage(exceeded, result.isError) }],
      info: { name: 'ContextGuardError', code: 'CONTEXT_GUARD_BLOCKED' },
    };
  });
}

export default {
  name,
  inject,
  apply,
};
