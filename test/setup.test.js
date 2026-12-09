import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('setup wires JSON + TOML clients idempotently, with backups and dry-run', async () => {
  const home = mkdtempSync(join(tmpdir(), 'headagent-home-'));
  process.env.HEADAGENT_HOME = home;
  process.env.CODEX_HOME = join(home, '.codex');
  mkdirSync(join(home, '.gemini'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'settings.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }));
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "x"\n');
  try {
    const { setup } = await import('../src/setup.js');
    const only = ['codex', 'antigravity', 'gemini', 'cursor'];
    const dry = setup({ only, dryRun: true });
    assert.deepEqual(dry.results.map((r) => r.status), ['planned', 'planned', 'planned', 'planned']);
    assert.ok(!existsSync(join(home, '.cursor', 'mcp.json')), 'dry run writes nothing');

    const first = setup({ only });
    assert.deepEqual(first.results.map((r) => r.status), ['added', 'added', 'added', 'added']);
    const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
    assert.match(toml, /^model = "x"\n\n\[mcp_servers\.headagent\]\ncommand = "(npx|headagent)"\nargs = \[.*"mcp"\]\ntool_timeout_sec = 1800\n$/);
    const gem = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
    assert.equal(gem.theme, 'dark');
    assert.ok(gem.mcpServers.other && gem.mcpServers.headagent, 'existing servers kept');
    assert.equal(gem.mcpServers.headagent.timeout, 1800000);
    assert.ok(JSON.parse(readFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')).mcpServers.headagent);
    assert.ok(existsSync(join(home, '.gemini', 'settings.json.headagent.bak')), 'backup made');

    const again = setup({ only });
    assert.deepEqual(again.results.map((r) => r.status), ['ok', 'ok', 'ok', 'ok']);

    writeFileSync(join(home, '.cursor', 'mcp.json'), '{ broken');
    assert.equal(setup({ only: ['cursor'] }).results[0].status, 'error');
  } finally {
    delete process.env.HEADAGENT_HOME;
    delete process.env.CODEX_HOME;
  }
});
