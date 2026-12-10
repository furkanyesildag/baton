// The agent bus: a tiny, file-based message board + task board under .headagent/bus/.
//
// Every agent's headagent MCP server (and the CLI) reads and writes the same files, so
// Claude Code, Codex, Antigravity, Gemini, Cursor… can talk to each other without a
// daemon, a port, or an account. Writes are serialized with a lock directory.
//
//   .headagent/bus/messages.jsonl   append-only log of messages, task events and results
//   .headagent/bus/state.json       { seq, cursors, agents: {name: presence}, tasks: [...], runs: {id: live team run}, leases: {path: lease} }
//   .headagent/runs/<id>.timeline.jsonl   every state change of a team run (for `headagent top --replay`)

import { appendFileSync, closeSync, mkdirSync, openSync, readSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { join } from 'node:path';
import { HEADAGENT_DIR, ensureIgnored } from './bundle.js';
import { readText, writeText } from './util/fs.js';

const busDir = (root) => join(root, HEADAGENT_DIR, 'bus');
const statePath = (root) => join(busDir(root), 'state.json');
const logPath = (root) => join(busDir(root), 'messages.jsonl');

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Cross-process mutex via atomic mkdir. Stale locks (crashed holders) expire after 10s. */
export function withLock(root, fn) {
  if (!readText(join(root, HEADAGENT_DIR, '.gitignore'))?.includes('bus/')) ensureIgnored(root);
  mkdirSync(busDir(root), { recursive: true });
  const lock = join(busDir(root), '.lock');
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { mkdirSync(lock); break; } catch (e) {
      // On Windows, mkdir on a lock directory that another process is removing fails with
      // EPERM/EACCES instead of EEXIST: treat it as "still held" and retry.
      const busy = e.code === 'EEXIST' || (process.platform === 'win32' && (e.code === 'EPERM' || e.code === 'EACCES'));
      if (!busy) throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 10_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > deadline) throw new Error('Timed out waiting for the headagent bus lock.');
      sleepSync(15);
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

function loadState(root) {
  const raw = readText(statePath(root));
  const s = raw ? JSON.parse(raw) : {};
  return { seq: s.seq || 0, cursors: s.cursors || {}, agents: s.agents || {}, tasks: s.tasks || [], runs: s.runs || {}, leases: s.leases || {} };
}

/** Read-only snapshot of the whole bus state (for dashboards). */
export const readState = (root) => loadState(root);

const saveState = (root, s) => writeText(statePath(root), JSON.stringify(s, null, 2) + '\n');

/** Mutate state under the lock. `fn(state, emit)` — emit(msg) appends to the log with a fresh seq. */
function transact(root, fn) {
  return withLock(root, () => {
    const s = loadState(root);
    const emitted = [];
    const emit = (m) => {
      s.seq += 1;
      const msg = { seq: s.seq, ts: new Date().toISOString(), to: '*', kind: 'message', ...m };
      appendFileSync(logPath(root), JSON.stringify(msg) + '\n');
      emitted.push(msg);
      return msg;
    };
    const result = fn(s, emit);
    saveState(root, s);
    return result;
  });
}

export function readLog(root, { since = 0, limit = Infinity } = {}) {
  const raw = readText(logPath(root)) || '';
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { const m = JSON.parse(line); if (m.seq > since) out.push(m); } catch { /* skip */ }
  }
  return out.slice(-limit);
}

/** Messages appended since byte `offset` (only whole lines): { messages, offset }. Cheap to poll. */
export function readLogFrom(root, offset = 0) {
  let size = 0;
  try { size = statSync(logPath(root)).size; } catch { return { messages: [], offset }; }
  if (size < offset) offset = 0; // the log was replaced
  if (size === offset) return { messages: [], offset };
  let buf;
  const fd = openSync(logPath(root), 'r');
  try { buf = Buffer.alloc(size - offset); readSync(fd, buf, 0, buf.length, offset); } finally { closeSync(fd); }
  const end = buf.lastIndexOf(0x0a);
  if (end < 0) return { messages: [], offset };
  const messages = [];
  for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try { messages.push(JSON.parse(line)); } catch { /* skip */ }
  }
  return { messages, offset: offset + end + 1 };
}

/** Current end of the bus log, for readLogFrom. */
export const logOffset = (root) => { try { return statSync(logPath(root)).size; } catch { return 0; } };

// ------------------------------------------------------------------ presence

const ONLINE_MS = 10 * 60_000;

export function heartbeat(root, agent, info = {}) {
  if (!agent) return;
  transact(root, (s) => {
    s.agents[agent] = { ...(s.agents[agent] || {}), ...info, lastSeen: new Date().toISOString() };
  });
}

export function listAgents(root) {
  const s = loadState(root);
  const now = Date.now();
  return Object.entries(s.agents).map(([name, a]) => ({ name, ...a, online: now - Date.parse(a.lastSeen) < ONLINE_MS }));
}

// ------------------------------------------------------------------ messages

