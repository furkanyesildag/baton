import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

export const exists = (p) => existsSync(p);

export function readText(p) {
  try { return readFileSync(p, 'utf8'); } catch { return null; }
}

export function writeText(p, text) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

export function listDir(p) {
  try { return readdirSync(p); } catch { return []; }
}

export function isDir(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

export function mtime(p) {
  try { return statSync(p).mtimeMs; } catch { return 0; }
}

/** Recursively list files under dir whose name passes `filter`. */
export function walk(dir, filter = () => true, out = []) {
  for (const name of listDir(dir)) {
    const p = join(dir, name);
    if (isDir(p)) walk(p, filter, out);
    else if (filter(name, p)) out.push(p);
  }
  return out;
}

export const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);

export function slugify(s, max = 48) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '') || 'item';
}

export function truncate(s, n) {
  if (!s) return '';
  s = String(s).trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}
