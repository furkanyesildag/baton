// Tiny interactive prompts for the terminal, zero dependencies: a line of text, a yes/no, and a
// list you move through with the arrow keys (space to tick in a multi-select, Enter to accept).
// Without a TTY they fall back to plain numbered input, so they also work in pipes and tests.

import { createInterface } from 'node:readline';
import { theme } from './theme.js';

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
 * Pick one item (or several with multi). items: [{ label, hint?, value }].
 * Returns the value (or an array of values for multi).
 */
export async function select(title, items, { multi = false, initial = 0, picked = [], inp = process.stdin, out = process.stdout } = {}) {
  if (!items.length) throw new Error(`Nothing to choose for: ${title}`);
  if (!tty(inp, out)) return selectPlain(title, items, { multi, initial, inp, out });
  let state = { index: Math.min(initial, items.length - 1), picked: new Set(picked), multi, count: items.length };
  const help = multi ? '↑↓ move · space pick · a all · ⏎ done' : '↑↓ move · ⏎ choose';
  let drawn = 0;
  const rows = Math.max(5, Math.min(12, (out.rows || 24) - 6));
  const draw = () => {
    if (drawn) out.write(`${ESC}${drawn}A`);
    const top = Math.max(0, Math.min(state.index - Math.floor(rows / 2), items.length - rows));
    const view = items.length > rows ? items.slice(top, top + rows) : items;
    const more = items.length > rows ? C.dim(`  ${top > 0 ? '↑ ' : '  '}${items.length - top - view.length > 0 ? '↓ ' : '  '}${items.length} in all`) : '';
    const width = Math.min(out.columns || 80, 100);
    const lines = [`${C.bold(title)}  ${C.faint(help)}`, ...view.map((it, j) => {
      const i = items.length > rows ? top + j : j;
      const cur = i === state.index;
      const mark = multi ? (state.picked.has(i) ? C.green('◉') : C.faint('○')) : '';
      const text = `${cur ? C.accent('❯') : ' '} ${mark ? `${mark} ` : ''}${cur ? C.bold(it.label) : it.label}${it.hint ? `  ${C.dim(it.hint)}` : ''}`;
      if (!cur || !T.depth) return ` ${text}`;
      const len = [...text.replace(/\x1b\[[0-9;]*m/g, '')].length;
      return T.select(` ${text.replace(/\x1b\[0m/g, `\x1b[0m${T.selectOpen}`)}${' '.repeat(Math.max(0, width - len - 2))}`);
    }), ...(more ? [more] : [])];
    out.write(lines.map((l) => `${ESC}2K${l}`).join('\n') + '\n');
    drawn = lines.length;
  };
  return new Promise((resolve, reject) => {
    inp.setRawMode(true); inp.resume(); out.write(`${ESC}?25l`);
    const finish = (fn) => { inp.off('data', onKey); inp.setRawMode(false); inp.pause(); out.write(`${ESC}?25h`); fn(); };
    const onKey = (buf) => {
      state = selectKey(state, String(buf));
      if (state.cancel) return finish(() => reject(new Cancelled()));
      if (state.done) {
        const chosen = multi ? [...state.picked].sort((a, b) => a - b).map((i) => items[i]) : [items[state.index]];
        if (drawn) out.write(`${ESC}${drawn}A${ESC}J`);
        out.write(`${C.bold(title)}  ${C.accent(chosen.map((c) => c.label).join(', '))}\n`);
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
