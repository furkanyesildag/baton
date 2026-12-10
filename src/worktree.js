// Git worktree isolation for team runs: each writing task gets its own checkout of the
// repository as it is right now (uncommitted changes included), so several writers can work
// in parallel without touching each other's files. When a task finishes, its changes come
// back to the main working tree as a patch. Nothing is committed, staged or branched in the
// user's repository: the snapshot commit is a dangling object, and the index is a temp file.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const IDENTITY = { GIT_AUTHOR_NAME: 'headagent', GIT_AUTHOR_EMAIL: 'headagent@localhost', GIT_COMMITTER_NAME: 'headagent', GIT_COMMITTER_EMAIL: 'headagent@localhost' };

function git(cwd, args, { env, input } = {}) {
  return execFileSync('git', args, {
    cwd, input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, ...IDENTITY, ...env }, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/** Is `root` inside a git work tree? */
export function isGitRepo(root) {
  try { return git(root, ['rev-parse', '--is-inside-work-tree']).trim() === 'true'; } catch { return false; }
}

/**
 * A commit holding the current working tree (tracked + untracked, minus ignored files),
 * built with a temporary index so the user's index and branches are untouched.
 */
export function snapshotCommit(root) {
  const tmp = mkdtempSync(join(tmpdir(), 'headagent-idx-'));
  const env = { GIT_INDEX_FILE: join(tmp, 'index') };
  try {
    let head = null;
    try { head = git(root, ['rev-parse', '--verify', '-q', 'HEAD']).trim(); } catch { /* no commits yet */ }
    if (head) git(root, ['read-tree', head], { env });
    git(root, ['add', '-A', '--', '.'], { env });
    const tree = git(root, ['write-tree'], { env }).trim();
    return git(root, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'headagent snapshot'], { env }).trim();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Ignored dependency folders a fresh checkout would lack: link them so tests still run.
const SHARED_DIRS = ['node_modules', '.venv', 'venv'];

/** Create a detached worktree at the current state of `root`. */
export function createWorktree(root, label) {
  const base = snapshotCommit(root);
  const path = mkdtempSync(join(tmpdir(), `headagent-wt-${String(label).replace(/[^\w.-]+/g, '-').slice(0, 40)}-`));
  rmSync(path, { recursive: true, force: true }); // git worktree add wants to create it
  git(root, ['worktree', 'add', '--detach', '--quiet', path, base]);
  for (const d of SHARED_DIRS) {
    const src = join(root, d);
    if (existsSync(src) && !existsSync(join(path, d))) {
      try { symlinkSync(src, join(path, d), process.platform === 'win32' ? 'junction' : 'dir'); } catch { /* not fatal */ }
    }
  }
  return { path, base };
}

/** Everything the agent changed in the worktree since `base`, as a binary patch. */
export function worktreePatch(wt) {
  const tmp = mkdtempSync(join(tmpdir(), 'headagent-idx-'));
  const env = { GIT_INDEX_FILE: join(tmp, 'index') };
  try {
    git(wt.path, ['read-tree', wt.base], { env });
    git(wt.path, ['add', '-A', '--', '.'], { env });
    // The linked dependency folders are ours, not the agent's work (on Linux a symlink escapes `node_modules/` in .gitignore).
    git(wt.path, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...SHARED_DIRS], { env });
    const patch = git(wt.path, ['diff', '--cached', '--binary', '--no-color', '--no-ext-diff', wt.base], { env });
    const files = git(wt.path, ['diff', '--cached', '--name-only', wt.base], { env }).split('\n').filter(Boolean);
    return { patch, files };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Apply a task's patch to the main working tree (not the index). On a conflict nothing is
 * applied: the patch is saved to `savePath` so the lead (or you) can deal with it.
 */
export function applyPatch(root, { patch, files }, savePath) {
  if (!patch.trim()) return { ok: true, files: [] };
  try {
    git(root, ['apply', '--check', '--binary', '--whitespace=nowarn', '-'], { input: patch });
    git(root, ['apply', '--binary', '--whitespace=nowarn', '-'], { input: patch });
    return { ok: true, files };
  } catch (e) {
    try { writeFileSync(savePath, patch); } catch { /* best effort */ }
    const why = String(e.stderr || e.message).trim().split('\n').slice(0, 4).join(' · ');
    return { ok: false, files, error: why, patchPath: savePath };
  }
}

/** What changed in the working tree since `base` (a snapshot commit), as a binary patch. */
export function diffSince(root, base) {
  const now = snapshotCommit(root);
  const patch = git(root, ['diff', '--binary', '--no-color', '--no-ext-diff', base, now]);
  const files = git(root, ['diff', '--name-only', base, now]).split('\n').filter(Boolean);
  return { patch, files };
}

/** What changed between two snapshot commits: a short `git diff --stat` ('' when nothing did). */
export function diffStat(root, from, to) {
  return git(root, ['diff', '--stat=100', '--no-color', from, to]).trim();
}

/**
 * Move a run's starting point past changes made outside the team: `base` plus what changed from
 * `from` to `to` (your edits between two turns), as a new snapshot commit. Then the team's change
 * (base → end) leaves your edits out. null when they don't apply cleanly on the base.
 */
export function rebaseSnapshot(root, base, from, to) {
  const patch = git(root, ['diff', '--binary', '--no-color', '--no-ext-diff', from, to]);
  if (!patch.trim()) return base;
  const tmp = mkdtempSync(join(tmpdir(), 'headagent-idx-'));
  const env = { GIT_INDEX_FILE: join(tmp, 'index') };
  try {
    git(root, ['read-tree', base], { env });
    git(root, ['apply', '--cached', '--binary', '-'], { env, input: patch });
    const tree = git(root, ['write-tree'], { env }).trim();
    return git(root, ['commit-tree', tree, '-p', base, '-m', 'headagent snapshot (your changes between turns)'], { env }).trim();
  } catch { return null; } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function removeWorktree(root, wt) {
  try { git(root, ['worktree', 'remove', '--force', wt.path]); } catch { /* fall back below */ }
  rmSync(wt.path, { recursive: true, force: true });
  try { git(root, ['worktree', 'prune']); } catch { /* ignore */ }
}
