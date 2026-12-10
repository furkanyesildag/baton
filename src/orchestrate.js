// Orchestration patterns built on runners + bus:
//   delegate  one agent, one task, wait for the answer
//   fanout    same task to several agents in parallel (second opinions, best-of-N)
//   relay     a chain of roles across agents: plan → implement → review ⟲ fix
//   work      a worker that pulls tasks for an agent from the bus and executes them

import { join } from 'node:path';
import { ensureIgnored, hasBundle, loadBundle } from './bundle.js';
import { claimTask, completeTask, listTasks, send, sleep } from './bus.js';
import { delegatePrompt, installedAgents, runAgent } from './runners.js';
import { slugify, truncate, writeText } from './util/fs.js';
import { parseAgentSpec } from './spec.js';

export function manifestOf(root) {
  return hasBundle(root) ? loadBundle(root).manifest : {};
}

function log(root, msg) {
  try { send(root, msg); } catch { /* the bus is best-effort for orchestration logs */ }
}

export async function delegate(root, { agent, model, task, mode = 'read', from = 'human', timeoutMs, role, context, onStart, onOutput }) {
  log(root, { from, to: agent, kind: 'task', text: `Delegated (${mode}${model ? `, ${model}` : ''}): ${truncate(task, 300)}` });
  const prompt = delegatePrompt({ task, agent, from, mode, role, context });
  const r = await runAgent(agent, prompt, { cwd: root, mode, timeoutMs, manifest: manifestOf(root), from, onStart, model, onOutput });
  log(root, { from: agent, to: from, kind: 'result', text: r.ok ? truncate(r.output, 4000) : `FAILED: ${r.error}`, data: { ok: r.ok, ms: r.durationMs } });
  return r;
}

export async function fanout(root, { agents, task, mode = 'read', from = 'human', timeoutMs }) {
  return Promise.all(agents.map((spec) => {
    const { agent, model } = typeof spec === 'string' ? parseAgentSpec(spec) : spec;
    return delegate(root, { agent, model, task, mode, from, timeoutMs });
  }));
}

// ------------------------------------------------------------------ relay

export const ROLES = {
  plan: {
    mode: 'read',
    role: 'planner',
    brief: 'Study the codebase and write a concrete, numbered implementation plan for the goal: which files to change and how, edge cases, and how to verify. Do NOT modify any files.',
  },
  implement: {
    mode: 'write',
    role: 'implementer',
    brief: 'Implement the goal, following the plan from the relay log if there is one. Run the relevant tests/linters and fix what you broke.',
  },
  review: {
    mode: 'read',
    role: 'reviewer',
    brief: 'Review the current uncommitted changes (`git diff`, `git status`) against the goal. Check correctness, edge cases, tests and style. Do NOT modify files. The FIRST line of your reply must be exactly `VERDICT: APPROVE` or `VERDICT: CHANGES`, followed by a numbered list of specific required changes (if any).',
  },
  fix: {
    mode: 'write',
    role: 'implementer addressing review feedback',
    brief: 'Address every point in the latest review from the relay log. Re-run tests. Do not make unrelated changes.',
  },
  test: {
    mode: 'write',
    role: 'test engineer',
    brief: 'Add or improve tests that cover the goal, run the full relevant test suite, and fix failures caused by the change.',
  },
  docs: {
    mode: 'write',
    role: 'technical writer',
    brief: 'Update README/docs/changelog for the change. Keep it accurate and brief.',
  },
};

export function parseChain(spec) {
  return String(spec).split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const { agent, model, role = 'implement' } = parseAgentSpec(s);
    if (!ROLES[role]) throw new Error(`Unknown role "${role}" in "${s}". Roles: ${Object.keys(ROLES).join(', ')}`);
    return model ? { agent, model, role } : { agent, role };
  });
}

/** Sensible default chain from whatever is installed; review by a *different* vendor when possible. */
export function defaultChain(root) {
  const have = installedAgents(manifestOf(root)).filter((a) => a.installed).map((a) => a.id);
  if (!have.length) throw new Error('No agent CLIs found on PATH (claude, codex, agy, gemini). Install one, or pass --chain.');
  const pref = (order) => order.find((a) => have.includes(a)) || have[0];
  const planner = pref(['claude', 'antigravity', 'codex', 'gemini', 'opencode']);
  const builder = pref(['codex', 'claude', 'antigravity', 'gemini', 'opencode']);
  const reviewer = pref(['antigravity', 'claude', 'gemini', 'codex', 'opencode'].filter((a) => a !== builder)) || builder;
  return [{ agent: planner, role: 'plan' }, { agent: builder, role: 'implement' }, { agent: reviewer, role: 'review' }];
}

export const verdictOf = (text) => {
  const m = String(text || '').match(/VERDICT:\s*(APPROVE|CHANGES)/i);
  return m ? m[1].toUpperCase() : null;
};

