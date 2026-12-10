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

test('one lead session for the conversation: the brief, the plan, the review, a chat and the next follow-up all continue it', async () => {
  const { root, put, lines, manifest } = repo();
  const { runBrief } = await import('../src/brief.js');
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const team = normalizeTeam({ lead: 'alpha', members: ['beta'] });
  const b = await runBrief(root, { goal: 'Add slugify', lead: team, manifest, ask: async (qs) => qs.map((q) => q.recommended) });
  assert.match(b.session, /^fake-alpha-/);
  const first = await runTeam(root, { goal: 'Add slugify', team, rounds: 0, brief: b.brief, leadSession: b.session });
  const lead = () => lines('sessions.log').filter((l) => l.startsWith('lead|')).map((l) => l.split('|'));
  // brief round 1 (new), brief round 2, plan, review: one session throughout.
  assert.deepEqual(lead().map((x) => x[2]), ['new', 'resume', 'resume', 'resume']);
  assert.equal(new Set(lead().map((x) => x[1])).size, 1);
  assert.equal(readState(root).runs[first.runId].leadSession, b.session);
  const chat = await talkTo(root, { runId: first.runId, name: 'lead', text: 'Why that approach?' });
  assert.ok(chat.resumed, 'the chat continues the lead\'s session');
  await followUpRun(root, { runId: first.runId, feedback: 'Also handle emoji' });
  assert.ok(lead().slice(-2).every((x) => x[2] === 'resume' && x[1] === b.session), 'the follow-up plans and reviews in the same session');
  assert.equal(lines('saw-digest.log').length, 0, 'no summary needed: it remembers');
});

test('a lead session that cannot be resumed: the lead starts fresh from a summary of the conversation', async () => {
  const { root, put, lines } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const team = normalizeTeam({ lead: 'alpha', members: ['beta'] });
  const first = await runTeam(root, { goal: 'Add greet', team, rounds: 0 });
  const { updateRun } = await import('../src/bus.js');
  updateRun(root, first.runId, (r) => { r.leadSession = 'gone-123'; });
  const res = await followUpRun(root, { runId: first.runId, feedback: 'Say hello in Turkish too' });
  assert.equal(res.status, 'approved');
  assert.ok(lines('saw-digest.log').some((l) => l === 'lead|Say hello in Turkish too'), 'the fresh lead read the conversation so far');
  assert.notEqual(readState(root).runs[first.runId].leadSession, 'gone-123', 'and the new session is kept for next time');
  const { conversationDigest } = await import('../src/team.js');
  const d = conversationDigest(root, readState(root).runs[first.runId]);
  assert.match(d, /Goal: Add greet/);
  assert.match(d, /Follow-up 1 from human: Say hello in Turkish too/);
  assert.match(d, /- T1 Write it \(beta, done\)/);
});

test('the lead is told what changed in the code between turns', async () => {
  const { execFileSync } = await import('node:child_process');
  const { root, put, lines } = repo();
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'a.js'), 'x\n');
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: root });
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const first = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  writeFileSync(join(root, 'mine.js'), 'my own edit\n'); // the human, between turns
  await followUpRun(root, { runId: first.runId, feedback: 'Keep going' });
  assert.match(lines('saw-since.log').join('\n'), /mine\.js/);
  // Your edit between turns is not the team's: shipping leaves it out.
  const { findRun, teamChanges } = await import('../src/ship.js');
  assert.ok(!teamChanges(root, findRun(root, first.runId)).files.includes('mine.js'));
});

