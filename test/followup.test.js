import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { newManifest, saveBundle } from '../src/bundle.js';
import { readState } from '../src/bus.js';
import { hitStepLimit, runSteerable } from '../src/runners.js';
import { chatLog, followUpRun, normalizeTeam, runPeople, runTeam, talkTo } from '../src/team.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-agent.js', import.meta.url));

function repo(names = ['alpha', 'beta']) {
  const root = mkdtempSync(join(tmpdir(), 'headagent-followup-'));
  const state = join(root, '.state');
  mkdirSync(state);
  process.env.FAKE_STATE = state;
  const agents = Object.fromEntries(names.map((n) => [n, { command: [process.execPath, FAKE, n, '{prompt}'], resume: [process.execPath, FAKE, n, '--resume={session}', '{prompt}'], output: 'json:result' }]));
  saveBundle(root, { manifest: { ...newManifest(['agents']), agents }, context: '#', rules: [] });
  const put = (f, v) => writeFileSync(join(state, f), typeof v === 'string' ? v : JSON.stringify(v));
  const lines = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), 'utf8').trim().split('\n').filter(Boolean) : []);
  return { root, state, put, lines, manifest: { agents } };
}

test('hitStepLimit: step and turn limits in a few languages, only at the top of the answer', () => {
  assert.ok(hitStepLimit('Maximum steps reached — I can no longer use tools.'));
  assert.ok(hitStepLimit('Maksimum adım sayısına ulaşıldı — artık araç kullanmıyorum.'));
  assert.ok(hitStepLimit('I hit the turn limit before finishing.'));
  assert.ok(!hitStepLimit('Added a test.'));
  assert.ok(!hitStepLimit(`${'x'.repeat(300)} maximum steps reached`), 'a mention deep inside an answer is not a stop');
});

test('an agent that stops at its step limit is continued in the same session, then counts as done', async () => {
  const { manifest, lines } = repo(['f']);
  const seen = [];
  const r = await runSteerable('f', 'FAKE_STEP_LIMIT do the thing', { manifest, mode: 'read' }, { onContinue: (c) => seen.push(c.n) });
  assert.equal(r.ok, true);
  assert.match(r.output, /^continued fake-f-\d+: finished the rest/);
  assert.equal(r.continues, 1);
  assert.deepEqual(seen, [1]);
  assert.deepEqual(lines('sessions.log').map((l) => l.split('|')[2]), ['new', 'resume']);
});

test('still stuck after the continues: the task fails with what it said, so the lead sees it', async () => {
  const { manifest, put } = repo(['f']);
  put('stuck', '1');
  const r = await runSteerable('f', 'FAKE_STEP_LIMIT do the thing', { manifest, mode: 'read' });
  assert.equal(r.ok, false);
  assert.match(r.error, /stopped at its step limit before finishing \(continued 2 times\)/);
  assert.match(r.error, /tests are left/);
});

test('follow-up: after an approved run, the human asks for a change; the same run plans only that, and the report has both', async () => {
  const { root, put, lines } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const team = normalizeTeam({ lead: 'alpha', members: ['beta'] });
  const first = await runTeam(root, { goal: 'Add greet', team, rounds: 0 });
  assert.equal(first.status, 'approved');
  await assert.rejects(followUpRun(root, { runId: first.runId, feedback: ' ' }), /Say what should change/);

  put('plan.json', { tasks: [{ id: 'b', title: 'Rename it to hello', assignee: 'beta', mode: 'write', prompt: 'rename' }] });
  const second = await followUpRun(root, { runId: first.runId, feedback: 'Call it hello, not greet' });
  assert.equal(second.runId, first.runId);
  assert.equal(second.status, 'approved');
  assert.deepEqual(lines('saw-followup.log'), ['Call it hello, not greet']);
  const rec = readState(root).runs[first.runId];
  assert.equal(rec.followUps.length, 1);
  assert.equal(rec.followUps[0].after, 'approved');
  assert.deepEqual(rec.tasks.map((t) => t.title), ['Write it', 'Rename it to hello'], 'earlier tasks are kept');
  const report = readFileSync(second.report, 'utf8');
  assert.match(report, /## Follow-ups\n\n1\. Call it hello, not greet/);
  assert.match(report, /Write it/);
  assert.match(report, /Rename it to hello/);
});

test('talking to an agent after the run: it continues the session it worked in, and the chat is kept', async () => {
  const { root, put } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const res = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  const people = runPeople(readState(root).runs[res.runId]);
  assert.deepEqual(people.map((p) => [p.name, p.role]), [['lead', 'lead'], ['beta', 'member']]);
  const beta = people.find((p) => p.name === 'beta');
  assert.match(beta.session, /^fake-beta-/);
  const r = await talkTo(root, { runId: res.runId, name: 'beta', text: 'Why a loop here?' });
  assert.equal(r.ok, true);
  assert.equal(r.resumed, true);
  assert.equal(r.reply, `beta replies to: Why a loop here? (in ${beta.session})`);
  const r2 = await talkTo(root, { runId: res.runId, name: 'lead', text: 'Happy with it?' });
  assert.match(r2.reply, /^alpha replies to: Happy with it\? \(in fake-alpha-/, "the lead continues its review session");
  assert.deepEqual(chatLog(root, res.runId, 'beta').map((m) => m.who), ['you', 'agent']);
});
