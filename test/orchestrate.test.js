import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { newManifest, saveBundle } from '../src/bundle.js';
import { claimTask, completeTask, createTask, inbox, listTasks, readLog, send } from '../src/bus.js';
import { defaultChain, delegate, fanout, parseChain, relay, verdictOf, work } from '../src/orchestrate.js';
import { getRunner, resolveWindowsCommand, runAgent } from '../src/runners.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-agent.js', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/headagent.js', import.meta.url));

/** A repo whose .headagent/headagent.json maps agent names to the fake CLI. */
function team(names = ['alpha', 'beta', 'gamma']) {
  const root = mkdtempSync(join(tmpdir(), 'headagent-team-'));
  const state = join(root, '.state');
  mkdirSync(state);
  process.env.FAKE_STATE = state;
  const agents = Object.fromEntries(names.map((n) => [n, { command: [process.execPath, FAKE, n, '{prompt}'], output: 'json:result' }]));
  saveBundle(root, { manifest: { ...newManifest(['agents']), agents }, context: '# Team repo', rules: [] });
  const calls = () => (existsSync(join(state, 'calls.log')) ? readFileSync(join(state, 'calls.log'), 'utf8').trim().split('\n').map((l) => l.split('|')) : []);
  return { root, calls };
}

test('built-in runners use each CLI\'s headless flags', () => {
  const ctx = { tmp: join('/tmp', 'x') };
  assert.deepEqual(getRunner('claude').args('P', 'write', ctx).slice(0, 7), ['-p', 'P', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits']);
  assert.match(getRunner('claude').args('P', 'write', ctx)[8], /Bash\(npm test:\*\),.*Bash\(git diff:\*\)/);
  assert.ok(!getRunner('claude').args('P', 'write', ctx)[8].includes('Bash(rm'));
  assert.deepEqual(getRunner('claude').args('P', 'read', ctx).slice(5, 9), ['--permission-mode', 'default', '--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit']);
  const readAllow = getRunner('claude').args('P', 'read', ctx)[10];
  assert.match(readAllow, /^Bash\(git status:\*\),Bash\(git diff:\*\),Bash\(git log:\*\),Bash\(git show:\*\),/);
  assert.match(readAllow, /Bash\(cat:\*\).*mcp__headagent$/, 'plain inspection and the team\'s own tools');
  assert.doesNotMatch(readAllow, /npm test/, 'read mode runs no tests');
  const extra = { agents: { claude: { args: { write: ['--allowedTools', 'Bash(npm test:*)'] } }, codex: { args: ['-m', 'o4'] } } };
  assert.deepEqual(getRunner('claude', extra).args('P', 'write', ctx).slice(-2), ['--allowedTools', 'Bash(npm test:*)']);
  assert.match(getRunner('claude', extra).args('P', 'read', ctx).at(-1), /git show/);
  assert.deepEqual(getRunner('codex', extra).args('P', 'read', ctx).slice(-3), ['-m', 'o4', 'P'], 'prompt stays last');
  assert.deepEqual(getRunner('codex').args('P', 'read', ctx), ['exec', '--skip-git-repo-check', '--json', '--sandbox', 'read-only', '--output-last-message', join('/tmp', 'x', 'last-message.txt'), 'P']);
  assert.ok(getRunner('codex').args('P', 'write', ctx).includes('workspace-write'));
  assert.ok(getRunner('codex').args('P', 'yolo', ctx).includes('--dangerously-bypass-approvals-and-sandbox'));
  const agy = getRunner('antigravity').args('P', 'write', ctx);
  assert.deepEqual(agy.slice(0, 6), ['-p', 'P', '--output-format', 'stream-json', '--mode', 'accept-edits']);
  assert.equal(agy[6], '--settings');
  assert.ok(JSON.parse(agy[7]).permissions.allow.includes('command(npm test)'), 'write may run tests');
  assert.ok(!JSON.parse(getRunner('antigravity').args('P', 'read', ctx)[7]).permissions.allow.includes('command(npm test)'), 'read may not');
  assert.ok(!getRunner('antigravity').args('P', 'yolo', ctx).includes('--settings'));
  const empty = getRunner('antigravity').parse('{"status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"Bash"}]}');
  assert.equal(empty.isError, true, 'an empty answer is not a success');
  assert.match(empty.output, /needed Bash, which headless mode denied/);
  assert.equal(getRunner('antigravity').bin, 'agy');
  assert.deepEqual(getRunner('gemini').args('P', 'write', ctx).slice(-2), ['--approval-mode', 'auto_edit']);
  assert.equal(getRunner('claude').parse('{"result":"hi","is_error":false,"session_id":"s"}').output, 'hi');
  assert.equal(getRunner('antigravity').parse('banner\n{"response":"ok"}').output, 'ok');
  assert.throws(() => getRunner('nope'), /Unknown agent/);
});

test('runAgent: success, child env, missing binary, failure, timeout, depth guard', async () => {
  const savedDepth = process.env.HEADAGENT_DEPTH;
  process.env.HEADAGENT_DEPTH = '0';
  try {
  const { root } = team();
  const manifest = JSON.parse(readFileSync(join(root, '.headagent/headagent.json'), 'utf8'));
  const ok = await runAgent('alpha', 'hello', { cwd: root, manifest });
  assert.equal(ok.ok, true);
  assert.equal(ok.output, 'alpha did it (depth 1)');

  const missing = await runAgent('x', 'hi', { cwd: root, manifest: { agents: { x: { command: ['definitely-not-a-real-agent-cli', '{prompt}'] } } } });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /not installed/);

  const failed = await runAgent('alpha', 'PLEASE_FAIL', { cwd: root, manifest });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /boom/);

  const hung = await runAgent('alpha', 'PLEASE_HANG', { cwd: root, manifest, timeoutMs: 500 });
  assert.equal(hung.ok, false);
  assert.match(hung.error, /Timed out/);

  process.env.HEADAGENT_DEPTH = '2';
  try {
    const deep = await runAgent('alpha', 'hi', { cwd: root, manifest });
    assert.match(deep.error, /nesting depth/);
  } finally { process.env.HEADAGENT_DEPTH = '0'; }
  } finally { if (savedDepth === undefined) delete process.env.HEADAGENT_DEPTH; else process.env.HEADAGENT_DEPTH = savedDepth; }
});

