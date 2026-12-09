// High-level operations shared by the CLI and the MCP server.

import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  BATON_DIR, DEFAULT_TARGETS, hasBundle, loadBundle, newManifest, renderUnified, saveBundle, writeRule,
} from './bundle.js';
import {
  TARGETS, detectSources, inspectGenerated, mergeDocs, parseRuleFile, renderTargets, splitSections, staleGenerated,
} from './targets.js';
import { exists, readText, writeText } from './util/fs.js';

const STARTER = `# Project context

<!-- This file is the single source of truth for every coding agent in this repo.
     Run \`baton sync\` after editing to regenerate CLAUDE.md, AGENTS.md, Cursor rules, etc. -->

## Overview

Describe what this project is and how it is laid out.

## Commands

- Install: \`...\`
- Test: \`...\`
- Lint: \`...\`

## Conventions

- ...
`;

/** Build a bundle from whatever agent files already exist in the repo. */
export function initBundle(root, { targets, force = false, dryRun = false } = {}) {
  if (hasBundle(root) && !force) {
    throw new Error(`${BATON_DIR}/ already exists. Use \`baton import <file>\` to pull in more files, or --force to rebuild.`);
  }
  const sources = detectSources(root);
  const docs = sources.filter((s) => s.kind === 'doc');
  const merged = mergeDocs(docs);
  const rules = [];
  for (const src of sources.filter((s) => s.kind === 'rule')) {
    const r = parseRuleFile(src);
    if (!r.body) continue;
    // Same rule exported to several tools (e.g. Cursor + Windsurf) — keep one.
    const dupe = rules.find((x) => x.body.replace(/\s+/g, ' ') === r.body.replace(/\s+/g, ' '));
    if (dupe) { dupe.globs = [...new Set([...dupe.globs, ...r.globs])]; continue; }
    let name = r.name;
    for (let i = 2; rules.some((x) => x.name === name); i++) name = `${r.name}-${i}`;
    rules.push({ ...r, name });
  }
  const detected = [...new Set(sources.map((s) => s.target))];
  const enabled = targets?.length ? targets : [...new Set([...DEFAULT_TARGETS, ...detected])].filter((t) => TARGETS[t]);
  const bundle = {
    manifest: newManifest(enabled),
    context: merged.text || STARTER,
    rules: rules.map((r) => ({ ...r, name: slug(r.name) })),
    memory: [],
  };
  if (!dryRun) {
    saveBundle(root, bundle);
    const ig = join(root, BATON_DIR, '.gitignore');
    if (!exists(ig)) writeText(ig, '# Session handoffs may contain prompts and paths. Remove "handoffs/" to commit them.\nhandoffs/\nbackup/\n');
  }
  return { sources, bundle, starter: !merged.text };
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rule';

function backup(root, rel) {
  const src = join(root, rel);
  if (!exists(src)) return;
  const dst = join(root, BATON_DIR, 'backup', rel);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}

/**
 * Write every target file from the bundle.
 * Never clobbers a file a human wrote or edited unless `force` (or it was just adopted by init).
 */
export function syncBundle(root, { force = false, dryRun = false, adopt = [] } = {}) {
  const bundle = loadBundle(root);
  const files = renderTargets(bundle);
  const adopted = new Set(adopt);
  const results = [];
  for (const f of files) {
    const abs = join(root, f.path);
    const current = readText(abs);
    const info = inspectGenerated(current);
    let action;
    if (current === f.content) action = 'unchanged';
    else if (!info.exists) action = 'create';
    else if (adopted.has(f.path)) action = 'adopt';
    else if (!info.generated) action = force ? 'overwrite' : 'skip-foreign';
    else if (info.edited) action = force ? 'overwrite' : 'skip-edited';
    else action = 'update';
    if (!dryRun && ['create', 'update', 'adopt', 'overwrite'].includes(action)) {
      if (action === 'adopt' || action === 'overwrite') backup(root, f.path);
      writeText(abs, f.content);
    }
    results.push({ path: f.path, target: f.target, action });
  }
  const produced = files.map((f) => f.path);
  // Imported source files that no longer map to an output (e.g. folded into baton.mdc).
  for (const rel of adopt) {
    if (produced.includes(rel) || !exists(join(root, rel))) continue;
    if (!dryRun) { backup(root, rel); rmSync(join(root, rel)); }
    results.push({ path: rel, action: 'absorbed' });
  }
  for (const rel of staleGenerated(root, bundle.manifest.targets, produced)) {
    if (!dryRun) rmSync(join(root, rel));
    results.push({ path: rel, action: 'remove' });
  }
  return results;
}

/** Which generated files are missing or out of date? (for CI: `baton check`) */
export function checkBundle(root) {
  return syncBundle(root, { dryRun: true }).filter((r) => r.action !== 'unchanged');
}

/**
 * Pull a hand-edited agent file back into the bundle.
 * Docs: sections not already in the bundle are appended to context.md. Rule files become rules.
 */
export function importFiles(root, paths) {
  const bundle = loadBundle(root);
  const report = [];
  let context = bundle.context;
  const known = new Set(splitSections(renderUnified(bundle)).map(normSection));
  for (const rel of paths) {
    const text = readText(join(root, rel));
    if (text == null) { report.push({ path: rel, error: 'not found' }); continue; }
    const info = inspectGenerated(text);
    const body = info.generated ? info.unstamped : text;
    const isRule = /\.mdc$|\.instructions\.md$|(^|\/)(\.windsurf\/rules|\.clinerules)\//.test(rel) && !/baton\.(mdc|md)$/.test(rel);
    if (isRule) {
      const r = parseRuleFile({ path: rel, text: body });
      r.name = slug(r.name);
      writeRule(root, r);
      report.push({ path: rel, rule: r.name });
      continue;
    }
    const docBody = body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
    const added = [];
    for (const s of splitSections(docBody)) {
      const key = normSection(s);
      if (!key || known.has(key)) continue;
      known.add(key);
      added.push(s);
    }
    if (added.length) context = `${context.trim()}\n\n${added.join('\n\n')}`;
    report.push({ path: rel, sections: added.length });
  }
  writeText(join(root, BATON_DIR, 'context.md'), context.trim() + '\n');
  return report;
}

const normSection = (s) => s.toLowerCase().replace(/[`*_>#-]/g, '').replace(/\s+/g, ' ').trim();
