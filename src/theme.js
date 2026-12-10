// One look for every screen headagent draws: colors, panels, pills and the key bar.
// 24-bit color where the terminal says it has it, 256 colors otherwise, none with NO_COLOR.
// The palette matches the logo and the site: a warm orange accent on calm neutrals.

const ESC = '\x1b[';

export const PALETTE = {
  accent: '#E0714F', // the logo's head
  cream: '#F5F2EA', // the logo's h
  text: '#D8DEE9',
  muted: '#7C8494',
  faint: '#4C5361',
  border: '#3B4252',
  select: '#2A303C',
  green: '#8FBF6F',
  yellow: '#D9B45A',
  red: '#E06C75',
  magenta: '#C99BD8',
  cyan: '#67C7D6',
  blue: '#6CA0F0',
};

export const VENDORS = {
  claude: '#D97757',
  codex: '#5FBF8F',
  gemini: '#6CA0F0',
  antigravity: '#A98BF0',
  opencode: '#D7AF87',
};

/** 'truecolor' | '256' | null for this process (NO_COLOR and dumb terminals turn color off). */
export function colorDepth(env = process.env, stream = process.stdout) {
  if (env.NO_COLOR || env.TERM === 'dumb') return null;
  if (env.FORCE_COLOR === '0') return null;
  if (/truecolor|24bit/i.test(env.COLORTERM || '') || /^(iTerm|WezTerm|vscode|ghostty)/i.test(env.TERM_PROGRAM || '') || env.WT_SESSION) return 'truecolor';
  if (!stream?.isTTY && !env.FORCE_COLOR) return null;
  return '256';
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Nearest xterm-256 color index for an #rrggbb color. */
export function to256(h) {
  const [r, g, b] = hex(h);
  const lv = [0, 95, 135, 175, 215, 255];
  const near = (v) => lv.reduce((bi, x, i) => (Math.abs(x - v) < Math.abs(lv[bi] - v) ? i : bi), 0);
  const ci = 16 + 36 * near(r) + 6 * near(g) + near(b);
  const cube = [lv[near(r)], lv[near(g)], lv[near(b)]];
  const avg = Math.round((r + g + b) / 3);
  const gi = Math.max(0, Math.min(23, Math.round((avg - 8) / 10)));
  const gray = 8 + 10 * gi;
  const dist = (a) => (a[0] - r) ** 2 + (a[1] - g) ** 2 + (a[2] - b) ** 2;
  return dist([gray, gray, gray]) < dist(cube) ? 232 + gi : ci;
}

/**
 * Paint functions for a color depth. depth: true (detect) | false | 'truecolor' | '256'.
 * Every function returns a string that resets what it set, so pieces can be nested and cut.
 */
export function theme(depth = true) {
  const d = depth === true ? colorDepth() || '256' : depth || null;
  const code = (h, bg) => (d === 'truecolor' ? `${bg ? 48 : 38};2;${hex(h).join(';')}` : `${bg ? 48 : 38};5;${to256(h)}`);
  const wrap = (open, close) => (s) => (d ? `${ESC}${open}m${s}${ESC}${close}m` : String(s));
  const fg = (h) => wrap(code(h), 39);
  const bg = (h) => wrap(code(h, true), 49);
  const t = {
    depth: d,
    fg, bg,
    bold: wrap(1, 22), dim: wrap(2, 22), italic: wrap(3, 23), under: wrap(4, 24),
    accent: fg(PALETTE.accent), cream: fg(PALETTE.cream), muted: fg(PALETTE.muted), faint: fg(PALETTE.faint), border: fg(PALETTE.border),
    green: fg(PALETTE.green), yellow: fg(PALETTE.yellow), red: fg(PALETTE.red), magenta: fg(PALETTE.magenta), cyan: fg(PALETTE.cyan), blue: fg(PALETTE.blue),
    vendor: (agent, s) => fg(VENDORS[agent] || PALETTE.text)(s),
    /** A short label on a colored background: ` RUNNING `. */
    pill: (s, color = PALETTE.accent) => (d ? `${ESC}${code(color, true)}m${ESC}${d === 'truecolor' ? '38;2;22;24;30' : '38;5;234'}m${ESC}1m ${s} ${ESC}22;39;49m` : `[${s}]`),
    select: bg(PALETTE.select),
    selectOpen: d ? `${ESC}${code(PALETTE.select, true)}m` : '',
  };
  return t;
}

// ---- width-aware helpers (escape codes don't count)

export const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
export const vlen = (s) => [...stripAnsi(s)].length;

/** Cut to w visible chars (… at the end), keeping escape codes intact. */
export function cut(s, w) {
  if (w <= 0) return '';
  if (vlen(s) <= w) return s;
  let out = ''; let n = 0;
  const styled = String(s).includes('\x1b[');
  for (const part of String(s).split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
    if (part.startsWith('\x1b[')) { out += part; continue; }
    for (const ch of part) { if (n >= w - 1) return `${out}…${styled ? `${ESC}0m` : ''}`; out += ch; n++; }
  }
  return out;
}
export const pad = (s, w) => { const c = cut(s, w); return c + ' '.repeat(Math.max(0, w - vlen(c))); };
export const padLeft = (s, w) => { const c = cut(s, w); return ' '.repeat(Math.max(0, w - vlen(c))) + c; };

/**
 * A rounded panel: ╭─ Title ── right ─╮ … ╰───╯. lines are cut/padded to the inner width;
 * with height, the panel is exactly that many rows. selectRow marks one row with a highlight.
 */
export function box(T, { title = '', right = '', lines = [], width, height, active = false, selectRow = -1 }) {
  const inner = Math.max(4, width - 4);
  const bc = active ? T.accent : T.border;
  const tail = right ? ` ${cut(right, Math.max(0, Math.floor(width / 2)))} ` : '';
  const head = title ? ` ${cut(title, Math.max(1, width - 8 - vlen(tail)))} ` : ''; // long titles are cut, the corner stays
  const fill = Math.max(0, width - 2 - vlen(head) - vlen(tail) - 1);
  const top = `${bc('╭─')}${head}${bc('─'.repeat(fill))}${tail}${bc('╮')}`;
  const rows = height ? Math.max(0, height - 2) : lines.length;
  const body = [];
  for (let i = 0; i < rows; i++) {
    const l = lines[i] ?? '';
    const content = pad(l, inner);
    const picked = T.depth ? T.select(` ${content.replace(/\x1b\[0m/g, `\x1b[0m${T.selectOpen}`)} `) : `▸${content} `; // no color: an arrow marks the pick
    body.push(`${bc('│')}${i === selectRow ? picked : ` ${content} `}${bc('│')}`);
  }
  return [cut(top, width), ...body, `${bc('╰')}${bc('─'.repeat(Math.max(0, width - 2)))}${bc('╯')}`];
}

/** Put two columns of lines side by side. */
export function columns(left, right, leftW, gap = 1) {
  const n = Math.max(left.length, right.length);
  const out = [];
  for (let i = 0; i < n; i++) out.push(pad(left[i] ?? '', leftW) + ' '.repeat(gap) + (right[i] ?? ''));
  return out;
}

/** The bottom key bar: keys in the accent, what they do muted, separated by dots. */
export function keyBar(T, keys, right = '', width = 100) {
  const left = keys.map(([k, what]) => `${T.accent(T.bold(k))} ${T.muted(what)}`).join(T.faint('  ·  '));
  const space = width - vlen(left) - vlen(right) - 2;
  return space > 0 ? ` ${left}${' '.repeat(space)}${right} ` : ` ${cut(left, width - 2)}`;
}
