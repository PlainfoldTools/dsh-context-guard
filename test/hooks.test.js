import test from 'node:test';
import assert from 'node:assert/strict';
import plugin, { apply, inject, name } from '../src/index.js';

function setup(config) {
  let guard;
  let postExecute;
  const ctx = {
    get() {}, tools: { register() {}, guard(value) { guard = value; } },
    on(event, listener) {
      if (event === 'agent/pre-step') return;
      postExecute = listener;
    },
  };
  apply(ctx, config);
  return { guard, postExecute };
}

test('exports the Cordis plugin descriptor', () => {
  assert.equal(plugin.name, 'context-guard');
  assert.deepEqual(plugin.inject, ['tools']);
  assert.equal(plugin.name, name);
  assert.equal(plugin.inject, inject);
  assert.equal(plugin.apply, apply);
});

test('preflight denies recognized risky commands before execution', () => {
  const { guard } = setup();
  const denial = guard({ name: 'bash', arguments: { command: 'git log --all' } });
  assert.match(denial.reason, /not run/i);
  assert.equal(denial.info.code, 'CONTEXT_GUARD_DENIED');
});

test('preflight can be disabled and tools can be allowlisted', () => {
  const disabled = setup({ preflight: false });
  assert.equal(disabled.guard({ name: 'bash', arguments: { command: 'git log' } }), undefined);

  const allowlisted = setup({ tools: ['bash'], preflight: true });
  assert.ok(allowlisted.guard({ name: 'bash', arguments: { command: 'git log' } }));
  assert.ok(setup().guard({ name: 'pwsh', arguments: { command: 'Get-Content file.jsonl' } }));
  assert.equal(setup().guard({ name: 'other', arguments: { command: 'git log' } }), undefined);
});

test('oversized output blocks without exposing tool content when storage is unavailable', async () => {
  const { postExecute } = setup({ maxBytes: 4 });
  let delegated = false;
  const decision = await postExecute(
    { name: 'shell' },
    { content: [{ type: 'text', text: 'secret-output' }] },
    async () => { delegated = true; return { kind: 'accept' }; },
  );
  assert.equal(decision.kind, 'block');
  assert.equal(decision.info.code, 'CONTEXT_GUARD_BLOCKED');
  assert.match(decision.feedback[0].text, /Tool ran/i);
  assert.match(decision.feedback[0].text, /missing session/i);
  assert.match(decision.feedback[0].text, /Do not retry/i);
  assert.doesNotMatch(decision.feedback[0].text, /secret-output/);
  assert.equal(delegated, true);
});

test('in-limit output delegates and returns the downstream decision unchanged', async () => {
  const { postExecute } = setup();
  const expected = { kind: 'accept', content: [{ type: 'text', text: 'ok' }] };
  let seenExec;
  let seenResult;
  const actual = await postExecute(
    { name: 'shell' },
    { content: [{ type: 'text', text: 'ok' }] },
    async () => { seenExec = true; seenResult = true; return expected; },
  );
  assert.equal(actual, expected);
  assert.ok(seenExec && seenResult);
});

test('tool allowlist applies to output measurement too', async () => {
  const { postExecute } = setup({ tools: ['shell'], maxBytes: 1 });
  const expected = { kind: 'accept' };
  const actual = await postExecute(
    { name: 'other' },
    { content: [{ type: 'text', text: 'long output' }] },
    async () => expected,
  );
  assert.equal(actual, expected);
});

test('does not reblock a preflight denial during post-execute', async () => {
  const { postExecute } = setup({ maxBytes: 1 });
  const expected = { kind: 'accept' };
  const actual = await postExecute(
    { name: 'bash' },
    { isError: true, error: { info: { code: 'CONTEXT_GUARD_DENIED' } }, content: [{ type: 'text', text: 'denied' }] },
    async () => expected,
  );
  assert.equal(actual, expected);
});

test('rejects unknown keys and invalid option values before registering hooks', () => {
  for (const config of [
    { surprise: true },
    { preflight: 'yes' },
    { maxBytes: 0 },
    { maxLines: 1.5 },
    { tools: ['shell', 'shell'] },
    { tools: [''] },
  ]) {
    let registered = false;
    assert.throws(() => apply({
      tools: { guard() { registered = true; } },
      on() { registered = true; },
    }, config));
    assert.equal(registered, false);
  }
});

test('oversized failure text never claims that the tool ran', async () => {
  const { postExecute } = setup({ maxLines: 1 });
  const decision = await postExecute({ name: 'grep' }, {
    isError: true, content: [{ type: 'text', text: 'private\nstack' }],
  }, async () => ({ kind: 'accept' }));
  assert.match(decision.feedback[0].text, /may have been attempted/);
  assert.doesNotMatch(decision.feedback[0].text, /private|stack/);
});