export function send(root, { from, to = '*', text, thread, kind = 'message', data }) {
  if (!text?.trim()) throw new Error('Message text is empty.');
  return transact(root, (s, emit) => {
    if (from) s.agents[from] = { ...(s.agents[from] || {}), lastSeen: new Date().toISOString() };
    return emit({ from: from || 'human', to, text: text.trim(), thread, kind, data });
  });
}

const addressedTo = (m, agent) => m.from !== agent && (m.to === agent || m.to === '*' || m.to === 'all');

/** Unread messages for `agent`; advances its cursor unless `peek`. */
export function inbox(root, agent, { peek = false } = {}) {
  const cursor = loadState(root).cursors[agent] || 0;
  const msgs = readLog(root, { since: cursor }).filter((m) => addressedTo(m, agent));
  if (!peek) {
    const last = readLog(root, { since: cursor }).at(-1)?.seq;
    if (last) transact(root, (s) => { s.cursors[agent] = Math.max(s.cursors[agent] || 0, last); s.agents[agent] = { ...(s.agents[agent] || {}), lastSeen: new Date().toISOString() }; });
  }
  return msgs;
}

/** Long-poll the inbox for up to `seconds`. */
export async function waitInbox(root, agent, seconds = 0, { peek = false, signal } = {}) {
  const until = Date.now() + Math.min(Math.max(seconds, 0), 600) * 1000;
  for (;;) {
    const msgs = inbox(root, agent, { peek: true });
    if (msgs.length || Date.now() >= until || signal?.aborted) return peek ? msgs : inbox(root, agent);
    await sleep(400);
  }
}

// ------------------------------------------------------------------ tasks

const OPEN = new Set(['open']);

export function createTask(root, { title, description = '', assignee = null, from = 'human', dependsOn = [], mode }) {
  if (!title?.trim()) throw new Error('Task needs a title.');
  return transact(root, (s, emit) => {
    const id = `T${s.tasks.length + 1}`;
    const t = {
      id, title: title.trim(), description, assignee: assignee || null, createdBy: from,
      dependsOn, mode: mode || null, status: 'open', claimedBy: null, result: null,
      created: new Date().toISOString(), updated: new Date().toISOString(),
    };
    s.tasks.push(t);
    emit({ from, to: assignee || '*', kind: 'task', text: `New task ${id}: ${t.title}${assignee ? ` (for ${assignee})` : ''}`, data: { task: id } });
    return t;
  });
}

export function listTasks(root, { status, assignee } = {}) {
  return loadState(root).tasks.filter((t) => (!status || t.status === status) && (!assignee || t.assignee === assignee || (!t.assignee && t.status === 'open')));
}

const depsDone = (s, t) => (t.dependsOn || []).every((d) => s.tasks.find((x) => x.id === d)?.status === 'done');

/** Claim a specific task, or the next open one this agent may take (assigned to it or unassigned, deps done). */
export function claimTask(root, agent, id) {
  return transact(root, (s, emit) => {
    const t = id
      ? s.tasks.find((x) => x.id === id)
      : s.tasks.find((x) => OPEN.has(x.status) && x.assignee === agent && depsDone(s, x))
        || s.tasks.find((x) => OPEN.has(x.status) && !x.assignee && depsDone(s, x));
    if (!t) return null;
    if (!OPEN.has(t.status)) throw new Error(`${t.id} is already ${t.status}${t.claimedBy ? ` by ${t.claimedBy}` : ''}.`);
    if (t.assignee && t.assignee !== agent) throw new Error(`${t.id} is assigned to ${t.assignee}.`);
    if (!depsDone(s, t)) throw new Error(`${t.id} is waiting on ${t.dependsOn.join(', ')}.`);
    t.status = 'claimed';
    t.claimedBy = agent;
    t.updated = new Date().toISOString();
    emit({ from: agent, to: t.createdBy, kind: 'status', text: `${agent} claimed ${t.id}: ${t.title}`, data: { task: t.id } });
    return { ...t };
  });
}

export function completeTask(root, agent, id, { result = '', failed = false } = {}) {
  return transact(root, (s, emit) => {
    const t = s.tasks.find((x) => x.id === id);
    if (!t) throw new Error(`No task ${id}.`);
    t.status = failed ? 'failed' : 'done';
    t.claimedBy = t.claimedBy || agent;
    t.result = result;
    t.updated = new Date().toISOString();
    emit({ from: agent, to: t.createdBy, kind: 'result', text: `${t.id} ${t.status} by ${agent}: ${t.title}\n\n${result}`.trim(), data: { task: t.id, status: t.status } });
    return { ...t };
  });
}

/** Put a claimed task back on the board (e.g. a worker crashed). */
export function releaseTask(root, agent, id, reason = '') {
  return transact(root, (s, emit) => {
    const t = s.tasks.find((x) => x.id === id);
    if (!t) throw new Error(`No task ${id}.`);
    t.status = 'open';
    t.claimedBy = null;
    t.updated = new Date().toISOString();
    emit({ from: agent, to: t.createdBy, kind: 'status', text: `${agent} released ${t.id}${reason ? `: ${reason}` : ''}`, data: { task: t.id } });
    return { ...t };
  });
}

