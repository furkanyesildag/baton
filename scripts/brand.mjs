#!/usr/bin/env node
// Regenerate docs/assets/banner.png and docs/assets/social-preview.png from the simulated demo
// team, in the site's paper-and-ink style. Needs Chrome/Chromium (set CHROME=/path if it is not
// on PATH as google-chrome / chromium).
//
//   node scripts/brand.mjs

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoRun } from '../src/tui.js';
import { VENDORS } from '../src/theme.js';

const ASSETS = fileURLToPath(new URL('../docs/assets/', import.meta.url));
const run = demoRun({ start: 0 }).at(60_000).run;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const money = (n) => (n ? `$${n.toFixed(2)}` : '');

// The finished org chart as HTML rows: branch · name · vendor · model · status · cost
const rows = run.order.map((k) => {
  const n = run.nodes[k];
  const branch = n.auditor ? '<span style="color:#c99bd8">◎</span>' : n.depth === 0 ? '<span style="color:#e0714f">★</span>' : `<span class="f">${esc(n.prefix)}${n.last ? '└─' : '├─'}</span>`;
  const cost = n.costUsd ? money(n.costUsd) : n.tokens ? `${Math.round(n.tokens / 1000)}k tok` : '';
  return `<tr><td>${branch} <b>${esc(k)}</b></td><td style="color:${VENDORS[n.agent]}">${esc(n.label)}</td><td style="color:#8fbf6f">✓ done</td><td class="f r">${esc(cost)}</td></tr>`;
}).join('');

const mark = (h, ink = '#1d1b17', dot = '#b23a1e') => `<svg viewBox="22 10 80 106" style="height:${h}px;width:auto"><path d="M44 48 V102 M44 86 Q44 66 66 66 Q88 66 88 86 V102" fill="none" stroke="${ink}" stroke-width="15" stroke-linecap="round"/><circle cx="44" cy="25" r="14" fill="${dot}"/></svg>`;

const css = `
*{box-sizing:border-box;margin:0}
body{background:#f5f2ea;color:#1d1b17;font-family:-apple-system,"Segoe UI",system-ui,Roboto,Arial,sans-serif}
.serif{font-family:"Iowan Old Style","Palatino Linotype",Palatino,Charter,"Bitstream Charter",Georgia,serif;font-weight:600;letter-spacing:-.01em}
.mono{font-family:ui-monospace,"DejaVu Sans Mono",Menlo,monospace}
.brand{display:flex;align-items:center;gap:12px;font-weight:700}
.term{background:#14171f;color:#d8dee9;border-radius:12px;padding:16px 20px;font:15px/1.65 ui-monospace,"DejaVu Sans Mono",Menlo,monospace;box-shadow:0 1px 0 #00000010}
.term .bar{display:flex;align-items:center;gap:10px;margin-bottom:10px;font-size:13px;color:#7c8494}
.term .pill{background:#e0714f;color:#16181e;font-weight:700;padding:1px 8px;border-radius:3px}
.term .ok{background:#8fbf6f;color:#16181e;font-weight:700;padding:1px 8px;border-radius:3px}
.term table{border-collapse:collapse;width:100%} .term td{padding:0 14px 0 0;white-space:nowrap} .term td.r{text-align:right;padding-right:0}
.f{color:#7c8494}`;

const terminal = (font) => `<div class="term" style="font-size:${font}px"><div class="bar"><span class="pill">headagent</span><span>▸ team</span><span style="flex:1"></span><span class="ok">APPROVED</span><span>audited ✓ · $${run.costUsd.toFixed(2)}</span></div><table>${rows}</table></div>`;
const agents = 'Claude Code · Codex · Antigravity · OpenCode';

const pages = {
  'social-preview.png': [1280, 640, 1, `<style>${css}
body{width:1280px;height:640px;padding:54px 64px;display:flex;flex-direction:column;justify-content:space-between}
h1{font-size:60px;line-height:1.05;max-width:1050px} .sub{font-size:23px;color:#57524a;margin-top:14px}
.foot{display:flex;justify-content:space-between;font-size:20px;color:#8a8377}</style>
<div><div class="brand mono" style="font-size:24px;margin-bottom:20px">${mark(30)}headagent</div>
<h1 class="serif">Put one coding agent in charge of the others.</h1>
<div class="sub">A lead on any model asks you first, plans, and runs a team across ${agents}. A second vendor audits. You watch it live.</div></div>
${terminal(15)}
<div class="foot"><span class="mono">github.com/furkanyesildag/headagent</span><span>MIT · zero dependencies · local</span></div>`],
  'banner.png': [1280, 400, 2, `<style>${css}
body{width:1280px;height:400px;padding:40px 52px;display:grid;grid-template-columns:420px 1fr;gap:36px;align-items:center}
h1{font-size:44px;line-height:1.08} .sub{font-size:18px;color:#57524a;margin-top:14px}</style>
<div><div class="brand mono" style="font-size:22px;margin-bottom:18px">${mark(27)}headagent</div><h1 class="serif">Put one coding agent in charge of the others.</h1>
<div class="sub">${agents}</div></div>
${terminal(13.5)}`],
};

const chrome = process.env.CHROME || ['google-chrome', 'chromium', 'chromium-browser'].find((b) => { try { execFileSync('which', [b], { stdio: 'ignore' }); return true; } catch { return false; } });
if (!chrome) { console.error('Chrome/Chromium not found: set CHROME=/path/to/chrome'); process.exit(1); }
const dir = mkdtempSync(join(tmpdir(), 'headagent-brand-'));
for (const [file, [w, h, scale, html]] of Object.entries(pages)) {
  const src = join(dir, file.replace('.png', '.html'));
  writeFileSync(src, `<!doctype html><meta charset="utf-8">${html}`);
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--force-device-scale-factor=${scale}`, `--window-size=${w},${h}`, `--screenshot=${join(ASSETS, file)}`, `file://${src}`], { stdio: 'ignore' });
  console.log(`wrote docs/assets/${file}`);
}
