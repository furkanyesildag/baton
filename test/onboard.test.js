import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { configPath, isFirstRun, loadConfig, saveConfig } from '../src/config.js';
import { checkAgent, onboarding, onboardingPanel, parseJsonc, parseVersion } from '../src/onboard.js';
import { agentPool } from '../src/start.js';
import { stripAnsi, theme, vlen } from '../src/theme.js';

/** checkAgent with stubbed commands and files: cmds maps "bin args" → result. */
function stub({ cmds = {}, files = {}, env = {}, installed = true, platform = 'linux' } = {}) {
  const calls = [];
  return {
    calls,
    opts: {
      env: { HEADAGENT_HOME: '/h', ...env },
      platform,
      onPath: () => installed,
      exec: async (bin, args) => {
        const key = `${bin} ${args.join(' ')}`;
        calls.push(key);
        if (args[0] === '--version' && !(key in cmds)) return { code: 0, stdout: `${bin} 1.2.3\n`, stderr: '' };
        return cmds[key] || { code: null, stdout: '', stderr: '', error: 'ENOENT' };
      },
      read: (p) => files[p.replaceAll('\\', '/')] ?? null,
      exists: (p) => p.replaceAll('\\', '/') in files,
    },
  };
}

test('readiness: Claude Code from the environment, `claude auth status`, or its credentials file', async () => {
  let s = stub({ env: { ANTHROPIC_API_KEY: 'sk' } });
  let r = await checkAgent('claude', s.opts);
  assert.equal(r.status, 'ready');
  assert.equal(r.version, '1.2.3');
  assert.ok(!s.calls.some((c) => c.includes('auth')), 'no status call needed with a key');

  s = stub({ cmds: { 'claude auth status --json': { code: 0, stdout: '{"loggedIn": true, "authMethod": "claude.ai", "subscriptionType": "max", "email": "a@b.c"}' } } });
  r = await checkAgent('claude', s.opts);
  assert.equal(r.status, 'ready');
  assert.equal(r.detail, 'Claude account · max');
  assert.ok(!JSON.stringify(r).includes('a@b.c'), 'never shows the account email');

  s = stub({ cmds: { 'claude auth status --json': { code: 1, stdout: '{"loggedIn": false}' } } });
  r = await checkAgent('claude', s.opts);
  assert.equal(r.status, 'signin');
  assert.equal(r.fix, 'claude auth login');

  s = stub({ cmds: { 'claude auth status --json': { code: 1, stdout: '', stderr: 'unknown command' } }, files: { '/h/.claude/.credentials.json': '{}' } });
  assert.equal((await checkAgent('claude', s.opts)).status, 'ready', 'older CLI: the credentials file');
  s = stub({ cmds: { 'claude auth status --json': { code: 1, stdout: '' } } });
  assert.equal((await checkAgent('claude', s.opts)).status, 'signin');
  assert.equal((await checkAgent('claude', stub({ platform: 'darwin' }).opts)).status, 'unknown', 'macOS keeps it in the keychain');
});

test('readiness: Codex from `codex login status`', async () => {
  let r = await checkAgent('codex', stub({ cmds: { 'codex login status': { code: 0, stdout: 'Logged in using ChatGPT\n' }, 'codex --version': { code: 0, stdout: 'codex-cli 0.175.0\n' } } }).opts);
  assert.deepEqual([r.status, r.version, r.detail], ['ready', '0.175.0', 'signed in with ChatGPT']);
  r = await checkAgent('codex', stub({ cmds: { 'codex login status': { code: 1, stdout: 'Not logged in\n' } } }).opts);
  assert.deepEqual([r.status, r.fix], ['signin', 'codex login']);
  r = await checkAgent('codex', stub({ cmds: { 'codex login status': { code: null, timedOut: true, stdout: '' } }, files: { '/h/.codex/auth.json': '{}' } }).opts);
  assert.equal(r.status, 'ready', 'no answer in time: auth.json decides');
});

