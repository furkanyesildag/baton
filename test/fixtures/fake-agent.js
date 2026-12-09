#!/usr/bin/env node
// A stand-in for a coding-agent CLI, used by the orchestration tests.
// Usage: fake-agent.js <name> <prompt>   (prints JSON like `claude -p --output-format json`)
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [name, prompt = ''] = process.argv.slice(2);
const state = process.env.FAKE_STATE;
const reviews = state && existsSync(join(state, 'reviews')) ? Number(readFileSync(join(state, 'reviews'), 'utf8')) : 0;
if (state) appendFileSync(join(state, 'calls.log'), `${name}|${process.env.BATON_AGENT}|${process.env.BATON_DEPTH}|${(prompt.match(/Your role: ([^.]+)\./) || [])[1] || '-'}\n`);

if (prompt.includes('PLEASE_FAIL')) { process.stderr.write('boom\n'); process.exit(3); }
if (prompt.includes('PLEASE_HANG')) setTimeout(() => {}, 60_000);
else {
  let result = `${name} did it (depth ${process.env.BATON_DEPTH})`;
  if (/Your role: reviewer/.test(prompt)) {
    // First review asks for changes, the second approves.
    if (state) writeFileSync(join(state, 'reviews'), String(reviews + 1));
    result = reviews === 0 ? 'VERDICT: CHANGES\n1. Handle the empty case.' : 'VERDICT: APPROVE\nLooks good.';
  }
  if (/Relay log so far/.test(prompt)) result += ' [saw relay log]';
  process.stdout.write(JSON.stringify({ type: 'result', result, is_error: false }) + '\n');
}
