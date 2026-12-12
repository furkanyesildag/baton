// One look for every screen headagent draws: colors, panels, pills and the key bar.
// 24-bit color where the terminal says it has it, 256 colors otherwise, none with NO_COLOR.
// The logo's orange is the brand and stays. Everything around it comes from a look you pick
// (onboarding, Settings): a color theme for the accent and the panel borders, and a line style.
// Some themes draw the active panel's border as a glow that starts in the logo's orange and fades
// into the theme's own color, so every theme still grows out of the logo.

const ESC = '\x1b[';

/** The logo's head. Fixed: themes never change it. */
export const BRAND = '#E0714F';

export const PALETTE = {
  brand: BRAND,
  accent: '#E0714F', // keys, picks, highlights: set by the theme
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

/**
 * Color themes. accent: keys, highlights and the pick; border: idle panels; active: the panel you
 * are in, one color or [from, to] for a glow along its border (top-left → bottom-right).
 */
export const THEMES = {
  graphite: { label: 'Graphite', note: 'calm grey panels, the orange only as a spark', accent: '#E8956F', border: '#3A3F4B', active: '#7F8899', select: '#2A2F3A' },
  ember: { label: 'Ember', note: 'the logo\'s orange, everywhere', accent: '#E0714F', border: '#3B4252', active: '#E0714F', select: '#2A303C' },
  dusk: { label: 'Dusk', note: 'the logo\'s orange fading into violet', accent: '#B79BF2', border: '#393752', active: ['#E0714F', '#8E73E6'], select: '#2B2740' },
  tide: { label: 'Tide', note: 'an orange sunrise over a teal sea', accent: '#5FC9C2', border: '#2E4347', active: ['#E0714F', '#3FAFC4'], select: '#203236' },
  moss: { label: 'Moss', note: 'forest green with a warm edge', accent: '#93C572', border: '#36443A', active: ['#E39A4F', '#6FAE62'], select: '#243029' },
  sakura: { label: 'Sakura', note: 'soft pink, a peach glow', accent: '#F29DBB', border: '#4A3944', active: ['#F2A07A', '#E284AE'], select: '#352A32' },
  mono: { label: 'Mono', note: 'black and white; only the logo keeps its color', accent: '#E5E9F0', border: '#3E434D', active: '#A3ACBA', select: '#2B2F37' },
};

/** Line styles for every panel. */
export const LINES = {
  round: { label: 'Thin, rounded', tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' },
  sharp: { label: 'Thin, square', tl: '┌', tr: '┐', bl: '└', br: '┘', h: '─', v: '│' },
  heavy: { label: 'Thick', tl: '┏', tr: '┓', bl: '┗', br: '┛', h: '━', v: '┃' },
  double: { label: 'Double', tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║' },
  dashed: { label: 'Dashed', tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '┄', v: '┆' },
  ascii: { label: 'ASCII', tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|' },
};

export const DEFAULT_LOOK = { theme: 'graphite', lines: 'round' };
let LOOK = { ...DEFAULT_LOOK };

/** The look in use: { theme, lines }. */
export const currentLook = () => ({ ...LOOK });

/**
 * Use a look for everything drawn from now on (call it once at startup with the saved one).
 * HEADAGENT_THEME and HEADAGENT_LINES override it.
 */
export function applyLook(look = {}, env = process.env) {
  const next = { ...DEFAULT_LOOK, ...look };
  if (env.HEADAGENT_THEME) next.theme = env.HEADAGENT_THEME;
  if (env.HEADAGENT_LINES) next.lines = env.HEADAGENT_LINES;
  if (!THEMES[next.theme]) next.theme = DEFAULT_LOOK.theme;
  if (!LINES[next.lines]) next.lines = DEFAULT_LOOK.lines;
  LOOK = next;
  const th = THEMES[next.theme];
  Object.assign(PALETTE, { accent: th.accent, border: th.border, select: th.select });
  return currentLook();
}

/** Mix two #rrggbb colors: t = 0 → a, 1 → b. */
export function mix(a, b, t) {
  const x = hex(a); const y = hex(b);
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * Math.max(0, Math.min(1, t))).toString(16).padStart(2, '0')).join('')}`;
}

export const VENDORS = {
  claude: '#D97757',
  codex: '#5FBF8F',
  gemini: '#6CA0F0',
  antigravity: '#A98BF0',
  opencode: '#D7AF87',
  copilot: '#9AA6B2',
  grok: '#E8E8E8',
  qwen: '#7B6CF6',
  kiro: '#9046FF',
  cline: '#5EC4E0',
  goose: '#F2C14E',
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
export function theme(depth = true, look = LOOK) {
  const d = depth === true ? colorDepth() || '256' : depth || null;
  const th = THEMES[look.theme] || THEMES[DEFAULT_LOOK.theme];
  const code = (h, bg) => (d === 'truecolor' ? `${bg ? 48 : 38};2;${hex(h).join(';')}` : `${bg ? 48 : 38};5;${to256(h)}`);
  const wrap = (open, close) => (s) => (d ? `${ESC}${open}m${s}${ESC}${close}m` : String(s));
  const fg = (h) => wrap(code(h), 39);
  const bg = (h) => wrap(code(h, true), 49);
  const t = {
    depth: d,
    fg, bg,
    bold: wrap(1, 22), dim: wrap(2, 22), italic: wrap(3, 23), under: wrap(4, 24),
    look: { ...look }, lines: LINES[look.lines] || LINES.round,
    brand: fg(BRAND),
    accent: fg(th.accent), cream: fg(PALETTE.cream), muted: fg(PALETTE.muted), faint: fg(PALETTE.faint), border: fg(th.border),
    /** Paint border characters s that start at column x of row y in a w×h panel. */
    edge: (s, x, y, w, h, active) => {
      if (!d) return s;
      const c = active ? th.active : th.border;
      if (!Array.isArray(c)) return fg(c)(s);
      // A glow: each character's color by its place on the diagonal from the top-left corner.
      let out = '';
      let i = 0;
      for (const ch of s) { out += fg(mix(c[0], c[1], ((x + i) / Math.max(1, w - 1) + y / Math.max(1, h - 1)) / 2))(ch); i++; }
      return out;
    },
    green: fg(PALETTE.green), yellow: fg(PALETTE.yellow), red: fg(PALETTE.red), magenta: fg(PALETTE.magenta), cyan: fg(PALETTE.cyan), blue: fg(PALETTE.blue),
    vendor: (agent, s) => fg(VENDORS[agent] || PALETTE.text)(s),
    /** A short label on a colored background: ` RUNNING `. */
    pill: (s, color = th.accent) => (d ? `${ESC}${code(color, true)}m${ESC}${d === 'truecolor' ? '38;2;22;24;30' : '38;5;234'}m${ESC}1m ${s} ${ESC}22;39;49m` : `[${s}]`),
    select: bg(th.select),
    selectOpen: d ? `${ESC}${code(th.select, true)}m` : '',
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
  const L = T.lines || LINES.round;
  const rows = height ? Math.max(0, height - 2) : lines.length;
  const H = rows + 2;
  const e = (s, x, y) => (T.edge ? T.edge(s, x, y, width, H, active) : s);
  const tail = right ? ` ${cut(right, Math.max(0, Math.floor(width / 2)))} ` : '';
  const head = title ? ` ${cut(title, Math.max(1, width - 8 - vlen(tail)))} ` : ''; // long titles are cut, the corner stays
  const fill = Math.max(0, width - 2 - vlen(head) - vlen(tail) - 1);
  const x1 = 2 + vlen(head); const x2 = x1 + fill + vlen(tail);
  const top = `${e(L.tl + L.h, 0, 0)}${head}${e(L.h.repeat(fill), x1, 0)}${tail}${e(L.tr, x2, 0)}`;
  const body = [];
  for (let i = 0; i < rows; i++) {
    const l = lines[i] ?? '';
    const content = pad(l, inner);
    const picked = T.depth ? T.select(` ${content.replace(/\x1b\[0m/g, `\x1b[0m${T.selectOpen}`)} `) : `▸${content} `; // no color: an arrow marks the pick
    body.push(`${e(L.v, 0, i + 1)}${i === selectRow ? picked : ` ${content} `}${e(L.v, width - 1, i + 1)}`);
  }
  return [cut(top, width), ...body, e(`${L.bl}${L.h.repeat(Math.max(0, width - 2))}${L.br}`, 0, H - 1)];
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