test('readiness: Antigravity from `agy usage` (no model call), its log as the fallback', async () => {
  const ok = JSON.stringify({ status: 'SUCCESS', response: 'Gemini Models\tWeekly Limit Remaining\t82%\n', command: { data: { groups: [{ buckets: [{ window: 'weekly', remaining_fraction: 0.82 }] }] } } });
  let r = await checkAgent('antigravity', stub({ cmds: { 'agy usage --json': { code: 0, stdout: ok } } }).opts);
  assert.deepEqual([r.status, r.detail], ['ready', '82% of weekly quota left']);
  r = await checkAgent('antigravity', stub({ cmds: { 'agy usage --json': { code: 1, stdout: '', stderr: 'error getting token source: You are not logged into Antigravity.' } } }).opts);
  assert.deepEqual([r.status, r.fix], ['signin', 'agy  (then /login)']);
  const dir = '/h/.gemini/antigravity-cli';
  r = await checkAgent('antigravity', stub({ cmds: { 'agy usage --json': { code: null, timedOut: true, stdout: '' } }, files: { [dir]: '', [`${dir}/cli.log`]: 'I OAuth: authenticated successfully as x' } }).opts);
  assert.equal(r.status, 'ready');
  r = await checkAgent('antigravity', stub({ cmds: { 'agy usage --json': { code: null, timedOut: true, stdout: '' } }, files: { [dir]: '' } }).opts);
  assert.equal(r.status, 'unknown');
  r = await checkAgent('antigravity', stub({ cmds: { 'agy usage --json': { code: null, timedOut: true, stdout: '' } } }).opts);
  assert.equal(r.status, 'signin', 'never run on this machine');
});

test('readiness: OpenCode from its credentials, configured providers, or `opencode auth list`', async () => {
  let r = await checkAgent('opencode', stub({ files: { '/h/.local/share/opencode/auth.json': '{"opencode":{"type":"api","key":"k"}}' } }).opts);
  assert.deepEqual([r.status, r.detail], ['ready', '1 sign-in']);
  const jsonc = '{\n  // my local models\n  "provider": { "ollama": { "npm": "x", "options": { "baseURL": "http://127.0.0.1:11434/v1" } }, },\n  /* more */ "model": "ollama/q"\n}';
  r = await checkAgent('opencode', stub({ files: { '/h/.config/opencode/opencode.jsonc': jsonc } }).opts);
  assert.deepEqual([r.status, r.detail], ['ready', '1 configured provider'], 'local providers count');
  r = await checkAgent('opencode', stub({ cmds: { 'opencode auth list': { code: 0, stdout: '┌  Credentials\n│\n└  0 credentials\n' } } }).opts);
  assert.deepEqual([r.status, r.fix], ['signin', 'opencode auth login']);
  r = await checkAgent('opencode', stub({ cmds: { 'opencode auth list': { code: 0, stdout: '\x1b[0m└  2 credentials\n' } } }).opts);
  assert.equal(r.status, 'ready');
});

test('readiness: Gemini CLI only with an API key or a Cloud project; missing CLIs get the install command', async () => {
  assert.equal((await checkAgent('gemini', stub({ env: { GEMINI_API_KEY: 'k' } }).opts)).status, 'ready');
  const r = await checkAgent('gemini', stub().opts);
  assert.equal(r.status, 'signin');
  assert.match(r.fix, /GEMINI_API_KEY.*Antigravity/);
  const s = stub({ installed: false });
  const m = await checkAgent('codex', s.opts);
  assert.deepEqual([m.status, m.installed, m.fix], ['missing', false, 'npm install -g @openai/codex']);
  assert.equal(s.calls.length, 0, 'nothing is run for a CLI that is not there');
});

test('readiness helpers: versions and JSONC', () => {
  assert.equal(parseVersion('2.1.337 (Claude Code)\n'), '2.1.337');
  assert.equal(parseVersion('codex-cli 0.175.0'), '0.175.0');
  assert.equal(parseVersion('1.5.27'), '1.5.27');
  assert.deepEqual(parseJsonc('{"a": "x // not a comment", /* c */ "b": [1, 2,], // end\n}'), { a: 'x // not a comment', b: [1, 2] });
});

