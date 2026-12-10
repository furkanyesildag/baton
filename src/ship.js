// Ship a finished team run: one branch, one commit, and only when asked, a push and a pull request.
//
// Which changes are the team's? runTeam records two snapshots in the run record: `baseSnapshot`,
// a dangling commit of the working tree (tracked + untracked, minus ignored files) taken before
// anyone works, and `endSnapshot`, the same at the end of the run. The team's change is exactly
// diff(baseSnapshot, endSnapshot). We never commit the working tree as it is: the commit's tree is
// built in a temporary index as HEAD's tree + that diff (`git apply --cached`). So:
//   - uncommitted work that was there before the run stays out of the commit (and stays
//     uncommitted in the working tree);
//   - if the team edited lines the user had already changed before the run (or a file that only
//     existed as uncommitted work), the diff does not apply to HEAD and we refuse with a clear
//     message instead of guessing, or sweeping the user's unrelated edits into the commit;
//   - edits made after the run ended are not shipped either.
// headagent's own runtime folders (.headagent/bus, runs, handoffs, backup) are never shipped.
//
// The working tree afterwards (default): you are on the new branch, the team's files are
// committed and their index entries match the commit, so with a tree that was clean before the
// run, `git status` is clean. Nothing in the working tree is rewritten: HEAD is pointed at the new
// branch (it starts at your current HEAD) and only the team's paths are refreshed in the index.
// With `stay`, the branch is created but you stay where you were with the changes uncommitted.
//
// The commit is made with `git commit-tree` as you (your normal git identity; we refuse when none
// is configured). Commit hooks do not run; commit.gpgSign is honored by git.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readState, updateRun } from './bus.js';
import { slugify, truncate } from './util/fs.js';
import { isGitRepo } from './worktree.js';

const SHIPPABLE = ['approved', 'done'];
const RUNTIME = ['.headagent/bus', '.headagent/runs', '.headagent/handoffs', '.headagent/backup'];

export const isConversationFile = (f) => /(^|\/)\.headagent\/conversations\//.test(f);

/** "2 file(s) and the conversation notes": what a ship committed, for the summary. */
export function shipCount(files) {
  const code = files.filter((f) => !isConversationFile(f)).length;
  return `${code} file(s)${code < files.length ? ' and the conversation notes' : ''}`;
}

export class ShipError extends Error {}
const fail = (msg) => { throw new ShipError(msg); };

function git(cwd, args, { env, input, allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd, input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, GIT_LITERAL_PATHSPECS: '0', ...env }, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (e) {
    if (allowFail) return null;
    const why = String(e.stderr || e.message).trim().split('\n').slice(0, 6).join('\n');
    throw new ShipError(`git ${args[0]} failed: ${why}`);
  }
}
const tryGit = (cwd, args, opts) => git(cwd, args, { ...opts, allowFail: true });

/** Finished team runs, newest first. */
export function listRuns(root) {
  return Object.values(readState(root).runs || {})
    .filter((r) => r.kind === 'team')
    .sort((a, b) => Date.parse(b.ended || b.updated || 0) - Date.parse(a.ended || a.updated || 0));
}

/** A run by id (or a unique prefix / suffix of it), or the latest finished one. */
export function findRun(root, id) {
  const runs = listRuns(root);
  if (!id) return runs.find((r) => r.ended) || fail(runs.length ? 'No finished team run yet (one is still running).' : 'No team runs here yet. Run one with `headagent team "<goal>"`.');
  const hit = runs.filter((r) => r.id === id);
  const near = hit.length ? hit : runs.filter((r) => r.id.startsWith(id) || r.id.endsWith(id));
  if (near.length === 1) return near[0];
  if (!near.length) fail(`No team run "${id}". Recent runs: ${runs.slice(0, 5).map((r) => r.id).join(', ') || 'none'} (headagent keeps the last 8).`);
  return fail(`"${id}" matches ${near.length} runs: ${near.map((r) => r.id).join(', ')}`);
}

