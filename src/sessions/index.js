import { existsSync, statSync } from 'node:fs';
import * as claude from './claude.js';
import * as antigravity from './antigravity.js';
import * as codex from './codex.js';
import { readJsonlHead } from './common.js';

export const AGENTS = {
  claude: { label: 'Claude Code', ...claude },
  codex: { label: 'Codex CLI', ...codex },
  antigravity: { label: 'Antigravity', ...antigravity },
};

export const agentLabel = (id) => AGENTS[id]?.label || id;

/** Guess which agent wrote a transcript from its first lines. */
export function sniffAgent(path) {
  if (statSync(path).isDirectory()) return 'antigravity';
  const rows = readJsonlHead(path);
  const codexish = rows.some((r) => ['session_meta', 'response_item', 'turn_context', 'event_msg'].includes(r.type)
    || (r.type === 'message' && Array.isArray(r.content) && r.content.some((c) => /^(input|output)_text$/.test(c.type))));
  return codexish ? 'codex' : 'claude';
}

/** All known sessions for `cwd` across agents, newest first. */
export function listSessions(cwd, { agent, all = false } = {}) {
  const ids = agent && agent !== 'auto' ? [agent] : Object.keys(AGENTS);
  for (const id of ids) if (!AGENTS[id]) throw new Error(`Unknown agent "${id}". Known: ${Object.keys(AGENTS).join(', ')}`);
  return ids.flatMap((id) => AGENTS[id].findSessions(cwd, { all })).sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Resolve a session reference: a transcript path, a session id (or unique prefix),
 * or nothing (= most recent session for this project).
 */
export function resolveSession(cwd, { agent, session } = {}) {
  if (session && existsSync(session)) {
    const a = agent && agent !== 'auto' ? agent : sniffAgent(session);
    return AGENTS[a].parseSession(session, { cwd });
  }
  const candidates = listSessions(cwd, { agent, all: Boolean(session) });
  const pick = session ? candidates.filter((c) => c.id.startsWith(session)) : candidates.slice(0, 1);
  if (pick.length === 0) {
    const where = agent && agent !== 'auto' ? agentLabel(agent) : 'Claude Code, Codex or Antigravity';
    throw new Error(session
      ? `No session matching "${session}".`
      : `No ${where} sessions found for ${cwd}. Run an agent in this directory first, or pass --session <path>.`);
  }
  if (pick.length > 1) throw new Error(`"${session}" is ambiguous: ${pick.slice(0, 5).map((p) => p.id).join(', ')}…`);
  return AGENTS[pick[0].agent].parseSession(pick[0].path, { cwd });
}
