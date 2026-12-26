import { taskSchedule, partSchedule, localToday, addDays, addInterval } from '../shared/schedule.js';
import { PACKING_TEMPLATES, sameName, splitItems } from '../shared/packing.js';
import { WEEKDAYS, cleanClock, cleanDay } from '../shared/timetable.js';
import { cleanCountdownDate } from '../shared/countdown.js';
import { appendExpense, expenseRow, resolvePath } from './budget.js';

const COLUMNS = {
  items: ['name', 'category', 'plate', 'details', 'odometer_km', 'odometer_date'],
  tasks: ['item_id', 'title', 'kind', 'person', 'notes', 'due_date', 'due_km', 'repeat_every', 'repeat_unit', 'interval_km',
    'last_done_date', 'last_done_km', 'budget_category', 'archived'],
  parts: ['item_id', 'name', 'sku', 'stock', 'min_stock', 'life_every', 'life_unit', 'installed_date',
    'unit_cost', 'buy_url', 'budget_category', 'notes'],
  log: ['item_id', 'task_id', 'part_id', 'person', 'date', 'title', 'km', 'cost', 'budget_category', 'note'],
  settlements: ['date', 'title', 'amount', 'paid_by', 'split', 'kind', 'note'],
  lists: ['name', 'date'],
  list_items: ['list_id', 'name', 'packed'],
};

// How much one settlement entry moves the balance; positive = partner owes me.
// A repayment is just money paid in full for the other person, so it uses the same rule.
export function settlementShare(e) {
  const share = e.split === 'full' ? e.amount : e.amount / 2;
  return e.paid_by === 'me' ? share : -share;
}

// Before 0.7.0 every day shared one list of bell times, and days held only the subjects.
function fromBells({ bells, days }) {
  return Object.fromEntries(Object.entries(days || {}).map(([d, subjects]) => [d,
    (Array.isArray(subjects) ? subjects : []).map((what, i) => ({ ...bells[i], what }))]));
}

export function cleanTimetable(t) {
  const text = (v, max) => String(v ?? '').trim().slice(0, max);
  const source = Array.isArray(t?.bells) ? fromBells(t) : t?.days;
  const days = Object.fromEntries(WEEKDAYS.map((_, i) => {
    const list = Array.isArray(source?.[i + 1]) ? source[i + 1] : [];
    return [i + 1, list.map((e) => ({ start: cleanClock(e?.start), end: cleanClock(e?.end), what: text(e?.what, 80) }))
      .filter((e) => e.what)
      .sort((a, b) => (a.start || '99').localeCompare(b.start || '99'))
      .slice(0, 20)];
  }));
  const off = (Array.isArray(t?.off) ? t.off : [])
    .map((o) => ({ from: cleanDay(o?.from), to: cleanDay(o?.to), what: text(o?.what, 80) || 'Dzień wolny' }))
    .filter((o) => o.from && o.to >= o.from)
    .sort((a, b) => a.from.localeCompare(b.from))
    .slice(0, 60);
  return { child: text(t?.child, 40), days, off };
}

export function settlementBalance(entries) {
  return Math.round(entries.reduce((sum, e) => sum + settlementShare(e), 0) * 100) / 100;
}

const SETTINGS_DEFAULTS = {
  household: 'Dom',
  currency: 'PLN',
  locale: 'pl-PL',
  budget_csv_path: '',
  me_name: '',
  partner_name: '',
  calendars: [],
  timetable: cleanTimetable({}),
  countdown: [],           // birthdays, trips: { date, what }, see shared/countdown.js
  waste: cleanWaste({}),
  ha_entities: [],
  ha_names: {},            // entity id -> tile name chosen in the panel
  ha_weather: '',          // empty = the first weather entity Home Assistant has
  ha_air: '',              // PM2.5 sensor; empty = forecast for the home location, 'off' = hidden
  wall_night_from: '22:00', // the wall screen is dimmed between these; empty = never
  wall_night_to: '06:00',
};