test('headagent continue: lists conversations, shows the latest, and continues it with the same lead and team', async () => {
  const { spawnSync } = await import('node:child_process');
  const { root, put, lines } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const first = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  const bin = fileURLToPath(new URL('../bin/headagent.js', import.meta.url));
  const run = (...a) => spawnSync(process.execPath, [bin, ...a], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', CI: '1' } });
  assert.match(run('continue', '--list').stdout, new RegExp(`${first.runId}[\\s\\S]*Add greet`));
  const show = run('continue');
  assert.match(show.stdout, /Add greet[\s\S]*the lead remembers it[\s\S]*headagent continue "<what next>"/);
  const go = run('continue', 'Now in Turkish too', '--no-ui');
  assert.equal(go.status, 0, go.stderr);
  assert.match(go.stdout, /Continuing Add greet[\s\S]*Result: approved/);
  // After the summary: what this turn did, and how to keep going.
  assert.match(go.stdout, /What was done\n {2}✓ T2 Write it beta/);
  assert.match(go.stdout, /Continue the conversation: headagent continue "<what next>"/);
  assert.deepEqual(lines('saw-followup.log'), ['Now in Turkish too']);
  assert.equal(readState(root).runs[first.runId].followUps.length, 1);
  const { App, homeScreen } = await import('../src/app.js');
  const { stripAnsi } = await import('../src/theme.js');
  const app = new App(root, { out: { columns: 130, rows: 34, write() {}, on() {}, off() {} }, input: { isTTY: false }, version: 't' });
  app.push(homeScreen());
  assert.match(stripAnsi(app.render()), /c  Continue: Add greet/);
  app.onKey('c');
  // Straight into the conversation: both turns, each with what was done.
  const conv = stripAnsi(app.render());
  assert.match(conv, /Conversation with lead alpha/);
  assert.match(conv, /APPROVED +the goal · 1\/1 tasks done[\s\S]*you[^\n]*\n[^\n]*Now in Turkish too[\s\S]*APPROVED +follow-up 1/);
  app.onKey('\u001b');
  assert.match(stripAnsi(app.render()), /2  Continue the conversation/);
});

test('converse: the lead answers a question, takes work to the team, and tab modes force either', async () => {
  const { converse, splitTeamWork } = await import('../src/team.js');
  const { conversationEntries } = await import('../src/flow.js');
  const { root, put, lines } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const first = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  await assert.rejects(converse(root, { runId: first.runId, text: '  ' }), /Say something/);
  // A question: an answer, no team work.
  const phases = [];
  const q = await converse(root, { runId: first.runId, text: 'Why a loop?', onPhase: (p) => phases.push(p) });
  assert.match(q.reply, /^alpha replies to: Why a loop\?/);
  assert.equal(q.work, null);
  assert.equal(q.result, null);
  assert.deepEqual(phases, ['lead']);
  assert.equal(readState(root).runs[first.runId].followUps, undefined);
  // Work: the lead says what the team will do, and the team does it as follow-up 1.
  const w = await converse(root, { runId: first.runId, text: 'FAKE_TEAM in Turkish too', onPhase: (p) => phases.push(p) });
  assert.equal(w.reply, 'alpha will have the team do it.');
  assert.equal(w.work, 'Do this: FAKE_TEAM in Turkish too');
  assert.equal(w.result.status, 'approved');
  assert.deepEqual(phases, ['lead', 'lead', 'team']);
  const rec = readState(root).runs[first.runId];
  assert.equal(rec.followUps.length, 1);
  assert.equal(rec.followUps[0].via, 'chat');
  assert.match(lines('saw-followup.log').at(-1), /FAKE_TEAM in Turkish too/);
  assert.deepEqual(rec.turnResults.map((t) => [t.n, t.status]), [[0, 'approved'], [1, 'approved']]);
  // The chat keeps what the lead said, without the block, and what it gave the team.
  const lead = chatLog(root, first.runId, 'lead');
  assert.equal(lead.at(-1).text, 'alpha will have the team do it.');
  assert.equal(lead.at(-1).work, 'Do this: FAKE_TEAM in Turkish too');
  // 'talk' never hands work to the team; 'work' goes straight to it.
  const t = await converse(root, { runId: first.runId, text: 'FAKE_TEAM but only talk', mode: 'talk' });
  assert.equal(t.work, null);
  assert.match(t.reply, /replies to: FAKE_TEAM but only talk/);
  const direct = await converse(root, { runId: first.runId, text: 'Add a README', mode: 'work' });
  assert.equal(direct.reply, null);
  assert.equal(direct.result.status, 'approved');
  assert.equal(readState(root).runs[first.runId].followUps.at(-1).via, 'conversation');
  // In order: the goal, its outcome, the question and answer, the work, its outcome, and so on.
  const kinds = conversationEntries(root, readState(root).runs[first.runId]).map((e) => (e.type === 'turn' ? `turn${e.n}` : e.type));
  assert.deepEqual(kinds, ['you', 'turn0', 'you', 'lead', 'you', 'lead', 'note', 'turn1', 'you', 'lead', 'you', 'turn2']);
  assert.deepEqual(splitTeamWork('Sure.\n<team>\nA\n</team>\nand\n<TEAM>B</TEAM>'), { text: 'Sure.\n\nand', work: 'A\n\nB' });
  assert.deepEqual(splitTeamWork('Just an answer.'), { text: 'Just an answer.', work: null });
});

test('a run whose app or terminal was closed mid-way is closed as interrupted, and its conversation goes on', async () => {
  const { spawnSync } = await import('node:child_process');
  const { hostname } = await import('node:os');
  const { updateRun } = await import('../src/bus.js');
  const { closeRun, converse, isStale, recoverRun } = await import('../src/team.js');
  const { listRuns } = await import('../src/app.js');
  const { root, put } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const first = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  assert.equal(readState(root).runs[first.runId].owner, null, 'a finished run has no owner');
  // A follow-up was running when the terminal was closed: its process is gone, the record still says it works.
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  updateRun(root, first.runId, (r) => {
    Object.assign(r, { status: 'supervising', ended: null, owner: { pid: dead, host: hostname(), at: new Date().toISOString() } });
    r.followUps = [{ n: 1, text: 'Add a farewell too', from: 'human', at: new Date().toISOString(), after: 'approved' }];
    r.tasks.push({ id: 'T9', key: 'f1t1', title: 'Write farewell', assignee: 'beta', status: 'running' });
  });
  const rec = readState(root).runs[first.runId];
  assert.equal(isStale(rec), true);
  assert.equal(isStale({ ...rec, owner: { ...rec.owner, pid: process.pid } }), false, 'a live process still owns it');
  // The conversations list shows it stopped, not running forever.
  assert.equal(listRuns(root).find((r) => r.id === first.runId).status, 'interrupted');
  const after = readState(root).runs[first.runId];
  assert.ok(after.ended);
  assert.equal(after.tasks.find((t) => t.id === 'T9').status, 'failed');
  assert.match(after.tasks.find((t) => t.id === 'T9').result, /^FAILED: headagent stopped before the team finished/);
  assert.deepEqual(after.turnResults.map((t) => [t.n, t.status]), [[0, 'approved'], [1, 'interrupted']]);
  assert.equal(recoverRun(root, first.runId).status, 'interrupted', 'closing it again changes nothing');
  // And you carry on right there: the lead takes it to the team, which finishes the work.
  const go = await converse(root, { runId: first.runId, text: 'FAKE_TEAM carry on' });
  assert.equal(go.result.status, 'approved');
  assert.equal(readState(root).runs[first.runId].followUps.length, 2);
  // A turn that throws is closed as failed with the reason (see runTeam), so the same holds.
  updateRun(root, first.runId, (r) => { r.ended = null; r.status = 'planning'; r.owner = { pid: process.pid, host: hostname() }; });
  closeRun(root, first.runId, { status: 'failed', reason: 'claude: command not found' });
  const failed = readState(root).runs[first.runId];
  assert.equal(failed.status, 'failed');
  assert.equal(failed.stopReason, 'claude: command not found');
  assert.equal((await converse(root, { runId: first.runId, text: 'Why did it fail?' })).work, null);
});

test('a message to the lead while it waits for its team reaches it when it reviews; one sent after its last run, in the next chat', async () => {
  const { postSteer } = await import('../src/bus.js');
  const { root, put, lines } = repo(['alpha', 'beta', 'gamma']);
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'FAKE_SLOW 900 do it' }] });
  put('audit-changes', '');
  const team = normalizeTeam({ lead: 'alpha', members: ['beta'], auditor: 'gamma' });
  let runId = null;
  const job = runTeam(root, { goal: 'Add greet', team, rounds: 0, onEvent: (e) => {
    if (e.type === 'start') runId = e.runId;
    // While the member works, the lead is idle: this used to be lost.
    if (e.type === 'task' && e.phase === 'start') setTimeout(() => postSteer(root, { to: 'lead', text: 'Keep the API small', runId }), 150);
    // While the auditor checks, the lead has finished its last run of the turn.
    if (e.type === 'audit' && e.phase === 'start') postSteer(root, { to: 'lead', text: 'Also mention it in the README', runId });
  } });
  const res = await job;
  assert.equal(res.status, 'approved');
  assert.deepEqual(lines('saw-waited.log'), ['lead|Keep the API small'], 'the review got the message sent while the member worked');
  assert.deepEqual(readState(root).runs[runId].leadInbox.map((m) => m.text), ['Also mention it in the README']);
  const chat = await talkTo(root, { runId, name: 'lead', text: 'Anything else?' });
  assert.equal(chat.ok, true);
  assert.equal(lines('saw-waited.log').at(-1), 'lead|Also mention it in the README', 'the next chat brings it');
  assert.equal(readState(root).runs[runId].leadInbox, null);
});

