// Approval queue CLI — the human side of the approval gate.
//   node scripts/approvals.js            list pending/parked actions
//   node scripts/approvals.js approve <id>
//   node scripts/approvals.js deny <id>
// Approved actions execute at the start of the next agent run, through the
// same tool path (and are traced as human-approved).

import { loadConfig } from '../src/config.js';
import { Agent } from '../src/agent.js';

const config = loadConfig();
const agent = new Agent(config);
const [cmd, id] = process.argv.slice(2);

if (!cmd) {
  const all = agent.listApprovals();
  if (!all.length) console.log('approval queue is empty');
  for (const a of all) {
    console.log(`${a.id}  [${a.status}]  ${a.action.tool} — ${a.action.summary || ''}\n         reason: ${a.reason} (requested ${a.createdAt})`);
  }
} else if ((cmd === 'approve' || cmd === 'deny') && id) {
  const updated = agent.setApprovalStatus(id, cmd === 'approve' ? 'approved' : 'denied');
  console.log(`${updated.id} -> ${updated.status}`);
} else {
  console.error('usage: approvals.js [approve|deny] <approval-id>');
  process.exitCode = 1;
}
agent.killswitch.dispose();
