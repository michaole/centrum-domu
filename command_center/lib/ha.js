// Read-only states of chosen Home Assistant entities (garage gate, doors, temperatures)
// and the weather forecast for today and tomorrow.
// As an HA add-on the app reaches HA through the Supervisor proxy with its own token
// (homeassistant_api: true in config.yaml). Anywhere else, set HA_URL and HA_TOKEN
// (a long-lived access token from the HA profile page).

import { addDays, localToday } from '../shared/schedule.js';

const CACHE_MS = 5000;
const WEATHER_CACHE_MS = 10 * 60_000;
const WEATHER_RETRY_MS = 60_000;
const WEATHER_STALE_MS = 3 * 60 * 60_000; // how long the last good forecast outlives a failing HA
const LIST_CACHE_MS = 60_000;
const ENTITY_RE = /^[a-z0-9_]+\.[a-z0-9_]+$/;
// Domains worth offering in the settings picker.
const PICK_DOMAINS = new Set(['cover', 'binary_sensor', 'lock', 'sensor', 'switch', 'light', 'input_boolean', 'alarm_control_panel', 'weather']);

export const isEntityId = (s) => ENTITY_RE.test(s);

export function haConnection(env = process.env) {
  if (env.SUPERVISOR_TOKEN) return { base: 'http://supervisor/core/api', token: env.SUPERVISOR_TOKEN, via: 'addon' };
  if (env.HA_URL && env.HA_TOKEN) return { base: `${env.HA_URL.replace(/\/+$/, '')}/api`, token: env.HA_TOKEN, via: 'token' };
  return null;
}

// Only what the panel needs, so nothing else from HA leaves the server.
export function pickState(s) {
  const a = s.attributes || {};
  return {
    entity_id: s.entity_id,
    name: String(a.friendly_name || s.entity_id),
    state: String(s.state),
    device_class: a.device_class ?? null,
    unit: a.unit_of_measurement ?? null,
    last_changed: s.last_changed ?? null,
  };
}

const number = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// One day of the forecast, from HA's daily entry or, when the service has none, from hourly entries.
export function pickDay(date, entries) {
  const list = entries.filter((f) => f.datetime && localToday(new Date(f.datetime)) === date);
  if (!list.length) return null;
  const values = (key) => list.map((f) => number(f[key])).filter((v) => v != null);
  const temps = [...values('temperature'), ...values('templow')];
  const chance = values('precipitation_probability');
  const rain = values('precipitation');
  // Hourly entries: the sky around midday stands for the day.
  const hoursFromNoon = (f) => Math.abs(new Date(f.datetime).getHours() - 13);
  const main = list.reduce((a, b) => (hoursFromNoon(b) < hoursFromNoon(a) ? b : a));
  return {
    date,
    condition: main.condition ?? null,
    high: temps.length ? Math.max(...temps) : null,
    low: temps.length > 1 ? Math.min(...temps) : null,
    rain_chance: chance.length ? Math.max(...chance) : null,
    rain: rain.length ? Math.round(rain.reduce((a, b) => a + b, 0) * 10) / 10 : null,
  };
}

