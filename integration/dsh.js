/** Exercise the built DSH registry without a provider, credentials or user profile. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as guard from '../src/index.js';

const root = resolve(process.argv[2] ?? '../dsh', 'packages/core/tools/package.json');
const fromTools = createRequire(root);
const load = name => import(pathToFileURL(fromTools.resolve('@deepseek-ai/' + name)));
const { Context } = await load('cordis');
const { default: SystemPrompt } = await load('dsh-system-prompt');
const { default: Tools } = await load('dsh-tools');
const Native = await load('dsh-tool-executor-native');
const { executeToolFixture } = await load('dsh-tool-testkit');

const ctx = new Context();
try {
  await ctx.plugin(SystemPrompt, {});
  await ctx.plugin(Tools);
  await ctx.plugin(Native);
  const calls = [];
  const long = 'private-marker' + '字'.repeat(3000);
  ctx.tools.register({
    name: 'bash', description: 'Controlled shell output fixture',
    parameters: { type: 'object', properties: { command: { type: 'string' } } },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text }],
    },
    async execute(args) {
      calls.push(args.command);
      return args.command === 'pwd' ? 'ok' : long;
    },
  });
  const run = command => executeToolFixture(ctx, {
    name: 'bash', callId: 'call-' + calls.length, arguments: { command },
    signal: new AbortController().signal,
  });
  const plugin = await ctx.plugin(guard, {});
  const denied = await run('cat app.min.js');
  assert.equal(denied.error?.info?.code, 'CONTEXT_GUARD_DENIED');
  assert.deepEqual(calls, []);
  const query = "sed -n '42p' report.log";
  const blocked = await run(query);
  assert.equal(blocked.error?.info?.code, 'CONTEXT_GUARD_BLOCKED');
  assert.equal(blocked.isError, true);
  assert.doesNotMatch(JSON.stringify(blocked), /private-marker/);
  assert.equal((await run('pwd')).content[0].text, 'ok');
  assert.deepEqual(calls, [query, 'pwd']);
  await plugin.dispose();
  assert.equal((await run('cat app.min.js')).content[0].text, long);
  console.log('DSH registry passed: denied before execution, blocked without payload, allowed unchanged, unloaded.');
} finally {
  await ctx.fiber.dispose();
}
