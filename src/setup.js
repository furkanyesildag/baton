// `headagent setup` wires the headagent MCP server into every agent installed on this machine.
// `headagent doctor` reports what is installed, what is wired, and what to fix.

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { hasBundle } from './bundle.js';
import { listAgents, listTasks } from './bus.js';
import { checkBundle } from './ops.js';
import { onPath, resolveWindowsCommand } from './runners.js';
import { readText, writeText } from './util/fs.js';

const home = () => process.env.HEADAGENT_HOME || homedir();

/** How agents should launch headagent: the global install if present, else npx from npm. */
export function serverCommand() {
  if (onPath('headagent')) return { command: 'headagent', args: ['mcp'] };
  return { command: 'npx', args: ['-y', 'headagent', 'mcp'] };
}

function readJson(p) {
  const t = readText(p);
  if (t == null || !t.trim()) return {};
  try { return JSON.parse(t); } catch { throw new Error(`${p} is not valid JSON; fix it or add headagent by hand.`); }
}

function backup(p) {
  if (existsSync(p) && !existsSync(`${p}.headagent.bak`)) copyFileSync(p, `${p}.headagent.bak`);
}

function jsonClient(id, label, file, { detect, extra = {} }) {
  return {
    id, label, file,
    detect,
    wired: () => Boolean(readJson(file()).mcpServers?.headagent),
    install(cmd, { dryRun }) {
      const cfg = readJson(file());
      if (cfg.mcpServers?.headagent) return 'already configured';
      if (dryRun) return `would add mcpServers.headagent to ${file()}`;
      backup(file());
      cfg.mcpServers = { ...(cfg.mcpServers || {}), headagent: { ...cmd, ...extra } };
      writeText(file(), JSON.stringify(cfg, null, 2) + '\n');
      return `added to ${file()}`;
    },
  };
}

const opencodeDir = () => join(process.env.XDG_CONFIG_HOME || join(home(), '.config'), 'opencode');
function opencodeConfig() {
  const json = join(opencodeDir(), 'opencode.json');
  const jsonc = join(opencodeDir(), 'opencode.jsonc');
  if (!existsSync(json) && existsSync(jsonc)) return { file: jsonc, jsonc: true };
  return { file: json, jsonc: false };
}

const codexToml = () => join(process.env.CODEX_HOME || join(home(), '.codex'), 'config.toml');
const grokToml = () => join(home(), '.grok', 'config.toml');

function run(bin, args, opts = {}) {
  const w = process.platform === 'win32' ? resolveWindowsCommand(bin, args) : { command: bin, args };
  if (!w) return { status: null, stdout: '', stderr: `${bin} not found` };
  return spawnSync(w.command, w.args, { encoding: 'utf8', timeout: 20_000, shell: Boolean(w.shell), ...opts });
}

