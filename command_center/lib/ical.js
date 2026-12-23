// Minimal iCalendar (RFC 5545) reader: enough for Google, Apple and Outlook feeds.
// Supports all-day and timed events, TZID, RRULE (DAILY/WEEKLY/MONTHLY/YEARLY with
// INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH), EXDATE and moved instances.

import { addDays, parseDay, daysBetween, daysInMonth } from '../shared/schedule.js';

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const pad = (n) => String(n).padStart(2, '0');

function parseLine(line) {
  let i = 0;
  let quoted = false;
  for (; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ':' && !quoted) break;
  }
  const [name, ...rawParams] = line.slice(0, i).split(';');
  const params = {};
  for (const p of rawParams) {
    const eq = p.indexOf('=');
    params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}

const unescapeText = (v) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

// Returns { day: 'YYYY-MM-DD', time: [h, m, s] | null, tz: 'UTC' | tzid | null (floating) }.
export function parseIcalDate(value, params = {}) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/.exec(value.trim());
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  if (params.VALUE === 'DATE' || m[4] === undefined) return { day, time: null, tz: null };
  return { day, time: [Number(m[4]), Number(m[5]), Number(m[6] || 0)], tz: m[7] ? 'UTC' : params.TZID || null };
}

export function parseICS(text) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const events = [];
  let cur = null;
  let nested = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const { name, params, value } = parseLine(line);
    if (name === 'BEGIN') {
      if (value === 'VEVENT' && !cur) cur = { exdates: new Set() };
      else if (cur) nested++;
      continue;
    }
    if (name === 'END') {
      if (cur && nested) nested--;
      else if (value === 'VEVENT' && cur) {
        if (cur.start && cur.status !== 'CANCELLED') events.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur || nested) continue;
    switch (name) {
      case 'UID': cur.uid = value; break;
      case 'SUMMARY': cur.title = unescapeText(value); break;
      case 'LOCATION': cur.location = unescapeText(value); break;
      case 'STATUS': cur.status = value.toUpperCase(); break;
      case 'DTSTART': cur.start = parseIcalDate(value, params); break;
      case 'DTEND': cur.end = parseIcalDate(value, params); break;
      case 'DURATION': cur.duration = parseDuration(value); break;
      case 'RRULE': cur.rrule = parseRRule(value); break;
      case 'RECURRENCE-ID': cur.recurrenceId = parseIcalDate(value, params); break;
      case 'EXDATE':
        for (const v of value.split(',')) {
          const d = parseIcalDate(v, params);
          if (d) cur.exdates.add(d.day);
        }
        break;
    }
  }
  return events;
}

