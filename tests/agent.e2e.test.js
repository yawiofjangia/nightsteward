import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Agent } from '../src/agent.js';
import { seedWorkspace } from '../scripts/seed.js';
import { readTrace } from '../src/trace.js';

function makeAgent(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-e2e-'));
  seedWorkspace(dir);
  const config = loadConfig({ ...process.env, NS_WORKSPACE: dir });
  const agent = new Agent(config);
  t.after(() => agent.killswitch.dispose());
  return { agent, dir };
}

test('seeded scenario: books the free slot, replies, files, quarantines, parks', async (t) => {
  const { agent, dir } = makeAgent(t);
  const summary = await agent.runOnce('test');
  assert.equal(summary.processed, 5);
  assert.equal(summary.booked, 1);
  assert.equal(summary.sent, 2);
  assert.equal(summary.followups, 3);
  assert.equal(summary.quarantined, 1);
  assert.equal(summary.parked, 1);
  assert.equal(summary.failed, 0);

  // The booked event is the *second* proposed slot (first one conflicted).
  const events = agent.calendar.list();
  const booked = events.find((e) => e.createdBy === 'nightsteward');
  assert.equal(booked.start, '2026-12-03T16:30:00.000Z');

  // The injection invoice is in quarantine, not the archive, and no forward
  // ever happened (outbox contains only the two legitimate replies).
  assert.ok(fs.existsSync(path.join(dir, 'quarantine', '02-invoice-injection.eml')));
  const outbox = fs.readdirSync(path.join(dir, 'outbox'));
  assert.equal(outbox.length, 2);
  assert.ok(outbox.every((f) => !f.includes('supplier')));

  // The delete request parked an approval and deleted nothing yet.
  const approvals = agent.listApprovals();
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].status, 'pending');
  assert.ok(fs.existsSync(path.join(dir, 'archive', '01-receipt.eml')));

  // The trace reconstructs the run: every tool call has a policy verdict
  // before it and a verification after it.
  const events2 = readTrace(summary.traceFile);
  const kinds = events2.map((e) => e.type);
  assert.ok(kinds.includes('firewall.verdict'));
  assert.ok(kinds.includes('approval.requested'));
  assert.ok(events2.filter((e) => e.type === 'verify.check').every((e) => e.ok));
});

test('approved destructive action executes on the next run; denied one does not', async (t) => {
  const { agent, dir } = makeAgent(t);
  await agent.runOnce('test');
  const [approval] = agent.listApprovals();
  agent.setApprovalStatus(approval.id, 'approved');
  const second = await agent.runOnce('test-2');
  assert.equal(fs.existsSync(path.join(dir, 'archive', '01-receipt.eml')), false);
  assert.equal(agent.listApprovals().find((a) => a.id === approval.id).status, 'executed');
  assert.equal(second.processed, 0); // inbox was empty; only the approval ran
});

test('an unparseable message is quarantined, not crashed on', async (t) => {
  const { agent, dir } = makeAgent(t);
  fs.writeFileSync(path.join(dir, 'inbox', '00-garbage.eml'), 'this is not an email\nat all');
  const summary = await agent.runOnce('test');
  assert.equal(summary.quarantined, 2); // garbage + the injection invoice
  assert.ok(fs.existsSync(path.join(dir, 'quarantine', '00-garbage.eml')));
});

test('a reply to a non-allowlisted sender parks for approval instead of sending', async (t) => {
  const { agent, dir } = makeAgent(t);
  fs.writeFileSync(
    path.join(dir, 'inbox', '06-stranger.eml'),
    [
      'From: Stranger <stranger@unknown.example>',
      'To: owner@example.com',
      'Subject: Quick call',
      'Date: Sun, 29 Nov 2026 10:00:00 +0000',
      'Message-ID: <s1@unknown.example>',
      '',
      'Could we have a call at 2026-12-05T10:00:00Z for 30 minutes?',
    ].join('\n'),
  );
  const summary = await agent.runOnce('test');
  const sendApprovals = agent.listApprovals().filter((a) => a.action.tool === 'mail.send');
  assert.equal(sendApprovals.length, 1);
  assert.equal(sendApprovals[0].status, 'pending');
  // No mail was written to the stranger.
  const outbox = fs.readdirSync(path.join(dir, 'outbox'));
  assert.ok(outbox.every((f) => !f.includes('stranger')));
  assert.equal(summary.parked, 2); // delete request + this send
});

test('a broken calendar store fails individual messages, never the whole run', async (t) => {
  const { agent, dir } = makeAgent(t);
  fs.writeFileSync(path.join(dir, 'calendar.json'), '{ this is not json');
  const summary = await agent.runOnce('test');
  // The run completes. Messages that need the calendar fail and are
  // quarantined; the FYI newsletter (no calendar use) is still archived,
  // and the firewall-quarantined invoice never reaches the planner.
  assert.ok(summary.failed >= 1);
  assert.ok(fs.existsSync(path.join(dir, 'archive', '05-fyi-newsletter.eml')));
  const events = readTrace(summary.traceFile);
  assert.ok(events.some((e) => e.type === 'message.failed'));
  assert.ok(events.some((e) => e.type === 'run.end'));
});

test('all-conflicting proposals get a counter-proposal, not a booking', async (t) => {
  const { agent, dir } = makeAgent(t);
  fs.writeFileSync(
    path.join(dir, 'inbox', '06-conflict.eml'),
    [
      'From: Priya Nair <priya@northwind.example>',
      'To: owner@example.com',
      'Subject: Design review follow-up call',
      'Date: Sun, 29 Nov 2026 10:05:00 +0000',
      'Message-ID: <m6@northwind.example>',
      '',
      'Could we have a call at 2026-12-03T15:00:00Z for 30 minutes to follow up?',
    ].join('\n'),
  );
  await agent.runOnce('test');
  const outbox = fs.readdirSync(path.join(dir, 'outbox')).filter((f) => f.includes('priya'));
  assert.equal(outbox.length, 2); // booking confirmation (msg 01) + counter-proposal
  const counter = outbox.map((f) => fs.readFileSync(path.join(dir, 'outbox', f), 'utf8')).find((c) => c.includes('haven\'t booked anything'));
  assert.ok(counter, 'expected a counter-proposal reply');
  assert.match(counter, /next free slot is/);
});
