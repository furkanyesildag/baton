// Agent specs used across the CLI: `[name=]agent[@model][:role]`
//   codex@gpt-5.5:backend    claude@claude-fable-5-2    reviewer=gemini@gemini-3-pro:review
//   opencode@ollama/qwen2.5-coder:14b:tests   (a tail with a digit, or :latest, stays part of the model)

/** `[name=]agent[@model][:role]` → { name, agent, model, role } */
export function parseAgentSpec(spec) {
  let s = String(spec).trim();
  let name;
  const eq = s.indexOf('=');
  if (eq > 0 && !s.slice(0, eq).includes('@')) { name = s.slice(0, eq).trim(); s = s.slice(eq + 1).trim(); }
  const at = s.indexOf('@');
  const colon = s.lastIndexOf(':');
  let role;
  // A tail like ":14b" or ":latest" is a model tag (Ollama), not a role: roles are plain words.
  const tail = colon > -1 ? s.slice(colon + 1).trim() : '';
  const isTag = at > -1 && (/\d/.test(tail) || tail === 'latest');
  if (colon > -1 && colon > at && !isTag) { role = tail; s = s.slice(0, colon); }
  const agent = (at > -1 ? s.slice(0, at) : s).trim();
  const model = at > -1 ? s.slice(at + 1).trim() : '';
  if (!agent) throw new Error(`Bad agent spec "${spec}". Use agent[@model][:role], e.g. codex@gpt-5.5:backend`);
  return { name: name || undefined, agent, model: model || undefined, role: role || undefined };
}
