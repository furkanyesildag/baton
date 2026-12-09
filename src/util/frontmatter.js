// Minimal YAML-frontmatter support (the subset agent rule files actually use):
// scalars, booleans, numbers, quoted strings, inline lists [a, b] and "- item" lists.

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function parseFrontmatter(text) {
  const m = text.match(FM_RE);
  if (!m) return { data: {}, body: text };
  return { data: parseYamlSubset(m[1]), body: text.slice(m[0].length) };
}

function parseScalar(raw) {
  const v = raw.trim();
  if (v === '') return '';
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null' || v === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1).replace(/\\"/g, '"');
  }
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner).map(parseScalar);
  }
  return v;
}

function splitTopLevel(s) {
  const out = [];
  let cur = '';
  let q = null;
  let depth = 0;
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '{' || ch === '[') depth++;
    if (ch === '}' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

export function parseYamlSubset(src) {
  const data = {};
  let listKey = null;
  for (const line of src.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = line.match(/^\s+-\s+(.*)$/) || (listKey && line.match(/^-\s+(.*)$/));
    if (item && listKey) {
      data[listKey].push(parseScalar(item[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const [, key, rest] = kv;
    if (rest.trim() === '') {
      data[key] = [];
      listKey = key;
    } else {
      data[key] = parseScalar(rest);
      listKey = null;
    }
  }
  // Empty "key:" with no list items following means empty string, not [].
  for (const [k, v] of Object.entries(data)) if (Array.isArray(v) && v.length === 0 && !src.includes(`${k}: []`)) data[k] = '';
  return data;
}

function needsQuote(s) {
  return s === '' || /^[\s]|[\s]$|[:#\[\]{},&*!|>'"%@`]|^(true|false|null|~|-?\d+(\.\d+)?)$/.test(s);
}

function fmtScalar(v) {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (v === null || v === undefined) return 'null';
  const s = String(v);
  return needsQuote(s) ? JSON.stringify(s) : s;
}

export function stringifyFrontmatter(data) {
  const lines = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      if (v.length === 0) lines.push(`${k}: []`);
      else { lines.push(`${k}:`); for (const it of v) lines.push(`  - ${fmtScalar(it)}`); }
    } else lines.push(`${k}: ${fmtScalar(v)}`);
  }
  return `---\n${lines.join('\n')}\n---\n`;
}

export function withFrontmatter(data, body) {
  return stringifyFrontmatter(data) + (body.startsWith('\n') ? body.slice(1) : body);
}
