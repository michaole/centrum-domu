import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNight, wasteNotice } from '../shared/wall.js';

test('night window: across midnight, within a day, and switched off', () => {
  for (const [now, night] of [['21:59', false], ['22:00', true], ['00:30', true], ['05:59', true], ['06:00', false]]) {
    assert.equal(isNight(now, '22:00', '06:00'), night, now);
  }
  assert.equal(isNight('02:00', '01:00', '05:00'), true);
  assert.equal(isNight('23:00', '01:00', '05:00'), false);
  assert.equal(isNight('23:00', '', '06:00'), false);
  assert.equal(isNight('23:00', '22:00', '22:00'), false);
});

const plastic = { name: 'Plastik' };
const paper = { name: 'Papier' };
const fee = { name: 'Opłata za śmieci (termin)' };
const day = (date, ...types) => ({ date, types });

test('waste banner: large the evening before and on the morning itself', () => {
  const dates = [day('2027-01-01', plastic)];
  assert.equal(wasteNotice(dates, '2026-12-30', '20:00'), null);
  assert.deepEqual(wasteNotice(dates, '2026-12-31', '10:00'), { when: 'tomorrow', types: [plastic], big: false, fee: null });
  assert.equal(wasteNotice(dates, '2026-12-31', '17:00').big, true);
  assert.deepEqual(wasteNotice(dates, '2027-01-01', '07:00'), { when: 'today', types: [plastic], big: true, fee: null });
  assert.equal(wasteNotice(dates, '2027-01-01', '12:00').big, false);
});

test('waste banner: collections on two days in a row, and a fee does not hide a collection', () => {
  const both = [day('2026-12-30', paper), day('2026-12-31', plastic)];
  assert.equal(wasteNotice(both, '2026-12-30', '09:00').when, 'today');
  assert.deepEqual(wasteNotice(both, '2026-12-30', '18:00').types, [plastic]);
  const withFee = [day('2026-12-30', fee), day('2026-12-31', plastic)];
  assert.deepEqual(wasteNotice(withFee, '2026-12-30', '18:00'), { when: 'tomorrow', types: [plastic], big: true, fee: 'today' });
  assert.deepEqual(wasteNotice([day('2026-12-30', fee)], '2026-12-30', '18:00'), { when: null, types: [], big: false, fee: 'today' });
});
