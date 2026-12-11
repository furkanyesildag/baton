#!/usr/bin/env node
// Regenerate docs/assets/banner.png and docs/assets/social-preview.png: "Your AI coding agents,
// working as one team." with the demo team (same agents and models as `headagent demo`).
// Needs Chrome/Chromium (set CHROME=/path if it is not on PATH as google-chrome / chromium).
//
//   node scripts/brand.mjs

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VENDORS } from '../src/theme.js';

const ASSETS = fileURLToPath(new URL('../docs/assets/', import.meta.url));
const V = VENDORS;
const mark = (h) => `<svg viewBox="22 10 80 106" style="height:${h}px;width:auto;display:block"><path d="M44 48 V102 M44 86 Q44 66 66 66 Q88 66 88 86 V102" fill="none" stroke="#F5F2EA" stroke-width="15" stroke-linecap="round"/><circle cx="44" cy="25" r="14" fill="#E0714F"/></svg>`;
const css = `
*{box-sizing:border-box;margin:0;padding:0}
body{background:#12110e;color:#efe9dc;font-family:-apple-system,"Segoe UI",system-ui,Roboto,Arial,sans-serif;overflow:hidden;position:relative}
.bg{position:absolute;inset:0;background:
  radial-gradient(600px 340px at var(--gx) var(--gy), rgba(224,113,79,.20), transparent 70%),
  radial-gradient(circle at 1px 1px, rgba(255,255,255,.055) 1px, transparent 1.4px) 0 0/22px 22px}
.serif{font-family:"Iowan Old Style","Palatino Linotype",Palatino,Charter,Georgia,serif;font-weight:600;letter-spacing:-.015em}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.brand{display:flex;align-items:center;gap:11px;font-weight:700;color:#f5f2ea}
h1{color:#f6f1e6} h1 em{font-style:normal;color:#E0714F}
.sub{color:#a9a294}
.card{position:absolute;background:#1b1a17;border:1px solid #2f2c26;border-radius:12px;padding:10px 14px;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:#d8d2c4;box-shadow:0 10px 30px rgba(0,0,0,.35)}
.card .n{font-weight:700;color:#f5f2ea;font-size:14px}
.card .m{font-size:12px}
.card .s{font-size:12px;color:#8fbf6f;display:flex;justify-content:space-between;margin-top:3px}
.card .s span:last-child{color:#7c8494}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px;vertical-align:1px}
.lead{border-color:#E0714F;box-shadow:0 0 0 1px rgba(224,113,79,.35),0 0 40px rgba(224,113,79,.28),0 10px 30px rgba(0,0,0,.4)}
.tag{position:absolute;top:-10px;left:12px;background:#E0714F;color:#16130f;font:700 10px/1 ui-monospace,Menlo,monospace;padding:4px 7px;border-radius:4px;letter-spacing:.06em}
.bubble{position:absolute;font:13.5px/1.45 -apple-system,"Segoe UI",system-ui,sans-serif;padding:9px 13px;border-radius:14px;max-width:330px}
.you{background:#2a2722;color:#f3eee3;border-bottom-right-radius:4px}
.ld{background:#1f1a16;border:1px solid rgba(224,113,79,.45);color:#efe7da;border-bottom-left-radius:4px}
.who{font:700 10.5px/1 ui-monospace,Menlo,monospace;letter-spacing:.06em;margin-bottom:4px;opacity:.75}
.ok{position:absolute;display:flex;gap:8px;align-items:center;font:12px ui-monospace,Menlo,monospace;color:#9a9385}
.ok b{background:#8fbf6f;color:#14170f;padding:3px 8px;border-radius:4px;font-weight:800;letter-spacing:.04em}
`;
const member = (x, y, w, name, agent, label, model, cost) => `<div class="card" style="left:${x}px;top:${y}px;width:${w}px"><div class="n"><span class="dot" style="background:${V[agent]}"></span>${name}</div><div class="m" style="color:${V[agent]}">${label}</div><div class="m" style="color:#8b8577">${model}</div><div class="s"><span>✓ done</span><span>${cost}</span></div></div>`;
/** The team at work in a 770x390 box, placed at (left, top) and scaled. */
function scene(left, top, scale = 1) {
  return `<div style="position:absolute;left:${left}px;top:${top}px;width:770px;height:390px;transform:scale(${scale});transform-origin:top left">${sceneBody(0, 0)}</div>`;
}
function sceneBody(ox, oy) {
  const L = { x: ox + 250, y: oy + 96, w: 250 }; // lead card
  const kids = [
    [ox + 0, oy + 238, 'backend', 'codex', 'Codex CLI', 'gpt-6-luna', '$0.34'],
    [ox + 190, oy + 238, 'frontend', 'antigravity', 'Antigravity', 'gemini-4-hydrogen', '$0.09'],
    [ox + 380, oy + 238, 'ui', 'opencode', 'OpenCode', 'qwen2.5-coder', 'local · $0'],
    [ox + 570, oy + 238, 'review', 'claude', 'Claude Code', 'claude-sonnet-5-5', '$0.09'],
  ];
  const cx = L.x + L.w / 2, cy = L.y + 74;
  const paths = kids.map(([x, , , agent]) => { const tx = x + 85, ty = oy + 236; return `<path d="M${cx} ${cy} C ${cx} ${cy + 50}, ${tx} ${ty - 60}, ${tx} ${ty}" stroke="${V[agent]}" stroke-width="1.6" fill="none" opacity=".75"/><circle cx="${tx}" cy="${ty}" r="3" fill="${V[agent]}"/>`; }).join('');
  const audit = `<path d="M${L.x + L.w} ${L.y + 36} C ${L.x + L.w + 50} ${L.y + 36}, ${ox + 600} ${oy + 60}, ${ox + 610} ${oy + 60}" stroke="#5FBF8F" stroke-width="1.4" stroke-dasharray="4 5" fill="none" opacity=".7"/>`;
  return `
<svg style="position:absolute;left:0;top:0" width="100%" height="100%">${paths}${audit}</svg>
<div class="bubble you" style="left:${ox + 0}px;top:${oy + 0}px"><div class="who">YOU</div>Add rate limiting to the API, and a retry banner in the app.</div>
<div class="card lead" style="left:${L.x}px;top:${L.y}px;width:${L.w}px"><div class="tag">LEAD</div><div class="n"><span class="dot" style="background:${V.claude}"></span>lead</div><div class="m" style="color:${V.claude}">Claude Code</div><div class="m" style="color:#8b8577">claude-fable-5-2</div><div class="s"><span>✓ planned · reviewed</span><span>$0.59</span></div></div>
<div class="bubble ld" style="left:${ox + 0}px;top:${oy + 82}px;max-width:228px"><div class="who" style="color:#E0714F">LEAD</div>On it. Codex builds the limiter, Gemini the banner, a local model the component. Sonnet reviews.</div>
<div class="card" style="left:${ox + 600}px;top:${oy + 30}px;width:160px"><div class="n"><span class="dot" style="background:${V.codex}"></span>auditor</div><div class="m" style="color:${V.codex}">Codex CLI</div><div class="s"><span>✓ agreed</span><span>$0.12</span></div></div>
${kids.map(([x, y, n, a, l, m, c]) => member(x, y, 175, n, a, l, m, c)).join('')}
<div class="ok" style="left:${ox + 555}px;top:${oy + 352}px"><b>APPROVED</b>audited ✓ · $1.24</div>`;
}

