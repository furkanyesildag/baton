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
import { readText, writeText } from './util/fs.js';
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
  out.write(`\n${C.bold(`The lead has ${questions.length} question(s)`)} ${C.dim(`· round ${round} of at most ${maxRounds} · Enter accepts the lead's recommendation, a number picks an option, ? leaves it to the lead, "done" stops the questions`)}\n`);
  const answers = [];
  for (const [i, q] of questions.entries()) {
    out.write(`\n${C.yellow('❓')} ${C.bold(`Q${i + 1}  ${q.title}`)}\n`);
    if (q.question && q.question !== q.title) out.write(`${wrap(q.question)}\n`);
    if (q.options.length) out.write(`${q.options.map((o, j) => `     ${C.cyan(`${j + 1})`)} ${o}`).join('\n')}\n`);
    if (q.recommended) out.write(`     ${C.green('➡')}  ${C.green(q.recommended)}\n`);
    const typed = await input(`     ${C.dim('›')} `, { ...io, def: '' });
    if (/^(done|stop|bitti|yeter)$/i.test(typed.trim())) return answers.length ? [...answers, ...questions.slice(i).map((x) => interpretAnswer(x, '?'))] : null;
    answers.push(interpretAnswer(q, typed));
  }
  return answers;
}

/** Pick a model for one agent (or its default). */
async function pickModel(agent, models, io, title) {
  const list = models[agent.id] || [];
  if (!list.length) return undefined;
  const items = [...list.map((m) => ({ label: m.id, hint: m.label, value: m.id })), { label: 'its default model', value: undefined }];
  return select(title || `  ${agent.label}: which model?`, items, { initial: 0, ...io });
}

const agentItems = (agents, models) => agents.map((a) => {
  const list = models[a.id] || [];
  return { label: a.label, hint: list.length ? `${list.length} model(s)` : 'default model', value: a };
});

/** Ask everything a team run needs. Returns { goal, team, worktrees, grill } or null when not started. */
export async function startWizard(cwd, { goal: givenGoal, io = {} } = {}) {
  const out = io.out || process.stdout;
  const manifest = manifestOf(cwd);
  const agents = installedAgents(manifest).filter((a) => a.installed);
  out.write(`\n${C.bold(C.cyan('headagent'))} ${C.dim('· put one coding agent in charge of the others')}\n`);
  if (!agents.length) throw new Error('No agent CLI found on PATH (claude, codex, agy, gemini, opencode). Install one and sign in, then run headagent again.');
  out.write(`${C.dim('Agents on this machine:')} ${agents.map((a) => a.label).join(', ')}\n\n`);

  let goal = givenGoal;
  while (!goal) goal = await input(`${C.bold('What should the team do?')}\n${C.cyan('›')} `, io);

  out.write(C.dim('Looking up the models each agent can use…\n'));
  const models = await modelsByAgent(agents.map((a) => a.id));

  const leadAgent = await select('\nWho leads? It plans, assigns and reviews.', agentItems(agents, models), { initial: Math.max(0, agents.findIndex((a) => a.id === 'claude')), ...io });
  const leadModel = await pickModel(leadAgent, models, io, `  ${leadAgent.label}: which model leads?`);

  // By default: one member from every other vendor (Gemini CLI only if Antigravity isn't here: it serves the same models).
  const others = agents.filter((a) => a.id !== leadAgent.id && !(a.id === 'gemini' && agents.some((x) => x.id === 'antigravity')));
  const defaults = (others.length ? others : [leadAgent]).map((a) => agents.indexOf(a));
  const memberAgents = await select('\nWho is on the team?', agentItems(agents, models), { multi: true, picked: defaults, ...io });
  const members = [];
  for (const a of memberAgents) {
    const model = await pickModel(a, models, io, `  ${a.label}: which model?`);
    const role = await input(`  ${C.bold(a.label)}${model ? C.dim(` · ${model}`) : ''} ${C.dim('role (Enter: let the lead decide):')} `, { ...io, def: '' });
    members.push({ agent: a.id, model, role: role || undefined, name: role && !/\s/.test(role) ? role : undefined });
  }

  const auditChoices = [
    { label: 'No auditor', value: null },
    { label: 'Pick one from another vendor for me', hint: 'checks the lead after it signs off', value: 'auto' },
    ...agents.map((a) => ({ label: a.label, value: a })),
  ];
  const auditPick = await select('\nAn independent auditor to check the lead\'s result?', auditChoices, { initial: 1, ...io });
  const audit = auditPick && auditPick !== 'auto' ? { agent: auditPick.id, model: await pickModel(auditPick, models, io, `  ${auditPick.label}: which model audits?`) } : auditPick;

  const def = { lead: { agent: leadAgent.id, model: leadModel }, members };
  let team = normalizeTeam(def);
  if (audit) team = normalizeTeam({ ...def, auditor: audit === 'auto' ? autoAuditor(manifest, team) : audit });

  const git = isGitRepo(cwd);
  const worktrees = git && team.members.filter((m) => m.mode !== 'read').length > 1
    ? await confirm('\nLet the writers work at the same time, each in its own git worktree?', { def: true, ...io })
    : false;
  const grill = await confirm('Let the lead ask you about the goal first, so nothing is guessed?', { def: true, ...io });

  out.write(`\n${C.bold('Your team')}\n${orgChart(team, manifest)}\n`);
  out.write(`${C.dim(`worktrees: ${worktrees ? 'on' : 'off'} · questions first: ${grill ? 'yes' : 'no'}`)}\n\n`);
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
