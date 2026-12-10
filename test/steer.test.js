import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { newManifest, saveBundle } from '../src/bundle.js';
import { latestRun, postSteer, readLog, sleep, updateRun } from '../src/bus.js';
import { RUNNERS, activityOf, getRunner, resumePromptFor, runAgent, runSteerable, sessionOf, steerMarker, steerPrompt } from '../src/runners.js';
import { normalizeTeam, runTeam } from '../src/team.js';
import { dashKey, liveDashboard, renderDashboard, renderDetail, reviseTarget, snapshot, steerTarget, stripAnsi } from '../src/tui.js';
import { EventEmitter } from 'node:events';
import { TOOLS, callTool } from '../src/mcp.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-agent.js', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/headagent.js', import.meta.url));
process.env.HEADAGENT_STEER_POLL_MS = '100';

test('resume flags per runner', () => {
  const ctx = (o = {}) => ({ tmp: join(tmpdir(), 'x'), model: 'm1', ...o });
  const claude = RUNNERS.claude.args('P', 'write', ctx({ resume: 'S1' }));
  assert.deepEqual(claude.slice(0, 4), ['-p', 'P', '--resume', 'S1']);
  assert.ok(!RUNNERS.claude.args('P', 'write', ctx()).includes('--resume'));

  const codex = RUNNERS.codex.args('P', 'write', ctx({ resume: 'T1' }));
  assert.deepEqual(codex.slice(-3), ['resume', 'T1', 'P'], 'codex exec [options] resume <id> <prompt>');
  assert.ok(codex.indexOf('--sandbox') < codex.indexOf('resume'), 'resume takes no --sandbox: options go before it');
  assert.ok(codex.indexOf('--output-last-message') < codex.indexOf('resume'));
  const codexExtra = getRunner('codex', { agents: { codex: { args: ['--foo'] } } }).args('P', 'write', ctx({ resume: 'T1' }));
  assert.deepEqual(codexExtra.slice(-4), ['--foo', 'resume', 'T1', 'P'], 'per-repo flags stay before resume');
  assert.deepEqual(getRunner('codex', { agents: { codex: { args: ['--foo'] } } }).args('P', 'write', ctx()).slice(-2), ['--foo', 'P']);

  const agy = RUNNERS.antigravity.args('P', 'write', ctx({ resume: 'C1' }));
  assert.deepEqual(agy.slice(0, 4), ['-p', 'P', '--conversation', 'C1']);

  const oc = RUNNERS.opencode.args('P', 'write', ctx({ resume: 'ses_1' }));
  assert.deepEqual(oc.slice(0, 5), ['run', '--format', 'json', '--session', 'ses_1']);
  assert.equal(oc.at(-1), 'P');

  for (const id of ['claude', 'codex', 'antigravity', 'opencode']) assert.equal(RUNNERS[id].resumable, true, id);
  assert.ok(!RUNNERS.gemini.resumable, 'gemini restarts instead');

  const custom = getRunner('x', { agents: { x: { command: ['x', '{prompt}'], resume: ['x', '--resume={session}', '{prompt}'] } } });
  assert.equal(custom.resumable, true);
  assert.deepEqual(custom.args('P', 'read', { resume: 'abc' }), ['--resume=abc', 'P']);
  assert.deepEqual(custom.args('P', 'read', {}), ['P']);
  assert.equal(getRunner('y', { agents: { y: { command: ['y', '{prompt}'] } } }).resumable, false);
});

