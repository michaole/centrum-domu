// Read-only states of chosen Home Assistant entities (garage gate, doors, temperatures).
// As an HA add-on the app reaches HA through the Supervisor proxy with its own token
// (homeassistant_api: true in config.yaml). Anywhere else, set HA_URL and HA_TOKEN
// (a long-lived access token from the HA profile page).

const CACHE_MS = 5000;
const LIST_CACHE_MS = 60_000;
const ENTITY_RE = /^[a-z0-9_]+\.[a-z0-9_]+$/;
// Domains worth offering in the settings picker.
const PICK_DOMAINS = new Set(['cover', 'binary_sensor', 'lock', 'sensor', 'switch', 'light', 'input_boolean', 'alarm_control_panel']);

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

export function createHa(getEntities, { env = process.env, fetcher = fetch } = {}) {
  let cache = null;      // { at, key, data }
  let list = null;       // { at, data }

  async function call(conn, pathname) {
    const res = await fetcher(`${conn.base}${pathname}`, {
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
      .map((s) => ({ entity_id: s.entity_id, name: String(s.attributes?.friendly_name || s.entity_id) }))
      .sort((a, b) => a.entity_id.localeCompare(b.entity_id));
    list = { at: Date.now(), data };
    return data;
  }

  return { states, entities, connected: () => Boolean(haConnection(env)) };
}
