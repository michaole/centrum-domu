import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CSV_HEADER = ['Data', 'Kategoria', 'Opis', 'Kwota', 'Waluta', 'Rzecz'];

export function resolvePath(p) {
  if (!p) return null;
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : path.resolve(p);
}

function cell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvLine(values) {
  return values.map(cell).join(',') + '\n';
}

export function expenseRow(entry, currency, thingName) {
  return [entry.date, entry.budget_category || 'Dom', entry.title, Number(entry.cost).toFixed(2), currency, thingName || ''];
}

// Appends one expense to the household budget CSV, creating it with a header the first time.
export function appendExpense(filePath, row) {
  const file = resolvePath(filePath);
  if (!file) return;
  mkdirSync(path.dirname(file), { recursive: true });
  const prefix = existsSync(file) ? '' : csvLine(CSV_HEADER);
  appendFileSync(file, prefix + csvLine(row));
}
