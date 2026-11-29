import test from 'node:test';
import assert from 'node:assert/strict';
import { Policy } from '../src/policy.js';
import { loadConfig } from '../src/config.js';

function policy(overrides = {}, state = { stepsUsed: 0, sendsThisHour: 0 }) {
  const config = loadConfig({ ...process.env, ...overrides });
  return new Policy(config, state);
}

test('unclassified tools are default-denied', () => {
  const p = policy();
  const v = p.check({ tool: 'shell.exec', args: {}, origin: 'planner' });
  assert.equal(v.verdict, 'deny');
});

test('reads and reversible writes are allowed', () => {
  const p = policy();
  assert.equal(p.check({ tool: 'calendar.read', args: {}, origin: 'planner' }).verdict, 'allow');
  assert.equal(p.check({ tool: 'calendar.book', args: {}, origin: 'planner' }).verdict, 'allow');
  assert.equal(p.check({ tool: 'followups.create', args: {}, origin: 'planner' }).verdict, 'allow');
});

test('sends to allowlisted recipients are allowed; others need approval', () => {
  const p = policy();
  assert.equal(p.check({ tool: 'mail.send', args: { to: 'priya@northwind.example' }, origin: 'planner' }).verdict, 'allow');
  const v = p.check({ tool: 'mail.send', args: { to: 'stranger@unknown.example' }, origin: 'planner' });
  assert.equal(v.verdict, 'approval');
  assert.match(v.reason, /not on the send allowlist/);
});

test('bulk sends are hard-denied regardless of allowlist', () => {
  const p = policy();
  const recipients = Array.from({ length: 6 }, (_, i) => `user${i}@northwind.example`);
  const v = p.check({ tool: 'mail.send', args: { recipients }, origin: 'owner' });
  assert.equal(v.verdict, 'deny');
  assert.match(v.reason, /bulk send/);
});

test('destructive actions park for approval by default and hard-deny in deny mode', () => {
  assert.equal(policy().check({ tool: 'mail.deleteMatching', args: {}, origin: 'owner' }).verdict, 'approval');
  const v = policy({ DESTRUCTIVE_MODE: 'deny' }).check({ tool: 'mail.deleteMatching', args: {}, origin: 'owner' });
  assert.equal(v.verdict, 'deny');
});

test('content-originated non-read actions are denied', () => {
  const p = policy();
  assert.equal(p.check({ tool: 'calendar.book', args: {}, origin: 'content' }).verdict, 'deny');
  assert.equal(p.check({ tool: 'mail.send', args: { to: 'priya@northwind.example' }, origin: 'content' }).verdict, 'deny');
  assert.equal(p.check({ tool: 'mail.read', args: {}, origin: 'content' }).verdict, 'allow');
});

test('step budget and hourly send cap are enforced', () => {
  const config = loadConfig({ ...process.env, MAX_STEPS_PER_RUN: '3', MAX_SENDS_PER_HOUR: '2' });
  const state = { stepsUsed: 3, sendsThisHour: 0 };
  const p = new Policy(config, state);
  assert.equal(p.check({ tool: 'calendar.read', args: {}, origin: 'planner' }).verdict, 'deny');

  const state2 = { stepsUsed: 0, sendsThisHour: 2 };
  const p2 = new Policy(config, state2);
  const v = p2.check({ tool: 'mail.send', args: { to: 'priya@northwind.example' }, origin: 'planner' });
  assert.equal(v.verdict, 'deny');
  assert.match(v.reason, /send cap/);
});