const JSON_SETTINGS = new Set(['calendars', 'timetable', 'countdown', 'waste', 'ha_entities', 'ha_names']);
const ENTITY_RE = /^[a-z0-9_]+\.[a-z0-9_]+$/;
function cleanNames(names) {
  return Object.fromEntries(Object.entries(names && typeof names === 'object' ? names : {})
    .map(([id, name]) => [id.trim().toLowerCase(), String(name ?? '').trim().slice(0, 40)])
    .filter(([id, name]) => ENTITY_RE.test(id) && name));
}
function cleanEntities(list) {
  const ids = (Array.isArray(list) ? list : []).map((e) => String(e ?? '').trim().toLowerCase()).filter((e) => ENTITY_RE.test(e));
  return [...new Set(ids)].slice(0, 12);
}
const cleanWeather = (v) => (/^weather\.[a-z0-9_]+$/.test(String(v ?? '').trim()) ? String(v).trim() : '');
const cleanAir = (v) => (/^(off|sensor\.[a-z0-9_]+)$/.test(String(v ?? '').trim()) ? String(v).trim() : '');
const cleanTime = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v ?? '')) ? v : '');
function cleanCountdown(list) {
  return (Array.isArray(list) ? list : [])
    .map((d) => ({ date: cleanCountdownDate(d?.date), what: String(d?.what ?? '').trim().slice(0, 40) }))
    .filter((d) => d.date && d.what)
    .slice(0, 30);
}
function cleanWaste(w) {
  return Object.fromEntries(['town', 'district', 'street', 'number'].map((k) => [k, String(w?.[k] ?? '').trim().slice(0, 80)]));
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createStore(db) {
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const get = (sql, ...p) => db.prepare(sql).get(...p);
  let budgetError = null;

  function clean(table, data) {
    const row = {};
    for (const col of COLUMNS[table]) {
      if (!(col in data)) continue;
      let v = data[col];
      if (v === '' || v === undefined) v = null;
      if (typeof v === 'string') v = v.trim() || null;
      if (typeof v === 'boolean') v = v ? 1 : 0;
      row[col] = v;
    }
    return row;
  }

  function insert(table, data) {
    const row = clean(table, data);
    const keys = Object.keys(row);
    if (!keys.length) throw new HttpError(400, 'Nie ma nic do zapisania.');
    if ('amount' in row && !(Number(row.amount) > 0)) throw new HttpError(400, 'Kwota musi być większa od zera.');
    const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
    try {
      return Number(db.prepare(sql).run(...keys.map((k) => row[k])).lastInsertRowid);
    } catch (e) {
      throw new HttpError(400, e.message);
    }
  }

  function update(table, id, data) {
    const row = clean(table, data);
    const keys = Object.keys(row);
    if (!keys.length) return;
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
    let result;
    try {
      result = db.prepare(sql).run(...keys.map((k) => row[k]), id);
    } catch (e) {
      throw new HttpError(400, e.message);
    }
    if (!result.changes) throw new HttpError(404, `Nie znaleziono (${table} #${id}).`);
  }

  function remove(table, id) {
    if (!db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes) {
      throw new HttpError(404, `Nie znaleziono (${table} #${id}).`);
    }
  }

  function find(table, id) {
    const row = get(`SELECT * FROM ${table} WHERE id = ?`, id);
    if (!row) throw new HttpError(404, `Nie znaleziono (${table} #${id}).`);
    return row;
  }

  function transaction(fn) {
    db.exec('BEGIN');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  function settings() {
    const out = structuredClone(SETTINGS_DEFAULTS);
    for (const { key, value } of all('SELECT key, value FROM settings')) {
      if (key in out) out[key] = JSON_SETTINGS.has(key) ? JSON.parse(value) : value;
    }
    out.timetable = cleanTimetable(out.timetable); // may still be stored the way it was before 0.7.0
    return out;
  }

  function saveSettings(data) {
    const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const key of Object.keys(SETTINGS_DEFAULTS)) {
      if (!(key in data)) continue;
      if (key === 'calendars') {
        const cals = (Array.isArray(data.calendars) ? data.calendars : [])
          .filter((c) => c && c.url)
          .map((c) => ({ name: String(c.name || 'Calendar'), url: String(c.url).trim(), color: String(c.color || '#3b6ea5') }));
        stmt.run(key, JSON.stringify(cals));
      } else if (key === 'ha_entities') {
        stmt.run(key, JSON.stringify(cleanEntities(data.ha_entities)));
      } else if (key === 'ha_names') {
        stmt.run(key, JSON.stringify(cleanNames(data.ha_names)));
      } else if (key === 'ha_weather') {
        stmt.run(key, cleanWeather(data.ha_weather));
      } else if (key === 'ha_air') {
        stmt.run(key, cleanAir(data.ha_air));
      } else if (key === 'wall_night_from' || key === 'wall_night_to') {
        stmt.run(key, cleanTime(data[key]));
      } else if (key === 'waste') {
        stmt.run(key, JSON.stringify(cleanWaste(data.waste)));
      } else if (key === 'countdown') {
        stmt.run(key, JSON.stringify(cleanCountdown(data.countdown)));
      } else if (key === 'timetable') {
        stmt.run(key, JSON.stringify(cleanTimetable(data.timetable)));
      } else {
        stmt.run(key, String(data[key] ?? '').trim());
      }
    }
    if ('budget_csv_path' in data) budgetError = null;
  }

  // Writes a history entry and, when it cost money, mirrors it into the budget CSV.
  function addLog(entry) {
    const id = insert('log', entry);
    if (entry.cost != null && Number(entry.cost) !== 0) {
      const s = settings();
      if (s.budget_csv_path) {
        const thing = entry.item_id ? get('SELECT name FROM items WHERE id = ?', entry.item_id)?.name : '';
        try {
          appendExpense(s.budget_csv_path, expenseRow(entry, s.currency, thing));
          budgetError = null;
        } catch (e) {
          budgetError = `Nie udało się zapisać do ${s.budget_csv_path}: ${e.message}`;
        }
      }
    }
    return id;
  }

  function state(today = localToday()) {
    const items = all('SELECT * FROM items ORDER BY name COLLATE NOCASE');
    const byId = new Map(items.map((i) => [i.id, i]));
    const tasks = all('SELECT * FROM tasks WHERE archived = 0 ORDER BY title COLLATE NOCASE')
      .map((t) => ({ ...t, schedule: taskSchedule(t, byId.get(t.item_id), today) }));
    const parts = all('SELECT * FROM parts ORDER BY name COLLATE NOCASE')
      .map((p) => ({ ...p, schedule: partSchedule(p, today) }));
    const log = all('SELECT * FROM log ORDER BY date DESC, id DESC');
    const settlements = all('SELECT * FROM settlements ORDER BY date DESC, id DESC')
      .map((e) => ({ ...e, share: settlementShare(e) }));
    const s = settings();
    return {
      today,
      items: items.map((i) => ({ ...i })),
      tasks,
      parts,
      log: log.map((l) => ({ ...l })),
      settlements,
      balance: settlementBalance(settlements),
      files: Object.fromEntries(all('SELECT key, updated_at FROM files').map((f) => [f.key, f.updated_at])),
      lists: lists(),
      settings: s,
      budget: { path: s.budget_csv_path, resolved: resolvePath(s.budget_csv_path), error: budgetError },
    };
  }

  function bumpOdometer(itemId, km, date) {
    if (itemId == null || km == null) return;
    const item = find('items', itemId);
    if (item.odometer_km == null || km > item.odometer_km) {
      update('items', itemId, { odometer_km: km, odometer_date: date });
    }
  }

  function completeTask(id, { date, km = null, cost = null, budget_category = null, note = null }) {
    if (!date) throw new HttpError(400, 'Podaj datę wykonania.');
    return transaction(() => {
      const task = find('tasks', id);
      const recurring = (task.repeat_every && task.repeat_unit) || task.interval_km;
      addLog({
        item_id: task.item_id, task_id: id, person: task.person, date, title: task.title, km, cost,
        budget_category: budget_category || task.budget_category, note,
      });
      if (recurring) {
        update('tasks', id, { last_done_date: date, last_done_km: km ?? task.last_done_km, due_date: null, due_km: null });
      } else {
        update('tasks', id, { archived: 1 });
      }
      bumpOdometer(task.item_id, km, date);
    });
  }

  function replacePart(id, { date, note = null }) {
    if (!date) throw new HttpError(400, 'Podaj datę wymiany.');
    return transaction(() => {
      const part = find('parts', id);
      update('parts', id, { installed_date: date, stock: Math.max(0, part.stock - 1) });
      addLog({ item_id: part.item_id, part_id: id, date, title: `Wymieniono: ${part.name}`, note, budget_category: part.budget_category });
    });
  }

  function restockPart(id, { date, quantity, cost = null, budget_category = null, note = null }) {
    const qty = Number(quantity);
    if (!date) throw new HttpError(400, 'Podaj datę zakupu.');
    if (!Number.isInteger(qty) || qty < 1) throw new HttpError(400, 'Liczba sztuk musi być liczbą całkowitą, co najmniej 1.');
    return transaction(() => {
      const part = find('parts', id);
      update('parts', id, { stock: part.stock + qty });
      addLog({
        item_id: part.item_id, part_id: id, date, title: `Kupiono ${qty} × ${part.name}`, cost, note,
        budget_category: budget_category || part.budget_category,
      });
    });
  }

  function updateOdometer(id, { km, date }) {
    if (km == null || Number.isNaN(Number(km))) throw new HttpError(400, 'Podaj stan licznika w km.');
    update('items', id, { odometer_km: Number(km), odometer_date: date || localToday() });
  }

  // A car carries two well-known tasks: the yearly technical inspection (badanie techniczne),
  // due on a date, and the workshop service (przegląd), due on a date and/or at a mileage.
  // Both repeat yearly once marked done.
  const carTask = (itemId, kind) => get('SELECT * FROM tasks WHERE item_id = ? AND kind = ? AND archived = 0', itemId, kind);
  const CAR_TASKS = {
    inspection: { title: 'Badanie techniczne', repeat_every: 1, repeat_unit: 'year', budget_category: 'Samochód' },
    service: { title: 'Przegląd serwisowy', repeat_every: 1, repeat_unit: 'year', budget_category: 'Samochód' },
  };

  function upsertCarTask(itemId, kind, values) {
    const existing = carTask(itemId, kind);
    if (existing) return update('tasks', existing.id, values);
    if (Object.values(values).some((v) => v != null)) insert('tasks', { item_id: itemId, kind, ...CAR_TASKS[kind], ...values });
  }

  function saveCar(id, data) {
    const name = String(data.name ?? '').trim();
    if (!name) throw new HttpError(400, 'Podaj nazwę samochodu.');
    const blank = (v) => (v === '' || v === undefined ? null : v);
    return transaction(() => {
      const item = { name, plate: blank(data.plate), category: 'vehicle' };
      const km = blank(data.odometer_km);
      let carId = id;
      if (id) {
        const current = find('items', id);
        if (km != null && Number(km) !== current.odometer_km) Object.assign(item, { odometer_km: Number(km), odometer_date: localToday() });
        update('items', id, item);
      } else {
        if (km != null) Object.assign(item, { odometer_km: Number(km), odometer_date: localToday() });
        carId = insert('items', item);
      }
      const serviceKm = blank(data.service_km);
      upsertCarTask(carId, 'inspection', { due_date: blank(data.inspection_next) });
      upsertCarTask(carId, 'service', { due_date: blank(data.service_due), due_km: serviceKm == null ? null : Number(serviceKm) });
      return carId;
    });
  }

  function lists() {
    const items = all('SELECT id, list_id, name, packed FROM list_items ORDER BY id DESC');
    return all('SELECT id, name, date FROM lists ORDER BY id DESC').map((l) => ({
      ...l,
      items: items.filter((i) => i.list_id === l.id).map(({ id, name, packed }) => ({ id, name, packed: Boolean(packed) })),
    }));
  }

  function listHead(data) {
    const name = String(data.name ?? '').trim().slice(0, 80);
    if (!name) throw new HttpError(400, 'Podaj nazwę listy.');
    const date = data.date || null;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Nieprawidłowa data.');
    return { name, date };
  }

  // The newest item is shown first, so a batch goes in backwards to be read in its own order.
  const insertItems = (listId, names) => [...names].reverse().forEach((name) => insert('list_items', { list_id: listId, name }));

  // `from` is where the first items come from: "template:<key>", "list:<id>" (all unpacked again) or nothing.
  function createList(data) {
    const head = listHead(data);
    const [source, key] = String(data.from ?? '').split(':');
    return transaction(() => {
      let names = [];
      if (source === 'template') names = PACKING_TEMPLATES.find((t) => t.key === key)?.items ?? [];
      if (source === 'list') {
        find('lists', Number(key));
        names = all('SELECT name FROM list_items WHERE list_id = ? ORDER BY id DESC', Number(key)).map((i) => i.name);
      }
      const id = insert('lists', head);
      insertItems(id, names);
      return id;
    });
  }

  const updateList = (id, data) => update('lists', id, listHead(data));

  // Two people often think of the same thing, so what is already on the list is not added again.
  function addListItems(listId, text) {
    const names = splitItems(text);
    if (!names.length) throw new HttpError(400, 'Wpisz, co zabrać.');
    return transaction(() => {
      find('lists', listId);
      const have = all('SELECT name FROM list_items WHERE list_id = ?', listId).map((i) => i.name);
      const already = names.filter((n) => have.some((h) => sameName(h, n)));
      const added = names.filter((n) => !already.includes(n));
      if (have.length + added.length > 500) throw new HttpError(400, 'Na liście może być najwyżej 500 rzeczy.');
      insertItems(listId, added);
      return { already };
    });
  }

  // The wanted state is sent, not a toggle, so two people ticking the same thing agree.
  const packItem = (id, packed) => update('list_items', id, { packed: Boolean(packed) });

  function putFile(key, mime, data) {
    db.prepare(`INSERT INTO files (key, mime, data, updated_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`).run(key, mime, data);
  }
  const getFile = (key) => get('SELECT mime, data FROM files WHERE key = ?', key);
  const deleteFile = (key) => db.prepare('DELETE FROM files WHERE key = ?').run(key);

  function isEmpty() {
    return !get('SELECT 1 AS x FROM items LIMIT 1') && !get('SELECT 1 AS x FROM tasks LIMIT 1');
  }

  // Example household, dated relative to today so statuses always look realistic.
  function seedExamples(today = localToday()) {
    const d = (n) => addDays(today, n);
    return transaction(() => {
      const car = insert('items', {
        name: 'Samochód', category: 'vehicle', details: 'Przykład. Kombi, 2019, benzyna.',
        odometer_km: 84200, odometer_date: d(-3),
      });
      const house = insert('items', { name: 'Dom', category: 'home', details: 'Przykład. Kocioł gazowy, komin, rynny.' });
      const coffee = insert('items', { name: 'Ekspres do kawy', category: 'appliance', details: 'Przykład. Ekspres ciśnieniowy z młynkiem.' });

      insert('tasks', { item_id: car, title: 'Wymiana oleju i filtra', repeat_every: 1, repeat_unit: 'year', interval_km: 15000, last_done_date: d(-326), last_done_km: 70100, budget_category: 'Samochód' });
      insert('tasks', { item_id: car, title: 'Przegląd techniczny', repeat_every: 1, repeat_unit: 'year', last_done_date: addInterval(d(-3), -1, 'year'), budget_category: 'Samochód' });
      insert('tasks', { item_id: car, title: 'Zmiana opon na zimowe', repeat_every: 1, repeat_unit: 'year', due_date: d(21), budget_category: 'Samochód' });
      insert('tasks', { item_id: car, title: 'Odnowienie OC/AC', repeat_every: 1, repeat_unit: 'year', last_done_date: addInterval(d(29), -1, 'year'), budget_category: 'Ubezpieczenia' });
      insert('tasks', { item_id: house, title: 'Serwis kotła', repeat_every: 1, repeat_unit: 'year', last_done_date: addInterval(d(16), -1, 'year'), budget_category: 'Dom' });
      insert('tasks', { item_id: house, title: 'Kominiarz', repeat_every: 1, repeat_unit: 'year', last_done_date: addInterval(d(-19), -1, 'year'), budget_category: 'Dom' });
      insert('tasks', { item_id: house, title: 'Czyszczenie rynien', repeat_every: 6, repeat_unit: 'month', last_done_date: d(-120), budget_category: 'Dom' });
      insert('tasks', { item_id: house, title: 'Test czujników dymu', repeat_every: 3, repeat_unit: 'month', last_done_date: d(-60) });
      insert('tasks', { item_id: coffee, title: 'Odkamienianie', repeat_every: 6, repeat_unit: 'week', last_done_date: d(-37) });
      insert('tasks', { title: 'Wyrobić nowy paszport', due_date: d(48), notes: 'Przykładowe przypomnienie. Umówić wizytę w urzędzie.' });
      insert('tasks', { title: 'Podatek od nieruchomości, IV rata', due_date: d(11), budget_category: 'Podatki' });

      insert('parts', { item_id: coffee, name: 'Filtr wody', sku: 'Intenza+', stock: 1, min_stock: 2, life_every: 2, life_unit: 'month', installed_date: d(-45), unit_cost: 59, budget_category: 'Gospodarstwo' });
      insert('parts', { item_id: coffee, name: 'Odkamieniacz', stock: 2, min_stock: 1, unit_cost: 35, budget_category: 'Gospodarstwo' });
      insert('parts', { item_id: car, name: 'Pióra wycieraczek', sku: '600/475 mm', stock: 0, min_stock: 1, life_every: 1, life_unit: 'year', installed_date: d(-300), unit_cost: 89, budget_category: 'Samochód' });
      insert('parts', { item_id: house, name: 'Bateria 9V do czujnika dymu', stock: 4, min_stock: 2, unit_cost: 12, budget_category: 'Dom' });
      insert('parts', { item_id: house, name: 'Filtr rekuperatora G4', stock: 1, min_stock: 1, life_every: 3, life_unit: 'month', installed_date: d(-80), unit_cost: 140, budget_category: 'Dom' });

      const history = [
        [car, d(-326), 'Wymiana oleju i filtra', 70100, 640, 'Samochód'],
        [house, d(-200), 'Naprawa rynny', null, 450, 'Dom'],
        [coffee, d(-150), 'Kupiono 3 × Filtr wody', null, 177, 'Gospodarstwo'],
        [car, d(-95), 'Klocki hamulcowe, przód', 79800, 820, 'Samochód'],
        [house, d(-120), 'Czyszczenie rynien', null, 300, 'Dom'],
        [coffee, d(-37), 'Odkamienianie', null, null, null],
        [car, d(-20), 'Myjnia i wosk', null, 120, 'Samochód'],
        [house, d(-8), 'Hydraulik, kran w kuchni', null, 260, 'Dom'],
      ];
      for (const [item_id, date, title, km, cost, budget_category] of history) {
        insert('log', { item_id, date, title, km, cost, budget_category, note: 'Przykładowy wpis' });
      }
    });
  }

  return {
    state, settings, saveSettings, insert, update, remove, find, addLog,
    completeTask, replacePart, restockPart, updateOdometer, saveCar,
    lists, createList, updateList, addListItems, packItem, putFile, getFile, deleteFile, isEmpty, seedExamples,
  };
}
