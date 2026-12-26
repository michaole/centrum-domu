import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../lib/db.js';
import { createStore } from '../lib/store.js';

const fresh = () => createStore(openDb(':memory:'));

test('completing a recurring task logs it, reschedules it and moves the odometer', () => {
  const store = fresh();
  const car = store.insert('items', { name: 'Car', category: 'vehicle', odometer_km: 80000 });
  const oil = store.insert('tasks', { item_id: car, title: 'Oil change', repeat_every: 1, repeat_unit: 'year', interval_km: 15000, due_date: '2026-10-01' });
  store.completeTask(oil, { date: '2026-10-04', km: 81200, cost: 640 });
  const s = store.state('2026-10-04');
  const task = s.tasks.find((t) => t.id === oil);
  assert.equal(task.due_date, null);
  assert.equal(task.schedule.due_date, '2027-10-04');
  assert.equal(task.schedule.due_km, 96200);
  assert.equal(s.items[0].odometer_km, 81200);
  assert.equal(s.log[0].cost, 640);
});

test('completing a one-off task closes it', () => {
  const store = fresh();
  const id = store.insert('tasks', { title: 'Renew passport', due_date: '2026-11-01' });
  store.completeTask(id, { date: '2026-10-04' });
  assert.equal(store.state('2026-10-04').tasks.length, 0);
});

test('parts: replacing uses a spare, buying adds stock and a cost', () => {
  const store = fresh();
  const id = store.insert('parts', { name: 'Water filter', stock: 1, min_stock: 2, life_every: 2, life_unit: 'month' });
  store.replacePart(id, { date: '2026-10-04' });
  store.restockPart(id, { date: '2026-10-04', quantity: 3, cost: 177 });
  const p = store.state('2026-10-04').parts[0];
  assert.equal(p.stock, 3);
  assert.equal(p.installed_date, '2026-10-04');
  assert.equal(p.schedule.replace_date, '2026-12-04');
});

test('costs are appended to the budget CSV', () => {
  const store = fresh();
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'cc-')), 'budget', 'house.csv');
  store.saveSettings({ budget_csv_path: file, currency: 'PLN' });
  const boiler = store.insert('items', { name: 'Boiler' });
  store.addLog({ item_id: boiler, date: '2026-10-04', title: 'Boiler service, "annual"', cost: 350, budget_category: 'House' });
  store.addLog({ date: '2026-10-05', title: 'Free check', cost: null });
  assert.equal(readFileSync(file, 'utf8'),
    'Data,Kategoria,Opis,Kwota,Waluta,Rzecz\n2026-10-04,House,"Boiler service, ""annual""",350.00,PLN,Boiler\n');
});

test('example household loads only into an empty database', () => {
  const store = fresh();
  assert.ok(store.isEmpty());
  store.seedExamples('2026-10-04');
  const s = store.state('2026-10-04');
  assert.equal(s.items.length, 3);
  assert.ok(s.tasks.some((t) => t.schedule.status === 'overdue'));
  assert.ok(!store.isEmpty());
});

test('settlement balance: shared costs, costs covered in full, and repayments', () => {
  const store = fresh();
  store.insert('settlements', { date: '2026-10-01', title: 'Zakupy', amount: 300, paid_by: 'me', split: 'half' });
  store.insert('settlements', { date: '2026-10-02', title: 'Kino', amount: 80, paid_by: 'partner', split: 'half' });
  store.insert('settlements', { date: '2026-10-03', title: 'Prezent', amount: 100, paid_by: 'me', split: 'full' });
  assert.equal(store.state('2026-10-04').balance, 210);
  store.insert('settlements', { date: '2026-10-04', title: 'Zwrot', amount: 210, paid_by: 'partner', split: 'full', kind: 'payment' });
  assert.equal(store.state('2026-10-04').balance, 0);
  assert.throws(() => store.insert('settlements', { date: '2026-10-04', title: 'Zero', amount: 0, paid_by: 'me' }), /większa od zera/);
});

test('login cookie and lockout', async () => {
  const { sessionCookie, hasSession, passwordMatches, createLimiter } = await import('../lib/auth.js');
  const cookie = sessionCookie('tajne', true).split(';')[0];
  assert.ok(hasSession(`foo=1; ${cookie}`, 'tajne'));
  assert.ok(!hasSession(cookie, 'inne-haslo'));
  assert.ok(!hasSession('', 'tajne'));
  assert.ok(passwordMatches('tajne', 'tajne') && !passwordMatches('taj', 'tajne') && !passwordMatches(undefined, 'tajne'));
  let t = 0;
  const limiter = createLimiter(() => t);
  for (let i = 0; i < 5; i++) limiter.fail('1.2.3.4');
  assert.ok(limiter.blocked('1.2.3.4'));
  t += 16 * 60 * 1000;
  assert.ok(!limiter.blocked('1.2.3.4'));
});

