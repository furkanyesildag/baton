// Best-effort secret redaction for anything headagent writes from a transcript.
// Handoffs are meant to be pasted into other tools and sometimes committed, so we err on
// the side of over-redacting.

const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]'],
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,})/g, '[REDACTED]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[REDACTED]'],
  [/\b(xox[abposr]-[A-Za-z0-9-]{10,})/g, '[REDACTED]'],
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[REDACTED]'],
  [/\b(glpat-[A-Za-z0-9_-]{20,})/g, '[REDACTED]'],
  [/\b(npm_[A-Za-z0-9]{30,})/g, '[REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED JWT]'],
  [/(Authorization:\s*(?:Bearer|Basic|token)\s+)[^\s'"]+/gi, '$1[REDACTED]'],
  [/(\b[A-Za-z_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)[A-Za-z_]*\s*[=:]\s*)(["']?)[^\s"']{4,}\2/gi, '$1$2[REDACTED]$2'],
  [/(\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:)[^@\s]+@/gi, '$1[REDACTED]@'],
];

export function redact(text) {
  if (text == null) return text;
  let s = String(text);
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
  return s;
}
