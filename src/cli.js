import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { appendMemory, hasBundle, loadBundle, renderUnified } from './bundle.js';
import { buildHandoff, listHandoffs, readHandoff, renderHandoff, resumePrompt, saveHandoff } from './handoff.js';
import { completeTask, createTask, inbox, listAgents, listTasks, readLog, send, sleep, waitInbox } from './bus.js';
import { serve } from './mcp.js';
import { ROLES, defaultChain, delegate, fanout, manifestOf, parseChain, relay, work } from './orchestrate.js';
import { installedAgents } from './runners.js';
import { doctor, setup } from './setup.js';
import { checkBundle, importFiles, initBundle, syncBundle } from './ops.js';
import { agentLabel, listSessions, resolveSession } from './sessions/index.js';
import { TARGETS, TARGET_IDS } from './targets.js';
import { VERSION } from './version.js';

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = c(1); const dim = c(2); const green = c(32); const yellow = c(33); const red = c(31); const cyan = c(36);

const HELP = `${bold('baton')} ${dim(VERSION)} — context, handoffs and orchestration for coding agents

${bold('Orchestrate')} (agents working together — Claude Code · Codex · Antigravity · Gemini)
  baton relay "<goal>"            Plan → implement → cross-review ⟲ fix, each step by a different agent
                                  ${dim('[--chain claude:plan,codex:implement,antigravity:review] [--rounds 2]')}
  baton delegate <agent> "<task>" Run one agent headlessly and print its answer   ${dim('[--mode read|write|yolo]')}
  baton fanout "<task>" --to a,b  Same task to several agents in parallel (second opinions, best-of-N)
  baton work --as <agent>         Run tasks assigned to <agent> on the board with its CLI   ${dim('[--loop]')}
  baton agents                    Who is on the bus + which agent CLIs are installed

${bold('Talk')} (the agent bus — shared by every agent's MCP server)
  baton send <to> "<message>"     Message an agent (or "*" for everyone)   ${dim('[--as <name>]')}
  baton inbox                     Read your messages   ${dim('[--as <name>] [--wait <sec>] [--peek]')}
  baton tasks                     Show the task board
  baton task add "<title>"        Post a task   ${dim('[--to <agent>] [--desc "..."] [--after T1,T2] [--mode write]')}
  baton task done <id> "<result>" Complete a task   ${dim('[--failed]')}
  baton log                       Show the bus log   ${dim('[-f / --follow] [--limit N]')}

${bold('Handoff')} (move unfinished work between agents)
  baton switch <agent>            Hand off your latest session and launch claude|codex|antigravity|gemini|cursor|opencode
  baton handoff                   Summarize the latest session into .baton/handoffs/
                                  ${dim('[--from claude|codex|antigravity] [--session id|path] [--note "..."] [--short] [--stdout]')}
  baton resume [ref]              Print a ready-to-paste continuation prompt   ${dim('e.g.  codex "$(baton resume)"')}
  baton sessions                  List agent sessions for this directory   ${dim('[--all]')}
  baton handoffs                  List saved handoffs

${bold('Context')} (one source of truth → every agent's native file)
  baton init                      Import CLAUDE.md, AGENTS.md, Cursor/Copilot/Windsurf/Antigravity rules… into .baton/
  baton sync                      Regenerate all agent files from .baton/   ${dim('[--force] [--dry-run]')}
  baton check                     Exit 1 if agent files drifted (CI / pre-commit)
  baton import <file…>            Pull hand edits back into .baton/
  baton remember "<fact>"         Append to shared memory
  baton context [--path f]        Print merged context
  baton targets                   List supported agents

${bold('Setup')}
  baton setup                     Connect every installed agent to baton (MCP) in one go   ${dim('[--agent a,b] [--dry-run]')}
  baton doctor                    What's installed, what's wired, what to fix
  baton mcp                       Run the MCP server (stdio)   ${dim('· baton mcp --setup prints manual config')}

Options: --cwd <dir>   -h, --help   -v, --version
`;