function top(root) { return git(root, ['rev-parse', '--show-toplevel']).trim(); }
const headCommit = (cwd) => tryGit(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])?.trim() || null;
const currentBranch = (cwd) => tryGit(cwd, ['symbolic-ref', '-q', '--short', 'HEAD'])?.trim() || null;
const hasObject = (cwd, sha) => Boolean(sha) && tryGit(cwd, ['cat-file', '-e', `${sha}^{commit}`]) !== null;
const branchExists = (cwd, name) => tryGit(cwd, ['show-ref', '--verify', '-q', `refs/heads/${name}`]) !== null;

/**
 * The team's change for a run: { patch, files } between the run's two snapshots, without
 * headagent's runtime folders. Paths are relative to the repository's top level.
 */
export function teamChanges(root, run) {
  if (!isGitRepo(root)) fail('This folder is not a git repository, so there is nothing to commit.');
  if (!run.baseSnapshot || !run.endSnapshot) fail(`Run ${run.id} has no record of the working tree before and after it (it ran before headagent could ship runs${run.ended ? '' : ', or it is still running'}), so its changes can't be told apart from yours. Commit them yourself.`);
  for (const s of [run.baseSnapshot, run.endSnapshot]) if (!hasObject(root, s)) fail(`The snapshot of run ${run.id} (${s.slice(0, 10)}) is gone from the repository (git gc?), so its changes can't be told apart from yours.`);
  // Pathspecs are relative to `root` (where .headagent/ lives), even inside a bigger repository.
  const spec = ['--', '.', ...RUNTIME.map((p) => `:(exclude)${p}`)];
  const opts = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/'];
  const patch = git(root, ['diff', '--binary', '--full-index', ...opts, run.baseSnapshot, run.endSnapshot, ...spec]);
  const files = git(root, ['diff', '--name-only', '-z', ...opts, run.baseSnapshot, run.endSnapshot, ...spec]).split('\0').filter(Boolean);
  return { patch, files };
}

/** Files that were already uncommitted when the run started (they are never shipped). */
export function preexisting(root, run) {
  const parent = run.baseSnapshot && tryGit(root, ['rev-parse', '-q', '--verify', `${run.baseSnapshot}^`])?.trim();
  if (!parent) return [];
  return (tryGit(root, ['diff', '--name-only', '-z', '--no-renames', parent, run.baseSnapshot, '--', '.', ...RUNTIME.map((p) => `:(exclude)${p}`)]) || '').split('\0').filter(Boolean);
}

/** Your git identity, or a clear error. headagent never commits under a made-up name. */
export function gitIdentity(root) {
  const get = (k) => tryGit(root, ['config', '--get', k])?.trim() || '';
  const name = process.env.GIT_AUTHOR_NAME || process.env.GIT_COMMITTER_NAME || get('user.name');
  const email = process.env.GIT_AUTHOR_EMAIL || process.env.GIT_COMMITTER_EMAIL || get('user.email');
  if (!name || !email) fail(`No git identity is configured${name ? ' (user.email is missing)' : email ? ' (user.name is missing)' : ''}. headagent commits as you, so set it first:\n  git config --global user.name "Your Name"\n  git config --global user.email you@example.com`);
  return { name, email };
}

/** `headagent/<slug-of-goal>`, made unique among local branches. */
export function defaultBranch(root, goal) {
  const base = `headagent/${slugify(String(goal || 'team-run').split('\n')[0], 40)}`;
  let name = base;
  for (let i = 2; branchExists(root, name); i++) name = `${base}-${i}`;
  return name;
}

/** First line of the goal, at most 72 characters, cut at a word. */
export function subjectOf(goal) {
  const line = String(goal || 'Team run').trim().split('\n')[0].trim().replace(/\s+/g, ' ');
  if (line.length <= 72) return line;
  const cut = line.slice(0, 71).replace(/\s+\S*$/, '');
  return `${cut.length > 40 ? cut : line.slice(0, 71)}…`;
}

