#!/usr/bin/env node
// Render `headagent top` frames as an animated SVG (for the README / site).
//
//   node scripts/tui-svg.mjs --demo > docs/assets/team-demo.svg
//   node scripts/tui-svg.mjs --root /path/to/repo --run <runId> > docs/assets/team-real.svg
//
// The last frame is visible by default, so static renderers (social cards, image previews,
// LLM vision) show the finished org chart; SMIL-capable viewers play the run.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { demoRun, loadTimeline, renderDashboard } from '../src/tui.js';

const readRunFile = (snap, name) => { try { return readFileSync(join(snap.root, '.headagent', 'runs', snap.run.id, name), 'utf8'); } catch { return null; } };

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const COLS = Number(args.cols || 112);
let ROWS = Number(args.rows || 34);

// ---- frames: [{ text, ms }]
let frames = [];
if (args.demo) {
  const demo = demoRun({ start: Date.parse('2026-12-09T10:00:00Z') });
  const t0 = Date.parse('2026-12-09T10:00:00Z');
  const times = [0, 2, 4, 5, 6, 9, 13, 16, 19, 21, 23, 26, 28, 31, 33, 35, 37, 39, 41, 43, 46, 50, 53, 57];
  frames = times.map((s, i) => ({
    text: renderDashboard(demo.at(s * 1000), { width: COLS, height: ROWS, color: 'truecolor', now: t0 + s * 1000, frame: i, interactive: true, selected: s >= 33 && s < 41 ? 11 : -1 }),
    ms: i === times.length - 1 ? 6000 : Math.max(500, ((times[i + 1] ?? s) - s) * 450),
  }));
} else if (args.run) {
  const tl = loadTimeline(args.root || process.cwd(), args.run);
  // Keep frames where something visible changed; compress time (max 1.4s per gap).
  let prev = '';
  for (let i = 0; i < tl.length; i++) {
    const f = tl[i];
    if (i + 1 < tl.length && tl[i + 1].t - f.t < 40) continue; // transient state, superseded within ms
    const text = renderDashboard(f.snap, { width: COLS, height: ROWS, color: 'truecolor', now: f.t, frame: i, interactive: true, readLog: (n) => readRunFile(f.snap, n) });
    const key = text.replace(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g, '').replace(/\d+:\d\d/g, '');
    if (key === prev && i !== tl.length - 1) continue;
    prev = key;
    frames.push({ text, t: f.t });
  }
  frames = frames.map((f, i) => ({ text: f.text, ms: i === frames.length - 1 ? 6000 : Math.min(1400, Math.max(450, (frames[i + 1].t - f.t) / 40)) }));
} else {
  console.error('Usage: tui-svg.mjs --demo | --run <runId> [--root dir] [--cols 112] [--rows 34]');
  process.exit(2);
}

// Size the terminal to the tallest frame.
ROWS = Math.min(ROWS, Math.max(...frames.map((f) => f.text.split('\n').length)));

// ---- ANSI → styled runs
const BASIC = { 30: '#1e293b', 31: '#f87171', 32: '#4ade80', 33: '#facc15', 34: '#60a5fa', 35: '#e879f9', 36: '#22d3ee', 37: '#e2e8f0' };
function xterm(n) {
  if (n < 16) return ['#000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#fff'][n];
  if (n >= 232) { const v = 8 + 10 * (n - 232); return `rgb(${v},${v},${v})`; }
  const i = n - 16; const lv = [0, 95, 135, 175, 215, 255];
  return `rgb(${lv[Math.floor(i / 36)]},${lv[Math.floor(i / 6) % 6]},${lv[i % 6]})`;
}

