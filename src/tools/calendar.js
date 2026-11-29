// Calendar tool: a JSON event store on disk plus ICS export.
// Availability = interval overlap. Booking is a reversible write: the agent
// only ever cancels events it created itself (tracked by `createdBy`).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class CalendarStore {
  constructor(workspace) {
    this.file = path.join(workspace, 'calendar.json');
    this.icsDir = path.join(workspace, 'calendar-ics');
    fs.mkdirSync(this.icsDir, { recursive: true });
    if (!fs.existsSync(this.file)) fs.writeFileSync(this.file, '[]\n');
  }

  list() {
    return JSON.parse(fs.readFileSync(this.file, 'utf8'));
  }

  save(events) {
    fs.writeFileSync(this.file, JSON.stringify(events, null, 2) + '\n');
  }

  // Events overlapping [start, end).
  conflicts(startISO, endISO) {
    const start = new Date(startISO).getTime();
    const end = new Date(endISO).getTime();
    return this.list().filter((ev) => {
      const s = new Date(ev.start).getTime();
      const e = new Date(ev.end).getTime();
      return s < end && start < e;
    });
  }

  isFree(startISO, endISO) {
    return this.conflicts(startISO, endISO).length === 0;
  }

  book({ title, start, end, attendees = [], source = '', createdBy = 'nightsteward' }) {
    const events = this.list();
    const event = {
      id: 'ev_' + crypto.randomBytes(6).toString('hex'),
      title,
      start,
      end,
      attendees,
      source,
      createdBy,
      createdAt: new Date().toISOString(),
    };
    events.push(event);
    events.sort((a, b) => new Date(a.start) - new Date(b.start));
    this.save(events);
    fs.writeFileSync(path.join(this.icsDir, event.id + '.ics'), toIcs(event));
    return event;
  }

  get(id) {
    return this.list().find((ev) => ev.id === id) || null;
  }

  cancelOwn(id) {
    const events = this.list();
    const event = events.find((ev) => ev.id === id);
    if (!event) return { ok: false, reason: 'event not found' };
    if (event.createdBy !== 'nightsteward') {
      return { ok: false, reason: 'agent only cancels events it created itself' };
    }
    this.save(events.filter((ev) => ev.id !== id));
    return { ok: true, reason: `cancelled ${id}` };
  }
}

function icsEscape(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

function icsDate(iso) {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

export function toIcs(event) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//NightSteward//EN',
    'BEGIN:VEVENT',
    `UID:${event.id}@nightsteward.local`,
    `DTSTAMP:${icsDate(event.createdAt || new Date().toISOString())}`,
    `DTSTART:${icsDate(event.start)}`,
    `DTEND:${icsDate(event.end)}`,
    `SUMMARY:${icsEscape(event.title)}`,
    ...(event.attendees?.length
      ? event.attendees.map((a) => `ATTENDEE:mailto:${a}`)
      : []),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