/** The acceptance-criteria part of a brief: its "Acceptance" section, else its checklist lines. */
export function acceptanceCriteria(brief) {
  if (!brief) return [];
  const lines = String(brief).split('\n');
  const start = lines.findIndex((l) => /^\s*(#{1,6}\s*|\*\*)?\s*acceptance/i.test(l));
  if (start >= 0) {
    const out = [];
    for (const l of lines.slice(start + 1)) {
      if (/^\s*#{1,6}\s/.test(l) || /^\s*\*\*[^*]+\*\*\s*:?\s*$/.test(l)) break;
      if (l.trim()) out.push(l.trimEnd());
    }
    if (out.length) return out;
  }
  return lines.filter((l) => /^\s*[-*]\s+\[[ xX]\]/.test(l)).map((l) => l.trimEnd());
}

const who = (run, name) => {
  const n = run.nodes?.[name];
  const label = n && (n.label || [n.agent, n.model].filter(Boolean).join(' · '));
  return label && label !== name ? `${name} (${label})` : name;
};

/** The commit message: goal, acceptance criteria, who did what, the verdicts, cost, a trailer. */
export function commitMessage(run) {
  const goal = String(run.goal || '').trim();
  const subject = subjectOf(goal);
  const lead = Object.values(run.nodes || {}).find((n) => n.depth === 0 && !n.auditor);
  const auditor = Object.values(run.nodes || {}).find((n) => n.auditor);
  const criteria = acceptanceCriteria(run.brief);
  const tasks = (run.tasks || []).map((t) => `- ${t.id ? `${t.id} ` : ''}${t.title} — ${who(run, t.assignee)}${t.status && t.status !== 'done' ? ` [${t.status}]` : ''}`);
  const body = [
    goal !== subject ? goal : null,
    criteria.length ? `Acceptance criteria:\n${criteria.join('\n')}` : null,
    tasks.length ? `Tasks:\n${tasks.join('\n')}` : null,
    [
      lead ? `Lead: ${who(run, lead.name)}, verdict ${run.leadVerdict || 'none'}` : null,
      auditor ? `Audit: ${who(run, auditor.name)}, verdict ${run.audit?.status || 'none'}` : null,
      `Status: ${run.status}${run.costUsd ? ` · cost $${run.costUsd.toFixed(2)}` : ''}`,
    ].filter(Boolean).join('\n'),
    `Generated-by: headagent (${run.id})`,
  ].filter(Boolean);
  return { subject, message: `${subject}\n\n${body.join('\n\n')}\n` };
}

/** The pull request body: the team report without its frontmatter and the long per-task results. */
export function prBody(root, run) {
  let md = null;
  try { md = readFileSync(join(root, '.headagent', 'runs', `${run.id}-team.md`), 'utf8'); } catch { /* fall back below */ }
  if (md) {
    md = md.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/^# .*\n+/, '');
    const cut = md.search(/^## Results\s*$/m);
    if (cut >= 0) md = md.slice(0, cut);
    md = md.replace(/^## Team\n+```\n[\s\S]*?```\n+/m, '');
  } else {
    md = [
      `**Status:** ${run.status}`,
      run.brief ? `## Brief\n\n${run.brief}` : '',
      `## Tasks\n\n| Task | Member | Status |\n|---|---|---|\n${(run.tasks || []).map((t) => `| ${t.id} ${String(t.title).replace(/\|/g, '/')} | ${t.assignee} | ${t.status} |`).join('\n')}`,
      `## Lead review\n\n${run.review || '(none)'}`,
    ].filter(Boolean).join('\n\n');
  }
  return truncate(`${md.trim()}\n\n---\n_Generated by [headagent](https://github.com/furkanyesildag/headagent) · run \`${run.id}\`_\n`, 60000);
}

/** A "compare & open PR" web URL for a remote, when it looks like a forge we can link to. */
export function compareUrl(remoteUrl, base, branch) {
  const u = String(remoteUrl || '').trim();
  const m = u.match(/^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|git:\/\/|[^@/\s]+@)([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/);
  if (!m || /^(?:\/|[A-Za-z]:\\|file:)/.test(u)) return null;
  const [, host, path] = m;
  const enc = (s) => encodeURIComponent(s).replace(/%2F/g, '/');
  if (/gitlab/i.test(host)) return `https://${host}/${path}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(branch)}&merge_request[target_branch]=${encodeURIComponent(base)}`;
  return `https://${host}/${path}/compare/${enc(base)}...${enc(branch)}?expand=1`;
}

function remoteDefaultBranch(cwd, remote) {
  const ref = tryGit(cwd, ['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`])?.trim();
  return ref ? ref.slice(remote.length + 1) : null;
}

export const hasRemote = (root, remote = 'origin') => isGitRepo(root) && tryGit(root, ['remote', 'get-url', remote]) !== null;

/** Is `gh` installed and logged in? cmd: the command to run, e.g. ['gh'] (tests pass a stub). */
export function ghStatus(cmd = ['gh'], cwd = process.cwd()) {
  const run = (args) => spawnSync(cmd[0], [...cmd.slice(1), ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
  const v = run(['--version']);
  if (v.error || v.status !== 0) return { installed: false, authed: false };
  const a = run(['auth', 'status']);
  return { installed: true, authed: a.status === 0 };
}

/**
 * Commit a finished team run to a new branch; optionally push it and open a pull request.
 * @param {string} root
 * @param {object} o
 * @param {string} [o.runId]   run id (default: the latest finished team run)
 * @param {string} [o.branch]  branch name (default headagent/<slug-of-goal>, made unique)
 * @param {boolean} [o.stay]   create the branch but stay on the current one (changes stay uncommitted here)
 * @param {boolean} [o.push]   git push -u <remote> <branch>
 * @param {boolean} [o.pr]     push and open a pull request with gh (draft unless draft:false); without gh, return the compare URL
 * @param {string} [o.base]    PR base branch (default: the remote's default branch, else the branch you were on)
 * @param {boolean} [o.draft]  default true
 * @param {string} [o.remote]  default origin
 * @param {boolean} [o.force]  ship a run that failed / was rejected, or ship a run again
 * @param {string[]} [o.gh]    the gh command (default ['gh'])
 */
export function shipRun(root, { runId, branch, stay = false, push = false, pr = false, base, draft = true, remote = 'origin', force = false, gh = ['gh'] } = {}) {
  if (!isGitRepo(root)) fail('This folder is not a git repository, so there is nothing to commit.');
  const run = findRun(root, runId);
  if (!run.ended) fail(`Run ${run.id} is still running.`);
  if (!SHIPPABLE.includes(run.status) && !force) fail(`Run ${run.id} ended "${run.status}", not approved: not shipping it. Check the changes yourself, then ship anyway with --force.`);
  if (run.shipped && !force) fail(`Run ${run.id} was already shipped to ${run.shipped.branch} (${String(run.shipped.commit).slice(0, 10)}). Use --force to ship it again.`);
  if (pr) push = true;
  const { patch, files } = teamChanges(root, run);
  // The conversation file (.headagent/conversations/) travels with the team's change, but is not a change by itself.
  if (!files.some((f) => !isConversationFile(f))) fail(`Run ${run.id} changed no files: nothing to commit.`);
  const ident = gitIdentity(root);
  const wd = top(root);
  const head = headCommit(wd);
  const fromBranch = currentBranch(wd);
  if (push && !hasRemote(wd, remote)) fail(`There is no git remote "${remote}" to push to. Add one (git remote add ${remote} <url>) or ship without --push/--pr.`);

  const name = branch && branch !== true ? String(branch).trim() : defaultBranch(wd, run.goal);
  if (tryGit(wd, ['check-ref-format', '--branch', name]) === null) fail(`"${name}" is not a valid branch name.`);
  if (branchExists(wd, name)) fail(`A branch "${name}" already exists. Pick another name with --branch <name>.`);

  // 1. The commit: HEAD's tree + the team's diff, in a temporary index (the user's index is not touched).
  const tmp = mkdtempSync(join(tmpdir(), 'headagent-ship-'));
  const env = { GIT_INDEX_FILE: join(tmp, 'index') };
  let commit;
  const { subject, message } = commitMessage(run);
  try {
    if (head) git(wd, ['read-tree', head], { env });
    else git(wd, ['read-tree', '--empty'], { env });
    const check = tryGit(wd, ['apply', '--cached', '--check', '--binary', '--whitespace=nowarn', '-'], { env, input: patch });
    if (check === null) {
      const already = tryGit(wd, ['apply', '--cached', '--check', '--reverse', '--binary', '-'], { env, input: patch }) !== null;
      const startedAt = tryGit(wd, ['rev-parse', '-q', '--verify', `${run.baseSnapshot}^`])?.trim() || null;
      fail(already
        ? `The changes of run ${run.id} are already in ${fromBranch || 'HEAD'}: nothing to commit.`
        : startedAt !== head
          ? `${fromBranch || 'HEAD'} has moved since run ${run.id} started (${String(startedAt).slice(0, 10)} → ${String(head).slice(0, 10)}), and the team's changes to ${files.slice(0, 6).join(', ')} don't apply on top of it any more. Go back to where the run started, or merge the changes yourself.`
          : `The team's changes don't apply on top of ${fromBranch || 'HEAD'} without your own uncommitted changes from before the run: they touch the same lines or files (${files.slice(0, 6).join(', ')}${files.length > 6 ? ', …' : ''}). headagent won't mix your work into the team's commit. Commit or stash your earlier changes and the team's together yourself, or ship from a clean tree next time.`);
    }
    git(wd, ['apply', '--cached', '--binary', '--whitespace=nowarn', '-'], { env, input: patch });
    const tree = git(wd, ['write-tree'], { env }).trim();
    const msgFile = join(tmp, 'msg');
    writeFileSync(msgFile, message);
    const idEnv = { GIT_AUTHOR_NAME: ident.name, GIT_AUTHOR_EMAIL: ident.email, GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || ident.name, GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || ident.email };
    commit = git(wd, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-F', msgFile], { env: idEnv }).trim();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 2. The branch, and (by default) move onto it without touching a file in the working tree.
  git(wd, ['branch', '--no-track', name, commit]);
  let switched = false;
  if (!stay) {
    git(wd, ['symbolic-ref', '-m', `headagent ship: moving to ${name}`, 'HEAD', `refs/heads/${name}`]);
    switched = true;
    // HEAD now is the commit; refresh only the team's paths in the index (your other staged changes stay staged).
    git(wd, ['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul', commit], { input: files.join('\0') + '\0', env: { GIT_LITERAL_PATHSPECS: '1' } });
  }
  const dirty = (git(wd, ['status', '--porcelain', '-z', '--untracked-files=normal']) || '').split('\0').filter(Boolean);
  const out = { runId: run.id, branch: name, commit, subject, files, from: fromBranch, switched, clean: !dirty.length, preexisting: preexisting(root, run), pushed: false, pr: null, compareUrl: null, notes: [] };

  // 3. Only when asked: push, then a pull request.
  if (push) {
    git(wd, ['push', '-u', remote, name]);
    out.pushed = true;
    out.remote = remote;
  }
  if (pr) {
    const into = base || remoteDefaultBranch(wd, remote) || fromBranch || 'main';
    out.base = into;
    const st = ghStatus(gh, wd);
    const url = compareUrl(tryGit(wd, ['remote', 'get-url', remote])?.trim(), into, name);
    if (st.installed && st.authed) {
      const tmp2 = mkdtempSync(join(tmpdir(), 'headagent-pr-'));
      try {
        const bodyFile = join(tmp2, 'body.md');
        writeFileSync(bodyFile, prBody(root, run));
        const r = spawnSync(gh[0], [...gh.slice(1), 'pr', 'create', '--base', into, '--head', name, '--title', subject, '--body-file', bodyFile, ...(draft ? ['--draft'] : [])], { cwd: wd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
        if (r.status === 0) out.pr = { url: (String(r.stdout).match(/https?:\/\/\S+/) || [String(r.stdout).trim()])[0], draft };
        else { out.compareUrl = url; out.notes.push(`gh pr create failed: ${truncate(String(r.stderr || r.error?.message || '').trim(), 300)}`); }
      } finally { rmSync(tmp2, { recursive: true, force: true }); }
    } else {
      out.compareUrl = url;
      out.notes.push(st.installed ? 'gh is not logged in (gh auth login), so no pull request was opened.' : 'gh (GitHub CLI) is not installed, so no pull request was opened.');
    }
  }
  try { updateRun(root, run.id, (r) => { r.shipped = { branch: name, commit, at: new Date().toISOString(), pushed: out.pushed, pr: out.pr?.url || null }; }); } catch { /* the record is a nicety */ }
  return out;
}