export const CLIENTS = [
  {
    id: 'claude',
    label: 'Claude Code',
    file: () => join(home(), '.claude.json'),
    detect: () => onPath('claude'),
    wired() {
      const cfg = readJson(join(home(), '.claude.json'));
      return Boolean(cfg.mcpServers?.headagent || Object.values(cfg.projects || {}).some((p) => p?.mcpServers?.headagent));
    },
    install(cmd, { dryRun }) {
      if (this.wired()) return 'already configured';
      const args = ['mcp', 'add', '--scope', 'user', 'headagent', '--', cmd.command, ...cmd.args];
      if (dryRun) return `would run: claude ${args.join(' ')}`;
      // Under HEADAGENT_HOME (tests, sandboxes) Claude Code writes its config there, not in your real home.
      const r = run('claude', args, process.env.HEADAGENT_HOME ? { env: { ...process.env, HOME: home() } } : {});
      if (r.status !== 0) throw new Error(`claude mcp add failed: ${(r.stderr || r.stdout || '').trim().split('\n').pop()}`);
      return 'added with `claude mcp add --scope user`';
    },
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    file: codexToml,
    detect: () => onPath('codex') || existsSync(join(process.env.CODEX_HOME || join(home(), '.codex'))),
    wired: () => /^\s*\[mcp_servers\.headagent\]/m.test(readText(codexToml()) || ''),
    install(cmd, { dryRun }) {
      if (this.wired()) return 'already configured';
      const block = `\n[mcp_servers.headagent]\ncommand = ${JSON.stringify(cmd.command)}\nargs = ${JSON.stringify(cmd.args)}\ntool_timeout_sec = 1800\n`;
      if (dryRun) return `would append [mcp_servers.headagent] to ${codexToml()}`;
      backup(codexToml());
      writeText(codexToml(), (readText(codexToml()) || '').replace(/\s*$/, '\n') + block);
      return `added to ${codexToml()}`;
    },
  },
  jsonClient('antigravity', 'Antigravity', () => join(home(), '.gemini', 'config', 'mcp_config.json'), {
    detect: () => onPath('agy') || existsSync(join(home(), '.gemini', 'antigravity')) || existsSync(join(home(), '.gemini', 'antigravity-cli')),
  }),
  jsonClient('gemini', 'Gemini CLI', () => join(home(), '.gemini', 'settings.json'), {
    detect: () => onPath('gemini'),
    extra: { timeout: 1_800_000 },
  }),
  {
    // OpenCode reads ~/.config/opencode/opencode.json or opencode.jsonc. We only rewrite plain JSON;
    // a .jsonc file (comments) gets the exact snippet to paste instead, so no comment is lost.
    id: 'opencode',
    label: 'OpenCode',
    file: () => opencodeConfig().file,
    detect: () => onPath('opencode') || existsSync(opencodeDir()),
    wired: () => /"mcp"\s*:\s*\{[\s\S]*?"headagent"\s*:/.test(readText(opencodeConfig().file) || ''),
    install(cmd, { dryRun }) {
      if (this.wired()) return 'already configured';
      const { file, jsonc } = opencodeConfig();
      const entry = { type: 'local', command: [cmd.command, ...cmd.args], enabled: true, timeout: 1_800_000 };
      if (jsonc) throw new Error(`${file} has comments, so it was left alone. Add this under "mcp": "headagent": ${JSON.stringify(entry)}`);
      if (dryRun) return `would add mcp.headagent to ${file}`;
      const cfg = readJson(file);
      backup(file);
      cfg.$schema ||= 'https://opencode.ai/config.json';
      cfg.mcp = { ...(cfg.mcp || {}), headagent: entry };
      writeText(file, JSON.stringify(cfg, null, 2) + '\n');
      return `added to ${file}`;
    },
  },
  jsonClient('cursor', 'Cursor', () => join(home(), '.cursor', 'mcp.json'), {
    detect: () => onPath('cursor-agent') || existsSync(join(home(), '.cursor')),
  }),
  jsonClient('copilot', 'GitHub Copilot CLI', () => join(process.env.COPILOT_HOME || join(home(), '.copilot'), 'mcp-config.json'), {
    detect: () => onPath('copilot') || existsSync(process.env.COPILOT_HOME || join(home(), '.copilot')),
    extra: { type: 'local', tools: ['*'] },
  }),
  jsonClient('qwen', 'Qwen Code', () => join(home(), '.qwen', 'settings.json'), {
    detect: () => onPath('qwen') || existsSync(join(home(), '.qwen')),
    extra: { timeout: 1_800_000 },
  }),
  {
    // Grok Build keeps MCP servers in TOML, like Codex: [mcp_servers.<name>] in ~/.grok/config.toml.
    id: 'grok',
    label: 'Grok Build',
    file: grokToml,
    detect: () => onPath('grok') || existsSync(join(home(), '.grok')),
    wired: () => /^\s*\[mcp_servers\.headagent\]/m.test(readText(grokToml()) || ''),
    install(cmd, { dryRun }) {
      if (this.wired()) return 'already configured';
      const block = `\n[mcp_servers.headagent]\ncommand = ${JSON.stringify(cmd.command)}\nargs = ${JSON.stringify(cmd.args)}\ntool_timeout_sec = 1800\n`;
      if (dryRun) return `would append [mcp_servers.headagent] to ${grokToml()}`;
      backup(grokToml());
      writeText(grokToml(), (readText(grokToml()) || '').replace(/\s*$/, '\n') + block);
      return `added to ${grokToml()}`;
    },
  },
];

export function setup({ only, dryRun = false } = {}) {
  const cmd = serverCommand();
  const results = [];
  for (const c of CLIENTS) {
    if (only?.length && !only.includes(c.id)) continue;
    if (!only?.length && !c.detect()) { results.push({ id: c.id, label: c.label, status: 'skipped', detail: 'not installed' }); continue; }
    try {
      const detail = c.install(cmd, { dryRun });
      results.push({ id: c.id, label: c.label, status: detail === 'already configured' ? 'ok' : dryRun ? 'planned' : 'added', detail });
    } catch (e) {
      results.push({ id: c.id, label: c.label, status: 'error', detail: e.message });
    }
  }
  return { command: cmd, results };
}

function version(bin) {
  if (!onPath(bin)) return null;
  const r = run(bin, ['--version'], { timeout: 8000 });
  return (r.stdout || r.stderr || '').trim().split('\n')[0].slice(0, 60) || 'installed';
}

const BINS = { claude: 'claude', codex: 'codex', antigravity: 'agy', gemini: 'gemini', opencode: 'opencode', cursor: 'cursor-agent', copilot: 'copilot', grok: 'grok', qwen: 'qwen', kiro: 'kiro-cli', cline: 'cline', goose: 'goose' };

/**
 * Codex's Linux sandbox is bubblewrap. Where unprivileged user namespaces are blocked (Ubuntu 23.10+
 * sets kernel.apparmor_restrict_unprivileged_userns=1), every shell command Codex runs fails, so it
 * can't even read files. Try the same kind of sandbox Codex builds and report what happened.
 */
export function codexSandboxProblem({ platform = process.platform, probe } = {}) {
  if (platform !== 'linux' || !onPath('codex')) return null;
  const run = probe || (() => spawnSync('bwrap', ['--unshare-user', '--unshare-net', '--ro-bind', '/', '/', 'true'], { encoding: 'utf8', timeout: 5000 }));
  const r = run();
  if (r.error?.code === 'ENOENT') return null; // no bwrap: Codex falls back to its own handling
  if (r.status === 0) return null;
  return {
    detail: (r.stderr || '').trim().split('\n')[0] || `bwrap exited ${r.status}`,
    fix: 'Allow user namespaces for bubblewrap with an AppArmor profile (Ubuntu 24.04+: create /etc/apparmor.d/bwrap with `abi <abi/4.0>, include <tunables/global> profile bwrap /usr/bin/bwrap flags=(unconfined) { userns, }` and run `sudo systemctl reload apparmor`), or give Codex members yolo mode in a repo you can afford to lose.',
  };
}

export function doctor(root) {
  const agents = CLIENTS.map((c) => {
    let wired = false;
    let error;
    try { wired = c.wired(); } catch (e) { error = e.message; }
    return { id: c.id, label: c.label, cli: version(BINS[c.id]), detected: c.detect(), wired, error };
  });
  const repo = { bundle: hasBundle(root), drift: null, git: false };
  try { repo.git = execFileSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true'; } catch { /* not a repo */ }
  if (repo.bundle) repo.drift = checkBundle(root).length;
  const bus = { agents: listAgents(root).length, open: listTasks(root, { status: 'open' }).length, claimed: listTasks(root, { status: 'claimed' }).length };
  return { node: process.version, server: serverCommand(), agents, repo, bus, codexSandbox: codexSandboxProblem() };
}