function parseArgs(argv) {
  const args = { _: [] };
  const bools = new Set(['force', 'dry-run', 'stdout', 'short', 'all', 'no-git', 'setup', 'help', 'version', 'json', 'print', 'no-launch', 'loop', 'peek', 'follow', 'failed']);
  const alias = { h: 'help', v: 'version', n: 'dry-run', f: 'follow' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { args._.push(...argv.slice(i + 1)); break; }
    const m = a.match(/^--([^=]+)(?:=(.*))?$/) || a.match(/^-([a-z])$/);
    if (!m) { args._.push(a); continue; }
    const key = alias[m[1]] || m[1];
    if (m[2] !== undefined) args[key] = m[2];
    else if (bools.has(key)) args[key] = true;
    else args[key] = argv[++i];
  }
  return args;
}

const ACTION_STYLE = {
  create: green('created'), update: green('updated'), adopt: green('adopted'), overwrite: yellow('overwrote'),
  unchanged: dim('unchanged'), 'skip-edited': yellow('skipped (hand-edited)'), 'skip-foreign': yellow('skipped (not generated by baton)'),
  remove: dim('removed (stale)'), absorbed: dim('absorbed into .baton/'),
};

function printSync(results) {
  const w = Math.max(...results.map((r) => r.path.length), 10);
  for (const r of results) console.log(`  ${r.path.padEnd(w)}  ${ACTION_STYLE[r.action] || r.action}`);
  const skipped = results.filter((r) => r.action.startsWith('skip'));
  if (skipped.length) {
    console.log(`\n${yellow('!')} ${skipped.length} file(s) were left alone. Pull their edits in with ${cyan(`baton import ${skipped.map((s) => s.path).join(' ')}`)}`);
    console.log(`  or overwrite them with ${cyan('baton sync --force')} (originals are backed up to .baton/backup/).`);
  }
}

const LAUNCHERS = {
  claude: (p) => ['claude', [p]],
  codex: (p) => ['codex', [p]],
  antigravity: (p) => ['agy', ['-i', p]],
  gemini: (p) => ['gemini', ['-i', p]],
  cursor: (p) => ['cursor-agent', [p]],
  opencode: (p) => ['opencode', ['--prompt', p]],
};

const timeout = (args) => (args.timeout ? Number(args.timeout) * 1000 : undefined);

function printRun(r) {
  const head = `${r.ok ? green('✓') : red('✗')} ${bold(r.agent)} ${dim(`${Math.round(r.durationMs / 1000)}s`)}`;
  console.log(`\n${head}\n${r.ok ? r.output : red(r.error || 'failed')}${!r.ok && r.output ? `\n${r.output}` : ''}`);
}

