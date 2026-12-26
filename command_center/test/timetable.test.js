import { test } from 'node:test';
import assert from 'node:assert/strict';
import { easter, holidayName } from '../shared/holidays.js';
import { dayOff, hasPlan, nextPlanDay, offText, parseOff, parsePlan, planText } from '../shared/timetable.js';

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
  assert.equal(nextPlanDay({ days }, monday, '17:59').offset, 0);
  assert.equal(nextPlanDay({ days }, monday, '18:00').day, '2026-10-09');
  assert.equal(nextPlanDay({ days }, '2026-10-10', '10:00').offset, 2);
  assert.equal(nextPlanDay({ days: {} }, monday, '10:00'), null);
  assert.equal(hasPlan({ 1: [] }), false);
});

test('Polish public holidays, fixed and moving', () => {
  assert.deepEqual([2024, 2025, 2026, 2027, 2038].map(easter), ['2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28', '2038-04-25']);
  assert.equal(holidayName('2027-01-06'), 'Trzech Króli');
  assert.equal(holidayName('2027-03-29'), 'Poniedziałek Wielkanocny');
  assert.equal(holidayName('2027-05-27'), 'Boże Ciało');
  assert.equal(holidayName('2027-05-28'), '');
});

test('breaks are read, written back, and mistakes in them reported', () => {
  const { off, errors } = parseOff('23.12.2026 – 31.12.2026 Przerwa świąteczna\n\n4.05.2027');
  assert.deepEqual(errors, []);
  assert.deepEqual(off, [{ from: '2026-12-23', to: '2026-12-31', what: 'Przerwa świąteczna' }, { from: '2027-05-04', to: '2027-05-04', what: 'Dzień wolny' }]);
  assert.deepEqual(parseOff(offText(off)).off, off);
  assert.equal(parseOff('31.02.2027 Wolne\n5.02.2027-1.02.2027 Ferie\nferie').errors.length, 3);
});

test('days off have no classes, and the next plan is found after them', () => {
  const { days } = parsePlan('Poniedziałek\n8:00–12:35 Lekcje\nŚroda\n8:00–12:35 Lekcje');
  const { off } = parseOff('23.12.2026–31.12.2026 Przerwa świąteczna\n26.06.2027–31.08.2027 Wakacje');
  assert.equal(dayOff(off, '2026-12-25'), 'Przerwa świąteczna');
  assert.equal(dayOff(off, '2027-01-04'), '');
  assert.equal(nextPlanDay({ days, off }, '2026-12-28', '07:00').day, '2027-01-04');
  assert.equal(nextPlanDay({ days, off }, '2027-01-05', '07:00').day, '2027-01-11'); // Wednesday the 6th is a holiday
  assert.equal(nextPlanDay({ days, off }, '2027-06-26', '07:00').day, '2027-09-01');
});