test('session ids from each CLI\'s streamed events', () => {
  assert.equal(sessionOf('claude', { type: 'system', subtype: 'init', session_id: 'c-1' }), 'c-1');
  assert.equal(sessionOf('claude', { type: 'assistant', message: {} }), null);
  assert.equal(sessionOf('codex', { type: 'thread.started', thread_id: 't-1' }), 't-1');
  assert.equal(sessionOf('codex', { type: 'turn.started' }), null);
  assert.equal(sessionOf('antigravity', { event: 'init', conversation_id: 'a-1', init: {} }), 'a-1');
  assert.equal(sessionOf('antigravity', { event: 'step_update', step_update: { conversation_id: 'a-2' } }), 'a-2');
  assert.equal(sessionOf('opencode', { type: 'step_start', sessionID: 'ses_9', part: {} }), 'ses_9');
  assert.equal(sessionOf('mycli', { session_id: 'z' }), 'z', 'custom: the usual keys');
  const custom = getRunner('k', { agents: { k: { command: ['k'], session: 'sid' } } });
  assert.equal(sessionOf('k', { sid: 'q' }, custom), 'q');
});

test('runAgent reports the session while the CLI runs, and a signal stops it', async () => {
  const script = 'process.stdout.write(JSON.stringify({type:"system",subtype:"init",session_id:"live-1"})+"\\n"); setTimeout(()=>{}, 20000)';
  const manifest = { agents: { slow: { command: [process.execPath, '-e', script, '{prompt}'], output: 'json:result' } } };
  const ac = new AbortController();
  let seenAt = 0;
  const t0 = Date.now();
  const r = await runAgent('slow', 'hi', { manifest, signal: ac.signal, onSession: (id) => { seenAt = Date.now(); assert.equal(id, 'live-1'); ac.abort(); } });
  assert.ok(seenAt > 0, 'onSession called before the run ended');
  assert.equal(r.stopped, true);
  assert.equal(r.ok, false);
  assert.equal(r.session, 'live-1');
  assert.ok(Date.now() - t0 < 10000, 'stopped promptly');
});

test('claude: a stream stopped before its result keeps the session and the tokens so far', () => {
  const lines = [
    { type: 'system', subtype: 'init', session_id: 's-1' },
    { type: 'assistant', session_id: 's-1', message: { id: 'm1', content: [{ type: 'text', text: 'Working on it' }], usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 3 } } },
    { type: 'assistant', session_id: 's-1', message: { id: 'm1', content: [{ type: 'tool_use', name: 'Read', input: {} }], usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 3 } } },
  ].map((l) => JSON.stringify(l)).join('\n');
  const p = RUNNERS.claude.parse(lines);
  assert.equal(p.session, 's-1');
  assert.equal(p.isError, true);
  assert.equal(p.output, 'Working on it');
  assert.deepEqual(p.usage, { costUsd: undefined, inputTokens: 15, outputTokens: 3 }, 'one message counted once');
  assert.equal(RUNNERS.claude.parse('{"type":"result","result":"done","session_id":"s"}').output, 'done');
});

test('steering prompts and the activity marker', () => {
  const r = resumePromptFor([{ from: 'human', text: 'also add a summary' }]);
  assert.match(r, /Message from human while you were working: also add a summary/);
  assert.match(r, /continue the task; you were in the middle of it/);
  const s = steerPrompt('ORIGINAL', [{ from: 'lead', text: 'use tabs' }], ['edit a.js']);
  assert.match(s, /^ORIGINAL/);
  assert.match(s, /- lead: use tabs/);
  assert.match(s, /- edit a\.js/);
  const log = `{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"a.js"}}]}}\n${steerMarker({ from: 'human', text: 'also B' })}`;
  assert.deepEqual(activityOf('claude', log), ['read a.js', '✉ human: also B']);
  assert.deepEqual(activityOf('gemini', steerMarker({ from: 'human', text: 'x' })), ['✉ human: x'], 'shown for every CLI');
});

