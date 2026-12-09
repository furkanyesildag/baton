// Which models each installed agent CLI can use, for the start screen. Asked from the CLIs
// themselves where they can list them; otherwise a short list of well-known names. Every list
// also offers "the CLI's default", and you can always type another name.

import { spawn } from 'node:child_process';
import { resolveWindowsCommand } from './runners.js';

const KNOWN = {
  claude: ['claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  gemini: [],
};

function run(bin, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let command = bin; let argv = args; let shell = false;
    if (process.platform === 'win32') {
      const r = resolveWindowsCommand(bin, args);
      if (!r) return resolve('');
      ({ command, args: argv } = r); shell = Boolean(r.shell);
    }
    let out = '';
    let child;
    try { child = spawn(command, argv, { shell, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { return resolve(''); }
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => { clearTimeout(t); resolve(''); });
    child.on('close', () => { clearTimeout(t); resolve(out); });
  });
}

/** Parse each CLI's model listing into [{ id, label }]. Exported for tests. */
export const PARSERS = {
  codex(out) {
    try { return JSON.parse(out).models.filter((m) => m.visibility !== 'hide').map((m) => ({ id: m.slug, label: m.description || m.display_name || '' })); } catch { return []; }
  },
  antigravity(out) {
    return out.split('\n').map((l) => l.split('\t')).filter(([id, label]) => id && label && !/^fetching/i.test(id)).map(([id, label]) => ({ id: id.trim(), label: label.trim() }));
  },
  opencode(out) {
    const ids = out.split('\n').map((l) => l.trim()).filter((l) => /^[\w.-]+\/\S+$/.test(l));
    // Local and free models first: those are the ones worth handing grunt work to.
    const rank = (id) => (!id.startsWith('opencode/') ? 0 : /-free$/.test(id) ? 1 : 2);
    return ids.sort((a, b) => rank(a) - rank(b)).slice(0, 14).map((id) => ({ id, label: rank(id) === 0 ? 'local / your provider' : rank(id) === 1 ? 'free' : '' }));
  },
};

const LIST = {
  codex: ['codex', ['debug', 'models']],
  antigravity: ['agy', ['models']],
  opencode: ['opencode', ['models']],
};

export async function modelsFor(agentId) {
  if (KNOWN[agentId]) return KNOWN[agentId].map((id) => ({ id, label: '' }));
  const cmd = LIST[agentId];
  if (!cmd) return [];
  return PARSERS[agentId](await run(...cmd));
}

/** { agentId: [{ id, label }] } for the given agents, fetched in parallel. */
export async function modelsByAgent(agentIds) {
  const lists = await Promise.all(agentIds.map((a) => modelsFor(a).catch(() => [])));
  return Object.fromEntries(agentIds.map((a, i) => [a, lists[i]]));
}