function parseLine(line) {
  const runs = [];
  const reset = () => ({ fg: null, bg: null, bold: false, dim: false, inv: false });
  let st = reset();
  let col = 0;
  for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
    if (!part) continue;
    const m = part.match(/^\x1b\[([0-9;]*)m$/);
    if (m) {
      const codes = m[1].split(';').map(Number);
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (c === 0 || Number.isNaN(c)) st = reset();
        else if (c === 1) st = { ...st, bold: true };
        else if (c === 2) st = { ...st, dim: true };
        else if (c === 22) st = { ...st, bold: false, dim: false };
        else if (c === 7) st = { ...st, inv: true };
        else if (c === 27) st = { ...st, inv: false };
        else if (c === 39) st = { ...st, fg: null };
        else if (c === 49) st = { ...st, bg: null };
        else if (BASIC[c]) st = { ...st, fg: BASIC[c] };
        else if ((c === 38 || c === 48) && codes[i + 1] === 5) { st = { ...st, [c === 38 ? 'fg' : 'bg']: xterm(codes[i + 2]) }; i += 2; }
        else if ((c === 38 || c === 48) && codes[i + 1] === 2) { st = { ...st, [c === 38 ? 'fg' : 'bg']: `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})` }; i += 4; }
      }
      continue;
    }
    const chars = [...part];
    runs.push({ col, text: part, len: chars.length, ...st });
    col += chars.length;
  }
  return runs;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const CW = 8.4; const LH = 17; const PADX = 18; const TOP = 44;
const W = Math.round(COLS * CW + PADX * 2);
const H = TOP + ROWS * LH + 16;

function frameSvg(text) {
  const out = [];
  text.split('\n').slice(0, ROWS).forEach((line, r) => {
    const y = TOP + r * LH + 13;
    for (const run of parseLine(line)) {
      const x = (PADX + run.col * CW).toFixed(1);
      if (run.bg) out.push(`<rect x="${x}" y="${y - 13}" width="${(run.len * CW + 0.6).toFixed(1)}" height="${LH}" fill="${run.bg}"/>`);
      if (!run.text.trim() && !run.inv) continue;
      if (run.inv) {
        out.push(`<rect x="${x}" y="${y - 13}" width="${(run.len * CW).toFixed(1)}" height="17" rx="3" fill="${run.fg || '#e2e8f0'}"/>`);
        out.push(`<text x="${x}" y="${y}" fill="#0b1020" font-weight="700" xml:space="preserve">${esc(run.text)}</text>`);
        continue;
      }
      const attrs = [`x="${x}"`, `y="${y}"`, `fill="${run.fg || '#d8dee9'}"`];
      if (run.bold) attrs.push('font-weight="700"');
      if (run.dim) attrs.push('opacity="0.55"');
      out.push(`<text ${attrs.join(' ')} xml:space="preserve">${esc(run.text)}</text>`);
    }
  });
  return out.join('');
}

const total = frames.reduce((a, f) => a + f.ms, 0);
let acc = 0;
const groups = frames.map((f, i) => {
  const a = acc / total; acc += f.ms; const b = acc / total;
  const isLast = i === frames.length - 1;
  // Discrete visibility window [a, b). keyTimes must start at 0; with calcMode=discrete the last may be < 1.
  const r = (k) => +k.toFixed(5);
  const [fixedKT, fixedV] = a === 0 ? [[0, r(b)], ['1', '0']] : isLast ? [[0, r(a)], ['0', '1']] : [[0, r(a), r(b)], ['0', '1', '0']];
  return `<g opacity="${isLast ? 1 : 0}"><animate attributeName="opacity" calcMode="discrete" dur="${(total / 1000).toFixed(2)}s" repeatCount="indefinite" keyTimes="${fixedKT.join(';')}" values="${fixedV.join(';')}"/>${frameSvg(f.text)}</g>`;
});

process.stdout.write(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="headagent top: live org chart of an AI agent team — lead, members, tasks and messages">
<style>text{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'DejaVu Sans Mono','Liberation Mono',monospace;font-size:14px}</style>
<rect width="${W}" height="${H}" rx="12" fill="#14171f"/>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="none" stroke="#1f2a44"/>
<circle cx="22" cy="20" r="6" fill="#ff5f57"/><circle cx="42" cy="20" r="6" fill="#febc2e"/><circle cx="62" cy="20" r="6" fill="#28c840"/>
<text x="${W / 2}" y="25" fill="#64748b" text-anchor="middle" font-size="13">${esc(args.title || (args.demo ? 'headagent team --demo' : 'headagent top --replay'))}</text>
${groups.join('\n')}
</svg>
`);