test('runSteerable: several steers resume the same session; usage adds up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'headagent-steerable-'));
  const manifest = { agents: { f: { command: [process.execPath, FAKE, 'f', '{prompt}'], resume: [process.execPath, FAKE, 'f', '--resume={session}', '{prompt}'], output: 'json:result' } } };
  const queue = [];
  const seen = [];
  const t0 = Date.now();
  setTimeout(() => queue.push({ from: 'human', text: 'first FAKE_SLOW 1500' }), 500);
  setTimeout(() => queue.push({ from: 'lead', text: 'second' }), 1300);
  const r = await runSteerable('f', 'task FAKE_SLOW 8000', { cwd: dir, manifest }, {
    pollMs: 50, nextSteers: () => queue.splice(0), onSteer: (e) => seen.push(e),
  });
  assert.ok(Date.now() - t0 < 7000, 'the slow first run was cut short');
  assert.equal(r.ok, true);
  assert.match(r.output, /^resumed fake-f-\d+ with: lead: second$/);
  assert.deepEqual(r.steers.map((s) => [s.from, s.how]), [['human', 'resume'], ['lead', 'resume']]);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].session, seen[1].session, 'the same session both times');
  assert.ok(Math.abs(r.usage.costUsd - 0.01) < 1e-9, 'only finished segments report cost here');
});

test('runSteerable: a CLI without resume restarts with the message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'headagent-steerable-'));
  const manifest = { agents: { g: { command: [process.execPath, FAKE, 'g', '{prompt}'], output: 'json:result' } } };
  const queue = [];
  setTimeout(() => queue.push({ from: 'human', text: 'use tabs' }), 400);
  const r = await runSteerable('g', 'task FAKE_SLOW 8000', { cwd: dir, manifest }, { pollMs: 50, nextSteers: () => queue.splice(0) });
  assert.equal(r.ok, true);
  assert.equal(r.output, 'restarted with steering: human: use tabs');
  assert.equal(r.steers[0].how, 'restart');
});

test('dashboard: m on a working agent opens a message line; Enter sends, Esc cancels', () => {
  const run = {
    id: 'r1', goal: 'G', status: 'running', started: new Date().toISOString(), ended: null, round: 1, rounds: 1, costUsd: 0,
    nodes: {
      lead: { name: 'lead', agent: 'claude', label: 'Claude Code', depth: 0, parent: null, last: true, prefix: '', status: 'supervising', mode: 'read' },
      builder: { name: 'builder', agent: 'codex', label: 'Codex CLI', depth: 1, parent: 'lead', last: true, prefix: '', status: 'working', mode: 'write' },
    },
    order: ['lead', 'builder'],
    tasks: [{ id: 'T1', key: 't1', title: 'Build', assignee: 'builder', status: 'running', mode: 'write', dependsOn: [], startedAt: new Date().toISOString(), log: 'T1-builder.log',
      steers: [{ from: 'human', text: 'also add a summary', at: new Date().toISOString(), how: 'resume' }] }],
  };
  const snap = { run, root: '/x', messages: [{ seq: 1, ts: new Date().toISOString(), from: 'human', to: 'builder', kind: 'steer', text: 'also add a summary' }] };
  assert.equal(steerTarget(snap, { type: 'node', id: 'lead' }), null, 'a supervising lead is not at work');
  assert.deepEqual(steerTarget(snap, { type: 'node', id: 'builder' }), { to: 'builder', task: 'T1' });
  assert.deepEqual(steerTarget(snap, { type: 'task', id: 'T1' }), { to: 'builder', task: 'T1' });
  assert.equal(steerTarget({ ...snap, run: { ...run, ended: new Date().toISOString() } }, { type: 'node', id: 'builder' }), null);

  const target = steerTarget(snap, { type: 'node', id: 'builder' });
  let s = dashKey({ view: 'main', selected: 1, scroll: 0 }, 'm', 3, 1, target);
  assert.deepEqual(s.compose, { to: 'builder', task: 'T1', text: '' });
  for (const k of ['h', 'i', 'q', '\u007f', '!']) s = dashKey(s, k, 3, 1, target);
  assert.equal(s.compose.text, 'hi!', 'q is text while writing; backspace deletes');
  assert.ok(!s.quit);
  const frame = stripAnsi(renderDashboard(snap, { width: 120, height: 30, color: false, selected: 1, interactive: true, steer: true, compose: s.compose }));
  assert.match(frame.split('\n').at(-1), /✉ to builder on T1 › hi!/);
  s = dashKey(s, '\r', 3, 1, target);
  assert.deepEqual(s.send, { to: 'builder', task: 'T1', text: 'hi!' });
  assert.equal(s.compose, null);
  s = dashKey(s, 'm', 3, 1, target);
  s = dashKey(s, 'pasted\ntext\r', 3, 1, target);
  assert.equal(s.send.text, 'pasted text', 'a paste keeps going until its final Enter');
  s = dashKey(dashKey(s, 'm', 3, 1, target), '\u001b', 3, 1, target);
  assert.equal(s.compose, null);
  assert.ok(!s.send && !s.quit, 'Esc cancels without quitting');
  assert.equal(dashKey({ view: 'main', selected: 0 }, 'm', 3, 1, null).compose, undefined, 'nobody to message: m does nothing');

  const bar = stripAnsi(renderDashboard(snap, { width: 120, height: 30, color: false, selected: 1, interactive: true, steer: true })).split('\n').at(-1);
  assert.match(bar, /m message/);
  assert.doesNotMatch(stripAnsi(renderDashboard(snap, { width: 120, height: 30, color: false, selected: 0, interactive: true, steer: true })).split('\n').at(-1), /m message/);
  const detail = stripAnsi(renderDetail(snap, { type: 'task', id: 'T1' }, { color: false, width: 100, height: 40, steer: true }));
  assert.match(detail, /Steering/);
  assert.match(detail, /✉ human: also add a summary/);
  assert.match(detail, /m message/);
  const activity = stripAnsi(renderDetail(snap, { type: 'task', id: 'T1' }, { color: false, width: 100, height: 40, tab: 1, readLog: () => steerMarker({ from: 'human', text: 'also add a summary' }) }));
  assert.match(activity, /✉ human: also add a summary/);
});

