#!/usr/bin/env node
// A stand-in for a coding-agent CLI, used by the orchestration tests.
// Usage: fake-agent.js <name> [--model=<m>] <prompt>   (prints JSON like `claude -p --output-format json`)
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const name = argv[0];
const model = (argv.find((a) => a.startsWith('--model=')) || '').slice(8) || '-';
const prompt = argv.filter((a, i) => i > 0 && !a.startsWith('--model=')).at(-1) || '';
const state = process.env.FAKE_STATE;
const read = (f, d) => (state && existsSync(join(state, f)) ? readFileSync(join(state, f), 'utf8') : d);
const reviews = Number(read('reviews', '0'));
const role = (prompt.match(/Your role: ([^.]+)\./) || [])[1] || '-';
const started = Date.now();
if (state) appendFileSync(join(state, 'calls.log'), `${name}|${process.env.HEADAGENT_AGENT}|${process.env.HEADAGENT_DEPTH}|${role}|${model}\n`);
if (state) appendFileSync(join(state, 'cwd.log'), `${process.env.HEADAGENT_AGENT}|${process.cwd()}|${process.env.HEADAGENT_ROOT}\n`);
// "FAKE_WRITE path content" in the prompt: write that file in the current directory (like an agent editing).
for (const [, f, c] of prompt.matchAll(/FAKE_WRITE (\S+) (\S+)/g)) writeFileSync(join(process.cwd(), f), `${c}\n`);

function out(result, extra = {}) {
  const sleep = Number(process.env.FAKE_SLEEP || 0);
  setTimeout(() => {
    if (state) appendFileSync(join(state, 'spans.log'), `${process.env.HEADAGENT_AGENT}|${started}|${Date.now()}\n`);
    process.stdout.write(JSON.stringify({ type: 'result', result, is_error: false, total_cost_usd: 0.01, usage: { input_tokens: 100, output_tokens: 20 }, ...extra }) + '\n');
  }, sleep);
}

if (prompt.includes('PLEASE_FAIL')) { process.stderr.write('boom\n'); process.exit(3); }
if (prompt.includes('PLEASE_HANG')) setTimeout(() => {}, 60_000);
else if (prompt.includes('INDEPENDENT AUDITOR')) {
  // Auditor: rejects once if audit-changes exists, then approves.
  const audits = Number(read('audits', '0'));
  if (state) writeFileSync(join(state, 'audits'), String(audits + 1));
  out(audits === 0 && read('audit-changes', '') ? 'VERDICT: CHANGES\n1. The empty string case is not handled.\n2. README example is wrong.' : 'VERDICT: APPROVE\nThe lead\'s review holds up.');
} else if (prompt.includes('make sure you understand exactly what the human wants')) {
  // Lead, interviewing the human: one round of questions, then the brief with the answers in it.
  const answered = [...prompt.matchAll(/Answer: (.+)/g)].map((m) => m[1]);
  if (!answered.length) out('Two things to settle.\n```json\n{"questions":[{"id":"q1","title":"Empty input","question":"What should slugify return for an empty string?","options":["empty string","throw"],"recommended":"empty string"},{"id":"q2","title":"Accents","question":"Strip accents?","recommended":"yes"}]}\n```');
  else out(`\`\`\`json\n${JSON.stringify({ done: true, brief: `## Brief\nDecisions: ${answered.join(' | ')}\n- [ ] tests pass` })}\n\`\`\``);
} else if (prompt.includes('split the goal into tasks for your team')) {
  if (state && prompt.includes('<brief>')) appendFileSync(join(state, 'saw-brief.log'), 'plan\n');
  // Team lead, planning.
  out(`Here is my plan.\n\n\`\`\`json\n${read('plan.json', '{"tasks":[]}')}\n\`\`\``);
} else if (/Round \d+ of your team's work is finished/.test(prompt)) {
  // Team lead, reviewing: first review asks for one follow-up (if configured), then approves.
  if (state) writeFileSync(join(state, 'reviews'), String(reviews + 1));
  const follow = read('followup.json', '');
  out(reviews === 0 && follow ? `VERDICT: CHANGES\nOne thing left.\n\n\`\`\`json\n${follow}\n\`\`\`` : 'VERDICT: APPROVE\nAll good.');
} else {
  let result = `${name} did it (depth ${process.env.HEADAGENT_DEPTH})`;
  if (/Your role: reviewer/.test(prompt)) {
    // First review asks for changes, the second approves.
    if (state) writeFileSync(join(state, 'reviews'), String(reviews + 1));
    result = reviews === 0 ? 'VERDICT: CHANGES\n1. Handle the empty case.' : 'VERDICT: APPROVE\nLooks good.';
  }
  if (/Relay log so far/.test(prompt)) result += ' [saw relay log]';
  if (/Results from the tasks yours depends on/.test(prompt)) result += ' [saw deps]';
  out(result);
}
