import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureIgnored, newManifest, saveBundle } from '../src/bundle.js';
import { readState, updateRun } from '../src/bus.js';
import { normalizeTeam, runTeam } from '../src/team.js';
import { snapshotCommit } from '../src/worktree.js';
import { acceptanceCriteria, commitMessage, compareUrl, shipRun, subjectOf } from '../src/ship.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-agent.js', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/headagent.js', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });

function gitRepo({ identity = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'headagent-ship-test-')));
  const state = join(root, '.state');
  mkdirSync(state);
  process.env.FAKE_STATE = state;
  const agents = Object.fromEntries(['alpha', 'beta', 'gamma'].map((n) => [n, { command: [process.execPath, FAKE, n, '--model={model}', '{prompt}'], output: 'json:result' }]));
  saveBundle(root, { manifest: { ...newManifest(['agents']), agents }, context: '# Ship repo', rules: [] });
  ensureIgnored(root);
  writeFileSync(join(root, '.gitignore'), '.state/\n');
  writeFileSync(join(root, 'shared.txt'), 'line one\n');
  writeFileSync(join(root, 'keep.txt'), 'keep\n');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'core.autocrlf', 'false');
  git(root, 'config', 'commit.gpgsign', 'false');
  if (identity) { git(root, 'config', 'user.name', 'Ship Tester'); git(root, 'config', 'user.email', 'ship@test.local'); }
  git(root, 'add', '-A');
  git(root, ...(identity ? [] : ['-c', 'user.name=x', '-c', 'user.email=x@x']), 'commit', '-qm', 'init');
  const put = (f, v) => writeFileSync(join(state, f), typeof v === 'string' ? v : JSON.stringify(v));
  return { root, state, put };
}

const team = () => normalizeTeam({ lead: 'alpha@lead-model', members: ['builder=beta@fast-model', 'tests=gamma'] });
const status = (root) => git(root, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean);
const allFilesIn = (root, ref) => git(root, 'show', '--name-only', '--format=', ref).trim().split('\n').filter(Boolean).sort();
// The conversation file travels in every commit (see src/conversation.js); these tests look at the code.
const code = (files) => files.filter((f) => !f.startsWith('.headagent/conversations/'));
const filesIn = (root, ref) => code(allFilesIn(root, ref));

async function teamRun(root, put, { goal = 'Add a greeting module', tasks, brief = null } = {}) {
  put('plan.json', { tasks: tasks || [
    { id: 'a', title: 'Write the module', assignee: 'builder', mode: 'write', prompt: 'FAKE_WRITE greet.js export-hello' },
    { id: 'b', title: 'Write the test', assignee: 'tests', mode: 'write', dependsOn: ['a'], prompt: 'FAKE_WRITE greet.test.js test-hello' },
  ] });
  return runTeam(root, { goal, team: team(), rounds: 0, brief });
}

test('ship: a clean run becomes one commit on a new branch, and you are on it with a clean tree', async () => {
  const { root, put } = gitRepo();
  const res = await teamRun(root, put, { brief: '## Goal\nGreet.\n\n## Acceptance criteria\n- [ ] greet.js exports hello\n- [ ] it has a test\n\n## Out of scope\n- i18n' });
  assert.equal(res.status, 'approved');
  const run = readState(root).runs[res.runId];
  assert.ok(run.baseSnapshot && run.endSnapshot, 'snapshots recorded');
  assert.equal(run.leadVerdict, 'APPROVE');

  const out = shipRun(root, {});
  assert.equal(out.branch, 'headagent/add-a-greeting-module');
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD').trim(), out.branch, 'switched to the branch');
  assert.deepEqual(filesIn(root, 'HEAD'), ['greet.js', 'greet.test.js']);
  assert.ok(allFilesIn(root, 'HEAD').some((f) => /^\.headagent\/conversations\/.+\.md$/.test(f)), 'the conversation file goes with the change');
  assert.equal(git(root, 'rev-parse', 'HEAD^').trim(), git(root, 'rev-parse', 'main').trim(), 'branched from where we were');
  assert.deepEqual(status(root), [], 'clean tree');
  assert.equal(out.clean, true);
  assert.equal(out.pushed, false);

  const msg = git(root, 'log', '-1', '--format=%B');
  assert.match(msg, /^Add a greeting module\n\n/);
  assert.match(msg, /Acceptance criteria:\n- \[ \] greet\.js exports hello\n- \[ \] it has a test\n\n/);
  assert.doesNotMatch(msg, /i18n/);
  assert.match(msg, /Write the module — builder \(beta · fast-model\)/);
  assert.match(msg, /Lead: lead \(alpha · lead-model\), verdict APPROVE/);
  assert.match(msg, /cost \$0\.\d\d/);
  assert.match(msg, new RegExp(`Generated-by: headagent \\(${res.runId}\\)\\s*$`));
  assert.equal(git(root, 'log', '-1', '--format=%an <%ae>').trim(), 'Ship Tester <ship@test.local>', 'committed as the user');

  assert.equal(readState(root).runs[res.runId].shipped.branch, out.branch);
  assert.throws(() => shipRun(root, {}), /already shipped/);
});

