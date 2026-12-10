// Full-screen flows inside the app: setting up a team run (a six-step form with a live org chart),
// the lead's questions as cards, the brief, the run itself and its result (report, changes,
// ship), a quick task with live activity, and settings. Everything here renders into App screens
// (see app.js): render(app, W, H) → lines, onKey(key, app) → true when handled.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { box, columns, cut, pad, PALETTE, VENDORS } from './theme.js';
import { autoAuditor, normalizeTeam, orgChart, runTeam } from './team.js';
import { runBrief } from './brief.js';
import { delegate, manifestOf } from './orchestrate.js';
import { modelsByAgent } from './models.js';
import { isGitRepo } from './worktree.js';
import { loadConfig, saveConfig } from './config.js';
import { liveDashboard, snapshot } from './tui.js';
import { activityOf } from './runners.js';
import { findRun, hasRemote, shipRun, teamChanges } from './ship.js';
import { menuScreen, renderMarkdown, textScreen, wrap } from './app.js';

const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const spin = (app) => SPIN[app.frame % SPIN.length];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const money = (n) => (n ? `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}` : '');

// ---------------------------------------------------------------- a one-line text field

/** Edit a text field { value, cursor } with one key (or a pasted chunk). → { f, submit?, cancel? } */
export function editText(f, key) {
  const chars = [...f.value];
  let cursor = Math.min(f.cursor ?? chars.length, chars.length);
  if (key === '\r' || key === '\n') return { f, submit: true };
  if (key === '\u001b') return { f, cancel: true };
  if (key === '\u007f' || key === '\b') { if (cursor > 0) { chars.splice(cursor - 1, 1); cursor--; } }
  else if (key === '\u001b[3~') chars.splice(cursor, 1);
  else if (key === '\u001b[D') cursor = Math.max(0, cursor - 1);
  else if (key === '\u001b[C') cursor = Math.min(chars.length, cursor + 1);
  else if (key === '\u001b[H' || key === '\u0001') cursor = 0;
  else if (key === '\u001b[F' || key === '\u0005') cursor = chars.length;
  else if (key === '\u0015') { chars.splice(0, cursor); cursor = 0; }
  else if (key === '\u0017') { let i = cursor; while (i > 0 && chars[i - 1] === ' ') i--; while (i > 0 && chars[i - 1] !== ' ') i--; chars.splice(i, cursor - i); cursor = i; }
  else if (key.startsWith('\u001b')) { /* other escape sequences: ignore */ }
  else {
    // Typed text or a paste: newlines become spaces, other control characters are dropped.
    const ins = [...key.replace(/\r\n|\r|\n/g, ' ').replace(/[\x00-\x1f\x7f]/g, '')];
    chars.splice(cursor, 0, ...ins); cursor += ins.length;
  }
  return { f: { value: chars.join(''), cursor } };
}

