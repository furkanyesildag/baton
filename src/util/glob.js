// Tiny glob matcher: **, *, ?, {a,b}. Paths are matched with forward slashes.

const cache = new Map();

export function globToRegExp(glob) {
  if (cache.has(glob)) return cache.get(glob);
  let re = '';
  let i = 0;
  let inBrace = 0;
  // A pattern without "/" matches the basename anywhere (gitignore-style).
  const anchored = glob.includes('/');
  const g = glob.replace(/^\.\//, '');
  while (i < g.length) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        const slashAfter = g[i + 2] === '/';
        re += slashAfter ? '(?:.*/)?' : '.*';
        i += slashAfter ? 3 : 2;
        continue;
      }
      re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { re += '(?:'; inBrace++; }
    else if (c === '}' && inBrace) { re += ')'; inBrace--; }
    else if (c === ',' && inBrace) re += '|';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
    i++;
  }
  const out = new RegExp(anchored ? `^${re}$` : `(?:^|/)${re}$`);
  cache.set(glob, out);
  return out;
}

export function matchGlob(glob, path) {
  return globToRegExp(glob).test(path.replace(/\\/g, '/').replace(/^\.\//, ''));
}

export function matchAny(globs, path) {
  return (globs || []).some((g) => matchGlob(g, path));
}
