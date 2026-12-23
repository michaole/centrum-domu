import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, addInterval, taskSchedule, partSchedule } from '../shared/schedule.js';

const today = '2026-10-04';

test('addMonths clamps to the end of shorter months', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addInterval('2025-10-04', 1, 'year'), '2026-10-04');
  assert.equal(addInterval('2026-08-28', 6, 'week'), '2026-10-09');
});

test('recurring task falls due one interval after it was last done', () => {
  const s = taskSchedule({ repeat_every: 6, repeat_unit: 'week', last_done_date: '2026-08-28' }, null, today);
  assert.equal(s.due_date, '2026-10-09');
  assert.equal(s.days_left, 5);
  assert.equal(s.status, 'soon');
});

test('explicit due date wins over the interval', () => {
  const s = taskSchedule({ repeat_every: 1, repeat_unit: 'year', last_done_date: '2026-01-01', due_date: '2026-10-01' }, null, today);
  assert.equal(s.status, 'overdue');
  assert.equal(s.days_left, -3);
});

test('vehicle task is due by distance when that comes first', () => {
  const task = { repeat_every: 1, repeat_unit: 'year', last_done_date: '2026-06-01', interval_km: 15000, last_done_km: 70000 };
  assert.equal(taskSchedule(task, { odometer_km: 84200 }, today).status, 'soon');
  const s = taskSchedule(task, { odometer_km: 85100 }, today);
  assert.equal(s.status, 'overdue');
  assert.equal(s.km_left, -100);
});

test('task with nothing to go on has no status', () => {
  assert.equal(taskSchedule({ repeat_every: 3, repeat_unit: 'month' }, null, today).status, 'none');
});

test('part needs attention when the shelf runs low even if the fitted one is fine', () => {
  const s = partSchedule({ stock: 1, min_stock: 2, life_every: 6, life_unit: 'month', installed_date: '2026-09-01' }, today);
  assert.equal(s.life, 'ok');
  assert.equal(s.stock, 'low');
  assert.equal(s.status, 'soon');
  assert.ok(s.life_left > 0.8 && s.life_left < 1);
});

test('part past its lifespan is overdue', () => {
  const s = partSchedule({ stock: 3, min_stock: 1, life_every: 2, life_unit: 'month', installed_date: '2026-07-01' }, today);
  assert.equal(s.replace_date, '2026-09-01');
  assert.equal(s.status, 'overdue');
  assert.equal(s.life_left, 0);
});
