// A dependency-free MCP server (JSON-RPC 2.0 over stdio).
// Lets any MCP-capable agent read the shared context, append memory, and
// read/write handoffs — so agents can pass the baton to each other themselves.

import { createInterface } from 'node:readline';
import { appendMemory, hasBundle, loadBundle, renderUnified } from './bundle.js';
import { buildHandoff, gitSnapshot, listHandoffs, readHandoff, renderHandoff, resumePrompt, saveHandoff } from './handoff.js';
import { resolveSession } from './sessions/index.js';
import { VERSION } from './version.js';

const SUPPORTED = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'baton_get_context',
    description: 'Get the shared project instructions, rules and memory that every coding agent in this repo should follow. Pass `path` to get only the rules that apply to that file.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Optional repo-relative file path to filter scoped rules.' } } },
  },
  {
    name: 'baton_remember',
    description: 'Save a durable fact about this project (a convention, gotcha, command or decision) to shared memory so other agents and future sessions know it. One short sentence.',
    inputSchema: {
      type: 'object',
      properties: { fact: { type: 'string' }, agent: { type: 'string', description: 'Your name, e.g. claude, codex, cursor.' } },
      required: ['fact'],
    },
  },
  {
    name: 'baton_latest_handoff',
    description: 'Read the most recent handoff left by a previous agent session in this repo: goal, progress, next steps, files touched. Call this at the start of a session to pick up unfinished work.',
    inputSchema: { type: 'object', properties: { ref: { type: 'string', description: 'Optional handoff file name (or part of it). Defaults to the latest.' } } },
  },
  {
    name: 'baton_list_handoffs',
    description: 'List saved handoffs in this repo, newest first.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'baton_read_session',
    description: "Summarize another agent's most recent session in this repo (e.g. what Claude Code or Codex was doing) as a handoff, straight from its transcript. Use when the user says 'continue what <agent> was doing'.",
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ['claude', 'codex', 'auto'], description: 'Which agent\'s transcripts to read. Default: auto (most recent of any).' },
        session: { type: 'string', description: 'Optional session id prefix.' },
      },
    },
  },
  {
    name: 'baton_write_handoff',
    description: 'Before you stop (finished, blocked, or out of context/budget), write a handoff so the next agent — possibly a different tool — can continue. Be concrete: what was done, what is half-done, exact next steps, gotchas.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Your name, e.g. claude, codex, cursor, gemini.' },
        title: { type: 'string', description: 'Short title of the task.' },
        goal: { type: 'string', description: 'What the user ultimately wants.' },
        done: { type: 'array', items: { type: 'string' } },
        in_progress: { type: 'array', items: { type: 'string' } },
        next: { type: 'array', items: { type: 'string' }, description: 'Ordered, concrete next steps.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Key files touched or to look at.' },
        notes: { type: 'string', description: 'Gotchas, decisions, failing tests, open questions.' },
      },
      required: ['agent', 'title', 'goal', 'next'],
    },
  },
];

function root() {
  return process.env.BATON_ROOT || process.cwd();
}

const text = (t) => ({ content: [{ type: 'text', text: t }] });

