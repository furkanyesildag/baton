// The start screen: `headagent` (or `headagent team` with no goal) in a terminal walks you through
// a team run — the goal, who leads, who is on the team, an auditor, worktrees — and the lead's
// questions before anything is spent.

import { hasBundle } from './bundle.js';
import { interpretAnswer } from './brief.js';
import { manifestOf } from './orchestrate.js';
import { modelsByAgent } from './models.js';
import { C, confirm, input, select } from './prompt.js';
import { installedAgents } from './runners.js';
import { autoAuditor, normalizeTeam, orgChart } from './team.js';
import { isGitRepo } from './worktree.js';
import { markLines, TAGLINE } from './intro.js';
import { box, VENDORS } from './theme.js';
import { loadConfig } from './config.js';
import { readText, truncate, writeText } from './util/fs.js';
import { join } from 'node:path';

const wrap = (text, width = 88, indent = '     ') => String(text).split('\n').flatMap((para) => {
  const out = []; let line = '';
  for (const w of para.split(/\s+/)) {
    if (line && (line + ' ' + w).length > width) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w;
  }
  out.push(line);
  return out;
}).map((l) => indent + l).join('\n');

/** Show one round of the lead's questions and read the answers. Returns answers, or null to stop asking. */
export async function askRound(questions, { round, maxRounds }, io = {}) {
  const out = io.out || process.stdout;
  const bar = C.accent('┃');
  out.write(`\n${C.T.pill(`ROUND ${round}/${maxRounds}`)} ${C.bold(`The lead has ${questions.length} question${questions.length === 1 ? '' : 's'}`)}\n${C.faint('  ⏎ accepts the recommendation · a number picks an option · ? leaves it to the lead · done stops asking')}\n`);
  const answers = [];
  for (const [i, q] of questions.entries()) {
    out.write(`\n${bar} ${C.accent(C.bold(`Q${i + 1}`))}  ${C.bold(q.title)}\n`);
    if (q.question && q.question !== q.title) out.write(`${wrap(q.question, 84, `${bar} `)}\n`);
    if (q.options.length) out.write(`${q.options.map((o, j) => `${bar}   ${C.accent(`${j + 1}`)} ${o}`).join('\n')}\n`);
    if (q.recommended) out.write(`${bar} ${C.green('★ recommended')} ${q.recommended}\n`);
    const typed = await input(`${bar} ${C.accent('›')} `, { ...io, def: '' });
    if (/^(done|stop|bitti|yeter)$/i.test(typed.trim())) return answers.length ? [...answers, ...questions.slice(i).map((x) => interpretAnswer(x, '?'))] : null;
    answers.push(interpretAnswer(q, typed));
  }
  return answers;
}

/** Pick a model for one agent (or its default). preferred: a model id to start on. */
async function pickModel(agent, models, io, title, preferred) {
  const list = models[agent.id] || [];
  if (!list.length) return undefined;
  const items = [...list.map((m) => ({ label: m.id, hint: m.label, value: m.id })), { label: 'its default model', value: undefined }];
  const at = preferred ? items.findIndex((it) => it.value === preferred) : -1;
  return select(title || `  ${agent.label}: which model?`, items, { initial: Math.max(0, at), ...io });
}

const agentItems = (agents, models) => agents.map((a) => {
  const list = models[a.id] || [];
  return { label: a.label, hint: list.length ? `${list.length} model(s)` : 'default model', value: a };
});

const SHOW_ALL = Symbol('show all agents');
const showAllItem = (hidden) => ({ label: 'Show all agents…', hint: `${hidden.length} more on this machine, not in your defaults`, value: SHOW_ALL });

/**
 * Your saved defaults (headagent onboard) applied to the installed agents: the ones you chose, the saved
 * lead first; the rest stay one "Show all agents…" away. Pure, for tests.
 */
export function agentPool(agents, config) {
  const chosen = config?.agents?.length ? agents.filter((a) => config.agents.includes(a.id)) : [];
  const pool = chosen.length ? chosen : agents;
  const lead = config?.lead?.agent;
  const ordered = lead && pool.some((a) => a.id === lead) ? [pool.find((a) => a.id === lead), ...pool.filter((a) => a.id !== lead)] : pool;
  return { pool: ordered, hidden: agents.filter((a) => !ordered.includes(a)) };
}

