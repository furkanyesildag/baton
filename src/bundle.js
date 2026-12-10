// The portable context bundle: a `.headagent/` directory that is the single source of truth.
//
//   .headagent/
//     headagent.json        manifest: spec version + which agent files to generate
//     context.md        project instructions every agent should read
//     rules/*.md        scoped rules (frontmatter: description, globs, always)
//     memory.md         shared, append-only project memory written by any agent
//     handoffs/*.md     session handoffs (see handoff.js)

import { join } from 'node:path';
import { parseFrontmatter, withFrontmatter } from './util/frontmatter.js';
import { exists, listDir, readText, slugify, writeText } from './util/fs.js';
import { matchAny } from './util/glob.js';
import { skillPath, skillTargets } from './skills.js';

export const SPEC_VERSION = '0.1';
export const HEADAGENT_DIR = '.headagent';
export const DEFAULT_TARGETS = ['claude', 'agents', 'cursor', 'gemini', 'copilot', 'antigravity'];

export const bundlePath = (root, ...p) => join(root, HEADAGENT_DIR, ...p);

export function hasBundle(root) {
  return exists(bundlePath(root, 'headagent.json'));
}

export function loadBundle(root) {
  const manifestRaw = readText(bundlePath(root, 'headagent.json'));
  if (!manifestRaw) {
    const err = new Error(`No ${HEADAGENT_DIR}/ found in ${root}. Run \`headagent init\` first.`);
    err.code = 'ENOBUNDLE';
    throw err;
  }
  const manifest = JSON.parse(manifestRaw);
  const context = (readText(bundlePath(root, 'context.md')) || '').trim();
  const rules = listDir(bundlePath(root, 'rules'))
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => {
      const { data, body } = parseFrontmatter(readText(bundlePath(root, 'rules', f)));
      return normalizeRule({ name: f.replace(/\.md$/, ''), ...data, body });
    });
  const memory = parseMemory(readText(bundlePath(root, 'memory.md')) || '');
  const skills = listDir(bundlePath(root, 'skills')).filter((d) => !d.startsWith('.')).sort().map((d) => {
    const { data } = parseFrontmatter(readText(bundlePath(root, 'skills', d, 'SKILL.md')) || '');
    return data.name ? { name: String(data.name), description: String(data.description || ''), for: skillTargets(root)[String(data.name)] || null } : null;
  }).filter(Boolean);
  return { root, manifest, context, rules, memory, skills };
}

export function normalizeRule(r) {
  let globs = r.globs ?? r.applyTo ?? [];
  if (typeof globs === 'string') globs = globs.split(',').map((s) => s.trim()).filter(Boolean);
  const always = r.always ?? r.alwaysApply ?? globs.length === 0;
  return {
    name: slugify(r.name),
    description: r.description ? String(r.description) : '',
    globs,
    always: Boolean(always),
    body: String(r.body || '').trim(),
  };
}

export function saveBundle(root, { manifest, context, rules = [], memory }) {
  writeText(bundlePath(root, 'headagent.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeText(bundlePath(root, 'context.md'), (context || '').trim() + '\n');
  for (const r of rules) writeRule(root, r);
  if (memory !== undefined && !exists(bundlePath(root, 'memory.md'))) {
    writeText(bundlePath(root, 'memory.md'), renderMemoryFile(memory));
  }
}

export function writeRule(root, r) {
  const fm = { description: r.description || undefined, globs: r.globs?.length ? r.globs : undefined };
  if (r.globs?.length || !r.always) fm.always = Boolean(r.always);
  const body = r.body.trim() + '\n';
  const text = Object.values(fm).some((v) => v !== undefined) ? withFrontmatter(fm, body) : body;
  writeText(bundlePath(root, 'rules', `${r.name}.md`), text);
}

const IGNORED = ['handoffs/', 'backup/', 'bus/', 'runs/'];

/** Keep private/runtime state (handoffs, bus, run reports, backups) out of git. Idempotent. */
export function ensureIgnored(root) {
  const p = bundlePath(root, '.gitignore');
  const cur = readText(p);
  if (cur == null) {
    writeText(p, '# Runtime state: handoffs may contain prompts, the bus holds agent messages.\n# Remove a line to commit that folder.\n' + IGNORED.join('\n') + '\n');
    return;
  }
  const lines = new Set(cur.split(/\r?\n/).map((l) => l.trim()));
  const missing = IGNORED.filter((l) => !lines.has(l));
  if (missing.length) writeText(p, cur.replace(/\s*$/, '\n') + missing.join('\n') + '\n');
}

export function newManifest(targets = DEFAULT_TARGETS) {
  return {
    $schema: 'https://raw.githubusercontent.com/furkanyesildag/headagent/main/spec/headagent.schema.json',
    version: SPEC_VERSION,
    targets,
  };
}

// ---------- memory ----------

const MEM_RE = /^-\s+(?:\((\d{4}-\d{2}-\d{2})(?:,\s*([^)]+))?\)\s+)?(.+)$/;

export function parseMemory(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(MEM_RE);
    if (m) out.push({ date: m[1] || null, agent: m[2] || null, text: m[3].trim() });
  }
  return out;
}

