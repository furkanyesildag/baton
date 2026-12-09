// OpenAI Codex CLI transcripts: ~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl
// Handles the current {type, payload} envelope and the older bare-item format.

import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { isDir, mtime, walk } from '../util/fs.js';
import { cleanPrompt, filesFromPatch, isNoise, readJsonl, readJsonlHead, relFile } from './common.js';

export const AGENT = 'codex';

export function codexHome() {
  return process.env.CODEX_HOME || join(homedir(), '.codex');
}

const SHELL_FNS = new Set(['shell', 'container.exec', 'shell_command', 'exec_command', 'local_shell']);

function cwdFromRows(rows) {
  for (const r of rows) {
    const p = r.payload ?? r;
    if ((r.type === 'session_meta' || r.type === 'turn_context') && p.cwd) return p.cwd;
    const txt = JSON.stringify(p.content ?? '');
    const m = txt.match(/<cwd>([^<]+)<\/cwd>/);
    if (m) return m[1];
  }
  return null;
}

export function findSessions(cwd, { all = false } = {}) {
  const root = join(codexHome(), 'sessions');
  if (!isDir(root)) return [];
  return walk(root, (name) => name.endsWith('.jsonl'))
    .map((path) => ({ agent: AGENT, path, id: idFromPath(path), updatedAt: mtime(path) }))
    .filter((s) => all || cwdFromRows(readJsonlHead(s.path)) === cwd)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function idFromPath(p) {
  const m = basename(p, '.jsonl').match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  return m ? m[1] : basename(p, '.jsonl');
}

function parseArgs(a) {
  if (a && typeof a === 'object') return a;
  try { return JSON.parse(a || '{}'); } catch { return {}; }
}

function commandString(cmd) {
  if (Array.isArray(cmd)) {
    if ((cmd[0] === 'bash' || cmd[0] === 'zsh' || cmd[0] === 'sh') && /^-l?c$/.test(cmd[1] || '')) return cmd.slice(2).join(' ');
    return cmd.join(' ');
  }
  return String(cmd || '');
}

function outputIsError(output) {
  if (output == null) return false;
  if (typeof output === 'object') {
    const code = output.metadata?.exit_code ?? output.exit_code;
    return typeof code === 'number' ? code !== 0 : Boolean(output.success === false);
  }
  const s = String(output);
  try { return outputIsError(JSON.parse(s)); } catch { /* plain text */ }
  const m = s.match(/(?:Exit code|exit_code)\W+(\d+)/i);
  return m ? m[1] !== '0' : false;
}

const PLAN_STATUS = { completed: 'completed', in_progress: 'in_progress', pending: 'pending' };

export function parseSession(path) {
  const rows = readJsonl(path);
  const s = {
    agent: AGENT, id: idFromPath(path), path,
    cwd: cwdFromRows(rows), branch: null, title: null, startedAt: null, updatedAt: null, events: [],
  };
  const fallbackUsers = [];
  let sawResponseUser = false;

  const pushEdits = (patch, ts, id) => {
    for (const f of filesFromPatch(patch)) s.events.push({ kind: 'edit', file: relFile(s.cwd, f), id, ts });
  };

  for (const r of rows) {
    const ts = r.timestamp || null;
    if (ts) { s.startedAt ??= ts; s.updatedAt = ts; }
    if (r.type === 'session_meta') {
      const p = r.payload || {};
      s.id = p.id || s.id;
      s.cwd = p.cwd || s.cwd;
      s.branch = p.git?.branch || s.branch;
      continue;
    }
    if (r.type === 'turn_context') { if (r.payload?.cwd) s.cwd = r.payload.cwd; continue; }
    if (r.type === 'event_msg') {
      if (r.payload?.type === 'user_message' && !isNoise(r.payload.message)) {
        fallbackUsers.push({ kind: 'user', text: cleanPrompt(r.payload.message), ts });
      }
      continue;
    }
    // Current format wraps items in {type:'response_item', payload}; legacy lines are bare items.
    const p = r.type === 'response_item' ? r.payload : (r.record_type ? null : r);
    if (!p || !p.type) continue;

    if (p.type === 'message') {
      const text = (p.content || []).map((c) => c.text || '').join('\n').trim();
      if (p.role === 'user') {
        if (!isNoise(text)) { s.events.push({ kind: 'user', text: cleanPrompt(text), ts }); sawResponseUser = true; }
      } else if (p.role === 'assistant' && text) {
        s.events.push({ kind: 'assistant', text, ts });
      }
    } else if (p.type === 'function_call') {
      const args = parseArgs(p.arguments);
      if (p.name === 'update_plan' && Array.isArray(args.plan)) {
        s.events.push({ kind: 'plan', ts, items: args.plan.map((x) => ({ text: x.step || '', status: PLAN_STATUS[x.status] || 'pending' })) });
      } else if (p.name === 'apply_patch') {
        pushEdits(args.input || args.patch || p.arguments, ts, p.call_id);
      } else if (SHELL_FNS.has(p.name)) {
        const cmdArr = args.command ?? args.cmd;
        if (Array.isArray(cmdArr) && cmdArr[0] === 'apply_patch') pushEdits(cmdArr[1], ts, p.call_id);
        else {
          const cmd = commandString(cmdArr);
          if (/\bapply_patch\b/.test(cmd) && cmd.includes('*** Begin Patch')) pushEdits(cmd, ts, p.call_id);
          else if (cmd) s.events.push({ kind: 'command', cmd, id: p.call_id, ts });
        }
      }
    } else if (p.type === 'custom_tool_call' && p.name === 'apply_patch') {
      pushEdits(p.input, ts, p.call_id);
    } else if (p.type === 'local_shell_call') {
      const cmd = commandString(p.action?.command);
      if (cmd) s.events.push({ kind: 'command', cmd, id: p.call_id || p.id, ts });
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output' || p.type === 'local_shell_call_output') {
      s.events.push({ kind: 'result', id: p.call_id, isError: outputIsError(p.output), ts });
    }
  }
  if (!sawResponseUser && fallbackUsers.length) {
    // Merge event_msg prompts into the timeline by timestamp.
    s.events = [...s.events, ...fallbackUsers].sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  }
  return s;
}
