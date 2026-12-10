// Tiny interactive prompts for the terminal, zero dependencies: a line of text, a yes/no, and a
// list you move through with the arrow keys (space to tick in a multi-select, Enter to accept).
// Without a TTY they fall back to plain numbered input, so they also work in pipes and tests.

import { createInterface } from 'node:readline';
import { cut, theme, vlen } from './theme.js';

const ESC = '\x1b[';
const tty = (input, out) => Boolean(input?.isTTY && out?.isTTY && input.setRawMode);
const T = theme(process.env.NO_COLOR ? false : true);
export const C = { bold: T.bold, dim: T.muted, faint: T.faint, cyan: T.accent, accent: T.accent, green: T.green, yellow: T.yellow, magenta: T.magenta, red: T.red, T };

export class Cancelled extends Error {
  constructor() { super('Cancelled.'); this.cancelled = true; }
}

/** Read one line (the default when the line is empty). */
export function input(question, { def = '', inp = process.stdin, out = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: inp, output: out, terminal: tty(inp, out) });
    let answered = false;
    rl.on('SIGINT', () => { rl.close(); reject(new Cancelled()); });
    rl.on('close', () => { if (!answered) reject(new Cancelled()); });
    rl.question(question, (a) => { answered = true; rl.close(); resolve(a.trim() === '' ? def : a.trim()); });
  });
}

export async function confirm(question, { def = true, ...io } = {}) {
  const nl = question.startsWith('\n') ? '\n' : '';
  const a = (await input(`${nl}${C.accent('?')} ${C.bold(question.replace(/^\n/, ''))} ${C.faint(def ? 'Y/n' : 'y/N')} `, { def: def ? 'y' : 'n', ...io })).toLowerCase();
  return ['y', 'yes', 'e', 'evet'].includes(a);
}

/**
 * Pure key handling for select(): returns the next state, or { done, cancel }.
 * state: { index, picked: Set, multi, count }
 */
export function selectKey(state, key) {
  const s = { ...state, picked: new Set(state.picked) };
  if (key === '\u0003' || key === '\u001b' || key === 'q') return { ...s, cancel: true };
  if (key === '\u001b[A' || key === 'k') s.index = (s.index - 1 + s.count) % s.count;
  else if (key === '\u001b[B' || key === 'j') s.index = (s.index + 1) % s.count;
  else if (key === ' ' && s.multi) { if (s.picked.has(s.index)) s.picked.delete(s.index); else s.picked.add(s.index); }
  else if (key === 'a' && s.multi) s.picked = s.picked.size === s.count ? new Set() : new Set([...Array(s.count).keys()]);
  else if (key === '\r' || key === '\n') {
    if (s.multi && !s.picked.size) s.picked.add(s.index);
    return { ...s, done: true };
  }
  return s;
}

/**
 * The lines select() draws for a state: the title (one line per row it has), the visible window of
 * items and a "more" line. Pure, for tests. Every line is cut to `width` cells, and the window is
 * sized so that all of it fits in `height` rows: a line that wrapped, or a list taller than the
 * terminal, would break the cursor-up redraw and make the text crawl on every keypress.
 */