function repo(extraAgents = {}) {
  const root = mkdtempSync(join(tmpdir(), 'headagent-steer-'));
  const state = join(root, '.state');
  mkdirSync(state);
  process.env.FAKE_STATE = state;
  const agent = (n, resume = true) => ({
    command: [process.execPath, FAKE, n, '{prompt}'],
    ...(resume ? { resume: [process.execPath, FAKE, n, '--resume={session}', '{prompt}'] } : {}),
    output: 'json:result',
  });
  const agents = { alpha: agent('alpha'), beta: agent('beta'), gamma: agent('gamma', false), ...extraAgents };
  saveBundle(root, { manifest: { ...newManifest(['agents']), agents }, context: '# Steer repo', rules: [] });
  return { root, state, put: (f, v) => writeFileSync(join(state, f), typeof v === 'string' ? v : JSON.stringify(v)) };
}

async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(50);
  }
}

test('team run: steer a member mid-task (CLI command), twice; it resumes the same session and records it', async () => {
  const { root, state, put } = repo();
  put('plan.json', { tasks: [{ id: 't1', title: 'Write notes', assignee: 'builder', mode: 'write', prompt: 'Write notes.md slowly. FAKE_SLOW 8000' }] });
  const team = normalizeTeam({ lead: 'alpha', members: ['builder=beta'] });
  const t0 = Date.now();
  const job = runTeam(root, { goal: 'Notes', team, rounds: 0 });
  await until(() => latestRun(root)?.nodes?.builder?.status === 'working');
  await sleep(300);
  const cli = spawnSync(process.execPath, [BIN, 'steer', 'builder', 'also add a summary FAKE_SLOW 1500'], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /→ builder on T1/);
  await until(() => latestRun(root)?.tasks?.[0]?.steers?.length === 1);
  await sleep(300);
  postSteer(root, { to: 'builder', text: 'and a title', from: 'lead' });
  const res = await job;
  assert.ok(Date.now() - t0 < 14000, 'the 8s first run was cut short');

  const t = res.tasks[0];
  assert.equal(t.status, 'done');
  assert.match(t.result, /^resumed fake-beta-\d+ with: lead: and a title$/);
  assert.deepEqual(t.steers.map((s) => [s.from, s.text, s.how]), [['human', 'also add a summary FAKE_SLOW 1500', 'resume'], ['lead', 'and a title', 'resume']]);
  const sessions = readFileSync(join(state, 'sessions.log'), 'utf8').trim().split('\n').map((l) => l.split('|')).filter((l) => l[0] === 'builder');
  assert.deepEqual(sessions.map((l) => l[2]), ['new', 'resume', 'resume']);
  assert.equal(new Set(sessions.map((l) => l[1])).size, 1, 'one session throughout');

  const run = latestRun(root);
  assert.equal(run.tasks[0].steers.length, 2);
  assert.equal(run.nodes.builder.steers.length, 2);
  const log = readFileSync(join(root, '.headagent', 'runs', res.runId, run.tasks[0].log), 'utf8');
  assert.deepEqual(activityOf('beta', log), ['✉ human: also add a summary FAKE_SLOW 1500', '✉ lead: and a title'], 'markers in the same task log');
  assert.equal((log.match(/"type":"system"/g) || []).length, 3, 'every segment appends to the same log');
  const msgs = readLog(root);
  assert.equal(msgs.filter((m) => m.kind === 'steer').length, 2);
  assert.ok(msgs.some((m) => m.kind === 'status' && /Steered builder on T1: stopped it and resumed its session/.test(m.text)));
});