/** First meaningful lines of an agent's answer, markdown stripped, cut at a word boundary. */
export function previewLines(text, n = 3, width = 104) {
  return String(text).split('\n')
    .map((l) => l.replace(/^\s*#{1,6}\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trimEnd())
    .filter((l) => l.trim() && !/^[-*_]{3,}$/.test(l.trim()))
    .slice(0, n)
    .map((l) => (l.length > width ? `${l.slice(0, width).replace(/\s+\S*$/, '')}…` : l));
}

function printMsg(m) {
  const kind = { task: cyan('task'), result: green('result'), status: dim('status'), message: '' }[m.kind] ?? m.kind;
  console.log(`${dim(`#${m.seq} ${new Date(m.ts).toLocaleTimeString()}`)} ${bold(m.from)} → ${m.to} ${kind}`);
  console.log(`  ${m.text.split('\n').join('\n  ')}`);
}

function makeHandoff(cwd, args) {
  const session = resolveSession(cwd, { agent: args.from || 'auto', session: args.session });
  const h = buildHandoff(session, { git: args['no-git'] ? null : undefined, notes: args.note });
  const md = renderHandoff(h, { budget: args.short ? 'short' : 'normal' });
  return { session, h, md };
}

const COMMANDS = {
  init(args, cwd) {
    const targets = args.targets ? String(args.targets).split(',').map((s) => s.trim()) : undefined;
    const { sources, bundle, starter } = initBundle(cwd, { targets, force: args.force, dryRun: args['dry-run'] });
    console.log(bold('baton init'));
    if (sources.length) {
      console.log(`Found ${sources.length} agent file(s):`);
      for (const s of sources) console.log(`  ${green('+')} ${s.path} ${dim(`(${TARGETS[s.target]?.label || s.target})`)}`);
    } else console.log(dim('No existing agent files found — created a starter .baton/context.md.'));
    console.log(`\nBundle: .baton/context.md${bundle.rules.length ? ` + ${bundle.rules.length} rule(s)` : ''}`);
    console.log(`Targets: ${bundle.manifest.targets.join(', ')}`);
    if (args['dry-run']) return;
    console.log('\nSyncing…');
    printSync(syncBundle(cwd, { adopt: sources.map((s) => s.path) }));
    console.log(`\n${green('✓')} Done. Edit ${cyan('.baton/')} from now on and run ${cyan('baton sync')}.${starter ? ` Start by filling in ${cyan('.baton/context.md')}.` : ''}`);
    console.log(dim('  Tip: add `baton check` to CI so agent files never drift.'));
  },

  sync(args, cwd) {
    const results = syncBundle(cwd, { force: args.force, dryRun: args['dry-run'] });
    printSync(results);
    if (!args['dry-run']) {
      const n = results.filter((r) => ['create', 'update', 'overwrite', 'remove'].includes(r.action)).length;
      console.log(`\n${green('✓')} ${n ? `${n} file(s) written` : 'Everything up to date'}.`);
    }
  },

  check(args, cwd) {
    const drift = checkBundle(cwd);
    if (!drift.length) { console.log(`${green('✓')} All agent files match .baton/`); return; }
    console.log(`${red('✗')} ${drift.length} agent file(s) out of sync with .baton/:`);
    printSync(drift);
    console.log(`\nRun ${cyan('baton sync')} (or ${cyan('baton import <file>')} to keep hand edits).`);
    process.exitCode = 1;
  },

  import(args, cwd) {
    if (!args._.length) throw new Error('Usage: baton import <file…>');
    for (const r of importFiles(cwd, args._)) {
      if (r.error) console.log(`  ${red('✗')} ${r.path}: ${r.error}`);
      else if (r.rule) console.log(`  ${green('+')} ${r.path} → .baton/rules/${r.rule}.md`);
      else console.log(`  ${r.sections ? green('+') : dim('=')} ${r.path} → ${r.sections} new section(s) in .baton/context.md`);
    }
    console.log(`\nReview .baton/context.md, then run ${cyan('baton sync')}.`);
  },

  remember(args, cwd) {
    const fact = args._.join(' ');
    if (!hasBundle(cwd)) throw new Error('No .baton/ here. Run `baton init` first.');
    const r = appendMemory(cwd, fact, args.agent || 'human');
    console.log(r.added ? `${green('✓')} Remembered. Run ${cyan('baton sync')} to share it with every agent.` : dim('Already in memory.'));
  },

  context(args, cwd) {
    process.stdout.write(renderUnified(loadBundle(cwd), { filePath: args.path }));
  },

  targets() {
    for (const id of TARGET_IDS) console.log(`  ${bold(id.padEnd(9))} ${TARGETS[id].label}`);
  },

  sessions(args, cwd) {
    const list = listSessions(cwd, { agent: args.agent || args.from, all: args.all });
    if (!list.length) { console.log(dim(`No Claude Code or Codex sessions found for ${cwd}.`)); return; }
    for (const s of list.slice(0, args.all ? 50 : 15)) {
      const when = new Date(s.updatedAt).toLocaleString();
      console.log(`  ${bold(agentLabel(s.agent).padEnd(11))} ${s.id.slice(0, 8)}  ${dim(when)}`);
    }
  },

  handoff(args, cwd) {
    const { session, h, md } = makeHandoff(cwd, args);
    if (args.stdout) { process.stdout.write(md); return; }
    const path = saveHandoff(cwd, md, h);
    console.log(`${green('✓')} Handoff from ${bold(agentLabel(session.agent))} saved → ${cyan(path.replace(cwd + '/', ''))}`);
    console.log(dim(`  ${h.stats.prompts} prompt(s) · ${h.files.length} file(s) · ${h.stats.commands} command(s)${h.stats.failedCommands ? ` (${h.stats.failedCommands} failed)` : ''} · status: ${h.status}`));
    console.log(`\nContinue elsewhere:  ${cyan('codex "$(baton resume)"')}   ${dim('or')}   ${cyan('baton switch <agent>')}`);
  },

  resume(args, cwd) {
    let md;
    if (args.from || args.session || !listHandoffs(cwd).length) {
      md = makeHandoff(cwd, args).md;
    } else {
      const h = readHandoff(cwd, args._[0]);
      if (!h) throw new Error(`No handoff matching "${args._[0]}".`);
      md = h.markdown;
    }
    process.stdout.write(resumePrompt(md) + '\n');
  },

  handoffs(args, cwd) {
    const hs = listHandoffs(cwd);
    if (!hs.length) { console.log(dim('No handoffs yet. Create one with `baton handoff`.')); return; }
    for (const h of hs) console.log(`  ${h.file}  ${dim(`${h.from || '?'} · ${h.status || '?'}`)}`);
  },

  switch(args, cwd) {
    const to = args._[0];
    if (!LAUNCHERS[to]) throw new Error(`Usage: baton switch <${Object.keys(LAUNCHERS).join('|')}>`);
    const { session, h, md } = makeHandoff(cwd, { ...args, from: args.from || 'auto' });
    const path = saveHandoff(cwd, md, h);
    const prompt = resumePrompt(md);
    console.error(`${green('✓')} ${agentLabel(session.agent)} → ${bold(to)}  ${dim(`(handoff saved to ${path.replace(cwd + '/', '')})`)}`);
    if (args['no-launch']) { process.stdout.write(prompt + '\n'); return; }
    const [bin, argv] = LAUNCHERS[to](prompt);
    const r = spawnSync(bin, argv, { stdio: 'inherit', cwd });
    if (r.error?.code === 'ENOENT') {
      console.error(`${yellow('!')} \`${bin}\` is not installed or not on PATH. Here is the prompt to paste instead:\n`);
      process.stdout.write(prompt + '\n');
      return;
    }
    process.exitCode = r.status ?? 0;
  },


  // ---------------------------------------------------------------- orchestration
  agents(args, cwd) {
    const team = listAgents(cwd);
    console.log(bold('Agent CLIs (delegation targets)'));
    for (const a of installedAgents(manifestOf(cwd))) {
      console.log(`  ${a.installed ? green('●') : dim('○')} ${a.id.padEnd(12)} ${a.label} ${a.installed ? '' : dim(`— \`${a.bin}\` not on PATH`)}`);
    }
    console.log(`\n${bold('On the bus')}`);
    if (!team.length) console.log(dim('  nobody yet — agents join when they start the baton MCP server'));
    for (const a of team) console.log(`  ${a.online ? green('●') : dim('○')} ${a.name.padEnd(12)} ${dim(`last seen ${new Date(a.lastSeen).toLocaleString()}${a.client ? ` · ${a.client}` : ''}`)}`);
  },

  async delegate(args, cwd) {
    const [agent, ...rest] = args._;
    const task = rest.join(' ');
    if (!agent || !task) throw new Error('Usage: baton delegate <agent> "<task>" [--mode read|write|yolo] [--timeout <sec>]');
    const mode = args.mode || 'read';
    console.error(`${cyan('→')} ${bold(agent)} ${dim(`(${mode})`)} ${task.length > 80 ? task.slice(0, 79) + '…' : task}`);
    const r = await delegate(cwd, { agent, task, mode, from: args.as || 'human', timeoutMs: timeout(args) });
    printRun(r);
    if (!r.ok) process.exitCode = 1;
  },

  async fanout(args, cwd) {
    const task = args._.join(' ');
    const agents = String(args.to || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!task || !agents.length) throw new Error('Usage: baton fanout "<task>" --to claude,codex,antigravity [--mode read]');
    console.error(`${cyan('⇉')} ${agents.map(bold).join(', ')} ${dim(`(${args.mode || 'read'})`)}`);
    const rs = await fanout(cwd, { agents, task, mode: args.mode || 'read', from: args.as || 'human', timeoutMs: timeout(args) });
    rs.forEach(printRun);
    if (rs.some((r) => !r.ok)) process.exitCode = 1;
  },

  async relay(args, cwd) {
    const goal = args._.join(' ');
    if (!goal) throw new Error('Usage: baton relay "<goal>" [--chain claude:plan,codex:implement,antigravity:review] [--rounds 2]');
    const chain = args.chain ? parseChain(args.chain) : defaultChain(cwd);
    const rounds = args.rounds === undefined ? 1 : Number(args.rounds);
    console.log(`${bold('Relay')} ${dim('·')} ${chain.map((s) => `${s.agent}:${s.role}`).join(dim(' → '))}${rounds ? dim(`  (⟲ up to ${rounds} fix round${rounds > 1 ? 's' : ''})`) : ''}\n`);
    const res = await relay(cwd, {
      goal, chain, rounds, from: args.as || 'human', timeoutMs: timeout(args),
      onStep(e) {
        const tag = `${String(e.index + 1).padStart(2)}. ${e.agent}:${e.role}`;
        if (e.phase === 'start') console.log(`${cyan('▶')} ${tag} ${dim(`(${ROLES[e.role].mode})`)}`);
        else {
          const v = e.verdict ? `  ${e.verdict === 'APPROVE' ? green('APPROVE') : yellow('CHANGES')}` : '';
          console.log(`${e.ok ? green('✓') : red('✗')} ${tag} ${dim(`${Math.round(e.durationMs / 1000)}s`)}${v}`);
          const preview = previewLines(e.ok ? e.output : e.error || '', e.verdict ? 4 : 3).map((l) => dim(`     ${l}`)).join('\n');
          if (preview) console.log(preview);
        }
      },
    });
    const color = { approved: green, done: green, 'changes-requested': yellow, failed: red }[res.status] || String;
    console.log(`\n${bold('Result:')} ${color(res.status)}${res.report ? dim(`  · full log: ${res.report.replace(cwd + '/', '')}`) : ''}`);
    if (res.status === 'failed') process.exitCode = 1;
  },

  async work(args, cwd) {
    const agent = args.as || args._[0];
    if (!agent) throw new Error('Usage: baton work --as <agent> [--loop] [--mode write]');
    console.error(`${cyan('⚙')} worker ${bold(agent)} ${args.loop ? dim('(waiting for tasks — Ctrl+C to stop)') : ''}`);
    const ac = new AbortController();
    process.once('SIGINT', () => { console.error(dim('\nstopping after the current task…')); ac.abort(); });
    const done = await work(cwd, {
      agent, loop: args.loop, mode: args.mode, timeoutMs: timeout(args), signal: ac.signal,
      onTask(e) {
        if (e.phase === 'start') console.log(`${cyan('▶')} ${e.task.id} ${e.task.title}`);
        else console.log(`${e.run.ok ? green('✓') : red('✗')} ${e.task.id} ${dim(`${Math.round(e.run.durationMs / 1000)}s`)}`);
      },
    });
    if (!args.loop) console.log(done.length ? `${green('✓')} ${done.length} task(s) processed.` : dim(`No open tasks for ${agent}.`));
  },

  // ---------------------------------------------------------------- bus
  send(args, cwd) {
    const [to, ...rest] = args._;
    if (!to || !rest.length) throw new Error('Usage: baton send <agent|*> "<message>" [--as <name>]');
    const m = send(cwd, { from: args.as || 'human', to, text: rest.join(' ') });
    console.log(`${green('✓')} #${m.seq} → ${to}`);
  },

  async inbox(args, cwd) {
    const who = args.as || 'human';
    const msgs = args.wait ? await waitInbox(cwd, who, Number(args.wait), { peek: args.peek }) : inbox(cwd, who, { peek: args.peek });
    if (!msgs.length) { console.log(dim('No new messages.')); return; }
    for (const m of msgs) printMsg(m);
  },

  tasks(args, cwd) {
    const ts = listTasks(cwd, { status: args.status });
    if (!ts.length) { console.log(dim('No tasks. Post one with `baton task add "<title>" --to <agent>`.')); return; }
    const color = { open: cyan, claimed: yellow, done: green, failed: red };
    for (const t of ts) {
      const who = t.claimedBy || (t.assignee ? `→ ${t.assignee}` : 'anyone');
      console.log(`  ${bold(t.id.padEnd(4))} ${(color[t.status] || String)(t.status.padEnd(8))} ${t.title} ${dim(`· ${who}${t.dependsOn?.length ? ` · after ${t.dependsOn.join(',')}` : ''}`)}`);
      if (t.result) console.log(dim(`       ↳ ${t.result.split('\n')[0].slice(0, 110)}`));
    }
  },

  task(args, cwd) {
    const [sub, ...rest] = args._;
    if (sub === 'add') {
      const t = createTask(cwd, {
        title: rest.join(' '), description: args.desc || '', assignee: args.to, from: args.as || 'human',
        dependsOn: args.after ? String(args.after).split(',').map((s) => s.trim()) : [], mode: args.mode,
      });
      console.log(`${green('✓')} ${t.id} posted${t.assignee ? ` for ${t.assignee}` : ''}. Run it with ${cyan(`baton work --as ${t.assignee || '<agent>'}`)}`);
    } else if (sub === 'done') {
      const [id, ...res] = rest;
      const t = completeTask(cwd, args.as || 'human', id, { result: res.join(' '), failed: args.failed });
      console.log(`${green('✓')} ${t.id} ${t.status}`);
    } else throw new Error('Usage: baton task add "<title>" [--to agent] | baton task done <id> "<result>"');
  },

  async log(args, cwd) {
    const limit = Number(args.limit || 30);
    let msgs = readLog(cwd, { limit });
    msgs.forEach(printMsg);
    if (!args.follow && !args.f) return;
    let last = msgs.at(-1)?.seq || readLog(cwd).at(-1)?.seq || 0;
    for (;;) {
      await sleep(500);
      msgs = readLog(cwd, { since: last });
      msgs.forEach(printMsg);
      if (msgs.length) last = msgs.at(-1).seq;
    }
  },


  setup(args) {
    const only = args.agent ? String(args.agent).split(',').map((s) => s.trim()) : undefined;
    const { command, results } = setup({ only, dryRun: args['dry-run'] });
    console.log(`${bold('baton setup')} ${dim(`· server: ${command.command} ${command.args.join(' ')}`)}\n`);
    const icon = { added: green('✓'), ok: green('✓'), planned: cyan('→'), skipped: dim('·'), error: red('✗') };
    for (const r of results) console.log(`  ${icon[r.status]} ${r.label.padEnd(12)} ${r.status === 'skipped' ? dim(r.detail) : r.detail}`);
    const added = results.filter((r) => r.status === 'added').length;
    if (results.some((r) => r.status === 'error')) process.exitCode = 1;
    if (!args['dry-run']) console.log(`\n${added ? `${green('✓')} Restart those agents to load baton. ` : ''}Check anytime with ${cyan('baton doctor')}.`);
  },

  doctor(args, cwd) {
    const d = doctor(cwd);
    const ok = (b) => (b ? green('✓') : red('✗'));
    console.log(`${bold('baton doctor')} ${dim(`· node ${d.node} · server: ${d.server.command} ${d.server.args.join(' ')}`)}\n`);
    console.log(bold('Agents'));
    for (const a of d.agents) {
      const cli = a.cli ? green(a.cli) : dim('CLI not on PATH');
      const mcp = a.error ? red(a.error) : a.wired ? green('MCP connected') : a.detected ? yellow('MCP not connected → baton setup') : dim('MCP not connected');
      console.log(`  ${a.cli || a.wired ? ok(a.wired) : dim('·')} ${a.label.padEnd(12)} ${cli}  ·  ${mcp}`);
    }
    console.log(`\n${bold('This repo')}`);
    console.log(`  ${ok(d.repo.git)} git repository`);
    console.log(`  ${ok(d.repo.bundle)} .baton/ bundle${d.repo.bundle ? '' : dim(' → baton init')}`);
    if (d.repo.bundle) console.log(`  ${ok(d.repo.drift === 0)} agent files in sync${d.repo.drift ? yellow(` (${d.repo.drift} drifted → baton sync)`) : ''}`);
    console.log(`\n${bold('Bus')}  ${d.bus.agents} agent(s) seen · ${d.bus.open} open / ${d.bus.claimed} claimed task(s)`);
    const runnable = d.agents.filter((a) => a.cli && ['claude', 'codex', 'antigravity', 'gemini'].includes(a.id)).length;
    console.log(`\n${runnable >= 2 ? green('Ready for cross-agent relays.') : runnable === 1 ? yellow('One agent CLI found — install a second to relay across vendors.') : yellow('No agent CLI found on PATH.')}`);
  },

  async mcp(args) {
    if (args.setup) {
      const npx = '"command": "npx", "args": ["-y", "github:furkanyesildag/baton", "mcp"]';
      console.log(`${bold('Claude Code')}\n  claude mcp add baton -- npx -y github:furkanyesildag/baton mcp\n`);
      console.log(`${bold('Codex')}  ${dim('(~/.codex/config.toml — raise the tool timeout so delegation can run)')}\n  [mcp_servers.baton]\n  command = "npx"\n  args = ["-y", "github:furkanyesildag/baton", "mcp"]\n  tool_timeout_sec = 1800\n`);
      console.log(`${bold('Antigravity')}  ${dim('(~/.gemini/config/mcp_config.json, or .agents/mcp_config.json in the repo)')}\n  { "mcpServers": { "baton": { ${npx} } } }\n`);
      console.log(`${bold('Gemini CLI')}  ${dim('(~/.gemini/settings.json)')}\n  { "mcpServers": { "baton": { ${npx}, "timeout": 1800000 } } }\n`);
      console.log(`${bold('Cursor')}  ${dim('(.cursor/mcp.json)')}\n  { "mcpServers": { "baton": { ${npx} } } }`);
      console.log(dim('\nInstalled globally? Use command "baton" with args ["mcp"]. Each agent gets its own name on the bus automatically (from its MCP client info); override with env BATON_AGENT=<name>.'));
      return;
    }
    await serve();
  },
};

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.version) { console.log(VERSION); return; }
  const cmd = args._.shift();
  if (!cmd || args.help || cmd === 'help') { console.log(HELP); return; }
  const fn = COMMANDS[cmd];
  if (!fn) { console.error(`Unknown command "${cmd}".\n`); console.log(HELP); process.exitCode = 2; return; }
  const cwd = resolve(args.cwd || process.cwd());
  if (cmd === 'mcp' && args.cwd) process.env.BATON_ROOT = cwd;
  try {
    await fn(args, cwd);
  } catch (e) {
    console.error(`${red('error')} ${e.message}`);
    if (process.env.BATON_DEBUG) console.error(e.stack);
    process.exitCode = 1;
  }
}
