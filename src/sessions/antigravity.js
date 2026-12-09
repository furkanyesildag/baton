// Google Antigravity (IDE and `agy` CLI) — read the agent's "brain" artifacts:
//   ~/.gemini/antigravity/brain/<conversation-id>/{task.md, implementation_plan.md, walkthrough.md}
//   ~/.gemini/antigravity-cli/brain/<conversation-id>/…
// Antigravity does not expose a raw transcript, but these artifacts are exactly what a
// handoff needs: the checklist, the plan, and the post-run summary.

import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDir, listDir, mtime, readText } from '../util/fs.js';
import { relFile } from './common.js';

export const AGENT = 'antigravity';

export function brainDirs() {
  if (process.env.HEADAGENT_ANTIGRAVITY_BRAIN) return process.env.HEADAGENT_ANTIGRAVITY_BRAIN.split(delimiter);
  const g = join(homedir(), '.gemini');
  return [join(g, 'antigravity', 'brain'), join(g, 'antigravity-cli', 'brain')];
}

const ARTIFACTS = ['task.md', 'implementation_plan.md', 'walkthrough.md'];

function conversationDirs() {
  const out = [];
  for (const root of brainDirs()) {
    for (const id of listDir(root)) {
      const dir = join(root, id);
      if (!isDir(dir)) continue;
      const files = ARTIFACTS.filter((f) => readText(join(dir, f)) != null);
      if (!files.length) continue;
      out.push({ dir, id, updatedAt: Math.max(...files.map((f) => mtime(join(dir, f)))) });
    }
  }
  return out;
}

/** Antigravity artifacts link files as file:///abs/path — use those to tie a conversation to a repo. */
function mentionsCwd(dir, cwd) {
  const needles = [cwd, `file://${cwd}`, encodeURI(`file://${cwd}`)];
  return ARTIFACTS.some((f) => {
    const t = readText(join(dir, f));
    return t && needles.some((n) => t.includes(n + '/') || t.includes(n + ')'));
  });
}

export function findSessions(cwd, { all = false } = {}) {
  return conversationDirs()
    .filter((c) => all || mentionsCwd(c.dir, cwd))
    .map((c) => ({ agent: AGENT, path: c.dir, id: c.id, updatedAt: c.updatedAt }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

const STATUS = { ' ': 'pending', '/': 'in_progress', '~': 'in_progress', '-': 'in_progress', x: 'completed', X: 'completed' };

export function parseChecklist(md) {
  const items = [];
  for (const m of String(md || '').matchAll(/^\s*[-*]\s+\[([ xX/~-])\]\s+(.+?)\s*$/gm)) {
    items.push({ text: m[2].replace(/<!--.*?-->/g, '').trim(), status: STATUS[m[1]] || 'pending' });
  }
  return items.filter((i) => i.text);
}

const heading = (md) => String(md || '').match(/^#\s+(.+)$/m)?.[1]?.trim() || null;

/** First prose paragraph after the title — Antigravity plans open with the goal. */
function firstParagraph(md) {
  if (!md) return '';
  const lines = md.split('\n');
  const out = [];
  for (const l of lines) {
    if (/^\s*#/.test(l)) { if (out.length) break; continue; }
    if (!l.trim()) { if (out.length) break; continue; }
    if (/^\s*([-*]|\d+\.|>|\||```)/.test(l) && !out.length) continue;
    out.push(l.trim());
  }
  return out.join(' ');
}

function linkedFiles(md, cwd) {
  const files = [];
  for (const m of String(md || '').matchAll(/file:\/\/(\/[^\s)#\]"'>]+)/g)) {
    let p = m[1];
    try { p = fileURLToPath(`file://${p}`); } catch { /* keep raw */ }
    files.push(relFile(cwd, p));
  }
  return [...new Set(files)];
}

export function parseSession(dir, { cwd } = {}) {
  const task = readText(join(dir, 'task.md'));
  const plan = readText(join(dir, 'implementation_plan.md'));
  const walk = readText(join(dir, 'walkthrough.md'));
  const base = cwd || null;
  const updated = Math.max(...ARTIFACTS.map((f) => mtime(join(dir, f))));
  const ts = updated ? new Date(updated).toISOString() : null;
  const s = {
    agent: AGENT, id: basename(dir), path: dir,
    cwd: base, branch: null,
    title: heading(task) || heading(plan) || heading(walk),
    startedAt: ts, updatedAt: ts, events: [],
    notes: `Antigravity artifacts: ${ARTIFACTS.filter((f) => readText(join(dir, f)) != null).map((f) => `\`${join(dir, f)}\``).join(', ')}` +
      (plan ? ' — read implementation_plan.md for the full design.' : ''),
  };
  const goal = firstParagraph(plan) || s.title;
  if (goal) s.events.push({ kind: 'user', text: goal, ts });
  const items = parseChecklist(task);
  if (items.length) s.events.push({ kind: 'plan', items, ts });
  // Files the walkthrough says changed; before a walkthrough exists, the files the plan targets.
  for (const f of linkedFiles(walk || plan, base)) s.events.push({ kind: 'edit', file: f, ts });
  const last = walk || plan;
  if (last) s.events.push({ kind: 'assistant', text: last.trim(), ts });
  return s;
}
