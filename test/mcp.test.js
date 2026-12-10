import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/headagent.js', import.meta.url));

function rpc(cwd, messages) {
  return new Promise((resolve, reject) => {
    const clean = { ...process.env };
    for (const k of Object.keys(clean)) if (k.startsWith('HEADAGENT_')) delete clean[k];
    const p = spawn(process.execPath, [BIN, 'mcp'], { cwd, env: { ...clean, CLAUDE_CONFIG_DIR: join(cwd, '.noclaude'), CODEX_HOME: join(cwd, '.nocodex') } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    p.on('close', () => resolve(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))));
    for (const m of messages) p.stdin.write(JSON.stringify(m) + '\n');
    p.stdin.end();
  });
}

test('MCP server: handshake, tools, handoff round-trip', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'headagent-mcp-'));
  writeFileSync(join(cwd, 'AGENTS.md'), '# Demo\n\nAlways run tests.\n');
  const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const res = await rpc(cwd, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    call(3, 'headagent_latest_handoff', {}),
    call(4, 'headagent_write_handoff', { agent: 'claude', title: 'Ship v1', goal: 'Release', done: ['Build'], next: ['Tag release', 'Publish'], notes: 'CI is slow' }),
    call(5, 'headagent_latest_handoff', {}),
    call(6, 'headagent_get_context', {}),
    { jsonrpc: '2.0', id: 7, method: 'nope' },
  ]);
  const byId = Object.fromEntries(res.map((r) => [r.id, r]));
  assert.equal(res.length, 7, 'notification gets no response');
  assert.equal(byId[1].result.protocolVersion, '2025-06-18');
  assert.equal(byId[1].result.serverInfo.name, 'headagent');
  assert.ok(byId[2].result.tools.some((t) => t.name === 'headagent_write_handoff'));
  assert.match(byId[3].result.content[0].text, /No handoffs yet/);
  assert.match(byId[4].result.content[0].text, /Handoff saved/);
  const h = byId[5].result.content[0].text;
  assert.match(h, /# Handoff: Ship v1/);
  assert.match(h, /- \[x\] Build/);
  assert.match(h, /1\. Tag release\n2\. Publish/);
  assert.match(h, /CI is slow/);
  assert.match(byId[6].result.content[0].text, /No \.headagent\/ bundle/);
  assert.equal(byId[7].error.code, -32601);
});
