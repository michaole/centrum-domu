import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedules, createWaste } from '../lib/waste.js';

test('Ecoharmonogram response becomes dated, named collections', () => {
  const data = {
    scheduleDescription: [
      { id: '1', name: 'ODPADY ZMIESZANE', color: '#413939', doNotShowDates: '0' },
      { id: '2', name: 'PAPIER', color: '#3D8CBA', doNotShowDates: '0' },
      { id: '3', name: 'TERMIN PŁATNOŚCI', color: '#E30000', doNotShowDates: '0' },
      { id: '4', name: 'UKRYTE', color: '#000000', doNotShowDates: '1' },
    ],
    schedules: [
      { month: '10', days: '6;20', year: '2026', scheduleDescriptionId: '1' },
      { month: '10', days: '6', year: '2026', scheduleDescriptionId: '2' },
      { month: '10', days: '31', year: '2026', scheduleDescriptionId: '3' },
      { month: '10', days: '7', year: '2026', scheduleDescriptionId: '4' },
    ],
  };
  const out = parseSchedules(data);
  assert.deepEqual(Object.keys(out).sort(), ['2026-10-06', '2026-10-20', '2026-10-31']);
  assert.deepEqual(out['2026-10-06'].map((t) => t.name), ['Odpady zmieszane', 'Papier']);
  assert.equal(out['2026-10-31'][0].name, 'Opłata za śmieci (termin)');
});

test('schedule cache: upcoming dates, errors kept, reset on a new address', async () => {
  let config = { town: 'Kraków', district: '', street: 'Długa', number: '1' };
  let fail = false;
  const fetcher = async () => {
    if (fail) throw new Error('brak połączenia');
    return { place: 'Długa 1', dates: [{ date: '2026-10-01', types: [] }, { date: '2026-10-06', types: [{ name: 'Papier' }] }] };
  };
  const waste = createWaste(() => config, fetcher);
  await waste.refresh();
  let snap = waste.snapshot('2026-10-04');
  assert.deepEqual(snap.dates.map((d) => d.date), ['2026-10-06']);
  assert.equal(snap.error, null);

  fail = true;
  config = { ...config, number: '2' };
  await waste.reset();
  snap = waste.snapshot('2026-10-04');
  assert.equal(snap.dates.length, 0);
  assert.equal(snap.error, 'brak połączenia');

  config = { town: '', district: '', street: '', number: '' };
  await waste.reset();
  assert.equal(waste.snapshot('2026-10-04').configured, false);
});