const MEMORY_HEADER = '# Project memory\n\nFacts any agent learned about this project. Append with `headagent remember "..."` or the `headagent_remember` MCP tool.\n\n';

export function renderMemoryFile(items) {
  return MEMORY_HEADER + items.map(formatMemoryItem).join('\n') + (items.length ? '\n' : '');
}

const formatMemoryItem = (m) =>
  m.date ? `- (${m.date}${m.agent ? `, ${m.agent}` : ''}) ${m.text}` : `- ${m.text}`;

export function appendMemory(root, text, agent = 'human') {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('Nothing to remember.');
  const p = bundlePath(root, 'memory.md');
  const existing = readText(p);
  const items = parseMemory(existing || '');
  if (items.some((m) => m.text.toLowerCase() === clean.toLowerCase())) return { added: false, text: clean };
  const item = { date: new Date().toISOString().slice(0, 10), agent, text: clean };
  const base = existing ? existing.replace(/\s*$/, '\n') : MEMORY_HEADER;
  writeText(p, base + formatMemoryItem(item) + '\n');
  return { added: true, text: clean };
}

// ---------- rendering ----------

/** Rules that apply to a given file path (always-rules + glob matches). */
export function rulesFor(bundle, filePath) {
  return bundle.rules.filter((r) => r.always || (filePath && matchAny(r.globs, filePath)));
}

/**
 * Render the whole bundle as a single markdown document. Used for agents that read
 * one instructions file (CLAUDE.md, AGENTS.md, GEMINI.md, ...).
 */
export function renderUnified(bundle, { scoped = true, memory = true, filePath } = {}) {
  const parts = [];
  if (bundle.context) parts.push(bundle.context);
  const rules = filePath ? rulesFor(bundle, filePath) : bundle.rules;
  for (const r of rules) {
    if (!r.always && r.globs.length && !scoped) continue;
    const title = r.description || titleCase(r.name);
    const scope = r.always ? ''
      : r.globs.length ? `\n\n_Applies to: ${r.globs.map((g) => `\`${g}\``).join(', ')}_`
        : '\n\n_Apply when relevant to the task._';
    parts.push(`## ${title}${scope}\n\n${demoteHeadings(r.body)}`);
  }
  if (bundle.skills?.length) {
    parts.push('## Skills\n\nThis project has these skills. When a task matches one, read its SKILL.md first and follow it.\n\n' + bundle.skills.map((s) => `- **${s.name}**: ${s.description} (\`${skillPath(s.name, s.for)}\`)${s.for?.length ? ` — for ${s.for.join(', ')} only` : ''}`).join('\n'));
  }
  if (memory && bundle.memory.length) {
    parts.push('## Project memory\n\n' + bundle.memory.map((m) => `- ${m.text}`).join('\n'));
  }
  return parts.join('\n\n').trim() + '\n';
}

function titleCase(s) {
  return s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Push headings down so rule bodies nest under their "## Rule" heading. */
function demoteHeadings(md) {
  let inFence = false;
  return md.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence && /^#{1,5}\s/.test(line)) return '#' + (line.startsWith('# ') ? '#' : '') + line;
    return line;
  }).join('\n');
}
