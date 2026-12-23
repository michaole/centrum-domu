import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHa, haConnection, isEntityId } from '../lib/ha.js';
import { addDays, localToday } from '../shared/schedule.js';
import { openDb } from '../lib/db.js';
import { createStore } from '../lib/store.js';

const json = (status, body) => ({ status, ok: status < 400, json: async () => body });

test('connection: add-on token first, then HA_URL + HA_TOKEN, else none', () => {
  assert.deepEqual(haConnection({ SUPERVISOR_TOKEN: 's', HA_URL: 'https://x', HA_TOKEN: 't' }), { base: 'http://supervisor/core/api', token: 's', via: 'addon' });
  assert.equal(haConnection({ HA_URL: 'https://abc.ui.nabu.casa/', HA_TOKEN: 't' }).base, 'https://abc.ui.nabu.casa/api');
  assert.equal(haConnection({ HA_URL: 'https://x' }), null);
});

test('states: only chosen entities, trimmed attributes, missing ones flagged', async () => {
  const calls = [];
  const fetcher = async (url, opts) => {
    calls.push([url, opts.headers.Authorization]);
    if (url.endsWith('/states/cover.brama')) {
      return json(200, { entity_id: 'cover.brama', state: 'open', last_changed: '2026-12-20T07:00:00Z', attributes: { friendly_name: 'Brama', device_class: 'garage', secret: 'x' } });
    }
    return json(404, { message: 'Entity not found.' });
  };
  const ha = createHa(() => ['cover.brama', 'cover.nope'], { env: { SUPERVISOR_TOKEN: 'abc' }, fetcher });
  const out = await ha.states();
  assert.equal(out.connected, true);
  assert.deepEqual(out.entities[0], { entity_id: 'cover.brama', name: 'Brama', state: 'open', device_class: 'garage', unit: null, last_changed: '2026-12-20T07:00:00Z' });
  assert.equal(out.entities[1].state, 'missing');
  assert.deepEqual(calls[0], ['http://supervisor/core/api/states/cover.brama', 'Bearer abc']);
  await ha.states();
  assert.equal(calls.length, 2, 'second call within 5 s is served from cache');
});

test('states: not configured, and a rejected token becomes a readable error', async () => {
  assert.deepEqual(await createHa(() => ['cover.brama'], { env: {} }).states(), { connected: false, entities: [], error: null });
  const ha = createHa(() => ['cover.brama'], { env: { HA_URL: 'https://h', HA_TOKEN: 'bad' }, fetcher: async () => json(401, {}) });
  const out = await ha.states();
  assert.match(out.error, /token/);
});

test('entity ids are validated when saved', () => {
  assert.ok(isEntityId('cover.brama_garazowa'));
  assert.ok(!isEntityId('cover/../../config'));
  const store = createStore(openDb(':memory:'));
  store.saveSettings({ ha_entities: ['Cover.Brama_Garazowa', 'cover.brama_garazowa', '../x', '', 'sensor.temp'] });
  assert.deepEqual(store.settings().ha_entities, ['cover.brama_garazowa', 'sensor.temp']);
});

const at = (date, hour) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00`).toISOString();
const today = localToday();
const tomorrow = addDays(today, 1);

function weatherHa({ features = 3, forecasts, state = 'cloudy', getWeather } = {}) {
  const calls = [];
  const entity = { entity_id: 'weather.dom', state, attributes: { friendly_name: 'Dom', temperature: 2.4, temperature_unit: '°C', supported_features: features } };
  const fetcher = async (url, opts) => {
    calls.push([opts.method || 'GET', url.replace('http://supervisor/core/api', ''), opts.body && JSON.parse(opts.body)]);
    if (url.endsWith('/states')) return json(200, [{ entity_id: 'cover.brama', attributes: {} }, entity]);
    if (url.endsWith('/states/weather.dom')) return json(200, entity);
    if (url.endsWith('/services/weather/get_forecasts?return_response')) return json(200, { changed_states: [], service_response: { 'weather.dom': { forecast: forecasts } } });
    return json(404, {});
  };
  return { calls, ha: createHa(() => [], { env: { SUPERVISOR_TOKEN: 'abc' }, fetcher, getWeather }) };
}

test('weather: finds the weather entity and returns today and tomorrow, then serves the cache', async () => {
  const { ha, calls } = weatherHa({ forecasts: [
    { datetime: at(today, 12), condition: 'rainy', temperature: 5.1, templow: -1.2, precipitation: 2.3 },
    { datetime: at(tomorrow, 12), condition: 'sunny', temperature: 3, templow: -4, precipitation_probability: 15 },
    { datetime: at(addDays(today, 2), 12), condition: 'snowy', temperature: 0, templow: -8 },
  ] });
  const out = await ha.weather();
  assert.deepEqual(out, {
    connected: true, entity: 'weather.dom', error: null,
    now: { condition: 'cloudy', temperature: 2.4, unit: '°C' },
    days: [
      { date: today, condition: 'rainy', high: 5.1, low: -1.2, rain_chance: null, rain: 2.3 },
      { date: tomorrow, condition: 'sunny', high: 3, low: -4, rain_chance: 15, rain: null },
    ],
  });
  assert.deepEqual(calls.at(-1), ['POST', '/services/weather/get_forecasts?return_response', { entity_id: 'weather.dom', type: 'daily' }]);
  const n = calls.length;
  await ha.weather();
  assert.equal(calls.length, n);
});

test('weather: hourly-only services are summed up into days', async () => {
  const { ha, calls } = weatherHa({ features: 2, forecasts: [
    { datetime: at(tomorrow, 6), condition: 'fog', temperature: -2, precipitation: 0.5 },
    { datetime: at(tomorrow, 13), condition: 'sunny', temperature: 4, precipitation: 0.7 },
  ] });
  assert.deepEqual((await ha.weather()).days, [{ date: tomorrow, condition: 'sunny', high: 4, low: -2, rain_chance: null, rain: 1.2 }]);
  assert.equal(calls.at(-1)[2].type, 'hourly');
});

test('weather: missing or unavailable entity gives a readable error', async () => {
  assert.match((await weatherHa({ getWeather: () => 'weather.nie_ma' }).ha.weather()).error, /weather\.nie_ma/);
  assert.match((await weatherHa({ state: 'unavailable' }).ha.weather()).error, /niedostępna/);
  assert.equal((await createHa(() => [], { env: {} }).weather()).connected, false);
});

test('weather entity and night hours are validated when saved', () => {
  const store = createStore(openDb(':memory:'));
  assert.equal(store.settings().wall_night_from, '22:00');
  store.saveSettings({ ha_weather: '../config', wall_night_from: '25:00', wall_night_to: '05:30' });
  const { ha_weather, wall_night_from, wall_night_to } = store.settings();
  assert.deepEqual([ha_weather, wall_night_from, wall_night_to], ['', '', '05:30']);
  store.saveSettings({ ha_weather: 'weather.dom' });
  assert.equal(store.settings().ha_weather, 'weather.dom');
});