export function callTool(name, args = {}, cwd = root()) {
  switch (name) {
    case 'baton_get_context': {
      if (!hasBundle(cwd)) return text('No .baton/ bundle in this repo yet (the user can run `baton init`). Fall back to AGENTS.md / CLAUDE.md if present.');
      return text(renderUnified(loadBundle(cwd), { filePath: args.path }));
    }
    case 'baton_remember': {
      const r = appendMemory(cwd, args.fact, args.agent || 'agent');
      return text(r.added ? `Remembered: ${r.text}` : `Already known: ${r.text}`);
    }
    case 'baton_latest_handoff': {
      const h = readHandoff(cwd, args.ref);
      return text(h ? h.markdown : 'No handoffs yet. Try baton_read_session to summarize the last agent session from its transcript.');
    }
    case 'baton_list_handoffs': {
      const hs = listHandoffs(cwd);
      return text(hs.length ? hs.map((h) => `- ${h.file} — ${h.from || '?'} · ${h.status || '?'} · ${h.title || ''}`).join('\n') : 'No handoffs yet.');
    }
    case 'baton_read_session': {
      const s = resolveSession(cwd, { agent: args.agent || 'auto', session: args.session });
      return text(resumePrompt(renderHandoff(buildHandoff(s))));
    }
    case 'baton_write_handoff': {
      const snap = gitSnapshot(cwd);
      const plan = [
        ...(args.done || []).map((t) => ({ text: t, status: 'completed' })),
        ...(args.in_progress || []).map((t) => ({ text: t, status: 'in_progress' })),
      ];
      const h = {
        from: args.agent || 'agent',
        title: args.title,
        created: new Date().toISOString(),
        branch: snap?.branch || null,
        status: (args.in_progress?.length || args.next?.length) ? 'in_progress' : 'done',
        goal: args.goal,
        requests: [],
        plan,
        next: args.next || [],
        files: (args.files || []).map((f) => ({ file: f, edits: null, uncommitted: snap ? snap.dirty.has(f) : null })),
        commands: [],
        git: snap ? { head: snap.head, status: snap.status, diffStat: snap.diffStat } : null,
        notes: args.notes || '',
      };
      const path = saveHandoff(cwd, renderHandoff(h), h);
      return text(`Handoff saved to ${path}. The next agent can load it with baton_latest_handoff or \`baton resume\`.`);
    }
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
  }
}

const RESOURCES = [
  { uri: 'baton://context', name: 'Project context', mimeType: 'text/markdown', description: 'Shared instructions, rules and memory.' },
  { uri: 'baton://handoff/latest', name: 'Latest handoff', mimeType: 'text/markdown', description: 'Where the last agent session left off.' },
];

function readResource(uri, cwd = root()) {
  if (uri === 'baton://context') return hasBundle(cwd) ? renderUnified(loadBundle(cwd)) : 'No .baton/ bundle.';
  if (uri === 'baton://handoff/latest') return readHandoff(cwd)?.markdown || 'No handoffs yet.';
  throw Object.assign(new Error(`Unknown resource: ${uri}`), { code: -32002 });
}

export function handle(msg) {
  const { id, method, params = {} } = msg;
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: SUPPORTED.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED[0],
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'baton', version: VERSION },
        instructions: 'baton shares context between coding agents. At session start call baton_latest_handoff (and baton_get_context if you lack project instructions). Save durable learnings with baton_remember. Before stopping with unfinished work, call baton_write_handoff.',
      };
    case 'ping': return {};
    case 'tools/list': return { tools: TOOLS };
    case 'tools/call':
      try { return callTool(params.name, params.arguments || {}); }
      catch (e) {
        if (e.code === -32602) throw e;
        return { ...text(`Error: ${e.message}`), isError: true };
      }
    case 'resources/list': return { resources: RESOURCES };
    case 'resources/read': return { contents: [{ uri: params.uri, mimeType: 'text/markdown', text: readResource(params.uri) }] };
    case 'prompts/list': return { prompts: [] };
    default:
      if (id === undefined) return undefined; // notification
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

export function serve({ input = process.stdin, output = process.stdout } = {}) {
  const rl = createInterface({ input, crlfDelay: Infinity });
  const send = (o) => output.write(JSON.stringify(o) + '\n');
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    const batch = Array.isArray(msg) ? msg : [msg];
    for (const m of batch) {
      try {
        const result = handle(m);
        if (m.id !== undefined && result !== undefined) send({ jsonrpc: '2.0', id: m.id, result });
      } catch (e) {
        if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: e.code || -32603, message: e.message } });
      }
    }
  });
  return new Promise((resolve) => rl.on('close', resolve));
}
