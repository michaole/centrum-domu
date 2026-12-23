import { parseICS, expandEvents } from './ical.js';

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map(); // url -> { at, events }

async function load(url, force) {
  const hit = cache.get(url);
  if (hit && !force && Date.now() - hit.at < CACHE_MS) return hit.events;
  const res = await fetch(url.replace(/^webcal:/i, 'https:'), { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`the server answered ${res.status} ${res.statusText}`);
  const text = await res.text();
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('the address did not return an iCal feed');
  const events = parseICS(text);
  cache.set(url, { at: Date.now(), events });
  return events;
}

export async function calendarEvents(calendars, from, to, { force = false } = {}) {
  const errors = [];
  const lists = await Promise.all(calendars.map(async (cal) => {
    try {
      return expandEvents(await load(cal.url, force), from, to)
        .map((e) => ({ ...e, calendar: cal.name, color: cal.color }));
    } catch (e) {
      errors.push(`${cal.name}: ${e.message}`);
      return [];
    }
  }));
  return { events: lists.flat().sort((a, b) => a.start.localeCompare(b.start)), errors };
}
