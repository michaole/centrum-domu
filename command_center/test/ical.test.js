import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseICS, expandEvents, occurrenceDays, parseRRule } from '../lib/ical.js';

const feed = (...events) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('')}END:VCALENDAR\r\n`;
const vevent = (lines) => `BEGIN:VEVENT\r\n${lines.join('\r\n')}\r\nEND:VEVENT\r\n`;

test('all-day and folded, escaped fields', () => {
  const evs = parseICS(feed(vevent([
    'UID:a', 'DTSTART;VALUE=DATE:20261010', 'DTEND;VALUE=DATE:20261012',
    'SUMMARY:Grandma\\, visiting', 'LOCATION:Kraków\\nCentre',
    'BEGIN:VALARM', 'SUMMARY:alarm text', 'END:VALARM',
  ])).replace('SUMMARY:Grandma', 'SUMMARY:Grand\r\n ma'));
  const out = expandEvents(evs, '2026-10-01', '2026-10-31');
  assert.equal(out.length, 1);
  assert.deepEqual(
    { title: out[0].title, start: out[0].start, end: out[0].end, allDay: out[0].allDay, location: out[0].location },
    { title: 'Grandma, visiting', start: '2026-10-10', end: '2026-10-12', allDay: true, location: 'Kraków\nCentre' },
  );
});

test('weekly with BYDAY, EXDATE and a moved instance', () => {
  const evs = parseICS(feed(
    vevent(['UID:swim', 'DTSTART;TZID=Europe/Warsaw:20260907T170000', 'DTEND;TZID=Europe/Warsaw:20260907T180000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE', 'EXDATE;TZID=Europe/Warsaw:20261007T170000', 'SUMMARY:Swimming']),
    vevent(['UID:swim', 'RECURRENCE-ID;TZID=Europe/Warsaw:20261012T170000',
      'DTSTART;TZID=Europe/Warsaw:20261013T180000', 'DTEND;TZID=Europe/Warsaw:20261013T190000', 'SUMMARY:Swimming (moved)']),
  ));
  const days = expandEvents(evs, '2026-10-05', '2026-10-18').map((e) => `${e.start.slice(0, 10)} ${e.title}`);
  assert.deepEqual(days, ['2026-10-05 Swimming', '2026-10-13 Swimming (moved)', '2026-10-14 Swimming']);
});

test('UTC times are converted to local time', () => {
  const evs = parseICS(feed(vevent(['UID:u', 'DTSTART:20261015T120000Z', 'DTEND:20261015T130000Z', 'SUMMARY:Call'])));
  const [e] = expandEvents(evs, '2026-10-01', '2026-10-31');
  const local = new Date(Date.UTC(2026, 9, 15, 12));
  assert.equal(Number(e.start.slice(11, 13)), local.getHours());
});

test('monthly by ordinal weekday, yearly birthdays, COUNT and UNTIL', () => {
  assert.deepEqual(
    occurrenceDays('2026-01-30', parseRRule('FREQ=MONTHLY;BYDAY=-1FR'), '2026-09-01', '2026-12-31'),
    ['2026-09-25', '2026-10-30', '2026-11-27', '2026-12-25'],
  );
  assert.deepEqual(occurrenceDays('1985-03-14', parseRRule('FREQ=YEARLY'), '2026-01-01', '2027-12-31'), ['2026-03-14', '2027-03-14']);
  assert.deepEqual(occurrenceDays('2026-10-01', parseRRule('FREQ=DAILY;INTERVAL=2;COUNT=3'), '2026-10-01', '2026-12-31'), ['2026-10-01', '2026-10-03', '2026-10-05']);
  assert.deepEqual(occurrenceDays('2026-10-01', parseRRule('FREQ=WEEKLY;UNTIL=20261015T235959Z'), '2026-10-01', '2026-12-31'), ['2026-10-01', '2026-10-08', '2026-10-15']);
  assert.deepEqual(occurrenceDays('2026-01-31', parseRRule('FREQ=MONTHLY'), '2026-01-01', '2026-05-31'), ['2026-01-31', '2026-03-31', '2026-05-31']);
});

test('cancelled events are dropped', () => {
  const evs = parseICS(feed(vevent(['UID:c', 'DTSTART;VALUE=DATE:20261010', 'STATUS:CANCELLED', 'SUMMARY:Off'])));
  assert.equal(evs.length, 0);
});
