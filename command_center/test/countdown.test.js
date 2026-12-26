import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countdowns, countdownText, parseCountdown } from '../shared/countdown.js';
import { openDb } from '../lib/db.js';
import { createStore } from '../lib/store.js';

const off = [
  { from: '2026-12-23', to: '2026-12-31', what: 'Przerwa świąteczna' },
  { from: '2027-01-18', to: '2027-01-31', what: 'Ferie zimowe' },
  { from: '2027-06-26', to: '2027-08-31', what: 'Wakacje' },
];

test('dates are read with and without a year, written back, and mistakes reported', () => {
  const { dates, errors } = parseCountdown('3.05 Urodziny Oli\n\n12.7.2027 Wyjazd\n29.02. Rocznica');
  assert.deepEqual(errors, []);
  assert.deepEqual(dates, [{ date: '05-03', what: 'Urodziny Oli' }, { date: '2027-07-12', what: 'Wyjazd' }, { date: '02-29', what: 'Rocznica' }]);
  assert.deepEqual(parseCountdown(countdownText(dates)).dates, dates);
  assert.equal(parseCountdown('31.02 Nic\nUrodziny\n3.05\n3.05.27 Wyjazd').errors.length, 4);
});

test('ferie, wakacje and added dates are counted, nearest first; other breaks are not', () => {
  const { dates } = parseCountdown('3.05 Urodziny Oli\n1.12.2026 Miniony wyjazd');
  assert.deepEqual(countdowns(dates, off, '2026-12-26'), [
    { what: 'Ferie zimowe', days: 23 }, { what: 'Urodziny Oli', days: 128 }, { what: 'Wakacje', days: 182 }]);
  assert.deepEqual(countdowns([], [], '2026-12-26'), []);
});

test('a break that is on shows the days left, and is gone after its last day', () => {
  assert.deepEqual(countdowns([], off, '2027-01-18')[0], { what: 'Ferie zimowe', days: 0, left: 14 });
  assert.deepEqual(countdowns([], off, '2027-01-31')[0], { what: 'Ferie zimowe', days: 0, left: 1 });
  assert.equal(countdowns([], off, '2027-02-01')[0].what, 'Wakacje');
});

test('a yearly date is today on the day and a year away the day after', () => {
  const on = (date, today) => countdowns([{ date, what: 'x' }], [], today)[0].days;
  assert.equal(on('05-03', '2027-05-03'), 0);
  assert.equal(on('05-03', '2027-05-04'), 365);
  assert.equal(on('02-29', '2027-02-01'), 27);
  assert.equal(on('02-29', '2028-02-01'), 28);
});

test('the dates are cleaned up when saved', () => {
  const store = createStore(openDb(':memory:'));
  assert.deepEqual(store.settings().countdown, []);
  store.saveSettings({ countdown: [{ date: '05-03', what: ' Urodziny Oli ' }, { date: '02-31', what: 'x' }, { date: '2027-07-12', what: '' }, null] });
  assert.deepEqual(store.settings().countdown, [{ date: '05-03', what: 'Urodziny Oli' }]);
});
