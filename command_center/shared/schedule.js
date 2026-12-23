// Date math and due-status rules. Shared by the server and the browser.
// Dates are plain 'YYYY-MM-DD' strings; arithmetic runs in UTC so DST never shifts a day.

export const SOON_DAYS = 14;
export const RANK = { overdue: 3, soon: 2, ok: 1, none: 0 };
export const UNITS = ['day', 'week', 'month', 'year'];

const pad = (n) => String(n).padStart(2, '0');

export function ymd(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function parseDay(s) {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function localToday(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function addDays(s, n) {
  const d = parseDay(s);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
}

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// Adds calendar months, clamping to the last day (31 Jan + 1 month = 28/29 Feb).
export function addMonths(s, n) {
  const d = parseDay(s);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  d.setUTCDate(Math.min(day, daysInMonth(d.getUTCFullYear(), d.getUTCMonth() + 1)));
  return ymd(d);
}

export function addInterval(s, every, unit) {
  switch (unit) {
    case 'day': return addDays(s, every);
    case 'week': return addDays(s, every * 7);
    case 'month': return addMonths(s, every);
    case 'year': return addMonths(s, every * 12);
    default: throw new Error(`Unknown interval unit: ${unit}`);
  }
}

export function daysBetween(a, b) {
  return Math.round((parseDay(b) - parseDay(a)) / 86400000);
}

function statusFor(daysLeft, kmLeft, soonKm) {
  if (daysLeft == null && kmLeft == null) return 'none';
  if ((daysLeft != null && daysLeft < 0) || (kmLeft != null && kmLeft <= 0)) return 'overdue';
  if ((daysLeft != null && daysLeft <= SOON_DAYS) || (kmLeft != null && kmLeft <= soonKm)) return 'soon';
  return 'ok';
}

// A task is due on its explicit due_date, otherwise one interval after it was last done.
// Vehicle tasks can also fall due by distance (an explicit due_km, or interval_km after the
// last time); whichever comes first wins.
export function taskSchedule(task, item, today) {
  const dueDate = task.due_date
    || (task.repeat_every && task.repeat_unit && task.last_done_date
      ? addInterval(task.last_done_date, task.repeat_every, task.repeat_unit)
      : null);
  const dueKm = task.due_km
    ?? (task.interval_km && task.last_done_km != null ? task.last_done_km + task.interval_km : null);
  const odometer = item?.odometer_km ?? null;
  const daysLeft = dueDate ? daysBetween(today, dueDate) : null;
  const kmLeft = dueKm != null && odometer != null ? dueKm - odometer : null;
  const soonKm = task.interval_km ? Math.max(500, Math.round(task.interval_km * 0.1)) : 1000;
  return {
    due_date: dueDate,
    due_km: dueKm,
    days_left: daysLeft,
    km_left: kmLeft,
    recurring: Boolean((task.repeat_every && task.repeat_unit) || task.interval_km),
    status: statusFor(daysLeft, kmLeft, soonKm),
  };
}

// A part has two clocks: how long the installed one lasts, and how many spares are on the shelf.
export function partSchedule(part, today) {
  const replaceDate = part.installed_date && part.life_every && part.life_unit
    ? addInterval(part.installed_date, part.life_every, part.life_unit)
    : null;
  const daysLeft = replaceDate ? daysBetween(today, replaceDate) : null;
  const lifeDays = replaceDate ? daysBetween(part.installed_date, replaceDate) : null;
  const lifeLeft = lifeDays ? Math.max(0, Math.min(1, daysLeft / lifeDays)) : null;
  const life = statusFor(daysLeft, null, 0);
  const stock = part.min_stock > 0 && part.stock <= 0 ? 'out' : part.stock < part.min_stock ? 'low' : 'ok';
  let status = life;
  if (stock !== 'ok' && RANK[status] < RANK.soon) status = 'soon';
  return { replace_date: replaceDate, days_left: daysLeft, life_left: lifeLeft, life, stock, status };
}
