// Polish public holidays. Shared by the browser and the tests.
import { addDays } from './schedule.js';

const FIXED = {
  '01-01': 'Nowy Rok', '01-06': 'Trzech Króli', '05-01': 'Święto Pracy', '05-03': 'Święto Konstytucji 3 Maja',
  '08-15': 'Wniebowzięcie NMP', '11-01': 'Wszystkich Świętych', '11-11': 'Święto Niepodległości',
  '12-24': 'Wigilia', '12-25': 'Boże Narodzenie', '12-26': 'Boże Narodzenie',
};

// Gregorian Easter Sunday (the anonymous algorithm).
export function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${year}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}

// The name of the public holiday on that day, or ''.
export function holidayName(day) {
  const sunday = easter(Number(day.slice(0, 4)));
  const moving = { [sunday]: 'Wielkanoc', [addDays(sunday, 1)]: 'Poniedziałek Wielkanocny', [addDays(sunday, 49)]: 'Zielone Świątki', [addDays(sunday, 60)]: 'Boże Ciało' };
  return FIXED[day.slice(5)] || moving[day] || '';
}
