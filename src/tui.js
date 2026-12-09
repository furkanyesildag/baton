// `headagent top`: a live terminal dashboard of the agent team. Zero dependencies, plain ANSI.
//
//   ORG chart (who leads whom, vendor · model, status, current task)
//   TASKS (progress, who is on what, what waits on what)
//   MESSAGES (assignments, results, member-to-member chatter, file leases)
//
// renderDashboard() is a pure function of a snapshot, so it is unit-tested and also used to
// render the README animation from a real run's timeline.

import { latestRun, listAgents, listLeases, readLog, readState, timelinePath } from './bus.js';
import { readText } from './util/fs.js';
import { join } from 'node:path';
import { activityOf } from './runners.js';

const ESC = '\x1b[';
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const VENDOR = { claude: '38;5;209', codex: '38;5;114', gemini: '38;5;75', antigravity: '38;5;141', opencode: '38;5;180' };

export const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const vlen = (s) => [...stripAnsi(s)].length;

function cut(s, w) {
  if (w <= 0) return '';
  if (vlen(s) <= w) return s;
  // Cut by visible chars, keep escape codes intact.
  let out = ''; let n = 0;
  const styled = String(s).includes('\x1b[');
  for (const part of String(s).split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
    if (part.startsWith('\x1b[')) { out += part; continue; }
    for (const ch of part) { if (n >= w - 1) return `${out}…${styled ? `${ESC}0m` : ''}`; out += ch; n++; }
  }
  return out;
}
const pad = (s, w) => { const c = cut(s, w); return c + ' '.repeat(Math.max(0, w - vlen(c))); };

function painter(color) {
  const p = (code) => (s) => (color ? `${ESC}${code}m${s}${ESC}0m` : String(s));
  return {
    bold: p(1), dim: p(2), green: p(32), yellow: p(33), red: p(31), cyan: p(36), magenta: p(35), inv: p('7'),
    vendor: (agent, s) => (color ? `${ESC}${VENDOR[agent] || '38;5;250'}m${s}${ESC}0m` : String(s)),
  };
}

export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

const money = (n) => (n ? `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}` : '');

function statusCell(n, P, now, frame) {
  const since = n.since ? fmtDuration(now - Date.parse(n.since)) : '';
  switch (n.status) {
    case 'planning': return P.magenta(`◆ planning ${since}`);
    case 'reviewing': return P.magenta(`◆ reviewing ${since}`);
    case 'supervising': return P.cyan('◇ supervising');
    case 'working': return P.yellow(`${SPIN[frame % SPIN.length]} working ${since}`);
    case 'waiting': return P.dim('○ waiting');
    case 'done': return P.green('✓ done');
    case 'failed': return P.red('✗ failed');
    default: return P.dim('· idle');
  }
}

const RUN_STATUS = {
  planning: ['magenta', '◆ planning'], running: ['yellow', '● running'], supervising: ['yellow', '● running'],
  reviewing: ['magenta', '◆ reviewing'], approved: ['green', '✓ approved'], done: ['green', '✓ done'],
  'changes-requested': ['yellow', '! changes requested'], failed: ['red', '✗ failed'],
  auditing: ['magenta', '◎ auditing'], 'audit-rejected': ['red', '✗ auditor rejected'],
};

