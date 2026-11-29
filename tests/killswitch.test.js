import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Agent } from '../src/agent.js';
import { seedWorkspace } from '../scripts/seed.js';
import { KillSwitch, KillSwitchError } from '../src/killswitch.js';
import { readTrace } from '../src/trace.js';

test('throwIfTripped throws after trip()', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-ks-'));
  const ks = new KillSwitch(dir);
  assert.doesNotThrow(() => ks.throwIfTripped());
  ks.trip('test');
  assert.throws(() => ks.throwIfTripped(), KillSwitchError);
  ks.dispose();
});

test('a STOP file present before the run halts it before any tool call', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-ks2-'));
  seedWorkspace(dir);
  fs.writeFileSync(path.join(dir, 'STOP'), 'halt\n');
  const agent = new Agent(loadConfig({ ...process.env, NS_WORKSPACE: dir }));
  t.after(() => agent.killswitch.dispose());
  const summary = await agent.runOnce('test');
  assert.equal(summary.halted, true);
  assert.equal(summary.processed, 0);
  // Nothing was touched: inbox intact, no bookings beyond the seed.
  assert.equal(fs.readdirSync(path.join(dir, 'inbox')).length, 5);
  assert.equal(agent.calendar.list().length, 1);
  const events = readTrace(summary.traceFile);
  assert.ok(events.some((e) => e.type === 'run.halted'));
});

test('tripping mid-run cancels the pending actions of the current plan', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-ks3-'));
  seedWorkspace(dir);
  const agent = new Agent(loadConfig({ ...process.env, NS_WORKSPACE: dir }));
  t.after(() => agent.killswitch.dispose());
  // Trip the switch as a side effect of the first booking: at that moment
  // the plan still has the reply send + follow-up pending.
  const original = agent.calendar.book.bind(agent.calendar);
  agent.calendar.book = (...args) => {
    const ev = original(...args);
    agent.killswitch.trip('test mid-run trip');
    return ev;
  };
  const summary = await agent.runOnce('test');
  assert.equal(summary.halted, true);
  assert.equal(summary.booked, 1); // the booking itself completed atomically
  assert.equal(summary.sent, 0); // the pending reply was cancelled, not sent
  assert.equal(fs.readdirSync(path.join(dir, 'outbox')).length, 0);
  const events = readTrace(summary.traceFile);
  const halted = events.find((e) => e.type === 'run.halted');
  assert.ok(halted);
  assert.match(halted.reason, /HALTED_BY_KILL_SWITCH/);
  assert.equal(halted.cancelled.length, 2);
});
