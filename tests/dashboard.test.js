import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Agent } from '../src/agent.js';
import { seedWorkspace } from '../scripts/seed.js';
import { startDashboard } from '../src/dashboard.js';

test('dashboard serves state and its STOP button writes the STOP file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-dash-'));
  seedWorkspace(dir);
  const config = loadConfig({ ...process.env, NS_WORKSPACE: dir, DASHBOARD_PORT: '4399' });
  const agent = new Agent(config);
  t.after(() => agent.killswitch.dispose());
  await agent.runOnce('test');
  const server = startDashboard(config, agent);
  t.after(() => server.close());
  await new Promise((r) => server.on('listening', r));

  const state = await (await fetch('http://localhost:4399/api/state')).json();
  assert.equal(state.status, 'finished');
  assert.ok(state.counters.steps > 0);
  assert.equal(state.mailbox.quarantine, 2); // .eml + its .reason.txt sidecar

  const page = await (await fetch('http://localhost:4399/')).text();
  assert.match(page, /STOP AGENT/);

  const stop = await fetch('http://localhost:4399/api/stop', { method: 'POST' });
  assert.equal(stop.status, 200);
  assert.ok(fs.existsSync(path.join(dir, 'STOP')));
  assert.ok(agent.killswitch.isTripped());
});