test('delegate + fanout log to the bus and run in parallel', async () => {
  const { root, calls } = team();
  const r = await delegate(root, { agent: 'beta', task: 'Write tests', mode: 'write', from: 'alpha' });
  assert.equal(r.ok, true);
  const log = readLog(root);
  assert.deepEqual(log.map((m) => [m.from, m.to, m.kind]), [['alpha', 'beta', 'task'], ['beta', 'alpha', 'result']]);
  const t0 = Date.now();
  const rs = await fanout(root, { agents: ['alpha', 'beta', 'gamma'], task: 'Review' });
  assert.deepEqual(rs.map((x) => x.ok), [true, true, true]);
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(calls().filter((c) => c[1] === 'gamma').length, 1, 'child gets HEADAGENT_AGENT');
});

test('relay: plan → implement → review(CHANGES) → fix → review(APPROVE)', async () => {
  const { root, calls } = team();
  const res = await relay(root, { goal: 'Add a /health endpoint', chain: parseChain('alpha:plan,beta:implement,gamma:review'), rounds: 2 });
  assert.equal(res.status, 'approved');
  assert.deepEqual(res.steps.map((s) => `${s.agent}:${s.role}`), ['alpha:plan', 'beta:implement', 'gamma:review', 'beta:fix', 'gamma:review']);
  assert.deepEqual(res.steps.map((s) => s.verdict).filter(Boolean), ['CHANGES', 'APPROVE']);
  assert.match(res.steps[1].output, /saw relay log/, 'later steps see earlier output');
  assert.deepEqual(calls().map((c) => c[3]), ['planner', 'implementer', 'reviewer', 'implementer addressing review feedback', 'reviewer']);
  assert.ok(existsSync(res.report));
  assert.match(readFileSync(res.report, 'utf8'), /status: approved/);
  assert.match(readFileSync(join(root, '.headagent/.gitignore'), 'utf8'), /runs\//);
});

test('relay stops on a failed step; verdict parsing; chain parsing', async () => {
  const { root } = team();
  const res = await relay(root, { goal: 'PLEASE_FAIL', chain: parseChain('alpha:plan,beta:implement') });
  assert.equal(res.status, 'failed');
  assert.equal(res.steps.length, 1);
  assert.equal(verdictOf('blah\nVERDICT: approve'), 'APPROVE');
  assert.equal(verdictOf('no verdict'), null);
  assert.throws(() => parseChain('alpha:dance'), /Unknown role/);
  assert.deepEqual(parseChain('codex'), [{ agent: 'codex', role: 'implement' }]);
  const saved = process.env.PATH;
  process.env.PATH = '';
  try { assert.throws(() => defaultChain(mkdtempSync(join(tmpdir(), 'headagent-empty-'))), /No agent CLIs/); } finally { process.env.PATH = saved; }
});

test('bus: direct + broadcast messages, per-agent cursors', () => {
  const { root } = team();
  send(root, { from: 'claude', to: 'codex', text: 'I am refactoring auth.ts, stay out' });
  send(root, { from: 'antigravity', to: '*', text: 'UI done' });
  send(root, { from: 'codex', to: 'claude', text: 'ack' });
  assert.deepEqual(inbox(root, 'codex').map((m) => m.text), ['I am refactoring auth.ts, stay out', 'UI done']);
  assert.deepEqual(inbox(root, 'codex'), [], 'cursor advanced');
  assert.deepEqual(inbox(root, 'claude', { peek: true }).map((m) => m.from), ['antigravity', 'codex']);
  assert.equal(inbox(root, 'claude').length, 2, 'peek did not advance');
  assert.throws(() => send(root, { from: 'x', to: 'y', text: ' ' }), /empty/);
});

test('task board: assignment, dependencies, claim order, completion notifies creator', () => {
  const { root } = team();
  const t1 = createTask(root, { title: 'Design schema', assignee: 'claude', from: 'lead' });
  const t2 = createTask(root, { title: 'Implement API', assignee: 'codex', dependsOn: [t1.id], from: 'lead' });
  createTask(root, { title: 'Anyone: update docs', from: 'lead' });
  assert.equal(claimTask(root, 'codex')?.title, 'Anyone: update docs', 'blocked task skipped, unassigned taken');
  assert.throws(() => claimTask(root, 'codex', t2.id), /waiting on T1/);
  assert.throws(() => claimTask(root, 'codex', t1.id), /assigned to claude/);
  assert.equal(claimTask(root, 'claude').id, 'T1');
  completeTask(root, 'claude', 'T1', { result: 'users(id, email)' });
  assert.equal(claimTask(root, 'codex').id, 'T2');
  assert.equal(claimTask(root, 'codex'), null);
  assert.ok(inbox(root, 'lead').some((m) => m.kind === 'result' && /T1 done by claude/.test(m.text)));
  assert.deepEqual(listTasks(root).map((t) => t.status), ['done', 'claimed', 'claimed']);
});

test('worker executes assigned tasks with dependency results as context', async () => {
  const { root } = team();
  createTask(root, { title: 'Step one', assignee: 'alpha', from: 'lead' });
  createTask(root, { title: 'Step two', assignee: 'alpha', dependsOn: ['T1'], from: 'lead' });
  createTask(root, { title: 'Not mine', assignee: 'beta', from: 'lead' });
  const done = await work(root, { agent: 'alpha' });
  assert.deepEqual(done.map((t) => [t.id, t.status]), [['T1', 'done'], ['T2', 'done']]);
  assert.match(listTasks(root)[0].result, /alpha did it/);
  assert.equal(listTasks(root)[2].status, 'open');
});

test('bus lock holds under concurrent writers (separate processes)', async () => {
  const { root } = team();
  const script = `import('${new URL('../src/bus.js', import.meta.url).href}').then(({ send }) => { for (let i = 0; i < 40; i++) send(process.argv[1], { from: process.argv[2], to: '*', text: 'm' + i }); })`;
  await Promise.all(['p1', 'p2', 'p3'].map((who) => new Promise((res, rej) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', script, root, who], { stdio: 'inherit' });
    p.on('close', (c) => (c === 0 ? res() : rej(new Error(`exit ${c}`))));
  })));
  const seqs = readLog(root).map((m) => m.seq);
  assert.equal(seqs.length, 120);
  assert.equal(new Set(seqs).size, 120);
});