test('MCP headagent_continue: an agent continues the run the way the user would in the app', async () => {
  const { callTool } = await import('../src/mcp.js');
  const { root, put } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const started = await callTool('headagent_team', { goal: 'Add greet', lead: 'alpha', members: ['beta'], rounds: 0 }, { cwd: root });
  const runId = started.content[0].text.match(/Run: (\S+)\. To keep going/)[1];
  const q = await callTool('headagent_continue', { message: 'Why that name?' }, { cwd: root });
  assert.match(q.content[0].text, /## lead\n\nalpha replies to: Why that name\?/);
  assert.doesNotMatch(q.content[0].text, /## The team/);
  const w = await callTool('headagent_continue', { message: 'FAKE_TEAM add a farewell', run: runId.slice(-10) }, { cwd: root });
  assert.match(w.content[0].text, /alpha will have the team do it\.[\s\S]*## The team: approved[\s\S]*✓ T2 Write it \(beta/);
  assert.equal(w.isError, false);
  const none = await callTool('headagent_continue', { message: 'hi', run: 'nope' }, { cwd: root });
  assert.equal(none.isError, true);
});

test('a conversation dropped from this machine\'s records is picked up from its file, with what the team did', async () => {
  const { converse } = await import('../src/team.js');
  const { rmSync } = await import('node:fs');
  const { root, put } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const first = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  const record = readState(root).runs[first.runId];
  // headagent keeps only the latest runs in its state; older ones live on in their files.
  const statePath = join(root, '.headagent', 'bus', 'state.json');
  const drop = () => { const st = JSON.parse(readFileSync(statePath, 'utf8')); delete st.runs[first.runId]; writeFileSync(statePath, JSON.stringify(st)); };
  drop();
  const r = await converse(root, { runId: first.runId, text: 'What did you do?', record });
  assert.match(r.reply, /alpha replies to: What did you do\?/);
  const back = readState(root).runs[first.runId];
  assert.ok(back.adopted);
  assert.deepEqual(back.tasks.map((t) => t.title), ['Write it'], 'the tasks from its record are kept');
  drop();
  rmSync(join(root, '.headagent', 'conversations'), { recursive: true, force: true });
  await assert.rejects(converse(root, { runId: first.runId, text: 'hi' }), /can't be continued: headagent no longer has its record/);
});

test('splitReview: the recap and the facts to remember are taken out of the summary for the human', async () => {
  const { splitReview } = await import('../src/team.js');
  const r = splitReview('VERDICT: APPROVE\nDone.\n\n<recap>\n- Decided: slugify keeps accents\n</recap>\n<remember>\n- Tests run with node --test\n2) Use pnpm\nnone\n</remember>\n\n```json\n{"tasks":[]}\n```');
  assert.equal(r.recap, '- Decided: slugify keeps accents');
  assert.deepEqual(r.remember, ['Tests run with node --test', 'Use pnpm']);
  assert.match(r.review, /^VERDICT: APPROVE\nDone\.\n\n```json/);
  assert.doesNotMatch(r.review, /recap|remember/);
  assert.deepEqual(splitReview('VERDICT: APPROVE\n<remember>\nnone\n</remember>').remember, []);
  // A model that writes the notes as headings instead of tags (seen with a real Claude Haiku).
  const h = splitReview('VERDICT: APPROVE\n\n**Summary**\n\nDone.\n\n**Recap**\n- Goal: lerp\n\n**Remember**\nnone\n');
  assert.equal(h.recap, '- Goal: lerp');
  assert.equal(h.review, 'VERDICT: APPROVE\n\n**Summary**\n\nDone.');
  assert.deepEqual(splitReview('VERDICT: APPROVE\nWe recap nothing.').recap, '');
  const mixed = splitReview('VERDICT: APPROVE\nOk.\n\n**Recap**\n- a\n\n<remember>\n- Use pnpm\n</remember>');
  assert.equal(mixed.recap, '- a');
  assert.deepEqual(mixed.remember, ['Use pnpm']);
  assert.equal(mixed.review, 'VERDICT: APPROVE\nOk.');
});

test('the lead writes the conversation down: a recap in .headagent/conversations/, facts in the project memory every agent reads', async () => {
  const { root, put, lines } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  put('recap', 'greet() returns a string, no I/O');
  put('remember', '- Tests run with node --test');
  const first = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  const rec = readState(root).runs[first.runId];
  assert.match(rec.review, /^VERDICT: APPROVE\nAll good\.$/, 'the human sees the summary, not the notes');
  assert.match(rec.recap, /greet\(\) returns a string/);
  assert.deepEqual(first.learned, ['Tests run with node --test']);
  assert.match(readFileSync(join(root, '.headagent', 'memory.md'), 'utf8'), /\(\d{4}-\d{2}-\d{2}, lead\) Tests run with node --test/);
  const file = readFileSync(join(root, rec.conversationFile), 'utf8');
  assert.match(file, /^# Add greet/);
  assert.match(file, /## Recap\n\n<!--[^\n]*-->\n\n- Decided: greet\(\) returns a string/);
  assert.match(file, /headagent continue --run /);
  // Every agent of the next turn reads the memory; the same fact is not added twice.
  put('recap', 'greet() also says hello in Turkish');
  await followUpRun(root, { runId: first.runId, feedback: 'Turkish too' });
  assert.ok(lines('saw-memory.log').some((l) => l.startsWith('lead|') && l.includes('Tests run with node --test')), 'the lead plans with it');
  assert.ok(lines('saw-memory.log').some((l) => l.startsWith('beta|')), 'members get it too');
  assert.equal(readFileSync(join(root, '.headagent', 'memory.md'), 'utf8').match(/Tests run with node --test/g).length, 1);
  const again = readFileSync(join(root, rec.conversationFile), 'utf8');
  assert.match(again, /2\. Turkish too _\(\d{4}-\d{2}-\d{2}, human → approved\)_/);
  assert.match(again, /Decided: greet\(\) also says hello in Turkish/, 'the recap is rewritten each turn');
});

test('a recap you edit by hand is what the lead reads when it starts from a summary', async () => {
  const { root, put, lines } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  const first = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  const { updateRun } = await import('../src/bus.js');
  updateRun(root, first.runId, (r) => { r.leadSession = 'gone-1'; });
  const p = join(root, readState(root).runs[first.runId].conversationFile);
  writeFileSync(p, readFileSync(p, 'utf8').replace(/- Decided: [^\n]+/, '- Decided by hand: never print, return'));
  await followUpRun(root, { runId: first.runId, feedback: 'More' });
  assert.deepEqual(lines('saw-recap.log'), ['lead|- Decided by hand: never print, return']);
  assert.equal(readState(root).runs[first.runId].leadContinuity, 'summary');
});

test('continuing on another machine: the conversation file comes with the repository, and the lead picks it up from its recap', async () => {
  const { spawnSync } = await import('node:child_process');
  const { cpSync, rmSync } = await import('node:fs');
  const { root, put, lines } = repo();
  put('plan.json', { tasks: [{ id: 'a', title: 'Write it', assignee: 'beta', mode: 'write', prompt: 'do it' }] });
  put('recap', 'greet lives in src/greet.js');
  const first = await runTeam(root, { goal: 'Add greet', team: normalizeTeam({ lead: 'alpha', members: ['beta'] }), rounds: 0 });
  // The other machine: the same repository, without this machine's records (they are not committed).
  const other = mkdtempSync(join(tmpdir(), 'headagent-other-'));
  cpSync(join(root, '.headagent'), join(other, '.headagent'), { recursive: true });
  rmSync(join(other, '.headagent', 'bus'), { recursive: true, force: true });
  rmSync(join(other, '.headagent', 'runs'), { recursive: true, force: true });
  const { repoConversations } = await import('../src/team.js');
  const found = repoConversations(other);
  assert.deepEqual(found.map((c) => [c.id, c.goal, c.status]), [[first.runId, 'Add greet', 'approved']]);
  const bin = fileURLToPath(new URL('../bin/headagent.js', import.meta.url));
  const run = (...a) => spawnSync(process.execPath, [bin, ...a], { cwd: other, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', CI: '1' } });
  assert.match(run('continue', '--list').stdout, new RegExp(`In the repository, from another machine[\\s\\S]*${first.runId}[\\s\\S]*Add greet`));
  const go = run('continue', 'Now in Turkish too', '--run', first.runId.slice(0, 15), '--no-ui');
  assert.equal(go.status, 0, go.stderr);
  assert.match(go.stdout, /Picked up [\s\S]*the lead starts from its recap[\s\S]*Result: approved/);
  assert.ok(lines('saw-recap.log').includes('lead|- Decided: greet lives in src/greet.js'), 'the new lead read the recap');
  const rec = readState(other).runs[first.runId];
  assert.equal(rec.followUps.length, 1);
  assert.equal(rec.followUps[0].text, 'Now in Turkish too');
  assert.ok(rec.adopted && rec.leadSession, 'adopted, and its new lead session is kept for next time');
  assert.deepEqual(repoConversations(other), [], 'once adopted it is a local conversation');
});
