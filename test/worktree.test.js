import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { newManifest, saveBundle } from '../src/bundle.js';
import { normalizeTeam, runTeam } from '../src/team.js';
import { applyPatch, createWorktree, removeWorktree, snapshotCommit, worktreePatch } from '../src/worktree.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-agent.js', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

function gitRepo(names = ['alpha', 'beta', 'gamma', 'delta']) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'headagent-wt-test-')));
  const state = join(root, '.state');
  mkdirSync(state);
  process.env.FAKE_STATE = state;
  const agents = Object.fromEntries(names.map((n) => [n, { command: [process.execPath, FAKE, n, '--model={model}', '{prompt}'], output: 'json:result' }]));
  saveBundle(root, { manifest: { ...newManifest(['agents']), agents }, context: '# Team repo', rules: [] });
  writeFileSync(join(root, '.gitignore'), '.state/\nnode_modules/\n');
  writeFileSync(join(root, 'shared.txt'), 'line one\n');
  git(root, 'init', '-q');
  git(root, 'config', 'core.autocrlf', 'false'); // Windows runners default to CRLF checkouts
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'init');
  const lines = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('|')) : []);
  return { root, spans: () => lines('spans.log'), cwds: () => lines('cwd.log'), put: (f, v) => writeFileSync(join(state, f), JSON.stringify(v)) };
}

test('worktree helpers: snapshot keeps uncommitted work, patch comes back, user index untouched', () => {
  const { root } = gitRepo();
  writeFileSync(join(root, 'shared.txt'), 'line one\nuncommitted\n');
  writeFileSync(join(root, 'new.txt'), 'untracked\n');
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'node_modules', 'dep.js'), 'x');
  const statusBefore = git(root, 'status', '--porcelain');

  const wt = createWorktree(root, 'helper');
  assert.equal(readFileSync(join(wt.path, 'shared.txt'), 'utf8'), 'line one\nuncommitted\n', 'snapshot has uncommitted edits');
  assert.equal(readFileSync(join(wt.path, 'new.txt'), 'utf8'), 'untracked\n', 'and untracked files');
  assert.ok(existsSync(join(wt.path, 'node_modules', 'dep.js')), 'dependency folder is linked in');

  writeFileSync(join(wt.path, 'feature.js'), 'export const f = 1;\n');
  writeFileSync(join(wt.path, 'shared.txt'), 'line one\nuncommitted\nfrom worktree\n');
  const diff = worktreePatch(wt);
  assert.deepEqual(diff.files.sort(), ['feature.js', 'shared.txt']);
  assert.equal(applyPatch(root, diff, join(root, 'x.patch')).ok, true);
  removeWorktree(root, wt);

  assert.equal(readFileSync(join(root, 'feature.js'), 'utf8'), 'export const f = 1;\n');
  assert.equal(readFileSync(join(root, 'shared.txt'), 'utf8'), 'line one\nuncommitted\nfrom worktree\n');
  assert.ok(!existsSync(wt.path), 'worktree removed');
  assert.equal(git(root, 'worktree', 'list').trim().split('\n').length, 1, 'no worktree left registered');
  assert.equal(git(root, 'diff', '--cached', '--name-only').trim(), '', 'nothing staged in the user index');
  assert.equal(git(root, 'log', '--oneline').trim().split('\n').length, 1, 'no commits on the branch');
  assert.ok(git(root, 'status', '--porcelain').includes('?? feature.js'));
  assert.ok(statusBefore.includes(' M shared.txt'));
  assert.match(snapshotCommit(root), /^[0-9a-f]{40,64}$/);
});