/** Ask everything a team run needs. Returns { goal, team, worktrees, grill } or null when not started. */
export async function startWizard(cwd, { goal: givenGoal, io = {}, config = loadConfig(), header = true } = {}) {
  const out = io.out || process.stdout;
  const manifest = manifestOf(cwd);
  const agents = installedAgents(manifest).filter((a) => a.installed);
  if (!agents.length) throw new Error('No agent CLI found on PATH (claude, codex, agy, gemini, opencode). Install one and sign in, then run headagent again.');
  const T = C.T;
  const width = Math.min((out.columns || 80) - 1, 92);
  let { pool, hidden } = agentPool(agents, config);
  if (header) {
    const mark = markLines(T, {});
    const hero = [
      `${T.bold(T.cream('headagent'))}`,
      `${T.bold(TAGLINE)}`,
      '',
      `${T.muted('on this machine')}  ${agents.map((a) => T.fg(VENDORS[a.id] || '#D8DEE9')(a.label)).join(T.faint(' · '))}`,
      '',
      '',
    ];
    const lines = mark.map((m, i) => `  ${m}  ${hero[i] || ''}`.trimEnd());
    out.write(`\n${lines.join('\n')}\n`);
  }
  // A list of agents with "Show all agents…" at the end while some are hidden; picking it shows them all.
  const pickAgents = async (title, opts = {}) => {
    for (;;) {
      const items = [...agentItems(pool, models), ...(hidden.length ? [showAllItem(hidden)] : [])];
      const picked = opts.multi ? (opts.picked || []).map((a) => pool.indexOf(a)).filter((i) => i >= 0) : undefined;
      const r = await select(title, items, { ...opts, ...(picked ? { picked } : {}), ...io });
      const all = opts.multi ? r.includes(SHOW_ALL) : r === SHOW_ALL;
      if (!all) return r;
      // Take back the "Show all agents…" answer line and ask again with everyone.
      if ((io.out || process.stdout).isTTY && (io.inp || process.stdin).isTTY) out.write(`\x1b[${title.split('\n').length}A\r\x1b[J`);
      pool = [...pool, ...hidden]; hidden = [];
      if (opts.multi) opts = { ...opts, picked: r.filter((x) => x !== SHOW_ALL) };
    }
  };
  const step = (n, title) => {
    const bar = `${T.accent('●'.repeat(n))}${T.faint('○'.repeat(6 - n))}`;
    return `\n${T.muted(`STEP ${n}/6`)}  ${bar}  ${T.bold(title)}`;
  };

  let goal = givenGoal;
  while (!goal) goal = await input(`${step(1, 'What should the team do?')}\n${C.accent('›')} `, io);

  out.write(C.dim('Looking up the models each agent can use…\n'));
  const models = await modelsByAgent(agents.map((a) => a.id));

  const leadFirst = config?.lead?.agent ? 0 : Math.max(0, pool.findIndex((a) => a.id === 'claude'));
  const leadAgent = await pickAgents(`${step(2, 'Who leads?')} ${T.muted('it plans, assigns and reviews')}`, { initial: leadFirst });
  const leadModel = await pickModel(leadAgent, models, io, `  ${leadAgent.label}: which model leads?`, config?.lead?.agent === leadAgent.id ? config.lead.model : undefined);

  // By default: your saved agents, or else one member from every other vendor (Gemini CLI only if
  // Antigravity isn't here: it serves the same models).
  const others = pool.filter((a) => a.id !== leadAgent.id && (config?.agents?.length || !(a.id === 'gemini' && pool.some((x) => x.id === 'antigravity'))));
  const memberAgents = await pickAgents(`${step(3, 'Who is on the team?')}`, { multi: true, picked: others.length ? others : [leadAgent] });
  const members = [];
  for (const a of memberAgents) {
    const model = await pickModel(a, models, io, `  ${a.label}: which model?`);
    const role = await input(`  ${C.bold(a.label)}${model ? C.dim(` · ${model}`) : ''} ${C.dim('role (Enter: let the lead decide):')} `, { ...io, def: '' });
    members.push({ agent: a.id, model, role: role || undefined, name: role && !/\s/.test(role) ? role : undefined });
  }

  const auditChoices = [
    { label: 'No auditor', value: null },
    { label: 'Pick one from another vendor for me', hint: 'checks the lead after it signs off', value: 'auto' },
    ...pool.map((a) => ({ label: a.label, value: a })),
  ];
  const auditPick = await select(`${step(4, 'An auditor?')} ${T.muted('a second opinion on the lead\'s result')}`, auditChoices, { initial: 1, ...io });
  const audit = auditPick && auditPick !== 'auto' ? { agent: auditPick.id, model: await pickModel(auditPick, models, io, `  ${auditPick.label}: which model audits?`) } : auditPick;

  const def = { lead: { agent: leadAgent.id, model: leadModel }, members };
  let team = normalizeTeam(def);
  if (audit) team = normalizeTeam({ ...def, auditor: audit === 'auto' ? autoAuditor(manifest, team) : audit });

  out.write(`${step(5, 'How should they work?')}\n`);
  const git = isGitRepo(cwd);
  const worktrees = git && team.members.filter((m) => m.mode !== 'read').length > 1
    ? await confirm('\nLet the writers work at the same time, each in its own git worktree?', { def: true, ...io })
    : false;
  const grill = await confirm('Let the lead ask you about the goal first, so nothing is guessed?', { def: true, ...io });

  const auditLine = team.auditor ? `${T.magenta('◎')} ${T.bold(team.auditor.name)}  ${T.vendor(team.auditor.agent, team.auditor.agent)}` : T.faint('no auditor');
  const statusLine = [
    `worktrees ${worktrees ? T.green('on') : 'off'}`,
    `questions first ${grill ? T.green('yes') : 'no'}`,
    auditLine,
  ].join(T.faint('  ·  '));
  out.write(`${step(6, 'Your team')}\n${box(T, { width, title: T.muted(truncate(goal, width - 12)), lines: [...orgChart(team, manifest, T).split('\n'), '', T.muted(statusLine), `${T.green('✓')} ${T.muted('ready — Enter to start')}`] }).join('\n')}\n`);
  if (!(await confirm('Start?', { def: true, ...io }))) return null;

  if (hasBundle(cwd) && await confirm('Save this team as the default for this repo (.headagent/headagent.json)?', { def: false, ...io })) saveDefaultTeam(cwd, def, audit, team);
  return { goal, team, worktrees, grill };
}

function saveDefaultTeam(cwd, def, audit, team) {
  const file = join(cwd, '.headagent', 'headagent.json');
  const m = JSON.parse(readText(file) || '{}');
  const spec = (n) => ({ ...(n.name ? { name: n.name } : {}), agent: n.agent, ...(n.model ? { model: n.model } : {}), ...(n.role ? { role: n.role } : {}) });
  m.teams = { ...(m.teams || {}), default: { lead: spec(def.lead), members: def.members.map(spec), ...(audit ? { auditor: spec(team.auditor) } : {}) } };
  writeText(file, JSON.stringify(m, null, 2) + '\n');
}
