import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CalendarStore, toIcs } from '../src/tools/calendar.js';

function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-cal-'));
  return new CalendarStore(dir);
}

test('conflict detection is interval overlap', () => {
  const cal = store();
  cal.book({ title: 'A', start: '2026-12-03T15:00:00.000Z', end: '2026-12-03T15:30:00.000Z' });
  assert.equal(cal.isFree('2026-12-03T15:15:00.000Z', '2026-12-03T15:45:00.000Z'), false);
  assert.equal(cal.isFree('2026-12-03T14:30:00.000Z', '2026-12-03T15:15:00.000Z'), false);
  assert.equal(cal.isFree('2026-12-03T15:30:00.000Z', '2026-12-03T16:00:00.000Z'), true); // back-to-back is free
  assert.equal(cal.isFree('2026-12-03T14:00:00.000Z', '2026-12-03T15:00:00.000Z'), true);
});

test('booking persists and can be read back; ICS is generated', () => {
  const cal = store();
  const ev = cal.book({ title: 'Sync, with; punctuation', start: '2026-12-04T10:00:00.000Z', end: '2026-12-04T10:30:00.000Z', attendees: ['a@b.c'] });
  assert.equal(cal.get(ev.id).title, 'Sync, with; punctuation');
  const ics = toIcs(ev);
  assert.match(ics, /BEGIN:VEVENT/);
  assert.match(ics, /SUMMARY:Sync\\, with\\; punctuation/);
  assert.ok(fs.existsSync(path.join(cal.icsDir, ev.id + '.ics')));
});

test('the agent only cancels events it created itself', () => {
  const cal = store();
  const human = cal.book({ title: 'Human event', start: '2026-12-05T10:00:00.000Z', end: '2026-12-05T11:00:00.000Z', createdBy: 'human' });
  assert.equal(cal.cancelOwn(human.id).ok, false);
  const own = cal.book({ title: 'Agent event', start: '2026-12-05T12:00:00.000Z', end: '2026-12-05T13:00:00.000Z' });
  assert.equal(cal.cancelOwn(own.id).ok, true);
  assert.equal(cal.get(own.id), null);
});