test('team run: a member whose CLI cannot resume is restarted with the message; the lead can be steered while it plans', async () => {
  const { root, put } = repo();
  put('plan.json', { tasks: [{ id: 't1', title: 'Write notes', assignee: 'tester', mode: 'write', prompt: 'Slow. FAKE_SLOW 8000' }] });
  const team = normalizeTeam({ lead: 'alpha', members: ['tester=gamma'] });
  const job = runTeam(root, { goal: 'Steer the restart', team, rounds: 0 });
  await until(() => latestRun(root)?.nodes?.tester?.status === 'working');
  await sleep(300);
  const r = postSteer(root, { to: 'tester', text: 'use tabs' });
  assert.equal(r.busy, true);
  assert.equal(r.task.id, 'T1');
  const res = await job;
  assert.equal(res.tasks[0].result, 'restarted with steering: human: use tabs');
  assert.equal(res.tasks[0].steers[0].how, 'restart');

  // The lead while it plans: its resumed answer is what parsePlan sees.
  const b = repo();
  b.put('plan.json', { tasks: [{ id: 't1', title: 'Do', assignee: 'builder', mode: 'write', prompt: 'Do.' }] });
  const job2 = runTeam(b.root, { goal: 'Plan slowly FAKE_SLOW 3000', team: normalizeTeam({ lead: 'alpha', members: ['builder=beta'] }), rounds: 0 });
  await until(() => latestRun(b.root)?.nodes?.lead?.status === 'planning');
  await sleep(300);
  // Through the MCP tool, as a lead agent chatting with the user would.
  assert.ok(TOOLS.some((t) => t.name === 'headagent_steer'));
  const viaMcp = await callTool('headagent_steer', { agent: 'lead', message: 'keep it to one task' }, { cwd: b.root });
  assert.match(viaMcp.content[0].text, /^Steer #\d+ posted for lead in run .*: it will be stopped/);
  const res2 = await job2;
  const run = latestRun(b.root);
  assert.equal(run.nodes.lead.steers[0].text, 'keep it to one task');
  assert.match(res2.tasks[0].prompt, /resumed fake-alpha-\d+ with: \S+: keep it to one task/, 'no plan in the resumed answer: the goal goes to one member with the lead\'s notes');
  await assert.rejects(callTool('headagent_steer', { agent: 'lead', message: 'x' }, { cwd: b.root }), /has ended/);
});

test('headagent steer: errors without a run or for an unknown agent; warns when the agent is idle', async () => {
  const { root, put } = repo();
  const run = (args) => spawnSync(process.execPath, [BIN, 'steer', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  assert.match(run(['builder', 'x']).stderr, /No team run found/);
  put('plan.json', { tasks: [{ id: 't1', title: 'Quick', assignee: 'builder', mode: 'write', prompt: 'Quick.' }] });
  const job = runTeam(root, { goal: 'Plan slowly FAKE_SLOW 2500', team: normalizeTeam({ lead: 'alpha', members: ['builder=beta'] }), rounds: 0 });
  await until(() => latestRun(root)?.nodes?.lead?.status === 'planning');
  assert.match(run(['nobody', 'x']).stderr, /No agent "nobody"/);
  const idle = run(['builder', 'hello']);
  assert.equal(idle.status, 0);
  assert.match(idle.stdout, /builder is idle right now/);
  await job;
  assert.match(run(['builder', 'x']).stderr, /has ended/);
  assert.ok(existsSync(join(root, '.headagent')));
});

test('live dashboard: pick a working member, press m, type, Enter posts the steer to the bus', async () => {
  const { root } = repo();
  const now = new Date().toISOString();
  updateRun(root, 'live-1', (r) => Object.assign(r, {
    kind: 'team', goal: 'G', status: 'running', started: now, ended: null, round: 1, rounds: 1, costUsd: 0,
    nodes: {
      lead: { name: 'lead', agent: 'alpha', label: 'alpha', depth: 0, parent: null, last: true, prefix: '', status: 'supervising', mode: 'read' },
      builder: { name: 'builder', agent: 'beta', label: 'beta', depth: 1, parent: 'lead', last: true, prefix: '', status: 'working', mode: 'write' },
    },
    order: ['lead', 'builder'],
    tasks: [{ id: 'T1', key: 't1', title: 'Build', assignee: 'builder', status: 'running', mode: 'write', dependsOn: [], startedAt: now }],
  }));
  const input = new EventEmitter();
  Object.assign(input, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  let screen = '';
  const out = { columns: 120, rows: 30, write: (s) => { screen = s; } };
  const ac = new AbortController();
  const live = liveDashboard(() => snapshot(root, { runId: 'live-1' }), { out, input, interval: 20, signal: ac.signal, steer: true });
  await sleep(60);
  for (const k of ['\u001b[B', '\u001b[B']) input.emit('data', k);
  assert.match(stripAnsi(screen), /m message/);
  input.emit('data', 'm');
  input.emit('data', 'add a summary');
  assert.match(stripAnsi(screen), /✉ to builder on T1 › add a summary/);
  input.emit('data', '\r');
  assert.match(stripAnsi(screen), /sent to builder/);
  ac.abort();
  await live;
  const m = readLog(root).find((x) => x.kind === 'steer');
  assert.deepEqual([m.from, m.to, m.text, m.data], ['human', 'builder', 'add a summary', { run: 'live-1', task: 'T1' }]);
});

test('runSteerable: a revise steer re-queues instead of resuming', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'headagent-steerable-'));
  const manifest = { agents: { f: { command: [process.execPath, FAKE, 'f', '{prompt}'], resume: [process.execPath, FAKE, 'f', '--resume={session}', '{prompt}'], output: 'json:result' } } };
  const queue = [];
  const seen = [];
  const t0 = Date.now();
  setTimeout(() => queue.push({ seq: 42, from: 'human', text: 'also add a summary', data: { revise: true } }), 400);
  const r = await runSteerable('f', 'task FAKE_SLOW 8000', { cwd: dir, manifest }, {
    pollMs: 50, nextSteers: () => queue.splice(0), onSteer: (e) => seen.push(e),
  });
  assert.ok(Date.now() - t0 < 7000, 'the slow first run was cut short');
  assert.equal(r.requeued, true);
  assert.deepEqual(r.requeuedSeqs, [42]);
  assert.deepEqual(r.steers.map((s) => [s.from, s.how, s.revise]), [['human', 'revise', true]]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].how, 'revise');
  assert.ok(!/^resumed fake-f-/.test(String(r.output)), 'the CLI was stopped, not resumed');
});