export function createHa(getEntities, { env = process.env, fetcher = fetch, getWeather = () => '' } = {}) {
  let cache = null;      // { at, key, data }
  let list = null;       // { at, data }
  let forecast = null;   // { at, goodAt, key, data }

  async function call(conn, pathname, body) {
    const res = await fetcher(`${conn.base}${pathname}`, {
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      headers: { Authorization: `Bearer ${conn.token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403) throw new Error('Home Assistant odrzucił dostęp. Sprawdź token.');
    if (!res.ok) throw new Error(`Home Assistant odpowiedział błędem ${res.status}.`);
    return res.json();
  }

  async function states() {
    const conn = haConnection(env);
    const ids = getEntities().filter(isEntityId);
    if (!conn) return { connected: false, entities: [], error: null };
    const key = ids.join(',');
    if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.data;
    let data;
    try {
      const entities = await Promise.all(ids.map(async (id) => {
        const s = await call(conn, `/states/${id}`);
        return s ? pickState(s) : { entity_id: id, name: id, state: 'missing', device_class: null, unit: null, last_changed: null };
      }));
      data = { connected: true, entities, error: null };
    } catch (e) {
      data = { connected: true, entities: [], error: e.name === 'TimeoutError' ? 'Home Assistant nie odpowiada.' : e.message };
    }
    cache = { at: Date.now(), key, data };
    return data;
  }

  async function entities() {
    const conn = haConnection(env);
    if (!conn) return [];
    if (list && Date.now() - list.at < LIST_CACHE_MS) return list.data;
    const all = (await call(conn, '/states')) || [];
    const data = all
      .filter((s) => PICK_DOMAINS.has(s.entity_id.split('.')[0]))
      .map((s) => ({ entity_id: s.entity_id, name: String(s.attributes?.friendly_name || s.entity_id), device_class: s.attributes?.device_class ?? null }))
      .sort((a, b) => a.entity_id.localeCompare(b.entity_id));
    list = { at: Date.now(), data };
    return data;
  }

  async function forecastEntries(conn, entity_id, features) {
    const type = features & 1 || !(features & 2) ? 'daily' : 'hourly';
    // An action, but one that only returns data: forecasts are not part of the entity's state.
    const out = await call(conn, '/services/weather/get_forecasts?return_response', { entity_id, type });
    return out?.service_response?.[entity_id]?.forecast ?? [];
  }

  // Current weather plus today and tomorrow, from the chosen weather entity or the first one HA has.
  async function weather() {
    const conn = haConnection(env);
    if (!conn) return { connected: false, entity: null, now: null, days: [], error: null };
    const key = getWeather();
    if (forecast?.key !== key) forecast = null;
    const maxAge = forecast?.data.error || forecast?.at !== forecast?.goodAt ? WEATHER_RETRY_MS : WEATHER_CACHE_MS;
    if (forecast && Date.now() - forecast.at < maxAge) return forecast.data;
    const at = Date.now();
    try {
      const entity = key || (await entities()).find((e) => e.entity_id.startsWith('weather.'))?.entity_id;
      if (!entity) {
        forecast = { at, goodAt: at, key, data: { connected: true, entity: null, now: null, days: [], error: null } };
        return forecast.data;
      }
      const s = await call(conn, `/states/${entity}`);
      if (!s) throw new Error(`Nie ma w Home Assistancie pogody „${entity}”.`);
      const a = s.attributes || {};
      if (['unavailable', 'unknown'].includes(s.state)) throw new Error('Pogoda w Home Assistancie jest teraz niedostępna.');
      const entries = await forecastEntries(conn, entity, Number(a.supported_features) || 0);
      const today = localToday();
      forecast = {
        at, goodAt: at, key,
        data: {
          connected: true, entity, error: null,
          now: { condition: s.state, temperature: number(a.temperature), unit: a.temperature_unit ?? '°C' },
          days: [today, addDays(today, 1)].map((d) => pickDay(d, entries)).filter(Boolean),
        },
      };
    } catch (e) {
      const error = e.name === 'TimeoutError' ? 'Home Assistant nie odpowiada.' : e.message;
      const keep = forecast?.goodAt && at - forecast.goodAt < WEATHER_STALE_MS;
      forecast = { at, goodAt: keep ? forecast.goodAt : null, key, data: keep ? forecast.data : { connected: true, entity: key || null, now: null, days: [], error } };
    }
    return forecast.data;
  }

  // One entity as it is now, or null when HA does not have it.
  async function read(id) {
    const conn = haConnection(env);
    const s = conn && isEntityId(id) ? await call(conn, `/states/${id}`) : null;
    return s && pickState(s);
  }

  // Home location from HA's general settings, for services that need coordinates.
  async function home() {
    const conn = haConnection(env);
    const c = conn && await call(conn, '/config');
    const latitude = number(c?.latitude);
    const longitude = number(c?.longitude);
    return latitude == null || longitude == null ? null : { latitude, longitude };
  }

  return { states, entities, weather, read, home, connected: () => Boolean(haConnection(env)) };
}