test('cars: next inspection by date, service by date or mileage', () => {
  const store = fresh();
  store.saveCar(null, { name: 'Skoda Octavia', plate: 'WE 12345', odometer_km: 84200, inspection_next: '2027-03-12', service_km: 90000 });
  let s = store.state('2026-10-04');
  const car = s.items[0];
  const byKind = (k) => s.tasks.find((t) => t.item_id === car.id && t.kind === k);
  assert.equal(car.plate, 'WE 12345');
  assert.equal(byKind('inspection').schedule.due_date, '2027-03-12');
  assert.equal(byKind('service').schedule.km_left, 5800);
  assert.equal(byKind('service').schedule.status, 'ok');

  // Close to the mileage counts as soon; a date can be added next to it.
  store.updateOdometer(car.id, { km: 89500, date: '2026-10-04' });
  store.saveCar(car.id, { name: 'Skoda Octavia', plate: 'WE 12345', odometer_km: 89500, inspection_next: '2027-03-12', service_km: 90000, service_due: '2027-01-15' });
  s = store.state('2026-10-04');
  assert.equal(s.tasks.length, 2);
  assert.equal(byKind('service').schedule.status, 'soon');
  assert.equal(byKind('service').schedule.due_date, '2027-01-15');

  // Done: the explicit targets are cleared and the next one is a year later.
  store.completeTask(byKind('service').id, { date: '2026-10-10', km: 89700 });
  store.completeTask(byKind('inspection').id, { date: '2027-03-01' });
  s = store.state('2027-03-01');
  assert.equal(byKind('service').schedule.due_date, '2027-10-10');
  assert.equal(byKind('service').schedule.due_km, null);
  assert.equal(byKind('inspection').schedule.due_date, '2028-03-01');
  assert.throws(() => store.saveCar(null, { name: ' ' }), /nazwę/);
});

test('opening an older database adds the new columns without losing data', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'cc-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'home', details TEXT, odometer_km INTEGER, odometer_date TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));");
  old.exec("INSERT INTO items (name) VALUES ('Kocioł');");
  old.close();
  const store = createStore(openDb(file));
  const s = store.state('2026-10-04');
  assert.equal(s.items[0].name, 'Kocioł');
  assert.ok('plate' in s.items[0]);
});

test('timetable is cleaned up and the photo is stored', async () => {
  const { cleanTimetable } = await import('../lib/store.js');
  const t = cleanTimetable({
    child: '  Ola ',
    days: { 1: [{ start: '16:00', end: '17:00', what: 'Basen' }, { start: '8:00', end: '25:00', what: ' Lekcje ' }, { what: '' }] },
  });
  assert.equal(t.child, 'Ola');
  assert.deepEqual(t.days[1], [{ start: '08:00', end: '', what: 'Lekcje' }, { start: '16:00', end: '17:00', what: 'Basen' }]);
  assert.deepEqual(t.days[7], []);
  assert.deepEqual(t.off, []);
  assert.deepEqual(cleanTimetable({ off: [{ from: '2027-01-18', to: '2027-01-31', what: 'Ferie' }, { from: '2027-02-31', to: '2027-03-01' }] }).off,
    [{ from: '2027-01-18', to: '2027-01-31', what: 'Ferie' }]);

  const db = openDb(':memory:');
  const store = createStore(db);
  const old = { child: 'Ola', bells: [{ start: '08:00', end: '08:45' }, { start: '08:55', end: '09:40' }], days: { 2: ['', 'Angielski'] } };
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('timetable', JSON.stringify(old));
  assert.deepEqual(store.settings().timetable.days[2], [{ start: '08:55', end: '09:40', what: 'Angielski' }]);
  store.putFile('timetable', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff]));
  assert.ok(store.state('2026-10-04').files.timetable);
  assert.equal(Buffer.from(store.getFile('timetable').data).length, 3);
  store.deleteFile('timetable');
  assert.equal(store.getFile('timetable'), undefined);
});

test('health visits keep the person in the history even after a one-off is closed', () => {
  const store = fresh();
  const dentist = store.insert('tasks', { title: 'Stomatolog, kontrola', kind: 'health', person: 'Ola', repeat_every: 6, repeat_unit: 'month', due_date: '2026-10-20' });
  const vaccine = store.insert('tasks', { title: 'Szczepienie MMR', kind: 'health', person: 'Jan', due_date: '2026-10-10' });
  store.completeTask(dentist, { date: '2026-10-20', cost: 200 });
  store.completeTask(vaccine, { date: '2026-10-10' });
  const s = store.state('2026-10-21');
  assert.equal(s.tasks.length, 1);
  assert.equal(s.tasks[0].schedule.due_date, '2027-04-20');
  assert.deepEqual(s.log.map((l) => [l.person, l.title]), [['Ola', 'Stomatolog, kontrola'], ['Jan', 'Szczepienie MMR']]);
});