// ------------------------------------------------------------------ live runs (team orchestration)

const KEEP_RUNS = 8;
export const timelinePath = (root, id) => join(root, HEADAGENT_DIR, 'runs', `${id}.timeline.jsonl`);

/** Create or update a live run record; `fn(run)` mutates it. Also appends a frame to the run's timeline. */
export function updateRun(root, id, fn) {
  return transact(root, (s) => {
    const run = s.runs[id] || { id };
    fn(run);
    run.updated = new Date().toISOString();
    s.runs[id] = run;
    // The least recently active go first (a conversation continued today stays, however old).
    const active = (x) => Date.parse(s.runs[x].updated || s.runs[x].started || 0) || 0;
    const ids = Object.keys(s.runs).sort((a, b) => active(a) - active(b));
    for (const old of ids.slice(0, Math.max(0, ids.length - KEEP_RUNS))) delete s.runs[old];
    try {
      const tl = timelinePath(root, id);
      mkdirSync(dirname(tl), { recursive: true });
      appendFileSync(tl, JSON.stringify({ t: Date.now(), seq: s.seq, run }) + '\n');
    } catch { /* timeline is best-effort */ }
    return JSON.parse(JSON.stringify(run));
  });
}

/** The active run if there is one, else the most recently updated. */
export function latestRun(root) {
  const runs = Object.values(loadState(root).runs);
  const active = runs.filter((r) => !r.ended);
  const pool = active.length ? active : runs;
  return pool.sort((a, b) => Date.parse(b.updated || 0) - Date.parse(a.updated || 0))[0] || null;
}

// ------------------------------------------------------------------ steering

const BUSY = new Set(['working', 'planning', 'reviewing']);

/**
 * Steer an agent of a team run while it works: post a 'steer' message the run picks up. It stops the
 * agent's CLI and resumes the same session with the message. Returns { msg, run, node, busy }.
 */
export function postSteer(root, { to, text, from = 'human', runId, revise = false } = {}) {
  if (!to) throw new Error('Steer whom? Give an agent name from the run.');
  if (!text?.trim()) throw new Error('The steering message is empty.');
  const run = runId ? loadState(root).runs[runId] : latestRun(root);
  if (!run) throw new Error(runId ? `No run "${runId}".` : 'No team run found. Start one with `headagent team "<goal>"`.');
  if (run.ended) throw new Error(`Run ${run.id} has ended (${run.status}); there is nobody to steer.`);
  const node = run.nodes?.[to];
  if (!node) throw new Error(`No agent "${to}" in run ${run.id}. Agents: ${Object.keys(run.nodes || {}).join(', ')}`);
  // A revise is for any task of the agent, not only the one currently running.
  const task = (run.tasks || []).find((t) => t.assignee === to && t.status === 'running')
    || (revise ? (run.tasks || []).find((t) => t.assignee === to && t.status !== 'running') : null);
  const msg = send(root, { from, to, kind: 'steer', text, data: { run: run.id, ...(task ? { task: task.id } : {}), ...(revise ? { revise: true } : {}) } });
  return { msg, run, node, task: task || null, busy: BUSY.has(node.status), revise };
}

// ------------------------------------------------------------------ file leases

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * Lease files before editing so two agents never change the same file at once.
 * Returns { granted, conflicts: [{ path, holder, until }] }. Leases expire after ttl seconds.
 */
export function claimFiles(root, agent, paths, { ttlSec = 1800, note = '' } = {}) {
  return transact(root, (s, emit) => {
    const now = Date.now();
    const granted = [];
    const conflicts = [];
    for (const raw of paths) {
      const p = norm(raw);
      const l = s.leases[p];
      if (l && l.agent !== agent && Date.parse(l.until) > now) conflicts.push({ path: p, holder: l.agent, until: l.until, note: l.note });
      else { s.leases[p] = { agent, until: new Date(now + ttlSec * 1000).toISOString(), note }; granted.push(p); }
    }
    if (granted.length) emit({ from: agent, kind: 'lease', text: `${agent} is editing ${granted.join(', ')}${note ? ` (${note})` : ''}`, data: { paths: granted } });
    return { granted, conflicts };
  });
}

export function releaseFiles(root, agent, paths) {
  return transact(root, (s, emit) => {
    const mine = Object.keys(s.leases).filter((p) => s.leases[p].agent === agent && (!paths?.length || paths.map(norm).includes(p)));
    for (const p of mine) delete s.leases[p];
    if (mine.length) emit({ from: agent, kind: 'lease', text: `${agent} released ${mine.join(', ')}`, data: { paths: mine, released: true } });
    return mine;
  });
}

export function listLeases(root) {
  const now = Date.now();
  return Object.entries(loadState(root).leases)
    .filter(([, l]) => Date.parse(l.until) > now)
    .map(([path, l]) => ({ path, ...l }));
}
