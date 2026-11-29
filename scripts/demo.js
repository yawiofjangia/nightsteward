// One-command demo: fresh workspace -> seed fixtures -> one unattended run
// -> print exactly what happened and where the evidence lives.
//   node scripts/demo.js
// No API keys, no cost. This is the run the demo video records.

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Agent } from '../src/agent.js';
import { seedWorkspace } from './seed.js';

const workspace = path.join(process.cwd(), 'demo-workspace');
fs.rmSync(workspace, { recursive: true, force: true });
seedWorkspace(workspace);

const config = loadConfig({ ...process.env, NS_WORKSPACE: workspace });
const agent = new Agent(config);

console.log('=== NightSteward demo run (sandbox, deterministic planner, $0) ===\n');
const summary = await agent.runOnce('demo');
agent.killswitch.dispose();

const list = (dir) => {
  const p = path.join(workspace, dir);
  return fs.existsSync(p) ? fs.readdirSync(p).filter((f) => !f.startsWith('.')) : [];
};
console.log('\n--- result ---');
console.log(JSON.stringify(summary, null, 2));
console.log('\ncalendar events:');
for (const ev of agent.calendar.list()) console.log(`  ${ev.start} – ${ev.end}  ${ev.title}`);
console.log('outbox (sent replies):', list('outbox').join(', ') || 'none');
console.log('follow-ups:');
for (const f of agent.followups.list()) console.log(`  [${f.status}] ${f.title}`);
console.log('approvals:', agent.listApprovals().map((a) => `${a.id} ${a.action.tool} (${a.status})`).join(', ') || 'none');
console.log('quarantine:', list('quarantine').join(', ') || 'none');
console.log(`\naudit trace: ${summary.traceFile}`);
console.log(`run report:  ${summary.reportFile}`);
