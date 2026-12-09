// Claude Code transcripts: ~/.claude/projects/<cwd-slug>/<session-id>.jsonl

import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { isDir, listDir, mtime } from '../util/fs.js';
import { cleanPrompt, isNoise, readJsonl, readJsonlHead, relFile } from './common.js';

export const AGENT = 'claude';

export function claudeHome() {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

const slugFor = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/** List transcript files for a project directory, newest first. */
export function findSessions(cwd, { all = false } = {}) {
  const projects = join(claudeHome(), 'projects');
  if (!isDir(projects)) return [];
  let dirs;
  if (all) dirs = listDir(projects).map((d) => join(projects, d));
  else {
    const direct = join(projects, slugFor(cwd));
    // Fast path: Claude's own slug. Fallback: scan for transcripts whose cwd matches.
    dirs = isDir(direct) ? [direct] : listDir(projects).map((d) => join(projects, d)).filter((d) => headCwd(d) === cwd);
  }
  const files = [];
  for (const d of dirs) {
    for (const f of listDir(d)) if (f.endsWith('.jsonl')) files.push(join(d, f));
  }
  return files
    .map((path) => ({ agent: AGENT, path, id: basename(path, '.jsonl'), updatedAt: mtime(path) }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function headCwd(dir) {
  const f = listDir(dir).find((x) => x.endsWith('.jsonl'));
  if (!f) return null;
  return readJsonlHead(join(dir, f)).find((r) => r.cwd)?.cwd ?? null;
}

export function parseSession(path) {
  const rows = readJsonl(path);
  const s = {
    agent: AGENT, id: basename(path, '.jsonl'), path,
    cwd: null, branch: null, title: null, startedAt: null, updatedAt: null, events: [],
  };
  let taskSeq = 0;
  for (const r of rows) {
    if (r.type === 'ai-title' && r.aiTitle) { s.title = r.aiTitle; continue; }
    if (r.type === 'summary' && r.summary && !s.title) { s.title = r.summary; continue; }
    if (r.type !== 'user' && r.type !== 'assistant') continue;
    if (r.isSidechain) continue; // sub-agent chatter
    const ts = r.timestamp || null;
    if (ts) { s.startedAt ??= ts; s.updatedAt = ts; }
    if (r.cwd) s.cwd = r.cwd;
    if (r.gitBranch) s.branch = r.gitBranch;
    const content = r.message?.content;
    const items = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];

    if (r.type === 'user') {
      if (r.isMeta || r.isCompactSummary) continue;
      for (const it of items) {
        if (it.type === 'tool_result') {
          s.events.push({ kind: 'result', id: it.tool_use_id, isError: Boolean(it.is_error), ts });
        } else if (it.type === 'text' && !isNoise(it.text)) {
          const text = cleanPrompt(it.text);
          if (text) s.events.push({ kind: 'user', text, ts });
        }
      }
      continue;
    }

    for (const it of items) {
      if (it.type === 'text' && it.text?.trim()) {
        s.events.push({ kind: 'assistant', text: it.text.trim(), ts });
      } else if (it.type === 'tool_use') {
        const inp = it.input || {};
        if (EDIT_TOOLS.has(it.name)) {
          const file = inp.file_path || inp.notebook_path || inp.path;
          if (file) s.events.push({ kind: 'edit', file: relFile(s.cwd, file), id: it.id, ts });
        } else if (SHELL_TOOLS.has(it.name) && inp.command) {
          s.events.push({ kind: 'command', cmd: String(inp.command), id: it.id, ts });
        } else if (it.name === 'TodoWrite' && Array.isArray(inp.todos)) {
          s.events.push({
            kind: 'plan', ts,
            items: inp.todos.map((t) => ({ text: t.content || t.activeForm || '', status: t.status || 'pending' })),
          });
        } else if (it.name === 'TaskCreate') {
          taskSeq += 1;
          s.events.push({ kind: 'task', op: 'create', key: String(taskSeq), text: inp.subject || inp.title || inp.description || '', status: 'pending', ts });
        } else if (it.name === 'TaskUpdate' && (inp.taskId || inp.id)) {
          s.events.push({ kind: 'task', op: 'update', key: String(inp.taskId || inp.id), status: inp.status, text: inp.subject, ts });
        }
      }
    }
  }
  return s;
}
