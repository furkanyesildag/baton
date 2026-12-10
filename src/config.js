// Your own headagent defaults, kept across repos: which agents to use, who leads, what the last
// readiness scan found. ~/.config/headagent/config.json ($XDG_CONFIG_HOME respected), or under
// $HEADAGENT_HOME when that is set (tests). `headagent onboard` writes it; the start screen reads it.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { readText, writeText } from './util/fs.js';

export function configDir(env = process.env) {
  if (env.HEADAGENT_HOME) return join(env.HEADAGENT_HOME, '.config', 'headagent');
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'headagent');
}

export const configPath = (env = process.env) => join(configDir(env), 'config.json');

/** The saved config, or null when there is none yet (first run) or it can't be read. */
export function loadConfig(env = process.env) {
  const text = readText(configPath(env));
  if (text == null || !text.trim()) return null;
  try {
    const c = JSON.parse(text);
    return c && typeof c === 'object' && !Array.isArray(c) ? c : null;
  } catch { return null; }
}

/** Merge `patch` into the saved config and write it. Returns the new config. */
export function saveConfig(patch, env = process.env) {
  const next = { version: 1, ...(loadConfig(env) || {}), ...patch };
  writeText(configPath(env), JSON.stringify(next, null, 2) + '\n');
  return next;
}

/** First run: no config yet. */
export const isFirstRun = (env = process.env) => loadConfig(env) == null;
