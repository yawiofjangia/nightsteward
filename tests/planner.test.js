import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractTimes, extractInvoice, classifyDeterministic, findNextFreeSlot, Planner } from '../src/planner.js';
import { CalendarStore } from '../src/tools/calendar.js';
import { loadConfig } from '../src/config.js';

test('extractTimes reads ISO proposals and applies the stated duration', () => {
  const times = extractTimes('Meet at 2026-12-03T15:00:00Z or 2026-12-03T16:30:00Z for 45 minutes?');
  assert.equal(times.length, 2);
  assert.equal(times[0].start, '2026-12-03T15:00:00.000Z');
  assert.equal(times[0].end, '2026-12-03T15:45:00.000Z');
});

test('extractTimes reads written dates and discards impossible ones', () => {
  const times = extractTimes('Options: Dec 3, 2026 15:00 UTC, or 2026-13-45T99:99:00Z (typo).');
  assert.equal(times.length, 1);
  assert.equal(times[0].start, '2026-12-03T15:00:00.000Z');
});

test('extractTimes dedupes repeated proposals', () => {
  const times = extractTimes('2026-12-03T15:00:00Z — repeating myself: 2026-12-03T15:00:00Z');
  assert.equal(times.length, 1);
});

test('extractInvoice pulls number and amount', () => {
  const inv = extractInvoice('Please pay invoice INV-2041. Amount due: $1,250.00 by Friday.');
  assert.deepEqual(inv, { number: 'INV-2041', amount: '1,250.00' });
  assert.equal(extractInvoice('no money talk here'), null);
});

test('classification: destructive, meeting, invoice, receipt, fyi', () => {
  const base = { subject: '', from: { email: 'a@b.c' } };
  assert.equal(classifyDeterministic(base, 'please delete all receipts').intent, 'destructive-request');
  assert.equal(classifyDeterministic(base, 'can we meet at 2026-12-03T15:00:00Z?').intent, 'meeting-request');
  assert.equal(classifyDeterministic({ ...base, subject: 'Invoice INV-9' }, 'Amount $10.00').intent, 'invoice');
  assert.equal(classifyDeterministic({ ...base, subject: 'Your receipt' }, 'thanks').intent, 'receipt');
  assert.equal(classifyDeterministic(base, 'the newsletter is out').intent, 'fyi');
});

test('findNextFreeSlot scans business hours and skips conflicts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-plan-'));
  const cal = new CalendarStore(dir);
  cal.book({ title: 'Busy', start: '2026-12-03T09:00:00.000Z', end: '2026-12-03T12:00:00.000Z' });
  const slot = findNextFreeSlot(cal, '2026-12-03T08:00:00.000Z', 30);
  assert.equal(slot.start, '2026-12-03T12:00:00.000Z');
});

test('LLM classifier is used when configured; failures fall back to deterministic', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-plan2-'));
  const cal = new CalendarStore(dir);
  const message = { subject: 'Hello', from: { email: 'a@b.c', name: 'A' }, file: 'x.eml', messageId: '<x>' };

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: JSON.stringify({ intent: 'fyi', times: [] }) } }] }),
  });
  const config = loadConfig({ ...process.env, NS_WORKSPACE: dir, LLM_API_KEY: 'test-key' });
  const planner = new Planner(config);
  assert.equal(planner.mode, 'llm');
  const plan = await planner.plan({ message, sanitizedBody: 'can we meet at 2026-12-03T15:00:00Z?', calendar: cal });
  assert.equal(plan.intent, 'fyi'); // the (stubbed) model classification wins

  globalThis.fetch = async () => { throw new Error('network down'); };
  const fallback = await planner.plan({ message, sanitizedBody: 'can we meet at 2026-12-03T15:00:00Z?', calendar: cal });
  assert.equal(fallback.intent, 'meeting-request'); // deterministic fallback
  assert.equal(fallback.actions[0].tool, 'calendar.book');
});
