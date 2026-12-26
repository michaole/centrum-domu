// The weekly plan of lessons and activities. Shared by the server, the browser and the tests.
// days maps a weekday (1 = Monday … 7 = Sunday) to entries { start, end, what }; times are 'HH:MM' or ''.
import { parseDay, addDays } from './schedule.js';

export const WEEKDAYS = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
export const weekdayOf = (day) => ((parseDay(day).getUTCDay() + 6) % 7) + 1;

export function cleanClock(v) {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(String(v ?? '').trim());
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}

// 'Środa:' and 'sroda' both mean 3; anything else is 0.
const plain = (s) => s.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const weekdayNamed = (line) => WEEKDAYS.map(plain).indexOf(plain(line).replace(/:$/, '').trim()) + 1;

// Reads the plan as people write it: a line with the day, then lines such as '8:00–12:35 Lekcje'.
// Returns { days, errors }; errors name the lines that could not be read.
export function parsePlan(text) {
  const days = {};
  const errors = [];
  let weekday = 0;
  String(text ?? '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const named = weekdayNamed(line);
    if (named) {
      weekday = named;
      days[weekday] = days[weekday] || [];
      return;
    }
    if (!weekday) return errors.push(`Wiersz ${i + 1}: najpierw wpisz dzień, np. „Poniedziałek”.`);
    const m = /^(\d{1,2}[:.]\d{2})(?:\s*[-–—]\s*(\d{1,2}[:.]\d{2}))?\s+(.+)$/.exec(line);
    if (!m) {
      if (/^\d/.test(line)) return errors.push(`Wiersz ${i + 1}: wpisz godziny i nazwę, np. „8:00–12:35 Lekcje”.`);
      return days[weekday].push({ start: '', end: '', what: line });
    }
    const start = cleanClock(m[1]);
    const end = m[2] ? cleanClock(m[2]) : '';
    if (!start || (m[2] && !end)) return errors.push(`Wiersz ${i + 1}: nie ma takiej godziny.`);
    if (end && end <= start) return errors.push(`Wiersz ${i + 1}: koniec wypada przed początkiem.`);
    days[weekday].push({ start, end, what: m[3] });
  });
  return { days, errors };
}

export const hours = (e) => [e.start, e.end].filter(Boolean).join('–');

export function planText(days) {
  return WEEKDAYS.map((name, i) => [name, days[i + 1] || []])
    .filter(([, list]) => list.length)
    .map(([name, list]) => [name, ...list.map((e) => [hours(e), e.what].filter(Boolean).join(' '))].join('\n'))
    .join('\n\n');
}

export const hasPlan = (days) => Object.values(days).some((list) => list.length);

// Today's entries until the last one ends, then those of the next day that has any.
export function nextPlanDay(days, today, now) {
  for (let offset = 0; offset < 8; offset++) {
    const day = addDays(today, offset);
    const entries = days[weekdayOf(day)] || [];
    if (!entries.length) continue;
    if (offset === 0 && entries.every((e) => e.end && e.end <= now)) continue;
    return { day, offset, entries };
  }
  return null;
}
