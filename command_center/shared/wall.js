// Rules for the wall screen that depend on the time of day. Shared by the browser and the tests.
// Times are 'HH:MM' strings, dates are 'YYYY-MM-DD'.
import { addDays } from './schedule.js';

export const WASTE_EVENING = '17:00'; // from now on, tomorrow's collection gets the large banner
export const WASTE_MORNING = '12:00'; // until now, today's collection keeps it

const isFee = (t) => t.name.startsWith('Opłata');

// True inside the night window. The window may cross midnight; an empty or equal bound turns it off.
export function isNight(now, from, to) {
  if (!from || !to || from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

// What to say about waste right now: { when: 'today' | 'tomorrow' | null, types, big, fee }, or null.
export function wasteNotice(dates, today, now) {
  const on = (day) => dates.find((d) => d.date === day)?.types ?? [];
  const todays = on(today);
  const tomorrows = on(addDays(today, 1));
  const pickup = { today: todays.filter((t) => !isFee(t)), tomorrow: tomorrows.filter((t) => !isFee(t)) };
  const fee = todays.some(isFee) ? 'today' : tomorrows.some(isFee) ? 'tomorrow' : null;
  const evening = now >= WASTE_EVENING;
  const when = pickup.tomorrow.length && (evening || !pickup.today.length) ? 'tomorrow' : pickup.today.length ? 'today' : null;
  if (!when && !fee) return null;
  return { when, types: when ? pickup[when] : [], big: when === 'tomorrow' ? evening : when === 'today' && now < WASTE_MORNING, fee };
}