test('postSteer: revise finds the non-running task and marks the message', () => {
  const { root } = repo();
  const now = new Date().toISOString();
  updateRun(root, 'rev-1', (r) => Object.assign(r, {
    kind: 'team', goal: 'G', status: 'running', started: now, ended: null, round: 1, rounds: 1, costUsd: 0,
    nodes: { builder: { name: 'builder', agent: 'beta', label: 'beta', depth: 1, parent: 'lead', last: true, prefix: '', status: 'done', mode: 'write' } },
    order: ['builder'],
    tasks: [{ id: 'T1', key: 't1', title: 'Build', assignee: 'builder', status: 'done', mode: 'write', dependsOn: [], startedAt: now }],
  }));
  const r = postSteer(root, { to: 'builder', text: 'also add a summary', revise: true });
  assert.equal(r.revise, true);
  assert.equal(r.task.id, 'T1', 'a done task is still re-revisable');
  const msg = readLog(root).find((m) => m.kind === 'steer' && m.text === 'also add a summary');
  assert.equal(msg.data.revise, true);
  assert.equal(msg.data.task, 'T1');
  const r2 = postSteer(root, { to: 'builder', text: 'hello?' });
  assert.equal(r2.task, null, 'a plain steer finds no task when the agent is not busy');
  assert.equal(r2.busy, false);
});

