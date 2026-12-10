// The first second of `headagent`: the logo's "h" drawn in half blocks, its orange head dropping
// onto the stem, the name and the tagline typed out, then every agent CLI on this machine checking
// in as its readiness check resolves. ~1.2 s the first time, ~0.4 s after that; any key skips it.
// Off with HEADAGENT_NO_ANIMATION=1, NO_COLOR, CI or without a TTY: one static line instead.
//
// frame(t, opts) is pure (a string for time t in ms), so it is testable and can be rendered to images.

import { Cancelled } from './prompt.js';
import { STATUS, statusLine } from './onboard.js';
import { cut, PALETTE, theme, VENDORS } from './theme.js';

export const TAGLINE = 'Put one coding agent in charge of the others.';
export const NAME = 'headagent';
export const FULL_MS = 1200;
export const SHORT_MS = 400;
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const HEAD_BRIGHT = '#F5A07E';

// The body of the h, in half-block pixels: 9 columns × 8 pixel rows (pixel rows 4..11).
// The head is a round blob 4 wide over pixel rows 0..2, centred on the 2-wide stem.
const BODY = [
  '.##......',
  '.##......',
  '.##......',
  '.##.###..',
  '.###..##.',
  '.##...##.',
  '.##...##.',
  '.##...##.',
];
const HEAD = ['.##.', '####', '.##.'];
export const MARK_W = 9;
export const MARK_H = 6; // character rows (12 pixel rows)

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const easeOutBounce = (x) => {
  const n = 7.5625; const d = 2.75;
  if (x < 1 / d) return n * x * x;
  if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75;
  if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375;
  return n * (x -= 2.625 / d) * x + 0.984375;
};

/**
 * The mark as MARK_H strings of MARK_W cells. headDy: the head's offset in pixel rows (0 = resting,
 * negative = above, clipped at the top). bodyRows: how many pixel rows of the body show, from the bottom.
 */
export function markLines(T, { headDy = 0, bodyRows = BODY.length, headColor = PALETTE.accent } = {}) {
  const px = Array.from({ length: MARK_H * 2 }, () => Array(MARK_W).fill(null));
  BODY.forEach((row, i) => {
    if (i < BODY.length - bodyRows) return;
    [...row].forEach((c, x) => { if (c === '#') px[4 + i][x] = 'b'; });
  });
  HEAD.forEach((row, i) => {
    const y = i + Math.round(headDy);
    if (y < 0 || y >= px.length) return;
    [...row].forEach((c, x) => { if (c === '#') px[y][x] = 'h'; });
  });
  const paint = (k, s) => (k === 'h' ? T.fg(headColor)(s) : T.cream(s));
  const lines = [];
  for (let r = 0; r < MARK_H; r++) {
    let line = '';
    for (let x = 0; x < MARK_W; x++) {
      const top = px[2 * r][x]; const bot = px[2 * r + 1][x];
      if (top && bot && top === bot) line += paint(top, '█');
      else if (top && bot) line += T.depth ? T.fg(headColor)(T.bg(PALETTE.cream)('▀')) : '█';
      else if (top) line += paint(top, '▀');
      else if (bot) line += paint(bot, '▄');
      else line += ' ';
    }
    lines.push(line);
  }
  return lines;
}

/** When agent i's line appears, and when its result may show (never before it has had a moment to spin). */
const slot = (i) => 640 + 85 * i;
const shownAt = (a, i) => (a.status ? Math.max(slot(i) + 200, a.at ?? 0) : Infinity);

/** Is the intro finished at time t (animation over and every result on screen)? */
export function introDone(t, { first = true, agents = [] } = {}) {
  if (t < (first ? FULL_MS : SHORT_MS)) return false;
  return !first || agents.every((a, i) => t >= shownAt(a, i));
}

function agentLine(T, a, i, t, nameW) {
  if (t < slot(i)) return '';
  const name = T.fg(VENDORS[a.id] || PALETTE.text)(a.label.padEnd(nameW));
  if (t < shownAt(a, i)) return `  ${T.accent(SPIN[Math.floor(t / 80) % SPIN.length])} ${name} ${T.faint('checking in…')}`;
  return `  ${statusLine(T, a, { nameWidth: nameW, width: 400, fix: true })}`;
}

/**
 * One frame of the intro at time t (ms) as an array of lines, each cut to `width` cells.
 * opts: { first, agents: [{ id, label, status?, version?, detail?, fix?, at? }], version, width, T }
 * first: the full intro with live check-ins; otherwise the short one with a one-line roster.
 */