test('team with worktrees: writers run in parallel, each in its own checkout, and all changes merge', async () => {
  const { root, put, spans, cwds } = gitRepo();
  process.env.FAKE_SLEEP = '2500'; // generous: process start-up is slow on Windows runners
  try {
    put('plan.json', { tasks: [
      { id: 'a', title: 'Write a', assignee: 'w1', mode: 'write', prompt: 'FAKE_WRITE a.txt from-w1' },
      { id: 'b', title: 'Write b', assignee: 'w2', mode: 'write', prompt: 'FAKE_WRITE b.txt from-w2' },
      { id: 'c', title: 'Uses a', assignee: 'w2', mode: 'write', dependsOn: ['a'], prompt: 'FAKE_WRITE c.txt after-a' },
    ] });
    const team = normalizeTeam({ lead: 'alpha', members: ['w1=beta', 'w2=gamma'] });
    const res = await runTeam(root, { goal: 'Parallel writers', team, rounds: 0, worktrees: true });
    assert.equal(res.status, 'approved');
    for (const [f, c] of [['a.txt', 'from-w1'], ['b.txt', 'from-w2'], ['c.txt', 'after-a']]) assert.equal(readFileSync(join(root, f), 'utf8'), `${c}\n`, `${f} merged`);

    const s = spans().filter((x) => ['w1', 'w2'].includes(x[0])).map((x) => [Number(x[1]), Number(x[2])]);
    assert.ok(s[0][0] < s[1][1] && s[1][0] < s[0][1], 'the two first writers overlapped in time');

    const member = cwds().filter((x) => ['w1', 'w2'].includes(x[0]));
    assert.equal(member.length, 3);
    for (const [, cwd, bus] of member) {
      assert.notEqual(cwd, root, 'members worked outside the main tree');
      assert.equal(bus, root, 'but talked to the main bus');
    }
    assert.equal(cwds().find((x) => x[0] === 'lead')[1], root, 'the lead works in the main tree');
    assert.match(res.tasks.find((t) => t.key === 'a').result, /merged from its worktree: a\.txt/);
    assert.equal(git(root, 'worktree', 'list').trim().split('\n').length, 1, 'worktrees cleaned up');
    assert.equal(git(root, 'log', '--oneline').trim().split('\n').length, 1, 'nothing committed');
  } finally { delete process.env.FAKE_SLEEP; }
});

test('team with worktrees: a clashing change is not merged, the patch is kept for the lead', async () => {
  const { root, put } = gitRepo();
  process.env.FAKE_SLEEP = '300';
  try {
    put('plan.json', { tasks: [
      { id: 'a', title: 'Edit shared', assignee: 'w1', mode: 'write', prompt: 'FAKE_WRITE shared.txt version-a' },
      { id: 'b', title: 'Edit shared too', assignee: 'w2', mode: 'write', prompt: 'FAKE_WRITE shared.txt version-b' },
    ] });
    const team = normalizeTeam({ lead: 'alpha', members: ['w1=beta', 'w2=gamma'] });
    const res = await runTeam(root, { goal: 'Clash', team, rounds: 0, worktrees: true });
    const by = Object.fromEntries(res.tasks.map((t) => [t.key, t]));
    const [won, lost] = by.a.status === 'done' ? [by.a, by.b] : [by.b, by.a];
    assert.equal(won.status, 'done');
    assert.equal(lost.status, 'failed');
    assert.match(lost.result, /merge conflict/);
    assert.ok(existsSync(lost.merge.kept), 'patch saved');
    assert.match(readFileSync(join(root, 'shared.txt'), 'utf8'), won.key === 'a' ? /version-a/ : /version-b/);
  } finally { delete process.env.FAKE_SLEEP; }
});

test('worktrees outside a git repository: falls back to one writer at a time', async () => {
  const root = mkdtempSync(join(tmpdir(), 'headagent-nogit-'));
  const state = join(root, '.state');
  mkdirSync(state);
  process.env.FAKE_STATE = state;
  const agents = Object.fromEntries(['alpha', 'beta'].map((n) => [n, { command: [process.execPath, FAKE, n, '{prompt}'], output: 'json:result' }]));
  saveBundle(root, { manifest: { ...newManifest(['agents']), agents }, context: '#', rules: [] });
  writeFileSync(join(state, 'plan.json'), JSON.stringify({ tasks: [{ id: 'a', title: 'Write', assignee: 'beta', mode: 'write', prompt: 'FAKE_WRITE a.txt x' }] }));
  const res = await runTeam(root, { goal: 'No git', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0, worktrees: true });
  assert.equal(res.status, 'approved');
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'x\n');
});
