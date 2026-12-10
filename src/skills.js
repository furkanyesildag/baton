// Skills: folders with a SKILL.md (the open Agent Skills format) that teach an agent how to do one
// kind of job. headagent ships a small library of its own, finds the ones you already have
// (~/.claude/skills, ~/.agents/skills, ~/.codex/skills), adds more from a folder or a git repo,
// and turns them on per project:
//   .headagent/skills/<name>/   the project's copy, the source of truth (commit it)
//   .claude/skills/<name>/      where Claude Code finds it
//   .agents/skills/<name>/      where Codex, OpenCode and other Agent Skills readers find it
// The instruction files (AGENTS.md, GEMINI.md, …) list them too, so every agent knows they exist,
// and the lead of a team run can tell a member which one to follow.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from './util/frontmatter.js';
import { readText, writeText } from './util/fs.js';

export const LIBRARY_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
const OUTPUTS = ['.claude/skills', '.agents/skills'];
const SAFE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** A skill folder → { name, description, dir, source } (null when it has no usable SKILL.md). */
export function readSkill(dir, source = 'folder') {
  const text = readText(join(dir, 'SKILL.md'));
  if (text == null) return null;
  const { data, body } = parseFrontmatter(text);
  const name = String(data.name || basename(dir)).trim().toLowerCase().replace(/\s+/g, '-');
  if (!SAFE.test(name)) return null;
  const description = String(data.description || body.split('\n').find((l) => l.trim() && !l.startsWith('#')) || '').trim();
  return { name, description, dir, source, files: countFiles(dir) };
}

function countFiles(dir) {
  let n = 0;
  const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) { if (f.name === '.git') continue; if (f.isDirectory()) walk(join(d, f.name)); else n++; } };
  try { walk(dir); } catch { /* unreadable */ }
  return n;
}

const listIn = (dir, source) => {
  let names = [];
  try { names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name); } catch { return []; }
  return names.sort().map((n) => readSkill(join(dir, n), source)).filter(Boolean);
};

/** headagent's own skills. */
export const librarySkills = () => listIn(LIBRARY_DIR, 'headagent');

/** Skills you already have on this machine, for every project. */
export function personalSkills(env = process.env) {
  const home = env.HEADAGENT_HOME || homedir();
  const seen = new Set();
  const out = [];
  for (const [dir, source] of [[join(home, '.claude', 'skills'), '~/.claude/skills'], [join(home, '.agents', 'skills'), '~/.agents/skills'], [join(home, '.codex', 'skills'), '~/.codex/skills']]) {
    for (const s of listIn(dir, source)) if (!seen.has(s.name)) { seen.add(s.name); out.push(s); }
  }
  return out;
}

/** The skills turned on in this project. */
export const projectSkills = (root) => listIn(join(root, '.headagent', 'skills'), 'project');

/** Everything you could turn on here: the project's own, headagent's, yours. Unique by name, in that order. */
export function allSkills(root, env = process.env) {
  const seen = new Set();
  const out = [];
  for (const s of [...projectSkills(root), ...librarySkills(), ...personalSkills(env)]) if (!seen.has(s.name)) { seen.add(s.name); out.push(s); }
  return out;
}

const same = (a, b) => readText(join(a, 'SKILL.md')) === readText(join(b, 'SKILL.md'));

/** Turn a skill on in this project: copy it into .headagent/skills/ and where the agents look. */
export function enableSkill(root, skill) {
  if (!skill?.dir || !SAFE.test(skill.name)) throw new Error('Not a skill folder (it needs a SKILL.md with a name).');
  const src = join(root, '.headagent', 'skills', skill.name);
  if (resolve(skill.dir) !== resolve(src)) {
    rmSync(src, { recursive: true, force: true });
    cpSync(skill.dir, src, { recursive: true, filter: (p) => basename(p) !== '.git' });
  }
  const written = [];
  const skipped = [];
  for (const out of OUTPUTS) {
    const dest = join(root, out, skill.name);
    if (existsSync(dest) && !same(dest, src) && !isOurs(root, dest)) { skipped.push(`${out}/${skill.name}`); continue; }
    rmSync(dest, { recursive: true, force: true });
    cpSync(src, dest, { recursive: true });
    written.push(`${out}/${skill.name}`);
  }
  recordSkills(root);
  return { name: skill.name, written, skipped };
}

