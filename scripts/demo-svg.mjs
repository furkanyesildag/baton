#!/usr/bin/env node
// Render a terminal session as an animated SVG (for the README).
// Lines are visible by default so static renderers (social cards, image converters, LLM vision)
// show the full session; SMIL-capable viewers animate the reveal.
// Input: a JSON file [{ "t": seconds, "text": "...", "style": "cmd|dim|ok|run|warn|title|plain" }]
// Usage: node scripts/demo-svg.mjs docs/assets/demo.json > docs/assets/demo.svg
import { readFileSync } from 'node:fs';

const lines = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const W = 960;
const LH = 22;
const TOP = 56;
const H = TOP + lines.length * LH + 28;
const total = Math.max(...lines.map((l) => l.t)) + 7; // hold the final frame

const COLORS = { cmd: '#F9FAFB', dim: '#7C8799', ok: '#4ADE80', run: '#38BDF8', warn: '#FBBF24', title: '#F9FAFB', plain: '#D1D5DB', accent: '#FB7185' };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Colorize leading glyphs / verdict words inside one line. */
function spans(l) {
  const base = COLORS[l.style] || COLORS.plain;
  if (l.style === 'cmd') return `<tspan fill="#4ADE80">$ </tspan><tspan fill="${base}">${esc(l.text)}</tspan>`;
  return esc(l.text)
    .replace(/^(✓)/, `<tspan fill="${COLORS.ok}">$1</tspan>`)
    .replace(/^(▶)/, `<tspan fill="${COLORS.run}">$1</tspan>`)
    .replace(/(APPROVE|approved)/g, `<tspan fill="${COLORS.ok}" font-weight="700">$1</tspan>`)
    .replace(/(CHANGES)/g, `<tspan fill="${COLORS.warn}" font-weight="700">$1</tspan>`)
    .replace(/(\d+s)$/, `<tspan fill="${COLORS.dim}">$1</tspan>`);
}

const rows = lines.map((l, i) => {
  const start = (l.t / total).toFixed(4);
  const on = ((l.t + 0.01) / total).toFixed(4);
  const fill = COLORS[l.style] || COLORS.plain;
  const weight = l.style === 'title' ? ' font-weight="700"' : '';
  // Indent via x, not leading spaces (SVG renderers collapse them inconsistently).
  const indent = l.text.match(/^ */)[0].length;
  const x = 24 + indent * 8.43;
  const shown = { ...l, text: l.text.slice(indent) };
  return `  <text x="${x.toFixed(1)}" y="${TOP + i * LH}" fill="${fill}"${weight}>${spans(shown)}<animate attributeName="opacity" values="0;0;1;1" keyTimes="0;${start};${on};1" dur="${total}s" repeatCount="indefinite"/></text>`;
}).join('\n');

process.stdout.write(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Terminal recording of a headagent relay">
  <rect width="${W}" height="${H}" rx="12" fill="#0B0F17"/>
  <rect width="${W}" height="34" rx="12" fill="#151B26"/>
  <rect y="22" width="${W}" height="12" fill="#151B26"/>
  <circle cx="22" cy="17" r="6" fill="#FF5F57"/><circle cx="42" cy="17" r="6" fill="#FEBC2E"/><circle cx="62" cy="17" r="6" fill="#28C840"/>
  <text x="${W / 2}" y="22" fill="#7C8799" font-size="13" text-anchor="middle" font-family="ui-sans-serif, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif">headagent relay — real run, sped up</text>
  <g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace" font-size="14">
${rows}
  </g>
</svg>
`);
