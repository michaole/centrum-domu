import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHa, haConnection, isEntityId } from '../lib/ha.js';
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
