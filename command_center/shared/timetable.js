// The weekly plan of lessons and activities. Shared by the server, the browser and the tests.
// days maps a weekday (1 = Monday … 7 = Sunday) to entries { start, end, what }; times are 'HH:MM' or ''.
// off lists school breaks { from, to, what }, both days included. Public holidays are known without it.
import { parseDay, addDays, ymd } from './schedule.js';
import { holidayName } from './holidays.js';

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

export const cleanDay = (v) => {
  const s = String(v ?? '');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && ymd(parseDay(s)) === s ? s : '';
};
const dayFrom = (s) => {
  const [d, m, y] = s.split('.');
  return cleanDay(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
};
const dayText = (s) => s.split('-').reverse().join('.');

// Breaks, one per line: '18.01.2027–31.01.2027 Ferie zimowe', or a single date. Returns { off, errors }.
export function parseOff(text) {
  const off = [];
  const errors = [];
  String(text ?? '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const where = `Dni wolne, wiersz ${i + 1}`;
    const m = /^(\d{1,2}\.\d{1,2}\.\d{4})(?:\s*[-–—]\s*(\d{1,2}\.\d{1,2}\.\d{4}))?(?:\s+(.+))?$/.exec(line);
    if (!m) return errors.push(`${where}: wpisz daty i nazwę, np. „18.01.2027–31.01.2027 Ferie zimowe”.`);
    const from = dayFrom(m[1]);
    const to = m[2] ? dayFrom(m[2]) : from;
    if (!from || !to) return errors.push(`${where}: nie ma takiej daty.`);
    if (to < from) return errors.push(`${where}: koniec wypada przed początkiem.`);
    off.push({ from, to, what: m[3] || 'Dzień wolny' });
  });
  return { off, errors };
}

export const offRange = (o) => [o.from, o.to].filter((d, i) => !i || d !== o.from).map(dayText).join('–');
export const offText = (off) => off.map((o) => `${offRange(o)} ${o.what}`).join('\n');

// Why there are no classes that day, or ''. The break's name says more than the holiday inside it.
export const dayOff = (off, day) => (off || []).find((o) => o.from <= day && day <= o.to)?.what || holidayName(day);

// Today's entries until the last one ends, then those of the next day that has any and is not off.
// Looks far enough ahead to see past the summer break.
export function nextPlanDay({ days, off }, today, now) {
  for (let offset = 0; offset < 90; offset++) {
    const day = addDays(today, offset);
    const entries = dayOff(off, day) ? [] : days[weekdayOf(day)] || [];
    if (!entries.length) continue;
    if (offset === 0 && entries.every((e) => e.end && e.end <= now)) continue;
    return { day, offset, entries };
  }
  return null;
}
