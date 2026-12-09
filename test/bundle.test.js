import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appendMemory, loadBundle, renderUnified } from '../src/bundle.js';
import { checkBundle, importFiles, initBundle, syncBundle } from '../src/ops.js';
import { mergeDocs } from '../src/targets.js';
import { parseFrontmatter } from '../src/util/frontmatter.js';
import { matchGlob } from '../src/util/glob.js';
import { redact } from '../src/redact.js';

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'headagent-'));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return dir;
}
const read = (d, p) => readFileSync(join(d, p), 'utf8');

test('glob matching', () => {
  assert.ok(matchGlob('src/**/*.ts', 'src/a/b/c.ts'));
  assert.ok(matchGlob('src/**/*.ts', 'src/c.ts'));
  assert.ok(!matchGlob('src/**/*.ts', 'lib/c.ts'));
  assert.ok(matchGlob('*.{js,ts}', 'deep/x.ts'));
  assert.ok(!matchGlob('*.py', 'x.ts'));
});

test('frontmatter parsing', () => {
  const { data, body } = parseFrontmatter('---\ndescription: Hi there\nglobs: src/**/*.ts, lib/*.js\nalwaysApply: false\nlist:\n  - a\n  - "b"\n---\nBody');
  assert.equal(data.description, 'Hi there');
  assert.equal(data.globs, 'src/**/*.ts, lib/*.js');
  assert.equal(data.alwaysApply, false);
  assert.deepEqual(data.list, ['a', 'b']);
  assert.equal(body, 'Body');
});

test('mergeDocs de-duplicates identical sections across agent files', () => {
  const a = '# Proj\n\n## Commands\n\nnpm test\n\n## Style\n\nUse tabs.';
  const b = '@AGENTS.md\n\n## Commands\n\nnpm  test\n\n## Claude only\n\nBe brief.';
  const { text } = mergeDocs([{ path: 'AGENTS.md', text: a }, { path: 'CLAUDE.md', text: b }]);
  assert.equal(text.match(/## Commands/g).length, 1);
  assert.match(text, /## Claude only/);
  assert.ok(!text.includes('@AGENTS.md'));
});

test('init imports existing files, sync writes every target, check passes', () => {
  const d = repo({
    'CLAUDE.md': '# App\n\n## Commands\n\n- test: `npm test`\n',
    'AGENTS.md': '# App\n\n## Commands\n\n- test: `npm test`\n\n## Style\n\nNo default exports.\n',
    '.cursor/rules/react.mdc': '---\ndescription: React components\nglobs: src/components/**/*.tsx\nalwaysApply: false\n---\nUse function components.\n',
    '.cursorrules': 'Prefer small PRs.\n',
  });
  const { sources } = initBundle(d);
  assert.equal(sources.length, 4);
  const results = syncBundle(d, { adopt: sources.map((s) => s.path) });
  assert.ok(results.some((r) => r.path === '.cursorrules' && r.action === 'absorbed'));
  assert.ok(!existsSync(join(d, '.cursorrules')));
  assert.ok(existsSync(join(d, '.headagent/backup/.cursorrules')), 'originals are backed up');

  for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.github/copilot-instructions.md', '.cursor/rules/headagent.mdc']) {
    assert.match(read(d, f), /headagent:generated/, f);
    assert.match(read(d, f), /No default exports/, f);
    assert.match(read(d, f), /Prefer small PRs/, f);
  }
  // Scoped rule becomes native scoped files, and is labelled in single-file targets.
  assert.match(read(d, '.cursor/rules/react.mdc'), /^---\ndescription: React components\nglobs: src\/components\/\*\*\/\*\.tsx\nalwaysApply: false\n---\n<!-- headagent:generated/);
  assert.match(read(d, '.github/instructions/react.instructions.md'), /^---\napplyTo: "src\/components\/\*\*\/\*\.tsx"/);
  assert.match(read(d, 'CLAUDE.md'), /_Applies to: `src\/components\/\*\*\/\*\.tsx`_/);
  assert.ok(!read(d, '.github/copilot-instructions.md').includes('function components'));
  assert.equal(read(d, 'CLAUDE.md').match(/## Commands/g).length, 1);
  assert.deepEqual(checkBundle(d), []);
});

test('sync never clobbers hand edits; import pulls them back', () => {
  const d = repo({ 'AGENTS.md': '# App\n\nBe nice.\n' });
  initBundle(d);
  syncBundle(d, { adopt: ['AGENTS.md'] });
  writeFileSync(join(d, 'CLAUDE.md'), read(d, 'CLAUDE.md') + '\n## Added by hand\n\nRun lint first.\n');
  assert.deepEqual(checkBundle(d).map((r) => [r.path, r.action]), [['CLAUDE.md', 'skip-edited']]);
  assert.equal(syncBundle(d).find((r) => r.path === 'CLAUDE.md').action, 'skip-edited');
  assert.match(read(d, 'CLAUDE.md'), /Run lint first/);

  const rep = importFiles(d, ['CLAUDE.md']);
  assert.equal(rep[0].sections, 1);
  assert.match(read(d, '.headagent/context.md'), /## Added by hand/);
  assert.equal(syncBundle(d, { force: true }).find((r) => r.path === 'CLAUDE.md').action, 'overwrite');
  assert.match(read(d, 'AGENTS.md'), /Run lint first/);
  assert.deepEqual(checkBundle(d), []);
});

test('foreign files are not overwritten without --force', () => {
  const d = repo({});
  initBundle(d, { targets: ['claude'] });
  writeFileSync(join(d, 'CLAUDE.md'), 'mine');
  assert.equal(syncBundle(d).find((r) => r.path === 'CLAUDE.md').action, 'skip-foreign');
  assert.equal(read(d, 'CLAUDE.md'), 'mine');
});

test('memory is shared, de-duplicated and rendered', () => {
  const d = repo({ 'AGENTS.md': '# App\n' });
  initBundle(d);
  assert.equal(appendMemory(d, 'Use pnpm, not npm', 'claude').added, true);
  assert.equal(appendMemory(d, 'use pnpm, not npm', 'codex').added, false);
  const b = loadBundle(d);
  assert.equal(b.memory.length, 1);
  assert.equal(b.memory[0].agent, 'claude');
  assert.match(renderUnified(b), /## Project memory\n\n- Use pnpm, not npm/);
});

test('removed rules delete their generated files', () => {
  const d = repo({ '.cursor/rules/a.mdc': '---\nglobs: a/**\nalwaysApply: false\n---\nA rule\n', 'AGENTS.md': '# x\n' });
  const { sources } = initBundle(d);
  syncBundle(d, { adopt: sources.map((s) => s.path) });
  assert.ok(existsSync(join(d, '.cursor/rules/a.mdc')));
  rmSync(join(d, '.headagent/rules/a.md'));
  const res = syncBundle(d);
  assert.ok(res.some((r) => r.path === '.cursor/rules/a.mdc' && r.action === 'remove'));
  assert.ok(!existsSync(join(d, '.cursor/rules/a.mdc')));
});

test('redaction', () => {
  const s = redact('export OPENAI_API_KEY=sk-proj-AAAAAAAAAAAAAAAAAAAAAAAA and ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa postgres://u:hunter2@db/x');
  assert.ok(!/sk-proj-A|ghp_a|hunter2/.test(s), s);
});