const H1 = 'Your AI coding agents, working as <em>one team.</em>';
const SUB = 'Talk to one lead. It runs Claude Code, Codex, Antigravity and OpenCode for you, and a second vendor checks the work.';
const pages = {
  'banner.png': [1280, 420, 2, `<style>${css}body{width:1280px;height:420px;--gx:880px;--gy:150px}</style><div class="bg"></div>
<div style="position:absolute;left:56px;top:62px;width:420px">
<div class="brand mono" style="font-size:21px;margin-bottom:26px">${mark(27)}headagent</div>
<h1 class="serif" style="font-size:47px;line-height:1.06">${H1}</h1>
<p class="sub" style="font-size:17px;line-height:1.5;margin-top:18px">${SUB}</p>
<p class="mono" style="font-size:14px;color:#E0714F;margin-top:20px">$ npm install -g headagent</p></div>
${scene(496, 22, 1)}`],
  'social-preview.png': [1280, 640, 2, `<style>${css}body{width:1280px;height:640px;--gx:900px;--gy:320px}</style><div class="bg"></div>
<div style="position:absolute;left:64px;top:104px;width:470px">
<div class="brand mono" style="font-size:24px;margin-bottom:30px">${mark(31)}headagent</div>
<h1 class="serif" style="font-size:58px;line-height:1.04">${H1}</h1>
<p class="sub" style="font-size:20px;line-height:1.5;margin-top:22px">${SUB}</p>
<p class="mono" style="font-size:17px;color:#E0714F;margin-top:26px">$ npm install -g headagent</p></div>
${scene(566, 156, 0.86)}
<div class="mono" style="position:absolute;right:52px;bottom:30px;font-size:14px;color:#6f695e">github.com/furkanyesildag/headagent</div>`],
};

const MAC = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const chrome = process.env.CHROME || (existsSync(MAC) ? MAC : ['google-chrome', 'chromium', 'chromium-browser'].find((b) => { try { execFileSync('which', [b], { stdio: 'ignore' }); return true; } catch { return false; } }));
if (!chrome) { console.error('Chrome/Chromium not found: set CHROME=/path/to/chrome'); process.exit(1); }
const dir = mkdtempSync(join(tmpdir(), 'headagent-brand-'));
for (const [file, [w, h, scale, html]] of Object.entries(pages)) {
  const src = join(dir, file.replace('.png', '.html'));
  writeFileSync(src, `<!doctype html><meta charset="utf-8">${html}`);
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--force-device-scale-factor=${scale}`, `--window-size=${w},${h}`, `--screenshot=${join(ASSETS, file)}`, `file://${src}`], { stdio: 'ignore' });
  console.log(`wrote docs/assets/${file}`);
}
