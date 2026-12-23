import { randomBytes } from 'node:crypto';
import { addDays } from '../shared/schedule.js';

// Waste collection dates from Ecoharmonogram (ecoharmonogram.pl), the app many Polish
// municipalities use. Same calls as the mobile app; ported from the
// Home Assistant "Waste Collection Schedule" project.

const API_URL = 'https://ecoharmonogram.pl/api/api.php';
const CLIENT_ID = randomBytes(8).toString('hex');
const REFRESH_MS = 6 * 60 * 60 * 1000;

async function call(action, params) {
  const body = new URLSearchParams({
    ...params, action, funcVersion: '3', appVersion: '107', systemId: '1', clientId: CLIENT_ID, lng: 'pl',
  });
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`serwer harmonogramu odpowiedział ${res.status}`);
  return JSON.parse((await res.text()).replace(/^﻿/, ''));
}

const norm = (s) => String(s ?? '').toLowerCase().trim();
const pretty = (name) => {
  const s = name.trim().toLowerCase();
  return s === 'termin płatności' ? 'Opłata za śmieci (termin)' : s.charAt(0).toUpperCase() + s.slice(1);
};

// Turns one getSchedules response into { 'YYYY-MM-DD': [{ name, color }] }.
export function parseSchedules(data, into = {}) {
  const descriptions = new Map((data.scheduleDescription || []).map((d) => [d.id, d]));
  for (const s of data.schedules || []) {
    const d = descriptions.get(s.scheduleDescriptionId);
    if (!d || d.doNotShowDates === '1') continue;
    for (const day of String(s.days).split(';').filter(Boolean)) {
      const date = `${s.year}-${String(s.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const list = (into[date] ||= []);
      const name = pretty(d.name);
      if (!list.some((x) => x.name === name)) list.push({ name, color: /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#888888' });
    }
  }
  return into;
}

export async function fetchWasteSchedule({ town, district, street, number }) {
  const { towns = [] } = await call('getTowns', { townName: town });
  const matches = towns.filter((t) => norm(t.name) === norm(town) && (!district || norm(t.district).includes(norm(district))));
  if (!matches.length) throw new Error(`Nie znaleziono miejscowości „${town}”${district ? ` w gminie ${district}` : ''} w Ecoharmonogramie.`);
  if (matches.length > 1) {
    throw new Error(`Jest kilka miejscowości „${town}” (${matches.map((t) => `gm. ${t.district}`).join(', ')}). Wpisz gminę.`);
  }
  const t = matches[0];
  const { schedulePeriods = [] } = await call('getSchedulePeriods', { townId: t.id });
  const byDate = {};
  let streetName = null;
  for (const period of schedulePeriods) {
    const { streets = [] } = await call('getStreets', {
      streetName: street, number, townId: t.id, schedulePeriodId: period.id, groupId: '1', choosedStreetIds: '',
    });
    const match = streets.find((s) => norm(s.name).endsWith(norm(street))) || streets[0];
    if (!match) continue;
    streetName = match.name;
    for (const id of String(match.id).split(',')) {
      parseSchedules(await call('getSchedules', { streetId: id, schedulePeriodId: period.id }), byDate);
    }
  }
  const dates = Object.keys(byDate).sort().map((date) => ({ date, types: byDate[date] }));
  if (!dates.length) throw new Error(`Nie znaleziono harmonogramu dla adresu ${street} ${number}, ${town}.`);
  return { place: `${streetName} ${number}, ${t.name} (gm. ${t.district})`, dates };
}

// Keeps the last good schedule in memory and refreshes it in the background.
export function createWaste(getConfig, fetcher = fetchWasteSchedule) {
  let data = null;
  let error = null;
  let fetchedAt = 0;
  let pending = null;
  const configured = () => {
    const c = getConfig();
    return Boolean(c?.town && c?.street && c?.number);
  };

  function refresh() {
    pending ||= (async () => {
      try {
        if (!configured()) {
          data = null;
          error = null;
          return;
        }
        data = await fetcher(getConfig());
        error = null;
      } catch (e) {
        error = e.message;
      } finally {
        fetchedAt = Date.now();
      }
    })().finally(() => { pending = null; });
    return pending;
  }

  function snapshot(today) {
    if (configured() && Date.now() - fetchedAt > REFRESH_MS) refresh();
    const upcoming = (data?.dates || []).filter((d) => d.date >= today && d.date <= addDays(today, 400));
    return { configured: configured(), place: data?.place ?? null, dates: upcoming, error };
  }

  // A new address must not show the old address's dates while it loads or fails.
  function reset() {
    data = null;
    error = null;
    fetchedAt = 0;
    return refresh();
  }

  return { refresh, reset, snapshot };
}