test('config: saved and loaded under HEADAGENT_HOME; first run until then', () => {
  const env = { HEADAGENT_HOME: mkdtempSync(join(tmpdir(), 'headagent-cfg-')) };
  assert.equal(configPath(env), join(env.HEADAGENT_HOME, '.config', 'headagent', 'config.json'));
  assert.ok(isFirstRun(env));
  assert.equal(loadConfig(env), null);
  saveConfig({ agents: ['claude', 'codex'], lead: { agent: 'claude' } }, env);
  saveConfig({ scan: { agents: { claude: 'ready' } } }, env);
  assert.ok(!isFirstRun(env), 'onboarding is skipped once a config exists');
  assert.deepEqual(loadConfig(env), { version: 1, agents: ['claude', 'codex'], lead: { agent: 'claude' }, scan: { agents: { claude: 'ready' } } });
});

test('start screen: saved agents first, the saved lead at the top, the rest hidden', () => {
  const agents = ['claude', 'codex', 'antigravity', 'gemini'].map((id) => ({ id, label: id }));
  const { pool, hidden } = agentPool(agents, { agents: ['claude', 'antigravity'], lead: { agent: 'antigravity' } });
  assert.deepEqual(pool.map((a) => a.id), ['antigravity', 'claude']);
  assert.deepEqual(hidden.map((a) => a.id), ['codex', 'gemini']);
  assert.deepEqual(agentPool(agents, null).pool.map((a) => a.id), ['claude', 'codex', 'antigravity', 'gemini']);
  assert.equal(agentPool(agents, { agents: ['opencode'] }).hidden.length, 0, 'saved agents that are gone: show everything');
});

const RESULTS = [
  { id: 'claude', label: 'Claude Code', installed: true, status: 'ready', version: '2.1.337' },
  { id: 'codex', label: 'Codex CLI', installed: true, status: 'signin', fix: 'codex login' },
  { id: 'antigravity', label: 'Antigravity', installed: true, status: 'ready', version: '1.5.27' },
  { id: 'opencode', label: 'OpenCode', installed: false, status: 'missing', fix: 'npm install -g opencode-ai' },
  { id: 'gemini', label: 'Gemini CLI', installed: false, status: 'missing', fix: 'npm install -g @google/gemini-cli' },
];

test('onboarding panel: what is ready, and the exact command for the rest', () => {
  const lines = onboardingPanel(theme('truecolor'), RESULTS, 80);
  const text = stripAnsi(lines.join('\n'));
  assert.match(text, /2 of 3 installed agents ready/);
  assert.match(text, /Codex CLI\s+codex login/);
  assert.match(text, /OpenCode\s+npm install -g opencode-ai/);
  assert.ok(!/Gemini CLI/.test(text), 'a missing Gemini CLI is not worth installing');
  assert.ok(lines.every((l) => vlen(l) <= 80));
});

test('onboarding: pick agents, a lead and its model, decline MCP; saved to the config', async () => {
  const env = { HEADAGENT_HOME: mkdtempSync(join(tmpdir(), 'headagent-onb-')) };
  const inp = new PassThrough(); const out = new PassThrough();
  let text = '';
  const answers = ['1,2', '2', '1', 'n'];
  let i = 0;
  out.on('data', (d) => {
    text += d;
    if (/(: |[Yy]\/[Nn] )$/.test(stripAnsi(String(d))) && i < answers.length) setTimeout(() => inp.write(`${answers[i++]}\n`), 5);
  });
  let wired = false;
  const cfg = await onboarding({
    results: RESULTS, env, io: { inp, out },
    models: async () => ({ antigravity: [{ id: 'gemini-4-high', label: 'Gemini 4 (High)' }] }),
    setupFn: () => { wired = true; return { results: [] }; },
  });
  // Ready ones come first: 1 = Claude Code, 2 = Antigravity; the lead is the second of those.
  assert.deepEqual(cfg.agents, ['claude', 'antigravity']);
  assert.deepEqual(cfg.lead, { agent: 'antigravity', model: 'gemini-4-high' });
  assert.equal(cfg.scan.agents.codex, 'signin');
  assert.ok(!wired, 'MCP declined');
  assert.ok(existsSync(configPath(env)));
  assert.deepEqual(JSON.parse(readFileSync(configPath(env), 'utf8')).agents, ['claude', 'antigravity']);
  assert.match(stripAnsi(text), /headagent onboard/);
});