export function frameLines(t, { first = true, agents = [], version = '', width = 80, T = theme('truecolor') } = {}) {
  const dur = first ? FULL_MS : SHORT_MS;
  // The body grows up from the baseline, then the head drops in and bounces, then a brief glow.
  const bodyRows = first ? Math.round(clamp(t / 220) * BODY.length) : BODY.length;
  const dropStart = first ? 180 : 0; const dropLen = first ? 380 : 260;
  const p = clamp((t - dropStart) / dropLen);
  const headDy = t < dropStart ? -9 : -7 * (1 - easeOutBounce(p));
  const glow = p >= 1 && t < dropStart + dropLen + (first ? 160 : 80);
  const mark = markLines(T, { headDy, bodyRows, headColor: glow ? HEAD_BRIGHT : PALETTE.accent });

  // Name, then tagline, typed with a little cursor.
  const nameT = clamp((t - 380) / 170); const tagT = clamp((t - 560) / 420);
  const cursor = T.accent('▌');
  const nameN = first ? Math.round(nameT * NAME.length) : NAME.length;
  const tagN = first ? Math.round(tagT * TAGLINE.length) : t >= 80 ? TAGLINE.length : 0;
  const typingName = first && nameT > 0 && nameT < 1;
  const typingTag = first && tagT > 0 && tagT < 1;
  const nameLine = nameN ? `${T.bold(T.cream(NAME.slice(0, nameN)))}${typingName ? cursor : nameN === NAME.length && version ? `  ${T.muted(version)}` : ''}` : '';
  const tagLine = tagN ? `${T.fg(PALETTE.text)(TAGLINE.slice(0, tagN))}${typingTag ? cursor : ''}` : '';

  const text = ['', '', nameLine, tagLine, '', ''];
  const side = width >= MARK_W + 4 + TAGLINE.length + 1;
  const lines = side
    ? mark.map((m, i) => `  ${m}  ${text[i]}`)
    : [...mark.map((m) => `  ${m}`), `  ${nameLine}`, `  ${tagLine}`];

  lines.push('');
  if (first) {
    const nameW = Math.max(10, ...agents.map((a) => a.label.length)) + 1;
    agents.forEach((a, i) => lines.push(agentLine(T, a, i, t, nameW)));
  } else {
    const roster = agents.filter((a) => a.status !== 'missing');
    const show = t >= dur * 0.45 && roster.length;
    lines.push(show ? `  ${T.faint('your agents')}  ${roster.map((a) => {
      const s = STATUS[a.status];
      return `${s ? T[s.color](s.mark) : T.faint('·')} ${T.fg(VENDORS[a.id] || PALETTE.text)(a.label)}`;
    }).join('   ')}` : '');
  }
  return lines.map((l) => cut(l, width));
}

export const frame = (t, opts) => frameLines(t, opts).join('\n');

/** The one-line header used when there is no animation. */
export function staticHeader(T, version = '') {
  return `${T.depth ? T.pill(NAME) : NAME}${version ? ` ${T.muted(version)}` : ''}  ${T.bold(TAGLINE)}`;
}

/** Should the intro animate here? */
export function canAnimate({ env = process.env, out = process.stdout, inp = process.stdin } = {}) {
  if (env.HEADAGENT_NO_ANIMATION && env.HEADAGENT_NO_ANIMATION !== '0') return false;
  if (env.NO_COLOR || env.CI || env.TERM === 'dumb') return false;
  return Boolean(out?.isTTY && inp?.isTTY && inp.setRawMode);
}

/**
 * Play the intro. first: the full one, scanning agents with check(onResult) → Promise<results>.
 * Otherwise roster: [{ id, label, status }] shown on one line. Resolves { results, skipped, animated }.
 * The cursor and raw mode are always given back, also on Ctrl+C (rejects with Cancelled) and exit.
 */
export async function playIntro({ first = true, check, onCancel, roster = [], agents = [], version = '', env = process.env, out = process.stdout, inp = process.stdin, now = () => Date.now() } = {}) {
  const live = agents.map((a) => ({ ...a }));
  const t0 = now();
  const results = first && check
    ? check((r, i) => { live[i] = { ...live[i], ...r, at: now() - t0 }; })
    : Promise.resolve(null);

  const T = theme(true);
  const rowsNeeded = MARK_H + 4 + (first ? live.length : 1);
  if (!canAnimate({ env, out, inp }) || !T.depth || (out.rows && out.rows < rowsNeeded) || (out.columns && out.columns < 30)) {
    const S = theme(env.NO_COLOR || !out.isTTY ? false : true);
    out.write(`${staticHeader(S, version)}\n`);
    if (!first) return { results: null, skipped: false, animated: false };
    out.write(`${S.muted('Checking the agent CLIs on this machine…')}\n`);
    const rs = await results;
    const nameWidth = Math.max(10, ...rs.map((r) => r.label.length)) + 1;
    for (const r of rs) out.write(`  ${statusLine(S, r, { nameWidth, width: Math.max(40, (out.columns || 100) - 3), fix: true })}\n`);
    return { results: rs, skipped: false, animated: false };
  }

  return new Promise((resolve, reject) => {
    let skipped = false; let shift = 0; let drawn = 0; let timer; let ended = false;
    const opts = () => ({ first, version, width: Math.max(20, (out.columns || 80) - 1), T, agents: first ? live : roster });
    const restore = () => {
      if (ended) return; ended = true;
      clearInterval(timer);
      inp.off('data', onKey);
      try { inp.setRawMode(false); } catch { /* closed */ }
      inp.pause();
      out.write('\x1b[?25h');
      process.off('exit', restore);
    };
    const draw = (t) => {
      const lines = frameLines(t, opts());
      out.write(`${drawn ? `\x1b[${drawn}A\r` : ''}${lines.map((l) => `\x1b[2K${l}`).join('\n')}\n`);
      drawn = lines.length;
    };
    const tick = () => {
      const t = now() - t0 + shift;
      draw(t);
      // Hard stop: a check that never answers can't hold the screen (each has its own timeout too).
      if (introDone(t, { first, agents: live }) || now() - t0 > 8000) {
        restore();
        results.then((rs) => resolve({ results: rs, skipped, animated: true }), reject);
      }
    };
    const onKey = (buf) => {
      const key = String(buf);
      if (key === '\u0003') { restore(); onCancel?.(); reject(new Cancelled()); return; }
      if (!skipped) {
        skipped = true;
        // Jump to the end of the animation; results still arriving keep their spinner until they land.
        shift = Math.max(shift, (first ? FULL_MS : SHORT_MS) + 600 - (now() - t0));
        tick();
      }
    };
    process.on('exit', restore);
    inp.setRawMode(true); inp.resume(); inp.on('data', onKey);
    out.write('\x1b[?25l');
    timer = setInterval(tick, 33);
    tick();
  });
}