function msgLine(m, P, nodes) {
  const who = (name) => P.vendor(nodes?.[name]?.agent, name);
  let first = String(m.text || '').split('\n')[0];
  if (m.kind === 'result') {
    // "T1 done by builder: <title>\n\n<report>" → "T1 done: <first line of the report>"
    const body = String(m.text).split('\n').slice(1).map((l) => l.replace(/^\s*#{1,6}\s+/, '').replace(/[*`]/g, '').trim()).find((l) => l && !/^[-_=]{3,}$/.test(l));
    const head = first.match(/^(T\d+ \w+)/)?.[1];
    if (head && body) first = `${head}: ${body}`;
  }
  if (m.kind === 'review' || m.kind === 'audit') {
    const body = String(m.text).split('\n').slice(1).map((l) => l.replace(/^\s*#{1,6}\s+/, '').replace(/[*`]/g, '').trim()).find((l) => l && !/^VERDICT:/i.test(l) && !/^[-_=]{3,}$/.test(l));
    if (body) first = `${first} — ${body}`;
  }
  if (m.kind === 'plan' && first.endsWith(':')) first = `${first} ${String(m.text).split('\n').slice(1).filter(Boolean).map((l) => l.replace(/^\S+ → /, '→ ')).join(' · ')}`;
  if (m.kind === 'task') first = first.replace(/^New task /, '').replace(/ \(for [^)]+\)$/, '');
  const to = m.to === '*' || m.to === 'all' ? P.dim('all') : who(m.to);
  const kind = {
    task: P.cyan('assign'), result: m.data?.status === 'failed' || /FAILED/.test(first) ? P.red('result') : P.green('result'),
    plan: P.magenta('plan'), review: P.magenta('review'), audit: P.magenta('audit'), lease: P.yellow('lease'), status: P.dim('status'), message: P.bold('msg'),
  }[m.kind] || P.dim(m.kind || 'msg');
  const t = new Date(m.ts).toLocaleTimeString([], { hour12: false });
  return `${P.dim(t)}  ${pad(`${who(m.from)} ${P.dim('→')} ${to}`, 22)} ${pad(kind, 7)} ${first}`;
}

/**
 * Render one frame.
 * @param {{run?, agents?, tasks?, messages?, leases?, demo?, source?}} snap
 */
export function renderDashboard(snap, { width = 100, height = 34, color = true, now = Date.now(), frame = 0, selected = -1, interactive = false } = {}) {
  const sel = selected >= 0 ? selectables(snap)[selected] : null;
  const mark = (line, on) => (on ? `${painter(color).cyan('❯')}${line.slice(1)}` : line);
  const W = Math.max(60, width);
  const P = painter(color);
  const run = snap.run;
  const lines = [];
  const rule = P.dim('─'.repeat(W));
  const section = (title, extra = '') => lines.push(`${P.bold(title)}${extra ? `  ${extra}` : ''}`);

  // ---- header
  const title = `${P.bold(P.cyan(' headagent'))} ${P.dim('▸')} ${run ? P.bold('team') : P.bold('top')}${snap.demo ? ` ${P.inv(' SIMULATED ')}` : ''}${snap.source ? ` ${P.dim(snap.source)}` : ''}`;
  let right = '';
  if (run) {
    const leadNode = Object.values(run.nodes || {}).find((n) => n.depth === 0 && !n.auditor);
    const live = !run.ended && (run.status === 'auditing' ? 'auditing' : leadNode && { planning: 'planning', supervising: 'running', reviewing: 'reviewing' }[leadNode.status]);
    const [col, label] = RUN_STATUS[live || run.status] || ['dim', run.status];
    const end = run.ended ? Date.parse(run.ended) : now;
    const audit = run.audit ? (run.audit.status === 'APPROVE' ? P.green('audited ✓') : run.audit.status === 'CHANGES' ? P.yellow(`audit ✗${run.audit.round > 1 ? ` ×${run.audit.round}` : ''}`) : run.audit.status === 'reviewing' ? P.magenta('auditing') : P.dim('audit pending')) : '';
    right = [P[col](label), audit, run.worktrees ? P.dim('worktrees') : '', run.rounds > 1 ? `round ${run.round}/${run.rounds}` : '', fmtDuration(end - Date.parse(run.started)), money(run.costUsd)].filter(Boolean).join(P.dim(' · '));
  } else right = P.dim(new Date(now).toLocaleTimeString([], { hour12: false }));
  const goal = run ? `  ${P.dim('“')}${run.goal}${P.dim('”')}` : '';
  const leftW = W - vlen(right) - 1;
  lines.push(pad(title + cut(goal, Math.max(0, leftW - vlen(title))), leftW) + ' ' + right);
  lines.push(rule);

  // ---- org chart
  if (run) {
    const order = run.order || Object.keys(run.nodes || {});
    const nameW = Math.min(26, Math.max(14, ...order.map((k) => run.nodes[k].prefix.length + k.length + 5)));
    const labelW = Math.min(34, Math.max(18, ...order.map((k) => run.nodes[k].label.length + 2)));
    const statW = 17;
    const costW = 8;
    const nowW = Math.max(10, W - nameW - labelW - statW - costW - 2);
    section('ORGANIZATION', P.dim(`${order.length} agents · ${new Set(order.map((k) => run.nodes[k].agent)).size} vendor(s)`));
    for (const k of order) {
      const n = run.nodes[k];
      const branch = n.auditor ? P.magenta('◎ ') : n.depth === 0 ? P.yellow('★ ') : P.dim(`${n.prefix}${n.last ? '└─ ' : '├─ '}`);
      const name = n.depth === 0 || (run.nodes[k] && order.some((o) => run.nodes[o].parent === k)) ? P.bold(k) : k;
      const label = P.vendor(n.agent, n.label);
      const task = n.task ? (n.status === 'working' || n.status === 'waiting' || n.depth === 0 ? n.task : P.dim(n.task)) : '';
      const cost = n.costUsd ? P.dim(money(n.costUsd)) : n.tokens ? P.dim(`${Math.round(n.tokens / 1000)}k tok`) : '';
      lines.push(mark(` ${pad(branch + name, nameW)}${pad(label, labelW)}${pad(statusCell(n, P, now, frame), statW)}${pad(task, nowW)} ${pad(cost, costW - 1)}`, sel?.type === 'node' && sel.id === k));
    }
    lines.push('');
  } else {
    const agents = snap.agents || [];
    section('AGENTS ON THE BUS', P.dim(`${agents.filter((a) => a.online).length} online`));
    if (!agents.length) lines.push(P.dim('  nobody yet — start a team with `headagent team "<goal>"`, or connect agents with `headagent setup`'));
    for (const a of agents.slice(0, 8)) {
      lines.push(`  ${a.online ? P.green('●') : P.dim('○')} ${pad(P.vendor(a.name, a.name), 16)} ${P.dim(`last seen ${fmtDuration(now - Date.parse(a.lastSeen))} ago${a.client ? ` · ${a.client}` : ''}`)}`);
    }
    lines.push('');
  }

  // ---- tasks
  const tasks = run ? run.tasks || [] : (snap.tasks || []).map((t) => ({ ...t, assignee: t.claimedBy || t.assignee || 'anyone', status: { open: 'waiting', claimed: 'running' }[t.status] || t.status }));
  if (tasks.length) {
    const done = tasks.filter((t) => t.status === 'done').length;
    const failed = tasks.filter((t) => ['failed', 'skipped'].includes(t.status)).length;
    const active = tasks.filter((t) => t.status === 'running').length;
    const barW = Math.min(24, Math.max(10, Math.floor(W / 5)));
    const fill = Math.round((done / tasks.length) * barW);
    const failFill = Math.round((failed / tasks.length) * barW);
    const bar = P.green('█'.repeat(fill)) + P.red('█'.repeat(Math.min(failFill, barW - fill))) + P.dim('░'.repeat(Math.max(0, barW - fill - failFill)));
    section('TASKS', `${bar} ${done}/${tasks.length} done${active ? P.dim(` · ${active} running`) : ''}${failed ? P.red(` · ${failed} failed`) : ''}`);
    const icon = { done: P.green('✓'), failed: P.red('✗'), skipped: P.red('–'), running: P.yellow(SPIN[frame % SPIN.length]), waiting: P.dim('○') };
    const maxTasks = Math.max(3, Math.min(tasks.length, height - lines.length - 9));
    let shown = tasks.length > maxTasks ? [...tasks.filter((t) => t.status === 'running'), ...tasks.filter((t) => t.status !== 'running')].slice(0, maxTasks) : tasks;
    if (sel?.type === 'task' && !shown.some((t) => t.id === sel.id)) shown = [...shown.slice(0, -1), tasks.find((t) => t.id === sel.id)].filter(Boolean);
    for (const t of shown) {
      const who = P.vendor(run?.nodes?.[t.assignee]?.agent, t.assignee);
      const time = t.durationMs ? P.dim(fmtDuration(t.durationMs)) : t.status === 'running' && t.startedAt ? P.yellow(fmtDuration(now - Date.parse(t.startedAt))) : '';
      const deps = t.status === 'waiting' && t.dependsOn?.length ? P.dim(` (after ${t.dependsOn.join(', ')})`) : '';
      const mode = t.mode === 'read' ? P.dim(' read') : '';
      lines.push(mark(` ${icon[t.status] || P.dim('·')} ${pad(P.bold(t.id), 5)}${pad(who, 13)}${pad(`${t.title}${deps}${mode}`, W - 30)} ${pad(time, 8)}`, sel?.type === 'task' && sel.id === t.id));
    }
    if (shown.length < tasks.length) lines.push(P.dim(`   … ${tasks.length - shown.length} more`));
    lines.push('');
  }

  // ---- leases
  const leases = snap.leases || [];
  if (leases.length) {
    section('FILE LEASES');
    lines.push(' ' + cut(leases.map((l) => `${P.yellow(l.path)} ${P.dim('←')} ${P.vendor(run?.nodes?.[l.agent]?.agent || l.agent, l.agent)}`).join(P.dim('   ')), W - 1));
    lines.push('');
  }

  // ---- messages
  const room = Math.max(3, height - lines.length - 3);
  const msgs = (snap.messages || []).filter((m) => !(m.kind === 'status' && / claimed T\d+/.test(m.text))).slice(-room);
  section('MESSAGES', P.dim('the team bus — every agent reads and writes it'));
  if (!msgs.length) lines.push(P.dim('  (quiet)'));
  for (const m of msgs) lines.push(' ' + cut(msgLine(m, P, run?.nodes), W - 1));

  lines.push(rule);
  const foot = run?.ended
    ? `${run.status === 'approved' ? P.green(run.audit?.status === 'APPROVE' ? 'Lead approved the result, and the independent auditor agreed.' : 'Lead approved the result.') : run.status === 'audit-rejected' ? P.red('The independent auditor rejected the result — see its findings in the report.') : `Run ${run.status}.`}  ${P.dim('Report in .headagent/runs/ · q to quit')}`
    : P.dim('q quit · headagent log -f for full messages · headagent tasks for results');
  lines.push(cut(interactive && run ? `${P.dim('↑↓ pick an agent or task · Enter what it was told and what it is doing')}${run.brief ? P.dim(' · b brief') : ''}${P.dim(' · q quit')}${run.ended ? `  ${foot}` : ''}` : foot, W));
  return lines.map((l) => cut(l, W)).join('\n');
}

// ------------------------------------------------------------------ snapshots

/** Rows you can pick in the dashboard: the org chart's agents, then the tasks. */
export function selectables(snap) {
  const run = snap.run;
  if (!run) return [];
  return [...(run.order || Object.keys(run.nodes || {})).map((id) => ({ type: 'node', id })), ...(run.tasks || []).map((t) => ({ type: 'task', id: t.id }))];
}

/** Keys in the live dashboard → next view state. Pure, for tests. */
export function dashKey(state, key, count) {
  const s = { ...state };
  const up = key === '\u001b[A' || key === 'k';
  const down = key === '\u001b[B' || key === 'j';
  if (key === 'q' || key === '\u0003') return { ...s, quit: true };
  if (s.view === 'main') {
    if (key === '\u001b') return { ...s, quit: true };
    if (!count) return s;
    if (up) s.selected = s.selected <= 0 ? count - 1 : s.selected - 1;
    else if (down) s.selected = s.selected < 0 || s.selected >= count - 1 ? 0 : s.selected + 1;
    else if ((key === '\r' || key === '\n' || key === '\u001b[C' || key === 'l') && s.selected >= 0) { s.view = 'detail'; s.scroll = 0; }
    else if (key === 'b') { s.view = 'brief'; s.scroll = 0; }
    return s;
  }
  if (key === '\u001b' || key === '\u001b[D' || key === 'h' || key === '\u007f' || key === '\r' || key === '\n') return { ...s, view: 'main', scroll: 0 };
  if (up) s.scroll = Math.max(0, s.scroll - 1);
  else if (down) s.scroll += 1;
  else if (key === ' ' || key === '\u001b[6~') s.scroll += 10;
  else if (key === '\u001b[5~') s.scroll = Math.max(0, s.scroll - 10);
  return s;
}

function wrapText(text, width, indent = '  ') {
  const w = Math.max(20, width - indent.length);
  const out = [];
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const lead = raw.match(/^\s*/)[0];
    let line = '';
    for (const word of raw.trim().split(/\s+/)) {
      if (!word) continue;
      if (line && vlen(lead + line + ' ' + word) > w) { out.push(indent + lead + line); line = word; } else line = line ? `${line} ${word}` : word;
    }
    out.push(indent + lead + line);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out;
}

/**
 * The detail view: for an agent, what it is doing now and its tasks; for a task, the lead's
 * instructions, the live activity, the result and the merge; or the agreed brief.
 * readLog(name) → raw output of a log file (or null).
 */
export function renderDetail(snap, sel, { width = 100, height = 34, color = true, now = Date.now(), frame = 0, scroll = 0, readLog = () => null, view = 'detail' } = {}) {
  const W = Math.max(60, width);
  const P = painter(color);
  const run = snap.run || {};
  const body = [];
  const section = (t, extra = '') => { body.push(''); body.push(`${P.bold(t)}${extra ? `  ${P.dim(extra)}` : ''}`); };
  const activity = (agent, logName, live) => {
    const raw = logName && !snap.steps ? readLog(logName) : null;
    const steps = snap.steps ? snap.steps[logName] || [] : raw ? activityOf(agent, raw) : [];
    section('ACTIVITY', live ? 'live — what the agent is doing' : 'what the agent did');
    if (!steps.length) body.push(P.dim(raw ? '  (this CLI only reports at the end)' : '  (nothing yet)'));
    else if (snap.demo) body.push(P.dim('  (simulated)'));
    for (const st of steps.slice(-40)) body.push(`  ${st.startsWith('$') ? P.yellow(st) : st.startsWith('edit') || st.startsWith('create') ? P.green(st) : st.startsWith('›') ? P.dim(st) : st}`);
    if (live) body.push(`  ${P.yellow(SPIN[frame % SPIN.length])}`);
  };
  let title = '';
  if (view === 'brief') {
    title = `${P.bold('Brief')} ${P.dim('· agreed with the human before the team started')}`;
    body.push(...(run.brief ? wrapText(run.brief, W) : [P.dim('  This run had no brief (it started without the lead\'s questions).')]));
  } else if (sel?.type === 'node') {
    const n = run.nodes?.[sel.id];
    if (n) {
      title = `${n.auditor ? P.magenta('◎') : n.depth === 0 ? P.yellow('★') : P.dim('•')} ${P.bold(sel.id)}  ${P.vendor(n.agent, n.label)}  ${statusCell(n, P, now, frame)}${n.costUsd ? P.dim(`  ${money(n.costUsd)}`) : ''}${n.tokens ? P.dim(`  ${Math.round(n.tokens / 1000)}k tokens`) : ''}`;
      body.push(`  ${P.dim('role')} ${n.role || '—'}   ${P.dim('mode')} ${n.mode}${n.parent ? `   ${P.dim('reports to')} ${n.parent}` : ''}`);
      if (n.task) body.push(`  ${P.dim('now')}  ${n.task}`);
      activity(n.agent, n.log, ['working', 'planning', 'reviewing'].includes(n.status));
      const mine = (run.tasks || []).filter((t) => t.assignee === sel.id);
      if (mine.length) {
        section('TASKS');
        for (const t of mine) body.push(`  ${{ done: P.green('✓'), failed: P.red('✗'), running: P.yellow('⠿'), skipped: P.red('–') }[t.status] || P.dim('○')} ${P.bold(t.id)} ${t.title}${t.durationMs ? P.dim(`  ${fmtDuration(t.durationMs)}`) : ''}`);
      }
    }
  } else if (sel?.type === 'task') {
    const t = (run.tasks || []).find((x) => x.id === sel.id);
    if (t) {
      const n = run.nodes?.[t.assignee] || {};
      const time = t.durationMs ? fmtDuration(t.durationMs) : t.startedAt ? fmtDuration(now - Date.parse(t.startedAt)) : '';
      title = `${P.bold(t.id)}  ${t.title}  ${P.dim('·')} ${P.vendor(n.agent, t.assignee)} ${P.dim(`(${n.label || ''})`)}  ${P.dim(t.mode)}  ${{ done: P.green('✓ done'), failed: P.red('✗ failed'), running: P.yellow('running'), skipped: P.red('skipped'), waiting: P.dim('waiting') }[t.status] || t.status}${time ? P.dim(`  ${time}`) : ''}`;
      if (t.dependsOn?.length) body.push(`  ${P.dim('after')} ${t.dependsOn.join(', ')}`);
      section('INSTRUCTIONS', `what ${t.lead || 'the lead'} told ${t.assignee}`);
      body.push(...(t.prompt ? wrapText(t.prompt, W) : [P.dim('  (not recorded)')]));
      activity(n.agent, t.log, t.status === 'running');
      if (t.result) { section('RESULT', `${t.assignee}'s report`); body.push(...wrapText(t.result, W)); }
      if (t.merge) { section('WORKTREE'); body.push(...wrapText(t.merge, W)); }
    }
  }
  // Markdown headings and bold read better as terminal styles.
  for (let i = 0; i < body.length; i++) {
    const h = stripAnsi(body[i]).match(/^(\s*)#{1,6}\s+(.*)$/);
    if (h) body[i] = `${h[1]}${P.bold(h[2])}`;
    else body[i] = body[i].replace(/\*\*([^*]+)\*\*/g, (_, x) => P.bold(x));
  }
  const head = [cut(` ${title}`, W), P.dim('─'.repeat(W))];
  const foot = [P.dim('─'.repeat(W)), P.dim(`Esc back · ↑↓ scroll${body.length > height - 4 ? ` (${Math.min(scroll + 1, body.length)}/${body.length})` : ''} · q quit`)];
  const room = Math.max(3, height - head.length - foot.length);
  const top = Math.max(0, Math.min(scroll, body.length - room));
  const page = body.slice(top, top + room);
  return [...head, ...page.map((l) => cut(l, W)), ...Array(Math.max(0, room - page.length)).fill(''), ...foot].join('\n');
}

export function snapshot(root, { runId } = {}) {
  const st = readState(root);
  const run = runId ? st.runs[runId] || null : latestRun(root);
  let messages = readLog(root, { limit: 200 });
  if (run) messages = messages.filter((m) => Date.parse(m.ts) >= Date.parse(run.started) - 1000);
  return { run, root, agents: listAgents(root), tasks: st.tasks, messages: messages.slice(-60), leases: listLeases(root) };
}

/** Frames of a recorded run: [{ t, snap }] from .headagent/runs/<id>.timeline.jsonl + the bus log. */
export function loadTimeline(root, idOrPath) {
  const path = idOrPath.endsWith('.jsonl') ? idOrPath : timelinePath(root, idOrPath);
  const raw = readText(path);
  if (!raw) throw new Error(`No timeline at ${path}.`);
  const entries = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const log = readLog(root);
  return entries.map((e) => ({
    t: e.t,
    snap: { run: e.run, root, messages: log.filter((m) => m.seq <= e.seq && Date.parse(m.ts) >= Date.parse(e.run.started) - 1000).slice(-60), leases: [] },
  }));
}

// ------------------------------------------------------------------ live loop

/**
 * Redraw `getSnap()` until `done()` is true, the signal aborts, or the user presses q.
 * Uses the alternate screen; returns the last rendered frame (without colors if !color).
 */
export async function liveDashboard(getSnap, { interval = 250, signal, done, out = process.stdout, input = process.stdin, now = () => Date.now(), holdMs = 0 } = {}) {
  const color = !process.env.NO_COLOR;
  let frame = 0;
  let quit = false;
  let ui = { view: 'main', selected: -1, scroll: 0 };
  let current = null;
  const readLog = (name) => (current?.root && current.run?.id ? readText(join(current.root, '.headagent', 'runs', current.run.id, name)) : null);
  let redraw = () => {};
  const onKey = (k) => {
    ui = dashKey(ui, String(k), current ? selectables(current).length : 0);
    if (ui.quit) quit = true;
    redraw();
  };
  const raw = input?.isTTY && input.setRawMode;
  if (raw) { input.setRawMode(true); input.resume(); input.on('data', onKey); }
  out.write(`${ESC}?1049h${ESC}?25l`);
  const restore = () => out.write(`${ESC}?25h${ESC}?1049l`);
  process.once('exit', restore);
  let last = '';
  let finishedAt = null;
  try {
    const paint = (advance) => {
      const opts = { width: out.columns || 100, height: out.rows || 34, color, now: now(), frame: advance ? frame++ : frame };
      const sel = ui.selected >= 0 ? selectables(current)[ui.selected] : null;
      const screen = ui.view === 'main' || (!sel && ui.view === 'detail')
        ? renderDashboard(current, { ...opts, selected: ui.selected, interactive: Boolean(raw) })
        : renderDetail(current, sel, { ...opts, scroll: ui.scroll, readLog, view: ui.view });
      if (ui.view === 'main') last = screen;
      out.write(`${ESC}H${screen.split('\n').map((l) => `${l}${ESC}K`).join('\n')}${ESC}J`);
    };
    redraw = () => { if (current && !quit) paint(false); };
    for (;;) {
      const snap = getSnap();
      current = snap;
      paint(true);
      if (ui.view !== 'main') last = renderDashboard(snap, { width: out.columns || 100, height: out.rows || 34, color, now: now(), frame });
      if (quit || signal?.aborted) break;
      // Once you start looking around, the screen stays until you press q.
      if (done?.(snap) && (ui.selected < 0 || !raw)) { finishedAt ??= Date.now(); if (Date.now() - finishedAt >= holdMs) break; }
      await new Promise((r) => setTimeout(r, interval));
    }
  } finally {
    if (raw) { input.off('data', onKey); input.setRawMode(false); input.pause(); }
    process.off('exit', restore);
    restore();
  }
  return { frame: last, quit };
}

// ------------------------------------------------------------------ demo

/**
 * A scripted, clearly-labelled simulated run of a mixed-vendor team with a sub-team, so people
 * can see the dashboard without installing or paying for anything. Returns snapshot(tMs).
 */
const DEMO_PROMPTS = {
  T1: 'Add a token-bucket rate limiter as Express middleware in src/middleware/rateLimit.ts and mount it in src/server.ts for /api. Key by API token; anonymous requests by client IP, trusting X-Forwarded-For only from the proxies in config.trustedProxies. 100 req/min, burst 20. Over the limit: 429 with a Retry-After header in seconds. Add tests for the limit, the header and the spoofed-header case. Lease the files before you edit.',
  T2: 'Show a retry banner in the web app when the API answers 429: count down from Retry-After and retry once. Lead your sub-team: ui builds the component, a11y audits it.',
  T3: 'Review T1\'s limiter for bypasses: spoofed X-Forwarded-For, IPv6 address rotation, many tokens exhausting memory. Read-only: report findings with file and line.',
  T4: 'Build <RetryBanner/> in web/src/components: listen for 429 from the API client, read Retry-After, show a countdown, retry once. Add a story and tests.',
  T5: 'Audit <RetryBanner/> for accessibility: it must be announced (aria-live) without stealing focus, and meet contrast. Read-only: list issues.',
};

const DEMO_STEPS = {
  'lead-plan': [[1, 'read README.md'], [2, 'search app.use('], [3, 'read src/server.ts'], [4, 'read web/src/api/client.ts'], [5, '› Plan: 3 tasks, backend first, banner and review after it']],
  T1: [[6, 'read src/server.ts'], [7, 'search trustedProxies'], [9, 'create src/middleware/rateLimit.ts'], [11, 'edit src/server.ts'], [13, 'create test/rateLimit.test.ts'], [15, '$ npm test'], [18, '› 9 new tests pass; npm test is green']],
  T3: [[20, 'read src/middleware/rateLimit.ts'], [22, 'search x-forwarded-for'], [24, '$ npm test -- rateLimit'], [27, '› No bypass found; suggest an LRU cap on the bucket map']],
  T2: [[20, '› splitting the banner work for ui and a11y']],
  T4: [[24, 'read web/src/api/client.ts'], [26, 'create web/src/components/RetryBanner.tsx'], [29, 'create web/src/components/RetryBanner.test.tsx'], [31, '$ npm run test --workspace web'], [32, '› Banner with countdown, 3 tests pass']],
  T5: [[34, 'read web/src/components/RetryBanner.tsx'], [36, '$ npm run lint --workspace web'], [38, '› aria-live missing; contrast OK']],
  'lead-review': [[44, '$ git diff --stat'], [45, 'read src/middleware/rateLimit.ts'], [46, 'read web/src/components/RetryBanner.tsx'], [47, '$ npm test'], [49, '› Approve: every acceptance criterion is met']],
  audit: [[51, '$ git diff'], [52, '$ npm test'], [54, 'read test/rateLimit.test.ts'], [56, '› Approve: the diff matches the reports']],
};

export function demoRun({ start = Date.now() } = {}) {
  const N = (name, agent, model, label, depth, parent, last, prefix, role, mode = 'write') =>
    ({ name, agent, model, label, depth, parent, last, prefix, role, mode, status: 'idle', task: null, since: null, costUsd: 0, tokens: 0, runs: 0 });
  const nodes = {
    auditor: { ...N('auditor', 'codex', 'gpt-5.5', 'Codex CLI · gpt-5.5', 0, null, true, '', 'independent auditor', 'read'), auditor: true },
    lead: N('lead', 'claude', 'claude-fable-5-2', 'Claude Code · claude-fable-5-2', 0, null, true, '', 'lead', 'read'),
    backend: N('backend', 'codex', 'gpt-5.5', 'Codex CLI · gpt-5.5', 1, 'lead', false, '', 'API & middleware'),
    frontend: N('frontend', 'gemini', 'gemini-3-pro', 'Gemini CLI · gemini-3-pro', 1, 'lead', false, '', 'leads the UI sub-team'),
    ui: N('ui', 'antigravity', null, 'Antigravity CLI (agy)', 2, 'frontend', false, '│  ', 'components'),
    a11y: N('a11y', 'claude', 'claude-haiku-5-5', 'Claude Code · claude-haiku-5-5', 2, 'frontend', true, '│  ', 'accessibility audit', 'read'),
    review: N('review', 'claude', 'claude-sonnet-5-5', 'Claude Code · claude-sonnet-5-5', 1, 'lead', true, '', 'security review', 'read'),
  };
  const goal = 'Add rate limiting to the public API and show a friendly retry banner in the web app';
  const iso = (s) => new Date(start + s * 1000).toISOString();
  const T = (id, title, assignee, mode, dependsOn = []) => ({ id, title, assignee, mode, dependsOn, status: 'waiting', startedAt: null, durationMs: null, lead: assignee === 'ui' || assignee === 'a11y' ? 'frontend' : 'lead', prompt: DEMO_PROMPTS[id], log: id, result: null });
  const brief = '## Goal\nRate-limit the public API and tell web users when to retry.\n\n## Decisions\n- Limit per API token; anonymous calls by client IP, trusting X-Forwarded-For only from configured proxies (your answer).\n- 100 requests/minute, burst 20 (lead\'s recommendation).\n- 429 responses carry Retry-After in seconds.\n- The web banner counts down and retries once; it never blocks the page.\n\n## Acceptance criteria\n- [ ] 101st request in a minute gets 429 with Retry-After\n- [ ] Tokens and IPs have separate buckets; spoofed X-Forwarded-For is ignored\n- [ ] Banner announces itself to screen readers (aria-live) without stealing focus\n- [ ] Existing tests pass, new ones cover the limiter and the banner\n\n## Out of scope\n- Per-endpoint limits, Redis-backed buckets';
  // [second, mutate(run, say)]
  const script = [
    [0, (r, say) => { r.status = 'planning'; node(r, 'lead', 'planning', 'splitting the goal into tasks', 0); say('lead', '*', 'status', 'Team run started: ' + goal); }],
    [5, (r, say) => {
      node(r, 'lead', 'supervising', '3 task(s) assigned', 5, 0.21); r.status = 'running';
      r.tasks = [
        T('T1', 'Token-bucket limiter middleware + 429 responses', 'backend', 'write'),
        T('T2', 'Retry banner for 429s in the web app', 'frontend', 'write', ['T1']),
        T('T3', 'Security review of the limiter (bypass, IPv6, proxies)', 'review', 'read', ['T1']),
      ];
      say('lead', '*', 'plan', 'Plan (3 tasks): T1 → backend · T2 → frontend after T1 · T3 → review after T1');
      say('lead', 'backend', 'task', 'New task T1: Token-bucket limiter middleware + 429 responses');
      node(r, 'frontend', 'waiting', 'T2 Retry banner for 429s', 5); node(r, 'review', 'waiting', 'T3 Security review', 5);
    }],
    [6, (r, say) => { task(r, 'T1', 'running', 6); node(r, 'backend', 'working', 'T1 Token-bucket limiter middleware', 6); say('backend', '*', 'lease', 'backend is editing src/middleware/rateLimit.ts, src/server.ts'); r.leases = [{ path: 'src/middleware/rateLimit.ts', agent: 'backend' }, { path: 'src/server.ts', agent: 'backend' }]; }],
    [13, (r, say) => { say('backend', 'review', 'message', 'Heads-up: keys are per API token, falling back to client IP behind trusted proxies only.'); }],
    [19, (r, say) => {
      task(r, 'T1', 'done', 19, 13, 'Added src/middleware/rateLimit.ts: a token bucket per API token (client IP for anonymous calls, X-Forwarded-For only from trusted proxies). 429 responses set Retry-After. 9 new tests, all passing; npm test is green.'); node(r, 'backend', 'done', 'T1 Token-bucket limiter middleware', 19, 0.34, 48_000); r.leases = [];
      say('backend', 'lead', 'result', 'T1 done by backend: limiter + Retry-After header, 9 tests passing');
      task(r, 'T3', 'running', 19); node(r, 'review', 'working', 'T3 Security review of the limiter', 19);
      task(r, 'T2', 'running', 19); node(r, 'frontend', 'planning', 'T2 → splitting for the UI sub-team', 19);
    }],
    [23, (r, say) => {
      node(r, 'frontend', 'supervising', '2 task(s) assigned', 23, 0.05, 21_000);
      r.tasks.push(T('T4', 'RetryBanner component wired to 429 + Retry-After', 'ui', 'write'), T('T5', 'Audit banner: aria-live, focus, contrast', 'a11y', 'read', ['T4']));
      say('frontend', 'ui', 'task', 'New task T4: RetryBanner component wired to 429 + Retry-After');
      task(r, 'T4', 'running', 23); node(r, 'ui', 'working', 'T4 RetryBanner component', 23); node(r, 'a11y', 'waiting', 'T5 Audit banner', 23);
    }],
    [28, (r, say) => { task(r, 'T3', 'done', 28, 9, 'No bypass found: spoofed X-Forwarded-For from untrusted peers is ignored, IPv6 /64s share a bucket. Suggestion: cap the bucket map (LRU, 50k keys) so a flood of tokens cannot exhaust memory.'); node(r, 'review', 'done', 'T3 Security review', 28, 0.09, 31_000); say('review', 'lead', 'result', 'T3 done by review: no bypass found; suggest a cap on bucket map size'); }],
    [33, (r, say) => {
      task(r, 'T4', 'done', 33, 10, '<RetryBanner/> listens for 429s, reads Retry-After and counts down, then retries once. Story and 3 tests added.'); node(r, 'ui', 'done', 'T4 RetryBanner component', 33, 0, 26_000);
      say('ui', 'frontend', 'result', 'T4 done by ui: <RetryBanner/> with countdown from Retry-After');
      task(r, 'T5', 'running', 33); node(r, 'a11y', 'working', 'T5 Audit banner', 33);
    }],
    [37, (r, say) => { say('a11y', 'ui', 'message', 'Banner needs aria-live="polite" and should not steal focus — noted for the lead.'); }],
    [39, (r, say) => {
      task(r, 'T5', 'done', 39, 6, '1 issue: the banner must use aria-live="polite" and must not move focus. Contrast is 7.1:1, fine.'); node(r, 'a11y', 'done', 'T5 Audit banner', 39, 0.01, 12_000);
      say('a11y', 'frontend', 'result', 'T5 done by a11y: 1 issue (aria-live), contrast OK');
      node(r, 'frontend', 'reviewing', 'reviewing the sub-team round', 39);
    }],
    [43, (r, say) => {
      task(r, 'T2', 'done', 43, 24, 'Banner shipped by ui, a11y audit applied (aria-live added). Sub-team review approved.'); node(r, 'frontend', 'done', 'T2 Retry banner for 429s', 43, 0.04, 18_000);
      say('frontend', 'lead', 'result', 'T2 done by frontend: banner shipped, aria-live added after a11y audit');
      r.status = 'reviewing'; node(r, 'lead', 'reviewing', 'reviewing round 1', 43);
    }],
    [50, (r, say) => {
      node(r, 'lead', 'done', null, 50, 0.38); r.status = 'auditing';
      say('lead', '*', 'review', 'Round 1 review: APPROVE — limiter, banner and a11y fix verified; 14 tests pass');
      node(r, 'auditor', 'reviewing', "auditing lead's result", 50); r.audit = { status: 'reviewing', round: 1 };
    }],
    [57, (r, say) => {
      node(r, 'auditor', 'done', 'verdict APPROVE', 57, 0.12, 41_000); r.audit = { status: 'APPROVE', round: 1 };
      r.status = 'approved'; r.ended = iso(57);
      say('auditor', '*', 'audit', "Audit 1: APPROVE — diff matches the reports; the lead's review holds up");
    }],
  ];
  function node(r, name, status, taskText, s, cost = 0, tokens = 0) {
    const n = r.nodes[name];
    if (n.status !== status) n.since = iso(s);
    n.status = status; n.task = taskText; n.costUsd += cost; n.tokens += tokens; r.costUsd += cost;
  }
  function task(r, id, status, s, dur, result) {
    const t = r.tasks.find((x) => x.id === id);
    t.status = status;
    if (result) t.result = result;
    if (status === 'running') t.startedAt = iso(s);
    if (dur) t.durationMs = dur * 1000;
  }
  const length = 57;
  return {
    length,
    at(ms) {
      const sec = ms / 1000;
      const run = { id: 'demo', kind: 'team', goal, brief, status: 'planning', started: iso(0), ended: null, round: 1, rounds: 2, costUsd: 0, audit: { status: 'pending', round: 0 }, nodes: structuredClone(nodes), order: Object.keys(nodes), tasks: [], leases: [] };
      const messages = [];
      let seq = 0;
      for (const [s, fn] of script) {
        if (s > sec) break;
        fn(run, (from, to, kind, text) => messages.push({ seq: ++seq, ts: iso(s), from, to, kind, text }));
      }
      // Simulated live activity: which steps each agent has taken by now.
      const steps = Object.fromEntries(Object.entries(DEMO_STEPS).map(([k, list]) => [k, list.filter(([s]) => s <= sec).map(([, st]) => st)]));
      for (const n of Object.values(run.nodes)) n.log = n.name === 'lead' ? (sec >= 43 ? 'lead-review' : 'lead-plan') : n.name === 'auditor' ? 'audit' : (run.tasks.filter((t) => t.assignee === n.name && t.startedAt).at(-1)?.id || null);
      return { run, messages, leases: run.leases, demo: true, steps };
    },
  };
}