test('ship: uncommitted work from before the run stays out of the commit and stays uncommitted', async () => {
  const { root, put } = gitRepo();
  writeFileSync(join(root, 'shared.txt'), 'line one\nmy own edit\n');
  writeFileSync(join(root, 'notes.txt'), 'my notes\n');
  git(root, 'add', 'notes.txt'); // staged before the run: stays staged
  const res = await teamRun(root, put);
  const out = shipRun(root, {});
  assert.deepEqual(filesIn(root, out.branch), ['greet.js', 'greet.test.js'], 'only the team\'s files');
  assert.equal(git(root, 'show', `${out.branch}:shared.txt`), 'line one\n', 'the user\'s edit is not in the commit');
  assert.deepEqual(status(root).sort(), ['A  notes.txt', ' M shared.txt'].sort(), 'the user\'s work is still there, staged as it was');
  assert.equal(readFileSync(join(root, 'shared.txt'), 'utf8'), 'line one\nmy own edit\n');
  assert.deepEqual(out.preexisting.sort(), ['notes.txt', 'shared.txt']);
  assert.equal(out.clean, false);
  assert.ok(res.runId);
});

test('ship: refuses when the team edited a file that already had uncommitted changes', async () => {
  const { root, put } = gitRepo();
  writeFileSync(join(root, 'shared.txt'), 'line one\nmy own edit\n');
  await teamRun(root, put, { tasks: [{ id: 'a', title: 'Rewrite shared', assignee: 'builder', mode: 'write', prompt: 'FAKE_WRITE shared.txt rewritten' }] });
  const branches = git(root, 'branch', '--format=%(refname:short)');
  assert.throws(() => shipRun(root, {}), /won't mix your work into the team's commit/);
  assert.equal(git(root, 'branch', '--format=%(refname:short)'), branches, 'no branch created');
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD').trim(), 'main');
  assert.equal(readFileSync(join(root, 'shared.txt'), 'utf8'), 'rewritten\n', 'working tree untouched');
});

test('ship: --stay keeps you on your branch with the changes uncommitted; names are checked', async () => {
  const { root, put } = gitRepo();
  const res = await teamRun(root, put, { goal: 'Tidy up', tasks: [{ id: 'a', title: 'Edit shared', assignee: 'builder', mode: 'write', prompt: 'FAKE_WRITE shared.txt edited' }] });
  // A file removed during the run is part of the team's change as well.
  const run = readState(root).runs[res.runId];
  assert.ok(run.endSnapshot);
  const before = status(root);
  const out = shipRun(root, { stay: true, branch: 'feature/tidy' });
  assert.equal(out.branch, 'feature/tidy');
  assert.equal(out.switched, false);
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD').trim(), 'main');
  assert.deepEqual(status(root), before, 'working tree and index as they were');
  assert.equal(git(root, 'show', 'feature/tidy:shared.txt'), 'edited\n');
  assert.deepEqual(filesIn(root, 'feature/tidy'), ['shared.txt']);
  assert.throws(() => shipRun(root, { force: true, branch: 'feature/tidy' }), /already exists/);
  assert.throws(() => shipRun(root, { force: true, branch: 'bad name..' }), /not a valid branch name/);
});

test('ship: a file the team deleted is deleted in the commit, and the tree is still clean afterwards', async () => {
  const { root, put } = gitRepo();
  const res = await teamRun(root, put, { goal: 'Drop keep.txt' });
  // The fake agent can only write files: delete one as if a member had, and record the run's end again.
  rmSync(join(root, 'keep.txt'));
  updateRun(root, res.runId, (r) => { r.endSnapshot = snapshotCommit(root); });
  const out = shipRun(root, {});
  assert.deepEqual(code(out.files).sort(), ['greet.js', 'greet.test.js', 'keep.txt']);
  assert.equal(git(root, 'show', '--name-status', '--format=', 'HEAD').split('\n').find((l) => l.endsWith('keep.txt')), 'D\tkeep.txt');
  assert.deepEqual(status(root), []);
});

