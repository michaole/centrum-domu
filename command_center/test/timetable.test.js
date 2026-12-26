import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPlan, nextPlanDay, parsePlan, planText } from '../shared/timetable.js';

test('a plan is read the way people write it, and written back the same', () => {
  const { days, errors } = parsePlan('poniedzialek:\n8.00 - 12.35 Lekcje\n16:00 Basen\n\nŚRODA\nStrój na WF\n');
  assert.deepEqual(errors, []);
  assert.deepEqual(days[1], [{ start: '08:00', end: '12:35', what: 'Lekcje' }, { start: '16:00', end: '', what: 'Basen' }]);
  assert.deepEqual(days[3], [{ start: '', end: '', what: 'Strój na WF' }]);
  assert.equal(planText(days), 'Poniedziałek\n08:00–12:35 Lekcje\n16:00 Basen\n\nŚroda\nStrój na WF');
  assert.deepEqual(parsePlan(planText(days)).days, days);
});

test('lines that make no sense are reported, not saved', () => {
  const { errors } = parsePlan('8:00–9:00 Lekcje\nWtorek\n25:00–26:00 Basen\n10:00–9:00 Basen\n8:00–9:00\n800 Lekcje');
  assert.deepEqual(errors.map((e) => e.split(':')[0]), ['Wiersz 1', 'Wiersz 3', 'Wiersz 4', 'Wiersz 5', 'Wiersz 6']);
});

test('today stays until its last entry ends, then the next day with a plan', () => {
  const { days } = parsePlan('Poniedziałek\n8:00–12:35 Lekcje\n17:00–18:00 Basen\nPiątek\n9:00–12:00 Lekcje');
  const monday = '2026-10-05';
  assert.equal(nextPlanDay(days, monday, '17:59').offset, 0);
  assert.equal(nextPlanDay(days, monday, '18:00').day, '2026-10-09');
  assert.equal(nextPlanDay(days, '2026-10-10', '10:00').offset, 2);
  assert.equal(nextPlanDay({}, monday, '10:00'), null);
  assert.equal(hasPlan({ 1: [] }), false);
});
