import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { opencodePermission, RUNNERS, runAgent } from '../src/runners.js';
import { parseAgentSpec } from '../src/spec.js';

const oc = RUNNERS.opencode;

test('opencode runner: headless flags, model, per-mode permissions', () => {
  assert.deepEqual(oc.args('do it', 'read', { model: 'opencode/deepseek-v4.1-flash-free' }),
    ['run', '--format', 'json', '--model', 'opencode/deepseek-v4.1-flash-free', 'do it']);
  assert.deepEqual(oc.args('do it', 'yolo', {}), ['run', '--format', 'json', '--auto', 'do it']);
  for (const mode of ['read', 'check', 'write']) assert.ok(!oc.args('x', mode, {}).includes('--auto'), `${mode}: approvals are rejected, not granted`);

  const perm = (mode) => JSON.parse(oc.env(mode).OPENCODE_PERMISSION);
  assert.equal(perm('read').edit, 'deny');
  assert.equal(perm('read').bash['*'], 'deny');
  assert.equal(perm('read').bash['git diff*'], 'allow');
  assert.equal(perm('read').bash['npm test*'], undefined, 'read may not run tests');
  assert.equal(perm('check').edit, 'deny');
  assert.equal(perm('check').bash['npm test*'], 'allow', 'check may run tests');
  assert.equal(perm('write').edit, 'allow');
  assert.equal(perm('write').bash['rm*'], undefined);
  assert.deepEqual(oc.env('yolo'), {});
  assert.deepEqual(perm('check'), opencodePermission('check'));
});

test('opencode runner: parses JSON events, sums usage, reports errors', () => {
  const ev = (o) => JSON.stringify({ timestamp: 1, sessionID: 'ses_1', ...o });
  const out = [
    ev({ type: 'step_start', part: {} }),
    ev({ type: 'tool_use', part: { tool: 'read', state: { status: 'completed' } } }),
    ev({ type: 'step_finish', part: { cost: 0.002, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 50, write: 0 } } } }),
    ev({ type: 'text', part: { text: '  Done: added sub().  ' } }),
    ev({ type: 'step_finish', part: { cost: 0.001, tokens: { input: 10, output: 2 } } }),
  ].join('\n');
  const r = oc.parse(out);
  assert.equal(r.output, 'Done: added sub().');
  assert.equal(r.session, 'ses_1');
  assert.equal(r.isError, false);
  assert.deepEqual(r.usage, { costUsd: 0.003, inputTokens: 160, outputTokens: 27 });

  const bad = oc.parse(ev({ type: 'error', error: { name: 'APIError', data: { message: 'This API key has expired.' } } }));
  assert.equal(bad.isError, true);
  assert.match(bad.output, /expired/);
  assert.equal(bad.usage, undefined);
});

test('agent specs keep Ollama-style model tags out of the role', () => {
  assert.deepEqual(parseAgentSpec('opencode@ollama/qwen2.5-coder:14b'), { name: undefined, agent: 'opencode', model: 'ollama/qwen2.5-coder:14b', role: undefined });
  assert.deepEqual(parseAgentSpec('w=opencode@ollama/qwen2.5-coder:14b:tests'), { name: 'w', agent: 'opencode', model: 'ollama/qwen2.5-coder:14b', role: 'tests' });
  assert.deepEqual(parseAgentSpec('opencode@ollama/x:latest'), { name: undefined, agent: 'opencode', model: 'ollama/x:latest', role: undefined });
  assert.deepEqual(parseAgentSpec('opencode@opencode/deepseek-v4.1-flash-free:reviewer').role, 'reviewer');
});

test('child agents get PWD set to their working directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'headagent-pwd-'));
  const manifest = { agents: { pwd: { command: [process.execPath, '-e', 'process.stdout.write(process.env.PWD)', '{prompt}'] } } };
  const r = await runAgent('pwd', 'x', { cwd: dir, manifest });
  assert.equal(r.output, resolve(dir));
});

test('setup wires OpenCode in opencode.json, and leaves a commented opencode.jsonc alone', async () => {
  const home = mkdtempSync(join(tmpdir(), 'headagent-home-'));
  process.env.HEADAGENT_HOME = home;
  const prevXdg = process.env.XDG_CONFIG_HOME;
  delete process.env.XDG_CONFIG_HOME;
  const dir = join(home, '.config', 'opencode');
  mkdirSync(dir, { recursive: true });
  try {
    const { setup } = await import('../src/setup.js');
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ theme: 'x', mcp: { other: { type: 'local', command: ['x'] } } }));
    assert.equal(setup({ only: ['opencode'] }).results[0].status, 'added');
    const cfg = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
    assert.equal(cfg.theme, 'x');
    assert.ok(cfg.mcp.other);
    assert.equal(cfg.mcp.headagent.type, 'local');
    assert.equal(cfg.mcp.headagent.command.at(-1), 'mcp');
    assert.equal(setup({ only: ['opencode'] }).results[0].status, 'ok');

    const home2 = mkdtempSync(join(tmpdir(), 'headagent-home-'));
    process.env.HEADAGENT_HOME = home2;
    mkdirSync(join(home2, '.config', 'opencode'), { recursive: true });
    const jsonc = '{\n  // my models\n  "provider": {}\n}\n';
    writeFileSync(join(home2, '.config', 'opencode', 'opencode.jsonc'), jsonc);
    const r = setup({ only: ['opencode'] }).results[0];
    assert.equal(r.status, 'error');
    assert.match(r.detail, /"headagent": \{"type":"local"/);
    assert.equal(readFileSync(join(home2, '.config', 'opencode', 'opencode.jsonc'), 'utf8'), jsonc, 'jsonc untouched');
  } finally {
    delete process.env.HEADAGENT_HOME;
    if (prevXdg !== undefined) process.env.XDG_CONFIG_HOME = prevXdg;
  }
});

test('doctor spots a blocked Codex sandbox (bubblewrap without user namespaces)', async () => {
  const { codexSandboxProblem } = await import('../src/setup.js');
  assert.equal(codexSandboxProblem({ platform: 'darwin' }), null);
  const blocked = () => ({ status: 1, stderr: 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n' });
  const fine = () => ({ status: 0, stderr: '' });
  const r = codexSandboxProblem({ platform: 'linux', probe: blocked });
  if (r) { // only when codex is on PATH in this environment
    assert.match(r.detail, /RTM_NEWADDR/);
    assert.match(r.fix, /apparmor/i);
  }
  assert.equal(codexSandboxProblem({ platform: 'linux', probe: fine }), null);
});

test('codex runner: reads --json events for the answer, session and token usage', () => {
  const codex = RUNNERS.codex;
  const out = [
    { type: 'thread.started', thread_id: 'th_1' },
    { type: 'item.completed', item: { type: 'agent_message', text: 'Added mul().' } },
    { type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 40, reasoning_output_tokens: 10 } },
  ].map((e) => JSON.stringify(e)).join('\n');
  const r = codex.parse(out, {});
  assert.equal(r.output, 'Added mul().');
  assert.equal(r.session, 'th_1');
  assert.deepEqual(r.usage, { costUsd: undefined, inputTokens: 1000, outputTokens: 50 });
  const bad = codex.parse(JSON.stringify({ type: 'turn.failed', error: { message: 'usage limit reached' } }), {});
  assert.equal(bad.isError, true);
  assert.match(bad.output, /usage limit/);
});
