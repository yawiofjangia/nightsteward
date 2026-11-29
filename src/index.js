// NightSteward entrypoint.
//
//   npm start          — seed the sandbox if needed, start the dashboard,
//                        and watch the inbox: every new .eml is processed
//                        unattended. Runs until SIGINT or the kill switch.
//   npm run run-once   — process whatever is in the inbox right now, print
//                        a summary, exit. (Used by the demo and the tests.)
//
// .env is loaded with a tiny built-in parser so the project stays at zero
// dependencies.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { Agent } from './agent.js';
import { startDashboard } from './dashboard.js';
import { seedWorkspace } from '../scripts/seed.js';

function loadDotEnv() {
  const file = path.join(process.cwd(), '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  loadDotEnv();
  const config = loadConfig();
  const once = process.argv.includes('--once');

  const seeded = seedWorkspace(config.workspace, { quiet: true });
  if (seeded) console.log(`[nightsteward] seeded sandbox workspace at ${config.workspace}`);

  const agent = new Agent(config);

  if (process.argv.includes('--clear-stop')) {
    agent.killswitch.clearStopFile();
    console.log('[nightsteward] cleared a stale STOP file on request (--clear-stop)');
  } else if (fs.existsSync(path.join(config.workspace, 'STOP'))) {
    console.log('[nightsteward] note: a STOP file is present in the workspace — the agent will halt immediately. Remove it or pass --clear-stop to run.');
  }

  if (once) {
    const summary = await agent.runOnce('run-once');
    console.log(JSON.stringify(summary, null, 2));
    agent.killswitch.dispose();
    return;
  }

  const server = startDashboard(config, agent);
  console.log(`[nightsteward] dashboard: http://localhost:${config.dashboardPort}`);
  console.log(`[nightsteward] watching ${path.join(config.workspace, 'inbox')} — drop .eml files in; touch ${path.join(config.workspace, 'STOP')} or press the dashboard STOP button to halt.`);

  // Watch loop: poll the inbox; process whenever work appears. The kill
  // switch is checked by the agent before every tool call and by this loop
  // between runs.
  let running = false;
  while (!agent.killswitch.isTripped()) {
    const hasWork = agent.mail.listInbox().length > 0;
    const hasApproved = agent.listApprovals().some((a) => a.status === 'approved');
    if ((hasWork || hasApproved) && !running) {
      running = true;
      try {
        const summary = await agent.runOnce('watcher');
        console.log(`[nightsteward] run ${summary.runId}: ${summary.processed} processed, ${summary.booked} booked, ${summary.sent} sent, ${summary.parked} parked`);
      } catch (err) {
        console.error('[nightsteward] run failed:', err.message);
      }
      running = false;
    }
    await sleep(1000);
  }
  console.log(`[nightsteward] halted: ${agent.killswitch.isTripped()}. Shutting down cleanly.`);
  server.close();
  agent.killswitch.dispose();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