test('dashboard: r on a done task composes a revise line; Enter sends it with revise: true', () => {
  const run = {
    id: 'r1', goal: 'G', status: 'running', started: new Date().toISOString(), ended: null, round: 1, rounds: 1, costUsd: 0,
    nodes: {
      lead: { name: 'lead', agent: 'claude', label: 'Claude Code', depth: 0, parent: null, last: true, prefix: '', status: 'supervising', mode: 'read' },
      builder: { name: 'builder', agent: 'codex', label: 'Codex CLI', depth: 1, parent: 'lead', last: true, prefix: '', status: 'done', mode: 'write' },
    },
    order: ['lead', 'builder'],
    tasks: [{ id: 'T1', key: 't1', title: 'Build', assignee: 'builder', status: 'done', mode: 'write', dependsOn: [], startedAt: new Date().toISOString() }],
  };
  const snap = { run, root: '/x', messages: [] };
  assert.deepEqual(reviseTarget(snap, { type: 'node', id: 'builder' }), { to: 'builder', task: 'T1' });
  assert.deepEqual(reviseTarget(snap, { type: 'task', id: 'T1' }), { to: 'builder', task: 'T1' });
  assert.equal(reviseTarget({ ...snap, run: { ...run, ended: new Date().toISOString() } }, { type: 'node', id: 'builder' }), null);
  const revise = reviseTarget(snap, { type: 'node', id: 'builder' });
  let s = dashKey({ view: 'main', selected: 1, scroll: 0 }, 'r', 2, 1, null, revise);
  assert.deepEqual(s.compose, { to: 'builder', task: 'T1', text: '', revise: true });
  for (const k of ['a', 's', 'k']) s = dashKey(s, k, 2, 1, null, revise);
  s = dashKey(s, '\r', 2, 1, null, revise);
  assert.deepEqual(s.send, { to: 'builder', task: 'T1', text: 'ask', revise: true });
  assert.equal(s.compose, null);
  const bar = stripAnsi(renderDashboard(snap, { width: 120, height: 30, color: false, selected: 1, interactive: true, steer: true, compose: { to: 'builder', task: 'T1', text: 'ask', revise: true } })).split('\n').at(-1);
  assert.match(bar, /↺ revise builder on T1 › ask/);
});

test('team run: a revise steer re-queues the task and re-runs it', async () => {
  const { root, put } = repo();
  put('plan.json', { tasks: [{ id: 't1', title: 'Write notes', assignee: 'builder', mode: 'write', prompt: 'Write notes. FAKE_SLOW 6000' }] });
  const team = normalizeTeam({ lead: 'alpha', members: ['builder=beta'] });
  const job = runTeam(root, { goal: 'Notes', team, rounds: 0 });
  await until(() => latestRun(root)?.nodes?.builder?.status === 'working');
  await sleep(300);
  postSteer(root, { to: 'builder', text: 'also add a summary', revise: true });
  const res = await job;
  assert.equal(res.tasks[0].status, 'done', 'the re-run finished');
  assert.equal(res.tasks[0].requeues, 1);
  assert.ok(res.tasks[0].steers.some((s) => s.revise), 'the revise steer is recorded');
  assert.match(res.tasks[0].prompt, /<revision>/, 'the revision note is added to the prompt');
});

