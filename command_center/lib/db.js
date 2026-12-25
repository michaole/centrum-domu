import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'home',
  plate         TEXT,
  details       TEXT,
  odometer_km   INTEGER,
  odometer_date TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tasks (
  id              INTEGER PRIMARY KEY,
  item_id         INTEGER REFERENCES items(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  kind            TEXT,
  person          TEXT,
  notes           TEXT,
  due_date        TEXT,
  due_km          INTEGER,
  repeat_every    INTEGER,
  repeat_unit     TEXT CHECK (repeat_unit IN ('day', 'week', 'month', 'year')),
  interval_km     INTEGER,
  last_done_date  TEXT,
  last_done_km    INTEGER,
  budget_category TEXT,
  archived        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS parts (
  id              INTEGER PRIMARY KEY,
  item_id         INTEGER REFERENCES items(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  sku             TEXT,
  stock           INTEGER NOT NULL DEFAULT 0,
  min_stock       INTEGER NOT NULL DEFAULT 0,
  life_every      INTEGER,
  life_unit       TEXT CHECK (life_unit IN ('day', 'week', 'month', 'year')),
  installed_date  TEXT,
  unit_cost       REAL,
  buy_url         TEXT,
  budget_category TEXT,
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS log (
  id              INTEGER PRIMARY KEY,
  item_id         INTEGER REFERENCES items(id) ON DELETE SET NULL,
  task_id         INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  part_id         INTEGER REFERENCES parts(id) ON DELETE SET NULL,
  person          TEXT,
  date            TEXT NOT NULL,
  title           TEXT NOT NULL,
  km              INTEGER,
  cost            REAL,
  budget_category TEXT,
  note            TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Money between the two of us. A positive share means the partner owes me.
CREATE TABLE IF NOT EXISTS settlements (
  id         INTEGER PRIMARY KEY,
  date       TEXT NOT NULL,
  title      TEXT NOT NULL,
  amount     REAL NOT NULL CHECK (amount > 0),
  paid_by    TEXT NOT NULL CHECK (paid_by IN ('me', 'partner')),
  split      TEXT NOT NULL DEFAULT 'half' CHECK (split IN ('half', 'full')),
  kind       TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'payment')),
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Things to take on a trip; everyone in the household edits the same lists.
CREATE TABLE IF NOT EXISTS lists (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  date       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS list_items (
  id         INTEGER PRIMARY KEY,
  list_id    INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  packed     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Small uploaded images, such as the photo of the school timetable.
CREATE TABLE IF NOT EXISTS files (
  key        TEXT PRIMARY KEY,
  mime       TEXT NOT NULL,
  data       BLOB NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);
`;

// Columns added after the first release; ALTER keeps existing databases (e.g. on Railway) intact.
const MIGRATIONS = [
  ['items', 'plate', 'TEXT'],
  ['tasks', 'kind', 'TEXT'],
  ['tasks', 'due_km', 'INTEGER'],
  ['tasks', 'person', 'TEXT'],
  ['log', 'person', 'TEXT'],
];

function migrate(db) {
  for (const [table, column, type] of MIGRATIONS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}
