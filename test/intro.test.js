import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { canAnimate, FULL_MS, frame, frameLines, introDone, MARK_H, MARK_W, markLines, playIntro, SHORT_MS, TAGLINE } from '../src/intro.js';
import { selectLines } from '../src/prompt.js';
import { stripAnsi, theme, vlen } from '../src/theme.js';

const AGENTS = [
  { id: 'claude', label: 'Claude Code', status: 'ready', version: '2.1.337', detail: 'Claude account · max', at: 140 },
  { id: 'codex', label: 'Codex CLI', status: 'ready', version: '0.175.0', at: 60 },
  { id: 'antigravity', label: 'Antigravity', status: 'ready', version: '1.5.27', detail: '82% of weekly quota left', at: 2400 },
  { id: 'opencode', label: 'OpenCode', status: 'signin', fix: 'opencode auth login', at: 450 },
  { id: 'gemini', label: 'Gemini CLI', status: 'missing', fix: 'npm install -g @google/gemini-cli', at: 5 },
];

test('intro frames: never empty, always fit the width, same height throughout', () => {
  for (const depth of ['truecolor', '256', false]) {
    const T = theme(depth);
    for (const first of [true, false]) {
      for (const width of [30, 59, 80, 120]) {
        const heights = new Set();
        for (let t = 0; t <= 3000; t += 37) {
          const lines = frameLines(t, { first, agents: AGENTS, version: '0.5.0', width, T });
          heights.add(lines.length);
          for (const l of lines) assert.ok(vlen(l) <= width, `t=${t} w=${width}: ${vlen(l)} > ${width}`);
          if (t > 200) assert.ok(stripAnsi(lines.join('')).trim().length > 0, `t=${t} has something on screen`);
        }
        assert.equal(heights.size, 1, 'a constant height, so it redraws in place');
      }
    }
  }
});

test('intro: ends with the full tagline, the name and every agent resolved', () => {
  const end = stripAnsi(frame(3000, { first: true, agents: AGENTS, version: '0.5.0', width: 100 }));
  assert.ok(end.includes(TAGLINE));
  assert.match(end, /headagent {2}0\.5\.0/);
  assert.match(end, /✓ Claude Code\s+ready {2}2\.1\.337 · Claude account · max/);
  assert.match(end, /! OpenCode\s+needs sign-in {2}→ opencode auth login/);
  assert.match(end, /✗ Gemini CLI\s+not installed/);
  assert.ok(!/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(end), 'no spinner left');
  const short = stripAnsi(frame(SHORT_MS, { first: false, agents: AGENTS.slice(0, 2), version: '0.5.0', width: 100 }));
  assert.ok(short.includes(TAGLINE));
  assert.match(short, /your agents {2}✓ Claude Code {3}✓ Codex CLI/);
});

test('intro: a check that has not answered keeps spinning; done waits for it', () => {
  const pending = AGENTS.map((a, i) => (i === 2 ? { id: a.id, label: a.label } : a));
  assert.match(stripAnsi(frame(FULL_MS, { agents: pending, width: 100 })), /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Antigravity\s+checking in…/);
  assert.equal(introDone(FULL_MS + 500, { agents: pending }), false);
  assert.equal(introDone(2399, { agents: AGENTS }), false, 'Antigravity answers at 2.4 s');
  assert.equal(introDone(2400, { agents: AGENTS }), true);
  assert.equal(introDone(SHORT_MS, { first: false }), true);
  assert.equal(introDone(SHORT_MS - 1, { first: false }), false);
});

test('the mark: the h in half blocks, the head dropping in from above', () => {
  const T = theme(false);
  const rest = markLines(T);
  assert.equal(rest.length, MARK_H);
  assert.ok(rest.every((l) => vlen(l) === MARK_W));
  assert.deepEqual(rest, ['▄██▄     ', ' ▀▀      ', ' ██      ', ' ██ ▄▄▄  ', ' ██▀  ██ ', ' ██   ██ ']);
  const above = markLines(T, { headDy: -9 });
  assert.equal(above[0].trim(), '', 'the head starts out of sight');
});

test('no animation without a TTY, with NO_COLOR, CI or HEADAGENT_NO_ANIMATION: one static line', async () => {
  const tty = { isTTY: true, setRawMode() {} };
  assert.equal(canAnimate({ env: {}, out: tty, inp: tty }), true);
  for (const env of [{ NO_COLOR: '1' }, { CI: 'true' }, { HEADAGENT_NO_ANIMATION: '1' }]) assert.equal(canAnimate({ env, out: tty, inp: tty }), false);
  assert.equal(canAnimate({ env: {}, out: {}, inp: tty }), false);

  const out = new PassThrough(); let text = '';
  out.on('data', (d) => { text += d; });
  const r = await playIntro({ first: false, version: '0.5.0', env: {}, out, inp: new PassThrough() });
  assert.equal(r.animated, false);
  assert.equal(stripAnsi(text), `headagent 0.5.0  ${TAGLINE}\n`);

  text = '';
  const first = await playIntro({
    first: true, version: '0.5.0', env: { NO_COLOR: '1' }, out, inp: new PassThrough(),
    agents: AGENTS.map(({ id, label }) => ({ id, label })),
    check: async (onResult) => { AGENTS.forEach((a, i) => onResult(a, i)); return AGENTS; },
  });
  assert.equal(first.results.length, AGENTS.length, 'the scan still runs, for the onboarding');
  assert.ok(!text.includes('\x1b'), 'no escape codes at all');
  assert.match(text, /✓ Claude Code\s+ready/);
});

test('select: every drawn line fits the width and the list fits the terminal height', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ label: `model-${i}-${'x'.repeat(i * 4)}`, hint: 'a very long description that would wrap on a narrow terminal and break the redraw', value: i }));
  for (const width of [20, 39, 79, 119]) {
    for (const height of [5, 10, 24, 60]) {
      for (const index of [0, 7, 29]) {
        const state = { index, picked: new Set([1, 3]), multi: true, count: items.length };
        const lines = selectLines('\n2/6  Who leads?  it plans, assigns and reviews, and it has a long title', items, state, { width, height, multi: true, help: '↑↓ move · space pick · a all · ⏎ done' });
        for (const l of lines) assert.ok(vlen(l) <= width, `w=${width}: ${vlen(l)}`);
        assert.ok(lines.length <= Math.max(height - 1, 4), `h=${height}: ${lines.length} lines`);
        assert.ok(lines.every((l) => !l.includes('\n')), 'one row per line, title included');
        assert.ok(stripAnsi(lines.join('\n')).includes('❯'), 'the current item is always visible');
      }
    }
  }
});