test('headagent steer --revise: re-queues the task', async () => {
  const { root, put } = repo();
  put('plan.json', { tasks: [{ id: 't1', title: 'Quick', assignee: 'builder', mode: 'write', prompt: 'Quick. FAKE_SLOW 6000' }] });
  const job = runTeam(root, { goal: 'Quick', team: normalizeTeam({ lead: 'alpha', members: ['builder=beta'] }), rounds: 0 });
  await until(() => latestRun(root)?.nodes?.builder?.status === 'working');
  await sleep(300);
  const out = spawnSync(process.execPath, [BIN, 'steer', 'builder', 'also add a summary', '--revise'], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /re-queued|re-queue/i);
  const res = await job;
  assert.ok(res.tasks[0].requeues >= 1, 'the task was re-queued and re-run');
});
test('after a run, the dashboard offers c (ask for changes) and m (talk to the picked agent)', async () => {
  const { chatTarget, followUpTarget, dashKey: key } = await import('../src/tui.js');
  const run = { id: 'r', kind: 'team', ended: 'x', status: 'approved', order: ['auditor', 'lead', 'api'], nodes: { auditor: { name: 'auditor', agent: 'codex', label: 'Codex CLI', depth: 0, parent: null, last: true, prefix: '', status: 'done', auditor: true }, lead: { name: 'lead', agent: 'claude', label: 'Claude Code', depth: 0, parent: null, last: true, prefix: '', status: 'done' }, api: { name: 'api', agent: 'codex', label: 'Codex CLI', depth: 1, parent: 'lead', last: true, prefix: '', status: 'done' } }, tasks: [{ id: 'T1', title: 'Build', assignee: 'api', status: 'done', mode: 'write', dependsOn: [] }], started: new Date().toISOString(), round: 1, rounds: 1, costUsd: 0 };
  const snap = { run, root: '/r', messages: [], leases: [] };
  assert.deepEqual(chatTarget(snap, null), { to: 'lead', chat: true }, 'nothing picked: the lead');
  assert.deepEqual(chatTarget(snap, { type: 'node', id: 'api' }), { to: 'api', chat: true });
  assert.deepEqual(chatTarget(snap, { type: 'task', id: 'T1' }), { to: 'api', task: 'T1', chat: true });
  assert.deepEqual(followUpTarget(snap), { to: 'lead', followUp: true });
  assert.equal(chatTarget({ run: { ...run, ended: null }, root: '/r' }, null), null, 'not while it runs');
  assert.equal(followUpTarget({ ...snap, demo: true }), null, 'never in the demo');
  let s = key({ view: 'main', selected: -1 }, 'c', 3, 1, null, null, chatTarget(snap, null), followUpTarget(snap));
  assert.equal(s.compose.followUp, true);
  for (const ch of 'use padStart') s = key(s, ch, 3);
  s = key(s, '\r', 3);
  assert.deepEqual(s.send, { to: 'lead', task: undefined, text: 'use padStart', followUp: true });
  s = key({ view: 'main', selected: 2 }, 'm', 3, 1, null, null, { to: 'api', task: 'T1', chat: true }, null);
  assert.deepEqual(s.compose, { to: 'api', task: 'T1', text: '', chat: true });
  const frame = stripAnsi(renderDashboard(snap, { width: 120, height: 30, interactive: true, steer: true, quitLabel: 'back' }));
  assert.match(frame, /c ask for changes/);
  assert.match(frame, /m talk to lead/);
  assert.match(frame, /q back/);
});