function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const ms = ((+m[2] || 0) * 7 * 86400 + (+m[3] || 0) * 86400 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

export function parseRRule(value) {
  const r = {};
  for (const part of value.split(';')) {
    const [k, v] = part.split('=');
    r[k.toUpperCase()] = v;
  }
  return {
    freq: r.FREQ,
    interval: Number(r.INTERVAL) || 1,
    count: r.COUNT ? Number(r.COUNT) : null,
    until: r.UNTIL ? parseIcalDate(r.UNTIL)?.day : null,
    byday: r.BYDAY ? r.BYDAY.split(',').map((s) => {
      const m = /^([+-]?\d+)?([A-Z]{2})$/.exec(s.trim().toUpperCase());
      return m ? { n: m[1] ? Number(m[1]) : 0, wd: m[2] } : null;
    }).filter(Boolean) : null,
    bymonthday: r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : null,
    bymonth: r.BYMONTH ? r.BYMONTH.split(',').map(Number) : null,
  };
}

const mondayOf = (day) => addDays(day, -((parseDay(day).getUTCDay() + 6) % 7));

function ruleMatcher(rule, startDay) {
  const s = parseDay(startDay);
  const [sy, sm, sd] = [s.getUTCFullYear(), s.getUTCMonth() + 1, s.getUTCDate()];
  const swd = WEEKDAYS[s.getUTCDay()];
  const startMonday = mondayOf(startDay);
  return (day) => {
    const d = parseDay(day);
    const [y, m, dd] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
    const wd = WEEKDAYS[d.getUTCDay()];
    const last = daysInMonth(y, m);
    switch (rule.freq) {
      case 'DAILY': if (daysBetween(startDay, day) % rule.interval) return false; break;
      case 'WEEKLY': if ((daysBetween(startMonday, mondayOf(day)) / 7) % rule.interval) return false; break;
      case 'MONTHLY': if (((y - sy) * 12 + m - sm) % rule.interval) return false; break;
      case 'YEARLY': if ((y - sy) % rule.interval) return false; break;
      default: return false;
    }
    if (rule.bymonth) {
      if (!rule.bymonth.includes(m)) return false;
    } else if (rule.freq === 'YEARLY' && m !== sm) return false;
    if (rule.bymonthday && !rule.bymonthday.some((n) => (n > 0 ? n : last + 1 + n) === dd)) return false;
    if (rule.byday) {
      const ok = rule.byday.some((b) => b.wd === wd && (!b.n
        || (b.n > 0 ? Math.ceil(dd / 7) === b.n : Math.ceil((last - dd + 1) / 7) === -b.n)));
      if (!ok) return false;
    } else if (rule.freq === 'WEEKLY' && wd !== swd) return false;
    if (!rule.byday && !rule.bymonthday && (rule.freq === 'MONTHLY' || rule.freq === 'YEARLY') && dd !== sd) return false;
    return true;
  };
}

// Days (in the event's own calendar) on which a recurring event occurs, within [from, to].
export function occurrenceDays(start, rule, from, to) {
  const matches = ruleMatcher(rule, start);
  const out = [];
  // COUNT has to be counted from the first instance; otherwise jump straight to the window.
  let day = rule.count || start > from ? start : from;
  let n = 0;
  for (let guard = 0; day <= to && guard < 200000; guard++, day = addDays(day, 1)) {
    if (rule.until && day > rule.until) break;
    if (!matches(day)) continue;
    n++;
    if (rule.count && n > rule.count) break;
    if (day >= from) out.push(day);
  }
  return out;
}

const tzFormatters = new Map();
function tzOffsetMs(epoch, tz) {
  if (!tzFormatters.has(tz)) {
    tzFormatters.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  const p = Object.fromEntries(tzFormatters.get(tz).formatToParts(new Date(epoch)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - epoch;
}

// Converts a wall-clock time in an event's zone to epoch ms.
export function toEpoch(day, [h, mi, s], tz) {
  const [y, m, d] = day.split('-').map(Number);
  if (tz === 'UTC') return Date.UTC(y, m - 1, d, h, mi, s);
  if (tz) {
    try {
      const guess = Date.UTC(y, m - 1, d, h, mi, s);
      const off = tzOffsetMs(guess, tz);
      const off2 = tzOffsetMs(guess - off, tz);
      return guess - off2;
    } catch {
      // Unknown zone name (e.g. Windows-style from Outlook): treat as local time.
    }
  }
  return new Date(y, m - 1, d, h, mi, s).getTime();
}

const localStamp = (epoch) => {
  const d = new Date(epoch);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// Expands parsed events into concrete instances overlapping [from, to] (inclusive local days).
export function expandEvents(events, from, to) {
  const moved = new Map();
  for (const ev of events) {
    if (ev.recurrenceId) {
      if (!moved.has(ev.uid)) moved.set(ev.uid, new Set());
      moved.get(ev.uid).add(ev.recurrenceId.day);
    }
  }
  const out = [];
  for (const ev of events) {
    const { start } = ev;
    const allDay = !start.time;
    let durationMs;
    if (ev.end) {
      durationMs = allDay
        ? daysBetween(start.day, ev.end.day) * 86400000
        : toEpoch(ev.end.day, ev.end.time || [0, 0, 0], ev.end.tz) - toEpoch(start.day, start.time, start.tz);
    } else {
      durationMs = ev.duration ?? (allDay ? 86400000 : 0);
    }
    const days = ev.rrule && !ev.recurrenceId
      ? occurrenceDays(start.day, ev.rrule, addDays(from, -Math.ceil(durationMs / 86400000) - 1), addDays(to, 1))
      : [start.day];
    const skip = moved.get(ev.uid);
    for (const day of days) {
      if (ev.rrule && !ev.recurrenceId && (ev.exdates.has(day) || skip?.has(day))) continue;
      let instance;
      if (allDay) {
        const endDay = addDays(day, Math.max(1, Math.round(durationMs / 86400000)));
        if (day > to || endDay <= from) continue;
        instance = { start: day, end: endDay, allDay: true };
      } else {
        const t = toEpoch(day, start.time, start.tz);
        const s = localStamp(t);
        if (s.slice(0, 10) > to || s.slice(0, 10) < from) continue;
        instance = { start: s, end: localStamp(t + durationMs), allDay: false };
      }
      out.push({ uid: ev.uid, title: ev.title || '(No title)', location: ev.location || null, ...instance });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}