/** The field wrapped to width w, with a block cursor when focused. */
export function fieldLines(T, f, w, { placeholder = '', focused = true, maxLines = 6 } = {}) {
  const chars = [...f.value];
  if (!chars.length) return [`${focused ? (T.depth ? `\x1b[7m \x1b[27m` : '▏') : ''}${T.faint(placeholder)}`];
  const lines = [];
  let cur = 0;
  for (let i = 0; i <= chars.length; i += w) {
    const seg = chars.slice(i, i + w);
    let line = seg.join('');
    if (focused && f.cursor >= i && (f.cursor < i + w || (i + w > chars.length && f.cursor === chars.length))) {
      const at = f.cursor - i;
      const ch = seg[at] || ' ';
      line = `${seg.slice(0, at).join('')}${T.depth ? `\x1b[7m${ch}\x1b[27m` : `▏${ch === ' ' ? '' : ch}`}${seg.slice(at + 1).join('')}`;
      cur = lines.length;
    }
    lines.push(line);
    if (i + w >= chars.length && i + w !== chars.length) break;
  }
  const start = Math.max(0, Math.min(cur - maxLines + 1, lines.length - maxLines));
  return lines.slice(start, start + maxLines);
}

// ---------------------------------------------------------------- shared bits

const modelChoices = (models, id) => [...(models?.[id] || []).map((m) => m.id), null];
const modelLabel = (m) => m || 'default model';
const cycle = (list, cur, dir) => { const i = Math.max(0, list.indexOf(cur)); return list[(i + dir + list.length) % list.length]; };
/** A muted paragraph wrapped to w. */
const para = (T, text, w) => renderMarkdown(T, text, w).map((l) => T.muted(l));
const vend = (T, id, s) => T.fg(VENDORS[id] || PALETTE.text)(s);
const statusOf = (app, id) => {
  const r = app.data.readiness?.[id];
  if (!r) return '';
  return r.status === 'ready' ? app.T.green('✓ ready') : r.status === 'missing' ? app.T.faint('✗ not installed') : app.T.yellow(r.status === 'signin' ? '! needs sign-in' : '? unconfirmed');
};

/** "‹ claude-fable-5-2 ›" when the row is picked, plain otherwise. */
const chooser = (T, value, on) => (on ? `${T.accent('‹')} ${T.bold(value)} ${T.accent('›')}` : T.muted(value));

/** Two panels: the steps on the left, the editor on the right (or one panel on narrow screens). */
function frame(app, W, H, { leftTitle, left, title, right, lines, selectRow = -1, keysNote }) {
  const { T } = app;
  if (W < 96) {
    const head = left.slice(0, 1);
    return box(T, { title: T.bold(title), right, lines: [...head, '', ...lines], width: W, height: H, selectRow: selectRow >= 0 ? selectRow + head.length + 1 : -1, active: true });
  }
  const LW = Math.min(40, Math.max(32, Math.floor(W * 0.32)));
  const l = box(T, { title: T.bold(leftTitle), lines: left, width: LW, height: H });
  const r = box(T, { title: T.bold(title), right, lines: keysNote ? [...lines] : lines, width: W - LW - 1, height: H, selectRow, active: true });
  return columns(l, r, LW);
}

// ---------------------------------------------------------------- 1. the new team run form

const STEPS = ['Goal', 'Lead', 'Team', 'Auditor', 'Options', 'Review'];
const AFTER = [['ask', 'ask me'], ['branch', 'commit to a branch'], ['pr', 'branch + draft PR'], ['none', 'leave it uncommitted']];

export function newRunScreen(app) {
  const cfg = loadConfig() || {};
  const all = (app.data.agents() || []).filter((a) => a.installed);
  // Every agent on this machine; your saved defaults first (and switched on as members).
  const preferred = (a) => (cfg.agents?.length ? cfg.agents.includes(a.id) : a.id !== 'gemini' || !all.some((x) => x.id === 'antigravity'));
  const agents = [...all.filter(preferred), ...all.filter((a) => !preferred(a))];
  const saved = agents.filter(preferred);
  const leadId = cfg.lead?.agent && agents.some((a) => a.id === cfg.lead.agent) ? cfg.lead.agent : (agents.find((a) => a.id === 'claude') || agents[0])?.id;
  const st = {
    step: 0, row: 0, goal: { value: '', cursor: 0 }, models: null, roleEdit: null,
    lead: { agent: leadId, model: cfg.lead?.model ?? null },
    members: Object.fromEntries(agents.map((a) => [a.id, { on: a.id !== leadId && saved.includes(a), model: undefined, role: '' }])),
    audit: { kind: 'auto', agent: null, model: null },
    worktrees: true, grill: true, after: 'ask',
    git: isGitRepo(app.cwd), error: '',
  };
  // Nobody else saved? Then the lead's own CLI builds too (on its default model), until you pick others.
  if (!Object.values(st.members).some((m) => m.on) && agents[0]) st.members[(agents.find((a) => a.id !== leadId) || agents[0]).id].on = true;
  modelsByAgent(agents.map((a) => a.id)).then((m) => {
    st.models = m;
    for (const a of agents) if (st.members[a.id].model === undefined) st.members[a.id].model = modelChoices(m, a.id)[0];
    if (st.lead.model === null && cfg.lead?.model === undefined) st.lead.model = modelChoices(m, st.lead.agent)[0];
    app.paint();
  }).catch(() => { st.models = {}; app.paint(); });

  const writers = () => Object.values(st.members).filter((m) => m.on).length;
  const buildTeam = () => {
    const members = agents.filter((a) => st.members[a.id].on).map((a) => {
      const m = st.members[a.id];
      const role = m.role.trim();
      return { agent: a.id, model: m.model || undefined, role: role || undefined, name: role && !/\s/.test(role) ? role : undefined };
    });
    if (!members.length) return null;
    const def = { lead: { agent: st.lead.agent, model: st.lead.model || undefined }, members };
    let team = normalizeTeam(def);
    if (st.audit.kind === 'auto') team = normalizeTeam({ ...def, auditor: autoAuditor(manifestOf(app.cwd), team) });
    else if (st.audit.kind === 'agent') team = normalizeTeam({ ...def, auditor: { agent: st.audit.agent, model: st.audit.model || undefined } });
    return team;
  };
  const summary = (i) => {
    const T = app.T;
    if (i === 0) return st.goal.value ? cut(st.goal.value, 30) : '';
    if (i === 1) return `${vend(T, st.lead.agent, agents.find((a) => a.id === st.lead.agent)?.label || '')}${st.lead.model ? T.muted(` · ${st.lead.model}`) : ''}`;
    if (i === 2) { const on = agents.filter((a) => st.members[a.id].on); return on.length ? on.map((a) => vend(T, a.id, a.label.split(' ')[0])).join(T.faint(', ')) : T.red('nobody yet'); }
    if (i === 3) return st.audit.kind === 'none' ? T.muted('none') : st.audit.kind === 'auto' ? T.muted('another vendor') : vend(T, st.audit.agent, agents.find((a) => a.id === st.audit.agent)?.label || '');
    if (i === 4) return T.muted([st.worktrees && st.git && writers() > 1 ? 'worktrees' : '', st.grill ? 'questions first' : '', AFTER.find(([k]) => k === st.after)[1]].filter(Boolean).join(' · '));
    return '';
  };
  const stepOk = (i) => (i === 0 ? Boolean(st.goal.value.trim()) : i === 2 ? writers() > 0 : true);
  const go = (to) => {
    for (let i = 0; i < Math.min(to, STEPS.length); i++) if (!stepOk(i)) { st.step = i; st.error = i === 0 ? 'Type a goal first.' : 'Pick at least one member.'; return; }
    st.step = Math.max(0, Math.min(STEPS.length - 1, to)); st.error = '';
    // Put the cursor on what is chosen now.
    st.row = st.step === 1 ? Math.max(0, agents.findIndex((a) => a.id === st.lead.agent))
      : st.step === 3 ? (st.audit.kind === 'none' ? 0 : st.audit.kind === 'auto' ? 1 : 2 + Math.max(0, agents.findIndex((a) => a.id === st.audit.agent))) : 0;
  };
  const optRows = () => [
    ...(st.git && writers() > 1 ? ['worktrees'] : []), 'grill', 'after',
  ];

  const screen = {
    title: 'New team run',
    live: true,
    get typing() { return st.step === 0 || Boolean(st.roleEdit); },
    keys: () => {
      if (st.step === 0) return [['enter', 'next'], ['tab', 'next step'], ['esc', 'back']];
      if (st.roleEdit) return [['enter', 'save role'], ['esc', 'cancel']];
      const base = [['↑↓', 'move'], ['tab', 'next step'], ['1–6', 'jump'], ['esc', 'back']];
      if (st.step === 1) return [['↑↓', 'agent'], ['←→', 'model'], ['enter', 'next'], ...base.slice(1)];
      if (st.step === 2) return [['space', 'on/off'], ['←→', 'model'], ['e', 'role'], ['enter', 'next'], ['esc', 'back']];
      if (st.step === 3) return [['↑↓', 'choose'], ['←→', 'model'], ['enter', 'next'], ['esc', 'back']];
      if (st.step === 4) return [['space', 'toggle'], ['←→', 'change'], ['enter', 'next'], ['esc', 'back']];
      return [['enter', 'start'], ['s', 'save as my default team'], ['esc', 'back']];
    },
    onKey(key, a) {
      st.error = '';
      if (st.roleEdit) {
        const r = editText(st.roleEdit.f, key);
        if (r.submit) { st.members[st.roleEdit.id].role = r.f.value; st.roleEdit = null; }
        else if (r.cancel) st.roleEdit = null;
        else st.roleEdit.f = r.f;
        return true;
      }
      if (st.step === 0) {
        if (key === '\t' || key === '\r') { go(1); return true; }
        if (key === '\u001b') return false; // back to Home
        st.goal = editText(st.goal, key).f;
        return true;
      }
      if (key === '\t') { go(st.step + 1); return true; }
      if (key === '\u001b[Z') { go(st.step - 1); return true; }
      if (key === '\u001b' || key === '\u007f') { go(st.step - 1); return true; }
      if (/^[1-6]$/.test(key)) { go(Number(key) - 1); return true; }
      const up = key === '\u001b[A' || key === 'k'; const down = key === '\u001b[B' || key === 'j';
      const lr = key === '\u001b[D' ? -1 : key === '\u001b[C' ? 1 : 0;
      if (st.step === 1) {
        if (up || down) { st.row = (st.row + (down ? 1 : -1) + agents.length) % agents.length; st.lead = { agent: agents[st.row].id, model: modelChoices(st.models, agents[st.row].id)[0] }; }
        else if (lr) st.lead.model = cycle(modelChoices(st.models, st.lead.agent), st.lead.model, lr);
        else if (key === '\r') go(2);
        return true;
      }
      if (st.step === 2) {
        const id = agents[st.row]?.id;
        if (up || down) st.row = (st.row + (down ? 1 : -1) + agents.length) % agents.length;
        else if (key === ' ') st.members[id].on = !st.members[id].on;
        else if (lr) { st.members[id].model = cycle(modelChoices(st.models, id), st.members[id].model, lr); st.members[id].on = true; }
        else if (key === 'e') st.roleEdit = { id, f: { value: st.members[id].role, cursor: [...st.members[id].role].length } };
        else if (key === 'a') { const allOn = agents.every((x) => st.members[x.id].on); for (const x of agents) st.members[x.id].on = !allOn; }
        else if (key === '\r') go(3);
        return true;
      }
      if (st.step === 3) {
        const n = 2 + agents.length;
        if (up || down) {
          st.row = (st.row + (down ? 1 : -1) + n) % n;
          st.audit = st.row === 0 ? { kind: 'none' } : st.row === 1 ? { kind: 'auto' } : { kind: 'agent', agent: agents[st.row - 2].id, model: modelChoices(st.models, agents[st.row - 2].id)[0] };
        } else if (lr && st.audit.kind === 'agent') st.audit.model = cycle(modelChoices(st.models, st.audit.agent), st.audit.model, lr);
        else if (key === '\r') go(4);
        return true;
      }
      if (st.step === 4) {
        const rows = optRows();
        if (up || down) st.row = (st.row + (down ? 1 : -1) + rows.length) % rows.length;
        else if (key === ' ' || lr) {
          const r = rows[st.row];
          if (r === 'worktrees') st.worktrees = !st.worktrees;
          if (r === 'grill') st.grill = !st.grill;
          if (r === 'after') st.after = cycle(AFTER.map(([k]) => k), st.after, lr || 1);
        } else if (key === '\r') go(5);
        return true;
      }
      if (st.step === 5) {
        if (key === 's') {
          saveConfig({ agents: [...new Set([st.lead.agent, ...agents.filter((x) => st.members[x.id].on).map((x) => x.id)])], lead: { agent: st.lead.agent, model: st.lead.model } });
          a.say(a.T.green('✓ saved as your default team (~/.config/headagent/config.json)'));
          return true;
        }
        if (key === '\r') {
          const team = buildTeam();
          if (!team) { st.error = 'Pick at least one member.'; return true; }
          const params = { goal: st.goal.value.trim(), team, worktrees: st.worktrees && st.git && writers() > 1, after: st.after };
          if (st.grill) a.push(interviewScreen(a, params));
          else startRun(a, params);
          return true;
        }
      }
      return false;
    },
    render(a, W, H) {
      const T = a.T;
      const left = [
        `${T.muted('step')} ${T.accent(T.bold(`${st.step + 1}`))}${T.faint('/6')}  ${T.accent('●'.repeat(st.step + 1))}${T.faint('○'.repeat(5 - st.step))}`,
        '',
        ...STEPS.flatMap((name, i) => {
          const mark = i === st.step ? T.accent('❯') : i < st.step || stepOk(i) && i !== 0 && st.step > i ? T.green('✓') : T.faint('○');
          const label = i === st.step ? T.bold(T.accent(`${i + 1} ${name}`)) : i < st.step ? `${i + 1} ${name}` : T.muted(`${i + 1} ${name}`);
          const sum = summary(i);
          return [`${mark} ${label}`, sum ? `    ${sum}` : ''].filter((x, j) => j === 0 || x);
        }),
      ];
      let team = null;
      try { team = buildTeam(); } catch { /* incomplete */ }
      if (team && W >= 96) left.push('', T.bold('Your team'), ...orgChart(team, manifestOf(a.cwd), T).split('\n').map((l) => cut(l, 36)));
      const { lines, row, title, note } = editor(a, W >= 96 ? W - Math.min(40, Math.max(32, Math.floor(W * 0.32))) - 5 : W - 4);
      return frame(a, W, H, { leftTitle: 'New team run', left, title, right: note || T.muted(`step ${st.step + 1} of 6`), lines: [...lines, ...(st.error ? ['', T.red(st.error)] : [])], selectRow: row });
    },
  };

  function editor(a, w) {
    const T = a.T;
    const loading = !st.models;
    if (st.step === 0) {
      const examples = ['Add rate limiting to the public API, with tests and docs', 'Find and fix the flaky test in the auth suite', 'Add a dark mode toggle to the settings page'];
      return {
        title: 'What should the team do?', row: -1,
        lines: [
          ...para(T, 'One goal, in your own words. The lead turns it into tasks, and asks you about anything unclear before it starts.', w),
          '',
          ...box(T, { width: w, active: true, lines: fieldLines(T, st.goal, w - 4, { placeholder: 'e.g. Add rate limiting to the public API, with tests and docs' }) }),
          '',
          T.faint('for example'),
          ...examples.map((e) => `  ${T.faint('·')} ${T.muted(e)}`),
        ],
      };
    }
    if (st.step === 1) {
      const lines = [...para(T, 'The lead plans, assigns, reviews every diff and runs your tests. Give it your strongest model.', w), ''];
      const start = lines.length;
      agents.forEach((ag, i) => {
        const on = st.lead.agent === ag.id;
        const model = on ? chooser(T, loading ? `${spin(a)} models…` : modelLabel(st.lead.model), true) : T.faint(modelLabel(modelChoices(st.models, ag.id)[0]));
        lines.push(`${on ? T.accent('◉') : T.faint('○')} ${pad(vend(T, ag.id, T.bold(ag.label)), 16)} ${pad(model, Math.max(20, w - 34))} ${statusOf(a, ag.id)}`);
      });
      return { title: 'Who leads?', row: start + agents.findIndex((x) => x.id === st.lead.agent), lines };
    }
    if (st.step === 2) {
      const lines = [...para(T, 'The members do the work. Cheaper or local models are fine here: the lead checks everything.', w), ''];
      const start = lines.length;
      agents.forEach((ag, i) => {
        const m = st.members[ag.id];
        const picked = i === st.row;
        const box_ = m.on ? T.green('◉') : T.faint('○');
        const model = picked ? chooser(T, loading ? `${spin(a)} models…` : modelLabel(m.model), true) : T.muted(modelLabel(m.model));
        const role = st.roleEdit?.id === ag.id ? `${T.muted('role')} ${fieldLines(T, st.roleEdit.f, 24, { placeholder: 'e.g. backend', maxLines: 1 })[0]}` : m.role ? T.cyan(`· ${m.role}`) : picked ? T.faint('e: add a role') : '';
        lines.push(`${box_} ${pad(vend(T, ag.id, m.on ? T.bold(ag.label) : ag.label), 16)} ${pad(model, 30)} ${role}${ag.id === st.lead.agent ? T.faint('  (also leads)') : ''}`);
      });
      lines.push('', T.faint(`${writers()} member${writers() === 1 ? '' : 's'} · space turns one on or off · a all`));
      return { title: 'Who is on the team?', row: start + st.row, lines };
    }
    if (st.step === 3) {
      const lines = [...para(T, 'After the lead signs off, an auditor from another vendor checks the result and can send it back.', w), ''];
      const start = lines.length;
      const sel = st.audit.kind === 'none' ? 0 : st.audit.kind === 'auto' ? 1 : 2 + agents.findIndex((x) => x.id === st.audit.agent);
      lines.push(`${sel === 0 ? T.accent('◉') : T.faint('○')} ${T.bold('No auditor')}`);
      lines.push(`${sel === 1 ? T.accent('◉') : T.faint('○')} ${T.bold('Pick one from another vendor for me')}  ${T.faint('recommended')}`);
      agents.forEach((ag, i) => {
        const on = sel === 2 + i;
        lines.push(`${on ? T.accent('◉') : T.faint('○')} ${pad(vend(T, ag.id, T.bold(ag.label)), 16)} ${on ? chooser(T, modelLabel(st.audit.model), true) : ''}`);
      });
      return { title: 'An auditor?', row: start + sel, lines };
    }
    if (st.step === 4) {
      const rows = optRows();
      const lines = [...para(T, 'How the team works, and what happens when it is done.', w), ''];
      const start = lines.length;
      for (const r of rows) {
        if (r === 'worktrees') lines.push(`${st.worktrees ? T.green('◉') : T.faint('○')} ${T.bold('Writers work at the same time')}  ${T.muted('each in its own git worktree; changes merge back')}`);
        if (r === 'grill') lines.push(`${st.grill ? T.green('◉') : T.faint('○')} ${T.bold('The lead asks me first')}  ${T.muted('decisions only, each with its recommended answer')}`);
        if (r === 'after') lines.push(`${T.accent('▸')} ${T.bold('When it is done')}  ${chooser(T, AFTER.find(([k]) => k === st.after)[1], st.row === rows.indexOf('after'))}`);
      }
      if (!st.git) lines.push('', T.faint('Not a git repository: writers run one at a time, and nothing can be committed.'));
      else if (writers() < 2) lines.push('', T.faint('One writer: worktrees are not needed.'));
      return { title: 'How should they work?', row: start + st.row, lines };
    }
    let team = null; let err = '';
    try { team = buildTeam(); } catch (e) { err = e.message; }
    const lines = [
      ...renderMarkdown(T, `**Goal:** ${st.goal.value}`, w),
      '',
      ...(team ? orgChart(team, manifestOf(a.cwd), T).split('\n') : [T.red(err || 'Pick at least one member.')]),
      '',
      `${T.muted('worktrees')} ${st.worktrees && st.git && writers() > 1 ? T.green('on') : 'off'}   ${T.muted('questions first')} ${st.grill ? T.green('yes') : 'no'}   ${T.muted('when done')} ${AFTER.find(([k]) => k === st.after)[1]}`,
      '',
      `${T.accent('▶')} ${T.bold('Press enter to start')}${st.grill ? T.muted(' — the lead reads the repo and asks you first') : ''}`,
    ];
    return { title: 'Ready', row: -1, lines };
  }
  return screen;
}

// ---------------------------------------------------------------- 2. the lead's questions

function optionsFor(q) {
  const same = (a, b) => a.trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const opts = q.options.map((o) => ({ label: o, value: o, rec: same(o, q.recommended) }));
  if (q.recommended && !opts.some((o) => o.rec)) opts.unshift({ label: q.recommended, value: q.recommended, rec: true });
  opts.push({ label: 'My own answer…', custom: true }, { label: 'Let the lead decide', value: 'your call (use your recommendation)' });
  return opts;
}

export function interviewScreen(app, params) {
  const { team, goal } = params;
  const st = { phase: 'thinking', raw: '', started: Date.now(), round: 1, max: 3, qs: [], qi: 0, answers: [], choice: 0, custom: null, resolve: null, brief: null, history: [], error: '', scroll: 0, change: null, cancelled: false, usage: { costUsd: 0, inputTokens: 0, outputTokens: 0 } };
  const manifest = manifestOf(app.cwd);
  const ask = (qs, meta) => new Promise((resolve) => {
    Object.assign(st, { phase: 'question', qs, qi: 0, answers: [], round: meta.round, max: meta.maxRounds, resolve, custom: null });
    st.choice = Math.max(0, optionsFor(qs[0]).findIndex((o) => o.rec));
    app.paint();
  });
  const think = () => {
    Object.assign(st, { phase: 'thinking', raw: '', started: Date.now() });
    runBrief(app.cwd, { goal, lead: team, manifest, history: st.history, ask, onOutput: (c) => { st.raw += c; } })
      .then((b) => { if (st.cancelled) return; for (const k of Object.keys(st.usage)) st.usage[k] += b.usage[k] || 0; Object.assign(st, { phase: 'brief', brief: b, history: b.history, scroll: 0 }); app.paint(); })
      .catch((e) => { if (!st.cancelled) { st.phase = 'error'; st.error = e.message; app.paint(); } });
  };
  think();
  const answer = (value) => {
    st.answers.push(value);
    if (st.qi + 1 < st.qs.length) { st.qi++; st.choice = Math.max(0, optionsFor(st.qs[st.qi]).findIndex((o) => o.rec)); }
    else { const r = st.resolve; st.resolve = null; Object.assign(st, { phase: 'thinking', raw: '', started: Date.now() }); r(st.answers); }
  };
  return {
    title: 'The lead asks',
    live: true,
    get typing() { return Boolean(st.custom || st.change); },
    keys: () => (st.phase === 'question' ? (st.custom ? [['enter', 'answer'], ['esc', 'cancel']] : [['↑↓', 'choose'], ['enter', 'answer'], ['d', 'done asking'], ['esc', 'previous']])
      : st.phase === 'brief' ? (st.change ? [['enter', 'send'], ['esc', 'cancel']] : [['enter', 'accept and start'], ['c', 'ask for a change'], ['↑↓', 'scroll'], ['esc', 'cancel']])
        : [['esc', 'cancel']]),
    onKey(key, a) {
      if (st.phase === 'thinking' || st.phase === 'error') {
        if (key === '\u001b') { st.cancelled = true; st.resolve?.(null); a.pop(); return true; }
        return true;
      }
      if (st.phase === 'question') {
        const opts = optionsFor(st.qs[st.qi]);
        if (st.custom) {
          const r = editText(st.custom, key);
          if (r.submit && r.f.value.trim()) { st.custom = null; answer(r.f.value.trim()); }
          else if (r.cancel) st.custom = null;
          else st.custom = r.f;
          return true;
        }
        if (key === '\u001b[A' || key === 'k') st.choice = (st.choice - 1 + opts.length) % opts.length;
        else if (key === '\u001b[B' || key === 'j') st.choice = (st.choice + 1) % opts.length;
        else if (/^[1-9]$/.test(key) && opts[Number(key) - 1]) st.choice = Number(key) - 1;
        else if (key === '\r') { const o = opts[st.choice]; if (o.custom) st.custom = { value: '', cursor: 0 }; else answer(o.value); }
        else if (key === 'd') { const r = st.resolve; st.resolve = null; Object.assign(st, { phase: 'thinking', raw: '', started: Date.now() }); r(st.answers.length ? [...st.answers, ...st.qs.slice(st.answers.length).map(() => 'your call (use your recommendation)')] : null); }
        else if (key === '\u001b') { if (st.qi > 0) { st.qi--; st.answers.pop(); st.choice = 0; } else { st.cancelled = true; st.resolve?.(null); a.pop(); } }
        return true;
      }
      if (st.phase === 'brief') {
        if (st.change) {
          const r = editText(st.change, key);
          if (r.submit && r.f.value.trim()) {
            st.history = [...st.history, [{ id: 'change', title: 'Change to the brief', question: 'The human read your brief and wants this changed', recommended: '', answer: r.f.value.trim() }]];
            st.change = null; think();
          } else if (r.cancel) st.change = null; else st.change = r.f;
          return true;
        }
        if (key === '\r') { a.pop(); startRun(a, { ...params, brief: st.brief.brief, briefQa: st.history, briefUsage: st.usage }); return true; }
        if (key === 'c') { st.change = { value: '', cursor: 0 }; return true; }
        if (key === '\u001b[A' || key === 'k') st.scroll = Math.max(0, st.scroll - 1);
        else if (key === '\u001b[B' || key === 'j') st.scroll++;
        else if (key === ' ') st.scroll += 10;
        else if (key === '\u001b') { st.cancelled = true; a.pop(); }
        return true;
      }
      return false;
    },
    render(a, W, H) {
      const T = a.T;
      const leadLabel = `${team.name} ${T.muted(`(${team.agent}${team.model ? ` · ${team.model}` : ''})`)}`;
      const w = Math.min(W, 104);
      const padL = ' '.repeat(Math.max(0, Math.floor((W - w) / 2)));
      const center = (lines) => lines.map((l) => padL + l);
      if (st.phase === 'thinking' || st.phase === 'error') {
        const steps = activityOf(team.agent, st.raw).slice(-(H - 12));
        const secs = Math.round((Date.now() - st.started) / 1000);
        const lines = st.phase === 'error'
          ? [T.red(`The lead could not prepare the brief: ${st.error}`), '', T.muted('esc goes back.')]
          : [
            `${T.accent(spin(a))} ${T.bold(leadLabel)} ${st.answers.length ? 'is thinking about your answers' : 'is reading the repo and your goal'}  ${T.faint(`${secs}s`)}`,
            '',
            T.muted('It looks up facts itself and will only ask you the decisions, each with its recommended answer.'),
            '',
            ...steps.map((s) => (s.startsWith('$') ? T.yellow(s) : s.startsWith('›') ? T.muted(s) : s)),
          ];
        return center(box(T, { title: T.bold('The lead is getting ready'), right: T.muted(cut(goal, 40)), lines, width: w, height: H, active: true }));
      }
      if (st.phase === 'question') {
        const q = st.qs[st.qi];
        const opts = optionsFor(q);
        const dots = st.qs.map((_, i) => (i < st.qi ? T.green('●') : i === st.qi ? T.accent('●') : T.faint('○'))).join(' ');
        const lines = [
          `${T.pill(`ROUND ${st.round}/${st.max}`)}  ${dots}  ${T.muted(`question ${st.qi + 1} of ${st.qs.length}`)}`,
          '',
          T.bold(T.accent(q.title)),
          ...renderMarkdown(T, q.question !== q.title ? q.question : '', w - 6),
          '',
        ];
        const start = lines.length;
        opts.forEach((o, i) => {
          const on = i === st.choice;
          lines.push(`${on ? T.accent('❯') : ' '} ${T.faint(`${i + 1}`)}  ${o.custom ? T.cyan(o.label) : on ? T.bold(o.label) : o.label}${o.rec ? `  ${T.green('★ recommended')}` : ''}`);
        });
        if (st.custom) lines.push('', ...box(T, { width: w - 6, active: true, title: T.muted('your answer'), lines: fieldLines(T, st.custom, w - 10) }));
        if (st.answers.length) lines.push('', T.faint('answered: ') + st.answers.map((x, i) => `${T.muted(`Q${i + 1}`)} ${cut(x, 30)}`).join(T.faint(' · ')));
        return center(box(T, { title: `${T.bold('The lead asks')} ${T.muted('·')} ${leadLabel}`, lines, width: w, height: H, active: true, selectRow: st.custom ? -1 : start + st.choice }));
      }
      // brief
      const body = renderMarkdown(T, st.brief.brief, w - 6);
      const room = H - 6 - (st.change ? 4 : 0);
      st.scroll = Math.max(0, Math.min(st.scroll, Math.max(0, body.length - room)));
      const lines = [...body.slice(st.scroll, st.scroll + room)];
      while (lines.length < room) lines.push('');
      lines.push(T.faint('─'.repeat(w - 4)));
      if (st.change) lines.push(...box(T, { width: w - 4, active: true, title: T.muted('what should change?'), lines: fieldLines(T, st.change, w - 8, { maxLines: 2 }) }));
      else lines.push(`${T.accent('▶')} ${T.bold('enter')} accept and start the team   ${T.accent('c')} ${T.muted('ask the lead to change it')}${st.usage.costUsd ? T.faint(`   brief cost ${money(st.usage.costUsd)}`) : ''}`);
      return center(box(T, { title: `${T.bold('The brief')} ${T.muted('· what the team will be held to')}`, right: body.length > room ? T.muted(`${st.scroll + 1}–${Math.min(body.length, st.scroll + room)} of ${body.length}`) : '', lines, width: w, height: H, active: true }));
    },
  };
}

// ---------------------------------------------------------------- 3. the run and its result

/** Run the team on the live dashboard, then show the result screen in the app. */
export function startRun(app, { goal, team, worktrees, brief = null, briefQa = [], briefUsage = null, after = 'ask' }) {
  const run = { id: null, finished: false, res: null, error: null };
  runTeam(app.cwd, { goal, team, worktrees, brief, briefQa, briefUsage, from: 'human', onEvent: (e) => { if (e.type === 'start') run.id = e.runId; } })
    .then((r) => { run.res = r; }, (e) => { run.error = e; })
    .finally(() => { run.finished = true; app.paint(); });
  const watch = (a) => a.suspend(async () => {
    while (!run.id && !run.finished) await sleep(50);
    if (run.id) await liveDashboard(() => snapshot(a.cwd, { runId: run.id }), { done: () => run.finished, holdMs: 1500, steer: true, from: 'human' });
  }, { pauseAfter: false });
  const screen = resultScreen(app, run, { after, watch });
  // Replace the form with the result screen, then open the dashboard.
  while (app.stack.length > 1 && app.top?.title !== 'Home') app.stack.pop();
  app.push(screen);
  watch(app);
}

function shipLines(T, out) {
  const lines = [`${T.green('✓')} Committed ${out.files.length} file(s) to ${T.bold(out.branch)} ${T.muted(`(${out.commit.slice(0, 7)} ${out.subject})`)}`];
  lines.push(out.switched ? `  You are on ${T.cyan(out.branch)} now${out.from ? T.muted(` (was ${out.from})`) : ''}.` : `  You are still on ${T.cyan(out.from || 'HEAD')}, with the changes uncommitted.`);
  if (out.preexisting?.length) lines.push(T.muted(`  Left out (uncommitted before the run): ${out.preexisting.slice(0, 5).join(', ')}`));
  if (out.pushed) lines.push(`${T.cyan('↑')} Pushed to ${T.bold(`${out.remote}/${out.branch}`)}`);
  if (out.pr) lines.push(`${T.cyan('◆')} ${out.pr.draft ? 'Draft pull request' : 'Pull request'}: ${out.pr.url}`);
  for (const n of out.notes || []) lines.push(`${T.yellow('!')} ${n}`);
  if (!out.pr && out.compareUrl) lines.push(`  Open the pull request here: ${out.compareUrl}`);
  return lines;
}

function resultScreen(app, run, { after, watch }) {
  let shipped = null;
  let autoShipDone = false;
  let changed; // the team's files, worked out once when the run ends
  const ship = (a, opts) => {
    try {
      shipped = shipRun(a.cwd, { runId: run.res.runId, ...opts });
      a.push(textScreen('Shipped', () => shipLines(a.T, shipped)));
    } catch (e) { a.say(a.T.red(`Not shipped: ${e.message}`)); }
  };
  const base = menuScreen({
    title: 'Result',
    intro: (a, w) => {
      const T = a.T;
      if (!run.finished) return [`${T.accent(spin(a))} ${T.bold('The team is working.')}`, ...wrap('Open the dashboard with 1 to watch it, message an agent or send a task back.', w).map((l) => T.muted(l))];
      if (run.error) return wrap(`The run failed to start: ${run.error.message}`, w).map((l) => T.red(l));
      const r = run.res;
      const pillCol = { approved: 'green', done: 'green', failed: 'red', 'audit-rejected': 'red', 'changes-requested': 'yellow' }[r.status] || 'muted';
      const tasks = r.tasks || [];
      return [
        `${T.pill(String(r.status).toUpperCase(), PALETTE[pillCol])} ${T.muted(`${tasks.filter((t) => t.status === 'done').length}/${tasks.length} tasks done`)}${r.costUsd ? T.muted(` · ${money(r.costUsd)}`) : ''}${r.audit ? T.muted(` · audit ${r.audit.verdict || '—'}`) : ''}${shipped ? T.green(` · on ${shipped.branch}`) : ''}`,
      ];
    },
    items: (a) => {
      if (!run.finished) return [{ key: '1', label: 'Watch the team', hint: 'The live dashboard: who is doing what, each agent\'s instructions and activity. m messages an agent, r sends a task back.', run: watch }];
      if (run.error) return [{ key: '1', label: 'Back home', run: (x) => x.pop() }];
      const r = run.res;
      // The choice made in the form, once, when the run ends approved.
      if (!autoShipDone && ['branch', 'pr'].includes(after) && ['approved', 'done'].includes(r.status)) { autoShipDone = true; setTimeout(() => ship(a, { push: after === 'pr', pr: after === 'pr' }), 0); }
      if (changed === undefined) { changed = null; try { changed = teamChanges(a.cwd, findRun(a.cwd, r.runId)).files; } catch { /* not a git repo or no snapshot */ } }
      const files = changed;
      const canShip = files && files.length && !shipped;
      return [
        { key: '1', label: 'What the lead said', hint: 'The lead\'s review of the work.', preview: (x, w) => renderMarkdown(x.T, String(r.review || '').replace(/^VERDICT:.*\n?/, ''), w).slice(0, 40), run: (x) => x.push(textScreen('The lead\'s review', (y, w) => renderMarkdown(y.T, r.review || '(none)', w))) },
        { key: '2', label: 'Read the report', hint: 'Brief, tasks, the review, the audit and every member\'s answer.', run: (x) => x.push(textScreen('Report', (y, w) => { try { return renderMarkdown(y.T, readReport(r.report), w); } catch { return ['(no report)']; } })) },
        { key: '3', label: 'See the changes', badge: files ? a.T.muted(`${files.length} file(s)`) : '', hint: 'The diff of everything the team changed.', preview: (x) => (files || []).map((f) => `  ${x.T.green('•')} ${f}`), run: (x) => x.push(textScreen('Changes', (y) => diffOf(y, r.runId))) },
        ...(canShip ? [
          { key: '4', label: 'Commit to a new branch', hint: 'Only the team\'s changes; anything you had uncommitted before stays out. You end up on the new branch.', run: (x) => ship(x, {}) },
          ...(hasRemote(a.cwd) ? [{ key: '5', label: 'Commit, push and open a draft PR', hint: 'The same, then git push and a draft pull request with gh (or a link to open one).', run: (x) => ship(x, { push: true, pr: true }) }] : []),
        ] : []),
        { key: '6', label: 'Watch it again', hint: 'The final dashboard: every agent\'s instructions, activity and diff.', run: watch },
        { key: '0', label: 'Back home', run: (x) => { while (x.stack.length > 1) x.stack.pop(); x.paint(); } },
      ];
    },
  });
  return base;
}

const readReport = (path) => (path ? readFileSyncSafe(path) : '');
function readFileSyncSafe(p) { try { return readFileSync(p, 'utf8'); } catch { return ''; } }
function diffOf(app, runId) {
  const T = app.T;
  const dir = join(app.cwd, '.headagent', 'runs', runId);
  const patches = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.patch')).sort() : [];
  if (!patches.length) return [T.muted('No recorded changes.')];
  return patches.flatMap((f) => readFileSyncSafe(join(dir, f)).split('\n')).map((l) => (l.startsWith('diff --git') ? T.bold(T.accent(l)) : /^(index |--- |\+\+\+ )/.test(l) ? T.faint(l) : l.startsWith('@@') ? T.cyan(l) : l.startsWith('+') ? T.green(l) : l.startsWith('-') ? T.red(l) : l));
}

// ---------------------------------------------------------------- 4. a quick task

export function quickTaskScreen(app, { multi = false } = {}) {
  const agents = (app.data.agents() || []).filter((a) => a.installed && a.id !== 'gemini');
  const st = { focus: 'task', row: 0, task: { value: '', cursor: 0 }, mode: 'read', picked: new Set(multi ? agents.slice(0, 2).map((a) => a.id) : [agents[0]?.id]), models: {}, loaded: null, runs: null };
  modelsByAgent(agents.map((a) => a.id)).then((m) => { st.loaded = m; for (const a of agents) st.models[a.id] = modelChoices(m, a.id)[0]; app.paint(); }).catch(() => { st.loaded = {}; });
  const MODES = [['read', 'look and answer'], ['check', 'also run tests and linters'], ['write', 'may edit files']];
  const start = (a) => {
    const task = st.task.value.trim();
    if (!task) { a.say(a.T.yellow('Type the task first.')); return; }
    const chosen = agents.filter((x) => st.picked.has(x.id));
    if (!chosen.length) { a.say(a.T.yellow('Pick an agent.')); return; }
    st.runs = chosen.map((x) => ({ agent: x, raw: '', done: false, r: null, started: Date.now() }));
    for (const run of st.runs) {
      delegate(a.cwd, { agent: run.agent.id, model: st.models[run.agent.id] || undefined, task, mode: st.mode, onOutput: (c) => { run.raw += c; } })
        .then((r) => { run.r = r; }, (e) => { run.r = { ok: false, error: e.message, output: '' }; })
        .finally(() => { run.done = true; a.paint(); });
    }
    a.push(quickRunScreen(st, task));
  };
  return {
    title: multi ? 'Ask several agents' : 'Ask one agent',
    live: true,
    get typing() { return st.focus === 'task'; },
    keys: () => (st.focus === 'task' ? [['enter', 'run'], ['tab', 'agents'], ['esc', 'back']] : [['↑↓', 'move'], ['space', multi ? 'pick' : 'choose'], ['←→', 'model'], ['m', 'mode'], ['tab', 'task'], ['enter', 'run'], ['esc', 'back']]),
    onKey(key, a) {
      if (key === '\t') { st.focus = st.focus === 'task' ? 'agents' : 'task'; return true; }
      if (st.focus === 'task') {
        if (key === '\r') { start(a); return true; }
        if (key === '\u001b') return false;
        st.task = editText(st.task, key).f;
        return true;
      }
      const id = agents[st.row]?.id;
      if (key === '\u001b[A' || key === 'k') st.row = (st.row - 1 + agents.length) % agents.length;
      else if (key === '\u001b[B' || key === 'j') st.row = (st.row + 1) % agents.length;
      else if (key === ' ') { if (multi) { if (st.picked.has(id)) st.picked.delete(id); else st.picked.add(id); } else st.picked = new Set([id]); }
      else if (key === '\u001b[D' || key === '\u001b[C') st.models[id] = cycle(modelChoices(st.loaded, id), st.models[id], key === '\u001b[C' ? 1 : -1);
      else if (key === 'm') st.mode = cycle(MODES.map(([k]) => k), st.mode, 1);
      else if (key === '\r') start(a);
      else if (key === '\u001b') return false;
      return true;
    },
    render(a, W, H) {
      const T = a.T;
      const w = W - 4;
      const lines = [
        T.bold(multi ? 'The question' : 'The task'),
        ...box(T, { width: w, active: st.focus === 'task', lines: fieldLines(T, st.task, w - 4, { placeholder: multi ? 'e.g. Is there a race condition in src/queue.ts?' : 'e.g. Explain how authentication works in this repo', focused: st.focus === 'task', maxLines: 3 }) }),
        '',
        `${T.bold('Allowed to')}  ${MODES.map(([k, d]) => (k === st.mode ? `${T.accent('◉')} ${T.bold(k)} ${T.muted(d)}` : `${T.faint('○')} ${T.muted(k)}`)).join('   ')}  ${T.faint('(m)')}`,
        '',
        T.bold(multi ? 'Agents' : 'Agent'),
      ];
      const first = lines.length;
      agents.forEach((ag, i) => {
        const on = st.picked.has(ag.id);
        lines.push(`${on ? T.green('◉') : T.faint('○')} ${pad(vend(T, ag.id, T.bold(ag.label)), 16)} ${st.focus === 'agents' && i === st.row ? chooser(T, modelLabel(st.models[ag.id]), true) : T.muted(modelLabel(st.models[ag.id]))}  ${statusOf(a, ag.id)}`);
      });
      return box(T, { title: T.bold(multi ? 'Ask several agents' : 'Ask one agent'), right: T.muted(multi ? 'the same question to each, in parallel' : 'one task, one answer'), lines, width: W, height: H, active: true, selectRow: st.focus === 'agents' ? first + st.row : -1 });
    },
  };
}

function quickRunScreen(st, task) {
  return {
    title: 'Answers',
    live: true,
    keys: () => [['↑↓', 'scroll'], ['esc', 'back'], ['q', 'quit']],
    render(a, W, H) {
      const T = a.T;
      const n = st.runs.length;
      const cols = W >= 120 && n > 1 ? Math.min(n, 3) : 1;
      const cw = Math.floor((W - (cols - 1)) / cols);
      const ph = cols === 1 ? Math.max(6, Math.floor(H / n)) : H;
      const panels = st.runs.map((run) => {
        const steps = activityOf(run.agent.id, run.raw);
        const secs = Math.round(((run.done ? Date.now() : Date.now()) - run.started) / 1000);
        const head = run.done ? (run.r?.ok ? T.green('✓ answered') : T.red('✗ failed')) : `${T.accent(spin(a))} ${T.muted(`working ${secs}s`)}`;
        const body = run.done
          ? (run.r?.ok ? renderMarkdown(T, run.r.output, cw - 6) : [T.red(run.r?.error || 'failed')])
          : steps.slice(-(ph - 4)).map((s) => (s.startsWith('$') ? T.yellow(s) : s.startsWith('›') ? T.muted(s) : s));
        const scroll = Math.max(0, Math.min(this.scroll || 0, Math.max(0, body.length - (ph - 2))));
        return box(T, { title: vend(T, run.agent.id, T.bold(run.agent.label)), right: head, lines: body.slice(scroll, scroll + ph - 2), width: cw, height: ph, active: !run.done });
      });
      if (cols === 1) return panels.flat();
      const out = [];
      for (let i = 0; i < H; i++) out.push(panels.map((p) => pad(p[i] || '', cw)).join(' '));
      return out;
    },
  };
}

// ---------------------------------------------------------------- 5. settings

export function settingsScreen(app) {
  const all = (app.data.agents() || []).filter((a) => a.installed);
  const st = { row: 0, cfg: loadConfig() || { agents: all.map((a) => a.id) }, models: null };
  modelsByAgent(all.map((a) => a.id)).then((m) => { st.models = m; app.paint(); }).catch(() => { st.models = {}; });
  const rows = () => [...all.map((a) => ({ kind: 'agent', a })), { kind: 'lead' }, { kind: 'model' }, { kind: 'anim' }, { kind: 'check' }];
  const save = (a, patch, msg) => { st.cfg = { ...st.cfg, ...patch }; saveConfig(patch); a.say(a.T.green(`✓ ${msg}`)); };
  return {
    title: 'Settings',
    live: true,
    keys: () => [['↑↓', 'move'], ['space', 'toggle'], ['←→', 'change'], ['enter', 'open'], ['esc', 'back']],
    onKey(key, a) {
      const list = rows();
      const r = list[st.row];
      const lr = key === '\u001b[D' ? -1 : key === '\u001b[C' ? 1 : 0;
      if (key === '\u001b[A' || key === 'k') st.row = (st.row - 1 + list.length) % list.length;
      else if (key === '\u001b[B' || key === 'j') st.row = (st.row + 1) % list.length;
      else if (r.kind === 'agent' && (key === ' ' || key === '\r')) {
        const set = new Set(st.cfg.agents || []);
        if (set.has(r.a.id)) set.delete(r.a.id); else set.add(r.a.id);
        save(a, { agents: all.filter((x) => set.has(x.id)).map((x) => x.id) }, 'default agents saved');
      } else if (r.kind === 'lead' && (lr || key === ' ')) {
        const ids = all.map((x) => x.id);
        const agent = cycle(ids, st.cfg.lead?.agent || ids[0], lr || 1);
        save(a, { lead: { agent, model: modelChoices(st.models, agent)[0] } }, 'default lead saved');
      } else if (r.kind === 'model' && (lr || key === ' ')) {
        const agent = st.cfg.lead?.agent || all[0]?.id;
        save(a, { lead: { agent, model: cycle(modelChoices(st.models, agent), st.cfg.lead?.model ?? null, lr || 1) } }, 'default model saved');
      } else if (r.kind === 'anim' && (key === ' ' || key === '\r' || lr)) save(a, { animation: st.cfg.animation === false }, `intro animation ${st.cfg.animation === false ? 'on' : 'off'}`);
      else if (r.kind === 'check' && key === '\r') a.suspend(() => a.commands.onboard?.({ _: [] }, a.cwd));
      else if (key === '\u001b') return false;
      return true;
    },
    render(a, W, H) {
      const T = a.T;
      const list = rows();
      const lines = [T.muted('Your defaults for new team runs. Saved as you change them.'), '', T.bold('Agents headagent uses by default')];
      const idx = [];
      for (const r of list) {
        if (r.kind === 'lead') lines.push('', T.bold('Default lead'));
        if (r.kind === 'anim') lines.push('', T.bold('Other'));
        idx.push(lines.length);
        const on = list[st.row] === r;
        if (r.kind === 'agent') lines.push(`${(st.cfg.agents || []).includes(r.a.id) ? T.green('◉') : T.faint('○')} ${pad(vend(T, r.a.id, T.bold(r.a.label)), 16)} ${statusOf(a, r.a.id)}`);
        if (r.kind === 'lead') { const id = st.cfg.lead?.agent || all[0]?.id; lines.push(`${T.accent('▸')} ${pad('agent', 8)} ${chooser(T, all.find((x) => x.id === id)?.label || id, on)}`); }
        if (r.kind === 'model') lines.push(`${T.accent('▸')} ${pad('model', 8)} ${chooser(T, st.models ? modelLabel(st.cfg.lead?.model ?? null) : `${spin(a)} models…`, on)}`);
        if (r.kind === 'anim') lines.push(`${st.cfg.animation === false ? T.faint('○') : T.green('◉')} ${T.bold('Intro animation')} ${T.muted('when headagent starts')}`);
        if (r.kind === 'check') lines.push(`${T.accent('↻')} ${T.bold('Check which agents are ready again')} ${T.muted('and connect them over MCP')}`);
      }
      return box(T, { title: T.bold('Settings'), lines, width: W, height: H, active: true, selectRow: idx[st.row] });
    },
  };
}

// ---------------------------------------------------------------- 6. one text field

/** A small screen with one text field; onSubmit(value, app) runs on Enter. */
export function inputScreen({ title, prompt, placeholder = '', onSubmit }) {
  const st = { f: { value: '', cursor: 0 } };
  return {
    title,
    typing: true,
    keys: () => [['enter', 'save'], ['esc', 'back']],
    onKey(key, a) {
      const r = editText(st.f, key);
      if (r.cancel) return false;
      if (r.submit) { if (st.f.value.trim()) onSubmit(st.f.value.trim(), a); return true; }
      st.f = r.f;
      return true;
    },
    render(a, W, H) {
      const T = a.T;
      return box(T, { title: T.bold(title), lines: [...para(T, prompt, W - 4), '', ...box(T, { width: W - 4, active: true, lines: fieldLines(T, st.f, W - 8, { placeholder, maxLines: 4 }) })], width: W, height: H, active: true });
    },
  };
}
