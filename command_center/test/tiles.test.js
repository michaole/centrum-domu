import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tileName } from '../shared/tiles.js';
import { openDb } from '../lib/db.js';
import { createStore } from '../lib/store.js';

const gate = (name, device_class = 'garage') => ({ entity_id: 'cover.door_1', name, device_class });

test('tile name: a technical garage name is replaced, a real one and other doors are kept', () => {
  assert.equal(tileName(gate('Door 1')), 'Brama garażowa');
  assert.equal(tileName(gate('Garage Door Opener Door 1', 'garage_door')), 'Brama garażowa');
  assert.equal(tileName(gate('Brama od ulicy')), 'Brama od ulicy');
  assert.equal(tileName(gate('Door 1', 'door')), 'Door 1');
});

test('tile name: the one set in the panel wins, and is validated when saved', () => {
  const store = createStore(openDb(':memory:'));
  assert.deepEqual(store.settings().ha_names, {});
  store.saveSettings({ ha_names: { 'Cover.Door_1': ' Garaż ', '../x': 'zły', 'sensor.temp': '' } });
  assert.deepEqual(store.settings().ha_names, { 'cover.door_1': 'Garaż' });
  assert.equal(tileName(gate('Door 1'), store.settings().ha_names), 'Garaż');
});