export function selectLines(title, items, state, { width = 79, height = 24, multi = false, help = '' } = {}) {
  const head = String(title).split('\n');
  head[head.length - 1] = `${C.bold(head[head.length - 1])}${help ? `  ${C.faint(help)}` : ''}`;
  const room = Math.max(1, height - head.length - 2); // title rows, the "more" line, the cursor's row
  const rows = Math.min(items.length, 12, room);
  const scroll = items.length > rows;
  const top = scroll ? Math.max(0, Math.min(state.index - Math.floor(rows / 2), items.length - rows)) : 0;
  const view = items.slice(top, top + rows);
  const more = scroll ? C.dim(`  ${top > 0 ? '↑ ' : '  '}${items.length - top - view.length > 0 ? '↓ ' : '  '}${items.length} in all`) : '';
  const lines = [...head, ...view.map((it, j) => {
    const i = top + j;
    const cur = i === state.index;
    const mark = multi ? (state.picked.has(i) ? C.green('◉') : C.faint('○')) : '';
    const text = cut(` ${cur ? C.accent('❯') : ' '} ${mark ? `${mark} ` : ''}${cur ? C.bold(it.label) : it.label}${it.hint ? `  ${C.dim(it.hint)}` : ''}`, width);
    if (!cur || !T.depth) return text;
    return T.select(`${text.replace(/\x1b\[0m/g, `\x1b[0m${T.selectOpen}`)}${' '.repeat(Math.max(0, width - vlen(text)))}`);
  }), ...(more ? [more] : [])];
  return lines.map((l) => cut(l, width));
}

/** Rows these lines take on a terminal `cols` wide (a line longer than that wraps). */
const rowsOf = (lines, cols) => lines.reduce((n, l) => n + Math.max(1, Math.ceil(vlen(l) / Math.max(1, cols))), 0);

/**
 * Pick one item (or several with multi). items: [{ label, hint?, value }].
 * Returns the value (or an array of values for multi).
 */
export async function select(title, items, { multi = false, initial = 0, picked = [], inp = process.stdin, out = process.stdout } = {}) {
  if (!items.length) throw new Error(`Nothing to choose for: ${title}`);
  if (!tty(inp, out)) return selectPlain(title, items, { multi, initial, inp, out });
  let state = { index: Math.min(initial, items.length - 1), picked: new Set(picked), multi, count: items.length };
  const help = multi ? '↑↓ move · space pick · a all · ⏎ done' : '↑↓ move · ⏎ choose';
  let prev = [];
  const size = () => ({ width: Math.max(10, (out.columns || 80) - 1), height: Math.max(3, out.rows || 24) });
  const up = (cols) => { const n = rowsOf(prev, cols); return n ? `\r${ESC}${n}A` : ''; };
  const draw = () => {
    const { width, height } = size();
    const lines = selectLines(title, items, state, { width, height, multi, help });
    out.write(`${up(width + 1)}${ESC}J${lines.join('\n')}\n`);
    prev = lines;
  };
  return new Promise((resolve, reject) => {
    const onResize = () => draw();
    const restore = () => { out.write(`${ESC}?25h`); };
    inp.setRawMode(true); inp.resume(); out.write(`${ESC}?25l`);
    process.on('exit', restore);
    out.on?.('resize', onResize);
    const finish = (fn) => { inp.off('data', onKey); out.off?.('resize', onResize); process.off('exit', restore); inp.setRawMode(false); inp.pause(); restore(); fn(); };
    const onKey = (buf) => {
      // Keys that arrive together (auto-repeat, a slow terminal) are handled one by one.
      for (const key of String(buf).match(/\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Za-z]|[\s\S]/g) || []) {
        state = selectKey(state, key === '\x1bOA' ? '\x1b[A' : key === '\x1bOB' ? '\x1b[B' : key);
        if (state.cancel || state.done) break;
      }
      if (state.cancel) return finish(() => reject(new Cancelled()));
      if (state.done) {
        const chosen = multi ? [...state.picked].sort((a, b) => a - b).map((i) => items[i]) : [items[state.index]];
        const { width } = size();
        out.write(`${up(width + 1)}${ESC}J`);
        const head = String(title).split('\n'); const last = head.pop();
        out.write(`${head.map((l) => `${cut(l, width)}\n`).join('')}${cut(`${C.bold(last)}  ${C.accent(chosen.map((c) => c.label).join(', '))}`, width)}\n`);
        return finish(() => resolve(multi ? chosen.map((c) => c.value) : chosen[0].value));
      }
      draw();
    };
    draw();
    inp.on('data', onKey);
  });
}

async function selectPlain(title, items, { multi, initial, inp, out }) {
  out.write(`${title}\n${items.map((it, i) => `  ${i + 1}) ${it.label}${it.hint ? `  (${it.hint})` : ''}`).join('\n')}\n`);
  const a = await input(multi ? 'Numbers, comma-separated: ' : `Number [${initial + 1}]: `, { def: String(initial + 1), inp, out });
  const idx = a.split(/[\s,]+/).map((x) => Number(x) - 1).filter((i) => Number.isInteger(i) && i >= 0 && i < items.length);
  if (!idx.length) throw new Error(`"${a}" is not one of the numbers.`);
  return multi ? [...new Set(idx)].map((i) => items[i].value) : items[idx[0]].value;
}
