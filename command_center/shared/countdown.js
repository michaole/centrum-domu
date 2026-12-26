// Days left to the winter and summer breaks and to dates people add, such as birthdays and trips.
// Shared by the server, the browser and the tests.
// An added date is { date, what }; date is 'YYYY-MM-DD', or 'MM-DD' when it comes back every year.
import { addDays, daysBetween } from './schedule.js';
import { cleanDay } from './timetable.js';

// Checked against a leap year, so 29 February is a valid birthday.
export const cleanCountdownDate = (v) => (/^\d{2}-\d{2}$/.test(String(v ?? '')) ? cleanDay(`2024-${v}`).slice(5) : cleanDay(v));

// Dates, one per line: '3.05 Urodziny Oli' every year, '12.07.2027 Wyjazd' once. Returns { dates, errors }.
export function parseCountdown(text) {
  const dates = [];
  const errors = [];
  String(text ?? '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const where = `Odliczanie, wiersz ${i + 1}`;
    const m = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\.?\s+(\D.*)$/.exec(line);
    if (!m) return errors.push(`${where}: wpisz datę i nazwę, np. „3.05 Urodziny Oli”.`);
    const date = cleanCountdownDate([m[3], m[2].padStart(2, '0'), m[1].padStart(2, '0')].filter(Boolean).join('-'));
    if (!date) return errors.push(`${where}: nie ma takiej daty.`);
    dates.push({ date, what: m[4] });
  });
  return { dates, errors };
}

export const countdownText = (dates) => dates.map((d) => `${d.date.split('-').reverse().join('.')} ${d.what}`).join('\n');

// The next time a yearly date comes; 29 February falls on the 28th in other years.
function nextYearly(monthDay, today) {
  const inYear = (y) => cleanDay(`${y}-${monthDay}`) || `${y}-02-28`;
  const year = Number(today.slice(0, 4));
  return inYear(year) >= today ? inYear(year) : inYear(year + 1);
}

// What to count down to, nearest first: { what, days }. A break that is on has { what, left } instead,
// the days that remain with today included. Of the school breaks only ferie and wakacje count.
export function countdowns(dates, off, today) {
  const breaks = [/ferie/i, /wakacj/i]
    .map((name) => (off || []).filter((o) => name.test(o.what) && o.to >= today).sort((a, b) => a.from.localeCompare(b.from))[0])
    .filter(Boolean)
    .map((o) => (o.from <= today
      ? { what: o.what, days: 0, left: daysBetween(today, addDays(o.to, 1)) }
      : { what: o.what, days: daysBetween(today, o.from) }));
  const added = (dates || [])
    .map((d) => ({ what: d.what, days: daysBetween(today, d.date.length === 5 ? nextYearly(d.date, today) : d.date) }))
    .filter((d) => d.days >= 0);
  return [...breaks, ...added].sort((a, b) => a.days - b.days);
}
