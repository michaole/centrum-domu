// Air quality at home. Two sources:
// - a PM2.5 sensor from Home Assistant chosen in settings (Airly, GIOŚ, an own sensor),
// - otherwise the CAMS forecast from Open-Meteo for the home location set in Home Assistant.
// The location is rounded to 0.1° (about 10 km, the grid of the forecast), so the exact
// address never leaves the house.

import { airNow } from '../shared/air.js';

const API_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const REFRESH_MS = 60 * 60_000;
const RETRY_MS = 5 * 60_000;
const SENSOR_CACHE_MS = 60_000;

const number = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));

export function parseHours(data) {
  const { time = [], pm2_5 = [], pm10 = [] } = data?.hourly ?? {};
  return time.map((t, i) => ({ at: t * 1000, pm25: number(pm2_5[i]), pm10: number(pm10[i]) }));
}

export function createAir(ha, getSensor, { fetcher = fetch, clock = Date.now } = {}) {
  let hours = [];
  let error = null;
  let nextAt = 0;
  let pending = null;
  let sensor = null; // { at, id, pm25 }

  async function load() {
    const home = await ha.home();
    if (!home) throw new Error('Ustaw położenie domu w Home Assistancie (Ustawienia → System → Ogólne).');
    const query = new URLSearchParams({
      latitude: home.latitude.toFixed(1), longitude: home.longitude.toFixed(1),
      hourly: 'pm2_5,pm10', forecast_days: '3', timeformat: 'unixtime',
    });
    const res = await fetcher(`${API_URL}?${query}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Open-Meteo odpowiedziało błędem ${res.status}.`);
    return parseHours(await res.json());
  }

  // The last forecast covers the next days, so it keeps working through a failed refresh.
  function refresh() {
    pending ||= load()
      .then((list) => { hours = list; error = null; nextAt = clock() + REFRESH_MS; })
      .catch((e) => {
        console.error('Jakość powietrza:', e.message);
        error = /Open-Meteo|Home Assistan/.test(e.message) ? e.message : 'Nie udało się pobrać danych z Open-Meteo.';
        nextAt = clock() + RETRY_MS;
      })
      .finally(() => { pending = null; });
    return pending;
  }

  async function measured(id) {
    if (sensor?.id === id && clock() - sensor.at < SENSOR_CACHE_MS) return sensor.pm25;
    const pm25 = await ha.read(id).then((s) => number(s?.state), () => null);
    sensor = { at: clock(), id, pm25 };
    return pm25;
  }

  return async function air() {
    const none = { source: null, pm25: null, pm10: null, change: null, error: null };
    const id = getSensor();
    if (id === 'off' || !ha.connected()) return none;
    if (id) {
      const pm25 = await measured(id);
      if (pm25 != null) return { ...none, source: 'sensor', pm25 };
    }
    if (clock() >= nextAt) await refresh();
    const now = airNow(hours, clock());
    return now ? { ...none, source: 'forecast', ...now } : { ...none, error: error ?? 'Brak danych o jakości powietrza.' };
  };
}