function mcp(cwd, messages, env = {}) {
  return new Promise((resolve, reject) => {
    const clean = { ...process.env };
    for (const k of Object.keys(clean)) if (k.startsWith('HEADAGENT_')) delete clean[k];
    const p = spawn(process.execPath, [BIN, 'mcp'], { cwd, env: { ...clean, ...env } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    p.on('close', () => resolve(Object.fromEntries(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.id !== undefined).map((r) => [r.id, r]))));
    for (const m of messages) p.stdin.write(JSON.stringify(m) + '\n');
    p.stdin.end();
  });
}
const init = (name) => ({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } } });
const call = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const txt = (r) => r.result.content[0].text;

test('MCP: Claude and Codex talk over the bus, assign tasks, and delegate', async () => {
  const { root } = team();
  const claude = await mcp(root, [
    init('claude-code'),
    call(1, 'headagent_agents'),
    call(2, 'headagent_send', { to: 'codex', text: 'Can you take the API?' }),
    call(3, 'headagent_task_create', { title: 'Implement API', assignee: 'codex', description: 'REST, with tests' }),
    call(4, 'headagent_delegate', { agent: 'alpha', task: 'Summarize the repo' }),
    call(5, 'headagent_delegate', { agent: 'alpha', task: 'x', mode: 'yolo' }),
  ]);
  assert.match(txt(claude[1]), /You are \*\*claude\*\*/);
  assert.match(txt(claude[2]), /Sent #1 to codex/);
  assert.match(txt(claude[3]), /Created T1 for codex/);
  assert.match(txt(claude[4]), /alpha — done/);
  assert.match(txt(claude[4]), /alpha did it \(depth 1\)/);
  assert.equal(claude[5].result.isError, true);
  assert.match(txt(claude[5]), /yolo" is disabled/);

  const codex = await mcp(root, [
    init('codex-mcp-client'),
    call(1, 'headagent_inbox'),
    call(2, 'headagent_task_claim'),
    call(3, 'headagent_task_complete', { id: 'T1', result: 'Implemented /api with 12 tests' }),
    call(4, 'headagent_send', { to: 'claude', text: 'Done, see T1' }),
  ]);
  assert.match(txt(codex[1]), /claude → codex.*\n.*Can you take the API\?/);
  assert.match(txt(codex[2]), /You claimed \*\*T1: Implement API\*\*/);
  assert.match(txt(codex[3]), /T1 marked done/);

  const back = await mcp(root, [init('claude-code'), call(1, 'headagent_inbox', { wait_seconds: 2 }), call(2, 'headagent_task_list'), call(3, 'headagent_agents')]);
  assert.match(txt(back[1]), /T1 done by codex/);
  assert.match(txt(back[1]), /Done, see T1/);
  assert.match(txt(back[2]), /\*\*T1\*\* \[done\] Implement API · codex/);
  assert.match(txt(back[3]), /- codex — online/);
});

test('MCP: inbox long-poll wakes up when another agent writes', async () => {
  const { root } = team();
  setTimeout(() => send(root, { from: 'antigravity', to: 'claude', text: 'ping' }), 700);
  const t0 = Date.now();
  const r = await mcp(root, [init('claude-code'), call(1, 'headagent_inbox', { wait_seconds: 10 })]);
  assert.match(txt(r[1]), /ping/);
  assert.ok(Date.now() - t0 < 6000);
});

test('CLI: task add / work / tasks / relay end-to-end', async () => {
  const { root } = team();
  const run = (...a) => new Promise((res) => {
    const p = spawn(process.execPath, [BIN, ...a], { cwd: root, env: { ...process.env, NO_COLOR: '1' } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => res({ code, out }));
  });
  assert.match((await run('task', 'add', 'Write docs', '--to', 'beta')).out, /T1 posted for beta/);
  assert.match((await run('work', '--as', 'beta')).out, /1 task\(s\) processed/);
  assert.match((await run('tasks')).out, /T1\s+done\s+Write docs · beta/);
  const relayOut = await run('relay', 'Ship it', '--chain', 'alpha:plan,beta:implement,gamma:review', '--rounds', '1');
  assert.equal(relayOut.code, 0, relayOut.out);
  assert.match(relayOut.out, /Result: approved/);
  assert.match((await run('log', '--limit', '3')).out, /gamma → human result/);
});

test('Windows: npm .cmd shims run via node (no shell), .exe directly, unknown batch via shell', () => {
  const files = {
    'C:\\npm\\claude.cmd': '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n',
    'C:\\bin\\agy.exe': '',
    'C:\\bin\\legacy.bat': '@echo off\r\nsomething %*',
  };
  const opts = { path: 'C:\\bin;C:\\npm', exists: (f) => f.replace(/\//g, '\\') in files, read: (f) => files[f.replace(/\//g, '\\')] };
  const c = resolveWindowsCommand('claude', ['-p', 'line1\nline2'], opts);
  assert.equal(c.command, process.execPath);
  assert.match(c.args[0].replace(/\\/g, '/'), /npm\/node_modules\/@anthropic-ai\/claude-code\/cli\.js$/);
  assert.deepEqual(c.args.slice(1), ['-p', 'line1\nline2'], 'multi-line prompt passed intact');
  assert.ok(!c.shell);
  const a = resolveWindowsCommand('agy', ['-p', 'x'], opts);
  assert.match(a.command, /agy\.exe$/);
  assert.ok(!a.shell);
  const l = resolveWindowsCommand('legacy', ['say "hi"\nnow'], opts);
  assert.equal(l.shell, true);
  assert.deepEqual(l.args, ['"say ""hi"" now"']);
  assert.equal(resolveWindowsCommand('missing', [], opts), null);
});
