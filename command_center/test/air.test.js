import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airAdvice, airLevel, airNow } from '../shared/air.js';
import { createAir } from '../lib/air.js';
import { createHa } from '../lib/ha.js';
import { openDb } from '../lib/db.js';
import { createStore } from '../lib/store.js';

const HOUR = 60 * 60_000;
const T0 = Date.parse('2026-12-20T10:00:00Z');
const hour = (i, pm25, pm10 = null) => ({ at: T0 + i * HOUR, pm25, pm10 });

test('level: the worse dust decides, bounds belong to the better class', () => {
  for (const [pm25, pm10, level] of [[13, 20, 0], [13.1, 0, 1], [35, 50, 1], [35.1, 50, 2], [10, 50.1, 2], [56, null, 3], [76, null, 4], [null, 151, 5], [null, null, null]]) {
    assert.equal(airLevel({ pm25, pm10 }), level, `${pm25}/${pm10}`);
  }
});

test('now: the current hour and the first change within 12 hours', () => {
  const now = T0 + HOUR / 2;
  assert.deepEqual(airNow([hour(-1, 90), hour(0, 60), hour(1, 40), hour(2, 20), hour(3, 60)], now), { pm25: 60, pm10: null, change: T0 + 2 * HOUR });
  assert.equal(airNow([hour(0, 10), hour(1, 30), hour(2, 36)], now).change, T0 + 2 * HOUR);
  assert.equal(airNow([hour(0, 10), hour(13, 90)], now).change, null, 'too far ahead');
  assert.equal(airNow([hour(-2, 10), hour(3, 10)], now), null, 'no entry for this hour');
});

test('advice', () => {
  assert.equal(airAdvice(1), 'można wietrzyć');
  assert.equal(airAdvice(0, '17:00'), 'można wietrzyć do 17:00');
  assert.equal(airAdvice(2), 'wietrz krótko');
  assert.equal(airAdvice(4, '13:00'), 'nie wietrz, lepiej od 13:00');
});

const json = (status, body) => ({ status, ok: status < 400, json: async () => body });

function setup({ sensor = '', states = {}, config = { latitude: 50.0614, longitude: 19.9366 } } = {}) {
  const s = { now: T0, down: false, asked: [], sensor, states };
  const ha = createHa(() => [], { env: { SUPERVISOR_TOKEN: 'abc' }, fetcher: async (url) => {
    if (url.endsWith('/config')) return json(200, config);
    const state = s.states[url.split('/states/')[1]];
    return state == null ? json(404, {}) : json(200, { entity_id: 'x', state, attributes: {} });
  } });
  s.air = createAir(ha, () => s.sensor, { clock: () => s.now, fetcher: async (url) => {
    s.asked.push(new URL(url).searchParams);
    if (s.down) throw new TypeError('fetch failed');
    return json(200, { hourly: { time: [0, 1, 2, 3].map((i) => T0 / 1000 + i * 3600), pm2_5: [60, 20, 20, null], pm10: [70, 30, 30, null] } });
  } });
  return s;
}

test('forecast: rounded location, hourly refresh, survives an outage', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = setup();
  assert.deepEqual(await s.air(), { source: 'forecast', pm25: 60, pm10: 70, change: T0 + HOUR, error: null });
  assert.deepEqual([s.asked[0].get('latitude'), s.asked[0].get('longitude')], ['50.1', '19.9']);
  await s.air();
  assert.equal(s.asked.length, 1);
  s.down = true;
  s.now += HOUR;
  assert.equal((await s.air()).pm25, 20, 'the next hour of the last forecast');
  assert.equal(s.asked.length, 2);
  s.now += 2 * HOUR;
  assert.match((await s.air()).error, /Open-Meteo/);
  assert.match((await setup({ config: {} }).air()).error, /położenie domu/);
});

test('sensor: used when it has a value, otherwise the forecast; off asks nobody', async () => {
  const s = setup({ sensor: 'sensor.pm25', states: { 'sensor.pm25': '14.2' } });
  assert.deepEqual(await s.air(), { source: 'sensor', pm25: 14.2, pm10: null, change: null, error: null });
  assert.equal(s.asked.length, 0);
  s.states['sensor.pm25'] = 'unavailable';
  s.now += 2 * 60_000;
  assert.equal((await s.air()).source, 'forecast');
  const off = setup({ sensor: 'off' });
  assert.equal((await off.air()).source, null);
  assert.equal(off.asked.length, 0);
});

test('the setting is validated when saved', () => {
  const store = createStore(openDb(':memory:'));
  for (const [given, saved] of [['sensor.pm25', 'sensor.pm25'], ['off', 'off'], ['../config', '']]) {
    store.saveSettings({ ha_air: given });
    assert.equal(store.settings().ha_air, saved);
  }
});
