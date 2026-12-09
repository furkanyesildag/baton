// Shared helpers for session transcript parsers.
//
// Every parser returns a normalized Session:
//   { agent, id, path, cwd, branch, title, startedAt, updatedAt, events }
// where events are, in order:
//   { kind: 'user', text, ts }            a real human prompt (no injected/system text)
//   { kind: 'assistant', text, ts }       visible assistant prose
//   { kind: 'edit', file, ts }            a file the agent created/modified/deleted
//   { kind: 'command', cmd, id, ts }      a shell command
//   { kind: 'result', id, isError, ts }   outcome of a tool call (matched by id)
//   { kind: 'plan', items: [{text, status}], ts }  full replacement of the agent's todo list
//   { kind: 'task', op: 'create'|'update', key, text?, status?, ts }  incremental todo ops

import { readFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

export function readJsonl(path, maxLines = Infinity) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (out.length >= maxLines) break;
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* tolerate partial/corrupt lines */ }
  }
  return out;
}

/** Read only the first `bytes` of a file and parse the complete JSONL lines in it. */
export function readJsonlHead(path, bytes = 64 * 1024) {
  let text;
  try {
    const buf = readFileSync(path);
    text = buf.subarray(0, bytes).toString('utf8');
  } catch { return []; }
  const lines = text.split('\n');
  if (lines.length > 1) lines.pop(); // last line may be cut
  const out = [];
  for (const l of lines) { try { out.push(JSON.parse(l)); } catch { /* skip */ } }
  return out;
}

/** Injected/system text that is not something a human typed. */
export function isNoise(text) {
  const t = (text || '').trim();
  if (!t) return true;
  return /^<(system-reminder|command-name|command-message|command-args|local-command-stdout|local-command-stderr|environment_context|user_instructions|user-prompt-submit-hook|task-notification|bash-input|bash-stdout|bash-stderr)\b/.test(t)
    || t.startsWith('Caveat: The messages below were generated')
    || t.startsWith('# AGENTS.md instructions')
    || t === '[Request interrupted by user]'
    || t === '[Request interrupted by user for tool use]';
}

/** Strip trailing injected blocks (e.g. <system-reminder>) from a real prompt. */
export function cleanPrompt(text) {
  return String(text || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<(pasted_content|pasted-content)[^>]*>([\s\S]*?)<\/\1[^>]*>/g, '$2')
    .trim();
}

export function relFile(cwd, file) {
  if (!file) return file;
  if (cwd && isAbsolute(file)) {
    const r = relative(cwd, file);
    if (!r.startsWith('..')) return r.split('\\').join('/');
  }
  return file;
}

/** File paths touched by an apply_patch envelope. */
export function filesFromPatch(patch) {
  const files = [];
  for (const m of String(patch || '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) {
    files.push((m[1] || m[2]).trim());
  }
  return files;
}
