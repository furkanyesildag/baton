import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadBundle, newManifest, saveBundle } from '../src/bundle.js';
import { buildHandoff, renderHandoff } from '../src/handoff.js';
import { initBundle, syncBundle } from '../src/ops.js';
import { defaultChain } from '../src/orchestrate.js';
import { findSessions, parseChecklist, parseSession } from '../src/sessions/antigravity.js';
import { resolveSession } from '../src/sessions/index.js';

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const put = (root, files) => {
  for (const [p, t] of Object.entries(files)) { mkdirSync(join(root, p, '..'), { recursive: true }); writeFileSync(join(root, p), t); }
};
const read = (d, p) => readFileSync(join(d, p), 'utf8');

test('antigravity target: native trigger rules, no duplicated always-on context next to AGENTS.md', () => {
  const d = tmp('headagent-ag-');
  saveBundle(d, {
    manifest: newManifest(['agents', 'antigravity']),
    context: '# App\n\nBe nice.',
    rules: [
      { name: 'py', description: 'Python style', globs: ['*.py', 'tests/**/*.py'], always: false, body: 'Use type hints.' },
      { name: 'perf', description: 'Performance work', globs: [], always: false, body: 'Profile first.' },
    ],
  });
  syncBundle(d);
  assert.ok(!existsSync(join(d, '.agents/rules/headagent.md')), 'Antigravity reads AGENTS.md already');
  assert.equal(read(d, '.agents/rules/py.md').split('<!--')[0], '---\ntrigger: glob\nglobs: "*.py, tests/**/*.py"\ndescription: "Python style"\n---\n');
  assert.match(read(d, '.agents/rules/perf.md'), /^---\ntrigger: model_decision\ndescription: "Performance work"\n---/);
  assert.match(read(d, 'AGENTS.md'), /## Performance work\n\n_Apply when relevant to the task._/);

  const solo = tmp('headagent-ag2-');
  saveBundle(solo, { manifest: newManifest(['antigravity']), context: '# Solo', rules: [] });
  syncBundle(solo);
  assert.match(read(solo, '.agents/rules/headagent.md'), /^---\ntrigger: always_on\n---\n<!-- headagent:generated[^\n]*\n# Solo/);
});

test('antigravity rules are imported by init (.agents/rules and legacy .agent/rules)', () => {
  const d = tmp('headagent-ag3-');
  put(d, {
    'AGENTS.md': '# App\n',
    '.agents/rules/api.md': '---\ntrigger: glob\nglobs: "src/api/**"\ndescription: API rules\n---\nValidate input.\n',
    '.agent/rules/legacy.md': '---\ntrigger: always_on\n---\nNo console.log.\n',
    '.agents/rules/smart.md': '---\ntrigger: model_decision\ndescription: When touching auth\n---\nAsk security.\n',
  });
  const { sources } = initBundle(d);
  assert.equal(sources.length, 4);
  const rules = Object.fromEntries(loadBundle(d).rules.map((r) => [r.name, r]));
  assert.deepEqual(rules.api.globs, ['src/api/**']);
  assert.equal(rules.legacy.always, true);
  assert.equal(rules.smart.always, false);
  assert.deepEqual(rules.smart.globs, []);
  assert.equal(loadBundle(d).manifest.targets.includes('antigravity'), true);
  syncBundle(d, { adopt: sources.map((s) => s.path) });
  assert.match(read(d, '.cursor/rules/smart.mdc'), /description: When touching auth\nglobs: \nalwaysApply: false/, 'agent-requested rule in Cursor');
  assert.ok(!existsSync(join(d, '.agent/rules/legacy.md')), 'legacy always-on rule absorbed');
});

test('antigravity brain artifacts become a handoff', () => {
  const brain = tmp('headagent-brain-');
  const repo = '/work/shop';
  put(brain, {
    'c0ffee00-1111-2222-3333-444444444444/task.md': '# Add checkout page\n\n- [x] Create route\n- [/] Build form\n  - [ ] Validate card\n- [ ] Write e2e test\n',
    'c0ffee00-1111-2222-3333-444444444444/implementation_plan.md': `# Checkout\n\nAdd a checkout page with Stripe Elements and server-side validation.\n\n## Proposed Changes\n\n#### [NEW] [checkout.tsx](file://${repo}/src/pages/checkout.tsx)\n#### [MODIFY] [api.ts](file://${repo}/src/api.ts)\n`,
    'deadbeef-0000-0000-0000-000000000000/task.md': '# Other project\n\n- [ ] something in file:///elsewhere/x.ts\n',
  });
  process.env.HEADAGENT_ANTIGRAVITY_BRAIN = brain;
  try {
    const found = findSessions(repo);
    assert.deepEqual(found.map((f) => f.id), ['c0ffee00-1111-2222-3333-444444444444'], 'matched by file:// links into the repo');
    assert.equal(findSessions(repo, { all: true }).length, 2);
    const s = resolveSession(repo, { agent: 'antigravity' });
    assert.equal(s.title, 'Add checkout page');
    const h = buildHandoff(s, { git: null });
    assert.equal(h.from, 'antigravity');
    assert.equal(h.goal, 'Add a checkout page with Stripe Elements and server-side validation.');
    assert.deepEqual(h.plan.map((p) => p.status), ['completed', 'in_progress', 'pending', 'pending']);
    assert.deepEqual(h.next, ['Build form', 'Validate card', 'Write e2e test']);
    assert.deepEqual(h.files.map((f) => f.file).sort(), ['src/api.ts', 'src/pages/checkout.tsx']);
    const md = renderHandoff(h);
    assert.match(md, /Work started in \*\*Antigravity\*\*/);
    assert.match(md, /implementation_plan\.md/);
  } finally { delete process.env.HEADAGENT_ANTIGRAVITY_BRAIN; }
  assert.deepEqual(parseChecklist('- [X] a\n* [ ] b\n- [~] c'), [
    { text: 'a', status: 'completed' }, { text: 'b', status: 'pending' }, { text: 'c', status: 'in_progress' }]);
  assert.equal(parseSession(join(brain, 'deadbeef-0000-0000-0000-000000000000')).title, 'Other project');
});

test('default relay chain: cross-vendor review when several CLIs are installed', { skip: process.platform === 'win32' }, () => {
  const bin = tmp('headagent-bin-');
  for (const b of ['claude', 'codex', 'agy']) { writeFileSync(join(bin, b), '#!/bin/sh\n'); chmodSync(join(bin, b), 0o755); }
  const saved = process.env.PATH;
  process.env.PATH = bin;
  try {
    const chain = defaultChain(tmp('headagent-x-'));
    assert.deepEqual(chain.map((s) => `${s.agent}:${s.role}`), ['claude:plan', 'codex:implement', 'antigravity:review']);
  } finally { process.env.PATH = saved; }
});