function relayLog(steps) {
  return steps.map((s, i) =>
    `### Step ${i + 1} — ${s.agent} (${s.role})${s.ok ? '' : ' — FAILED'}\n\n${truncate(s.ok ? s.output : s.error, 6000)}`).join('\n\n');
}

/**
 * Run a relay. If the chain ends in a review that asks for changes, loop
 * fix → review up to `rounds` extra times (fix by the last implementer).
 */
export async function relay(root, { goal, chain, rounds = 1, from = 'human', timeoutMs, onStep, onOutput } = {}) {
  const steps = [];
  const runStep = async ({ agent, model, role }) => {
    const R = ROLES[role];
    onStep?.({ phase: 'start', agent, role, index: steps.length });
    const context = steps.length ? `Relay log so far:\n\n${relayLog(steps)}` : '';
    const task = `Goal: ${goal}\n\nYour job in this relay: ${R.brief}`;
    const index = steps.length;
    const r = await delegate(root, { agent, model, task, mode: R.mode, from, timeoutMs, role: R.role, context, onOutput: onOutput ? (c) => onOutput(index, c) : undefined });
    const step = { agent, model, role, ok: r.ok, output: r.output, error: r.error, durationMs: r.durationMs, verdict: role === 'review' ? verdictOf(r.output) : undefined };
    steps.push(step);
    onStep?.({ phase: 'end', ...step, index: steps.length - 1 });
    return step;
  };

  for (const s of chain) {
    const step = await runStep(s);
    if (!step.ok) return finish(root, goal, steps, 'failed');
  }
  const implementer = [...chain].reverse().find((s) => ['implement', 'fix', 'test'].includes(s.role));
  let last = steps.at(-1);
  for (let i = 0; i < rounds && last.role === 'review' && last.verdict === 'CHANGES' && implementer; i++) {
    const fix = await runStep({ agent: implementer.agent, model: implementer.model, role: 'fix' });
    if (!fix.ok) return finish(root, goal, steps, 'failed');
    last = await runStep({ agent: last.agent, model: last.model, role: 'review' });
    if (!last.ok) return finish(root, goal, steps, 'failed');
  }
  const status = last.role !== 'review' ? 'done' : last.verdict === 'APPROVE' ? 'approved' : last.verdict === 'CHANGES' ? 'changes-requested' : 'done';
  return finish(root, goal, steps, status);
}

function finish(root, goal, steps, status) {
  const ts = new Date().toISOString();
  const md = [
    '---', `goal: ${JSON.stringify(goal)}`, `status: ${status}`, `created: "${ts}"`,
    `agents: [${[...new Set(steps.map((s) => s.agent))].join(', ')}]`, '---',
    `# Relay: ${goal}`, '',
    `**Status:** ${status} · ${steps.length} step(s) · ${Math.round(steps.reduce((a, s) => a + (s.durationMs || 0), 0) / 1000)}s`, '',
    relayLog(steps), '',
  ].join('\n');
  let path = null;
  try {
    ensureIgnored(root);
    path = join(root, '.headagent', 'runs', `${ts.replace(/[:.]/g, '-')}-relay-${slugify(goal, 40)}.md`);
    writeText(path, md);
  } catch { path = null; }
  return { status, steps, report: path };
}

// ------------------------------------------------------------------ worker

/**
 * Pull tasks for `agent` from the bus and run them headlessly with that agent's CLI.
 * Turns any installed CLI into a teammate an orchestrator can assign work to.
 */
export async function work(root, { agent, loop = false, intervalMs = 3000, mode, timeoutMs, onTask, signal } = {}) {
  const done = [];
  for (;;) {
    if (signal?.aborted) break;
    const t = claimTask(root, agent);
    if (!t) {
      if (!loop) break;
      await sleep(intervalMs);
      continue;
    }
    onTask?.({ phase: 'start', task: t });
    const m = mode || t.mode || 'write';
    const prompt = delegatePrompt({ task: `${t.title}\n\n${t.description || ''}`, agent, from: t.createdBy, mode: m, context: depsContext(root, t) });
    const r = await runAgent(agent, prompt, { cwd: root, mode: m, timeoutMs, manifest: manifestOf(root), from: t.createdBy });
    const finished = completeTask(root, agent, t.id, { result: r.ok ? r.output : `FAILED: ${r.error}\n\n${r.output}`.trim(), failed: !r.ok });
    done.push(finished);
    onTask?.({ phase: 'end', task: finished, run: r });
  }
  return done;
}

function depsContext(root, t) {
  if (!t.dependsOn?.length) return '';
  const all = listTasks(root);
  return t.dependsOn.map((id) => all.find((x) => x.id === id)).filter(Boolean)
    .map((d) => `Result of ${d.id} (${d.title}) by ${d.claimedBy}:\n${truncate(d.result || '', 4000)}`).join('\n\n');
}