// A copy we wrote is listed in .headagent/skills/.installed; anything else in those folders is yours.
const installedPath = (root) => join(root, '.headagent', 'skills', '.installed');
const installed = (root) => new Set((readText(installedPath(root)) || '').split('\n').filter(Boolean));
const isOurs = (root, dest) => installed(root).has(dest.slice(root.length + 1));

function recordSkills(root) {
  const names = projectSkills(root).map((s) => s.name);
  const paths = names.flatMap((n) => OUTPUTS.map((o) => `${o}/${n}`)).filter((p) => existsSync(join(root, p)));
  writeText(installedPath(root), `${paths.join('\n')}\n`);
}

/** Turn a skill off: remove it from .headagent/skills/ and the copies headagent wrote (not ones you edited). */
export function disableSkill(root, name) {
  if (!SAFE.test(name)) throw new Error(`No skill "${name}".`);
  const src = join(root, '.headagent', 'skills', name);
  const removed = [];
  const kept = [];
  for (const out of OUTPUTS) {
    const dest = join(root, out, name);
    if (!existsSync(dest)) continue;
    if (isOurs(root, dest) && (!existsSync(src) || same(dest, src))) { rmSync(dest, { recursive: true, force: true }); removed.push(`${out}/${name}`); }
    else kept.push(`${out}/${name}`);
  }
  rmSync(src, { recursive: true, force: true });
  recordSkills(root);
  return { name, removed, kept };
}

/** Every skill folder under dir (the folder itself, or up to three levels down). */
export function findSkills(dir, source) {
  const out = [];
  const walk = (d, depth) => {
    if (existsSync(join(d, 'SKILL.md'))) { const s = readSkill(d, source); if (s) out.push(s); return; }
    if (depth >= 3) return;
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walk(join(d, e.name), depth + 1);
  };
  walk(resolve(dir), 0);
  return out;
}

/** A folder path or a git URL → the skills in it. A git repo is cloned (shallow) to a temporary folder. */
export function skillsFrom(where) {
  const w = String(where || '').trim().replace(/^~(?=\/|$)/, homedir());
  if (!w) throw new Error('Give a folder or a git URL.');
  if (existsSync(w)) {
    if (!statSync(w).isDirectory()) throw new Error(`${where} is not a folder.`);
    return { skills: findSkills(w, w), cleanup: () => {} };
  }
  const url = /^[\w.-]+\/[\w.-]+$/.test(w) ? `https://github.com/${w}.git` : w;
  if (!/^(https:\/\/|git@|ssh:\/\/)/.test(url)) throw new Error(`No folder "${where}", and it doesn't look like a git URL (https://… or owner/repo).`);
  const tmp = mkdtempSync(join(tmpdir(), 'headagent-skills-'));
  try {
    execFileSync('git', ['clone', '--depth', '1', '--quiet', url, tmp], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`Could not clone ${url}: ${String(e.stderr || e.message).trim().split('\n').pop()}`);
  }
  return { skills: findSkills(tmp, url), cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

/** The project's skills as a list for prompts and instruction files ('' when there are none). */
export function skillsIndex(root) {
  const list = projectSkills(root);
  if (!list.length) return '';
  return list.map((s) => `- **${s.name}**: ${s.description} (\`.agents/skills/${s.name}/SKILL.md\`)`).join('\n');
}

/** The SKILL.md of a skill, for a preview. */
export const skillText = (s) => readText(join(s.dir, 'SKILL.md')) || '';