test('ship: failed runs are refused unless forced; empty runs and missing identity are clear errors', async () => {
  const { root, put } = gitRepo({ identity: false });
  const res = await teamRun(root, put);
  updateRun(root, res.runId, (r) => { r.status = 'failed'; });
  assert.throws(() => shipRun(root, { runId: res.runId }), /ended "failed", not approved.*--force/);
  const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_NOSYSTEM };
  const empty = join(root, '.state', 'empty.gitconfig');
  writeFileSync(empty, '');
  process.env.GIT_CONFIG_GLOBAL = empty;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try {
    assert.throws(() => shipRun(root, { runId: res.runId, force: true }), /No git identity is configured/);
  } finally {
    if (saved.g === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.g;
    if (saved.s === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = saved.s;
  }
  git(root, 'config', 'user.name', 'Ship Tester'); git(root, 'config', 'user.email', 'ship@test.local');
  const out = shipRun(root, { runId: res.runId.slice(-12), force: true });
  assert.deepEqual(filesIn(root, out.branch), ['greet.js', 'greet.test.js']);
  assert.match(git(root, 'log', '-1', '--format=%B'), /Status: failed/);

  const ro = await teamRun(root, put, { goal: 'Just look', tasks: [{ id: 'r', title: 'Read', assignee: 'builder', mode: 'read', prompt: 'look around' }] });
  assert.throws(() => shipRun(root, { runId: ro.runId }), /changed no files/);
});

test('ship: pushes and opens a PR only when asked (local bare remote, stub gh)', async () => {
  const { root, put, state } = gitRepo();
  const bare = realpathSync(mkdtempSync(join(tmpdir(), 'headagent-ship-remote-')));
  git(bare, 'init', '-q', '--bare');
  git(root, 'remote', 'add', 'origin', bare);
  git(root, 'push', '-q', 'origin', 'main');
  const ghLog = join(state, 'gh.log');
  const ghStub = join(state, 'gh-stub.mjs');
  writeFileSync(ghStub, `import { appendFileSync, readFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(a) + '\\n');
if (a[0] === 'pr') { const f = a[a.indexOf('--body-file') + 1]; appendFileSync(${JSON.stringify(ghLog)}, 'BODY ' + JSON.stringify(readFileSync(f, 'utf8')) + '\\n'); console.log('https://github.example/o/r/pull/7'); }
`);
  const gh = [process.execPath, ghStub];

  await teamRun(root, put);
  const first = shipRun(root, { gh });
  assert.equal(first.pushed, false);
  assert.equal(git(bare, 'branch', '--list', 'headagent/*').trim(), '', 'nothing pushed without --push');
  assert.ok(!existsSync(ghLog), 'gh never called without --pr');

  git(root, 'checkout', '-q', 'main');
  await teamRun(root, put, { goal: 'Second change', tasks: [{ id: 'a', title: 'More', assignee: 'builder', mode: 'write', prompt: 'FAKE_WRITE more.txt yes' }] });
  const second = shipRun(root, { push: true, gh });
  assert.equal(second.pushed, true);
  assert.equal(git(bare, 'rev-parse', second.branch).trim(), second.commit, 'pushed for real');
  assert.equal(git(root, 'rev-parse', '--abbrev-ref', '@{upstream}').trim(), `origin/${second.branch}`, 'upstream set');
  assert.ok(!existsSync(ghLog), 'gh not called for a plain push');

  git(root, 'checkout', '-q', 'main');
  await teamRun(root, put, { goal: 'Third change', tasks: [{ id: 'a', title: 'Even more', assignee: 'builder', mode: 'write', prompt: 'FAKE_WRITE third.txt yes' }] });
  const third = shipRun(root, { pr: true, gh });
  assert.equal(third.pushed, true, '--pr implies push');
  assert.deepEqual(third.pr, { url: 'https://github.example/o/r/pull/7', draft: true });
  const calls = readFileSync(ghLog, 'utf8').trim().split('\n');
  const create = JSON.parse(calls.find((l) => l.startsWith('["pr"')));
  assert.deepEqual(create.slice(0, 7), ['pr', 'create', '--base', 'main', '--head', third.branch, '--title']);
  assert.equal(create[7], 'Third change');
  assert.ok(create.includes('--draft'), 'draft by default');
  const body = JSON.parse(calls.find((l) => l.startsWith('BODY ')).slice(5));
  assert.match(body, /## Tasks/);
  assert.match(body, /## Lead review/);
  assert.doesNotMatch(body, /## Results/);
  assert.doesNotMatch(body, /^---\ngoal:/);

  // Without gh: no PR, the compare URL instead (a local remote has none).
  git(root, 'checkout', '-q', 'main');
  await teamRun(root, put, { goal: 'Fourth change', tasks: [{ id: 'a', title: 'Last', assignee: 'builder', mode: 'write', prompt: 'FAKE_WRITE fourth.txt yes' }] });
  const fourth = shipRun(root, { pr: true, gh: ['headagent-no-such-gh-binary'] });
  assert.equal(fourth.pr, null);
  assert.equal(fourth.pushed, true);
  assert.match(fourth.notes.join(' '), /not installed/);
});

test('ship: CLI `headagent ship` ships the latest run and never pushes without the flag', async () => {
  const { root, put } = gitRepo();
  await teamRun(root, put, { goal: 'CLI shipped change' });
  const r = spawnSync(process.execPath, [BIN, 'ship', '--cwd', root], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', CI: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Committed 2 file\(s\) and the conversation notes to headagent\/cli-shipped-change/);
  assert.match(r.stdout, /You are on headagent\/cli-shipped-change now/);
  assert.doesNotMatch(r.stdout, /\x1b\[/, 'NO_COLOR respected');
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD').trim(), 'headagent/cli-shipped-change');
  const again = spawnSync(process.execPath, [BIN, 'ship', '--cwd', root], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', CI: '1' } });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already shipped/);
});

test('ship helpers: subject, acceptance criteria, compare URLs, message', () => {
  assert.equal(subjectOf('Short goal'), 'Short goal');
  const long = subjectOf('Make the importer tolerant of every malformed row we have seen in the wild, including BOMs and CRLF');
  assert.ok(long.length <= 72 && long.endsWith('…'), long);
  assert.deepEqual(acceptanceCriteria('**Acceptance criteria**\n- [ ] a\n- [ ] b\n**Out of scope**\n- c'), ['- [ ] a', '- [ ] b']);
  assert.deepEqual(acceptanceCriteria('Decisions: x\n- [ ] tests pass'), ['- [ ] tests pass']);
  assert.deepEqual(acceptanceCriteria(null), []);
  assert.equal(compareUrl('git@github.com:o/r.git', 'main', 'headagent/x'), 'https://github.com/o/r/compare/main...headagent/x?expand=1');
  assert.equal(compareUrl('https://github.com/o/r', 'dev', 'b'), 'https://github.com/o/r/compare/dev...b?expand=1');
  assert.equal(compareUrl('ssh://git@github.com/o/r.git', 'main', 'b'), 'https://github.com/o/r/compare/main...b?expand=1');
  assert.equal(compareUrl('/tmp/remote.git', 'main', 'b'), null);
  assert.match(compareUrl('git@gitlab.com:g/p.git', 'main', 'b'), /gitlab\.com\/g\/p\/-\/merge_requests\/new/);
  const { subject, message } = commitMessage({ id: 'R1', goal: 'Do it', status: 'approved', nodes: { lead: { name: 'lead', depth: 0, label: 'Claude Code' }, aud: { name: 'aud', auditor: true, label: 'Codex' } }, audit: { status: 'APPROVE' }, leadVerdict: 'APPROVE', tasks: [] });
  assert.equal(subject, 'Do it');
  assert.match(message, /Audit: aud \(Codex\), verdict APPROVE/);
  assert.match(message, /Generated-by: headagent \(R1\)\n$/);
});

test('ship over MCP: headagent_ship, and branch on headagent_team', async () => {
  const { root, put } = gitRepo();
  const { callTool } = await import('../src/mcp.js');
  put('plan.json', { tasks: [{ id: 'a', title: 'Write', assignee: 'beta', mode: 'write', prompt: 'FAKE_WRITE mcp.txt via-mcp' }] });
  const r = await callTool('headagent_team', { goal: 'MCP shipped change', lead: 'alpha', members: ['beta'], rounds: 0, branch: 'auto' }, { cwd: root });
  assert.match(r.content[0].text, /## Shipped to headagent\/mcp-shipped-change/);
  assert.match(r.content[0].text, /Not pushed\./);
  assert.deepEqual(filesIn(root, 'HEAD'), ['mcp.txt']);
  await assert.rejects(callTool('headagent_ship', {}, { cwd: root }), /already shipped/);
  await assert.rejects(callTool('headagent_ship', { force: true, branch: 'mcp/again' }, { cwd: root }), /already in headagent\/mcp-shipped-change: nothing to commit/);
  git(root, 'checkout', '-q', 'main');
  const forced = await callTool('headagent_ship', { force: true, stay: true, branch: 'mcp/again' }, { cwd: root });
  assert.match(forced.content[0].text, /Shipped to mcp\/again/);
  assert.match(forced.content[0].text, /Still on main/);
});
