import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.js';
import { createStore } from '../lib/store.js';
import { PACKING_TEMPLATES, sortLists, splitItems } from '../shared/packing.js';

const fresh = () => createStore(openDb(':memory:'));
const names = (list) => list.items.map((i) => i.name);

test('typed or pasted text is split into things', () => {
  assert.deepEqual(splitItems(' ładowarka, 1,5 l wody,  Ładowarka, koc, '), ['ładowarka', '1,5 l wody', 'koc']);
  assert.deepEqual(splitItems('- namiot\n• śpiwory\r\n\n'), ['namiot', 'śpiwory']);
  assert.deepEqual(splitItems(' , '), []);
});

test('several people adding to one list do not create repeats', () => {
  const store = fresh();
  const id = store.createList({ name: ' Do rodziców ', date: '2026-12-31' });
  store.addListItems(id, 'Prezenty, Ciasto');
  assert.deepEqual(store.addListItems(id, 'ciasto, Żelazko').already, ['ciasto']);
  assert.deepEqual(store.addListItems(id, 'żelazko').already, ['żelazko']);
  const [list] = store.state('2026-12-25').lists;
  assert.equal(list.name, 'Do rodziców');
  assert.deepEqual(names(list), ['Żelazko', 'Prezenty', 'Ciasto']);
});

test('ticking sends the wanted state, so doing it twice changes nothing', () => {
  const store = fresh();
  const id = store.createList({ name: 'Góry' });
  store.addListItems(id, 'Mapa');
  const item = store.lists()[0].items[0];
  store.packItem(item.id, true);
  store.packItem(item.id, true);
  assert.equal(store.lists()[0].items[0].packed, true);
  store.packItem(item.id, false);
  assert.equal(store.lists()[0].items[0].packed, false);
});

test('a new list can start from a template or from an earlier list, unpacked', () => {
  const store = fresh();
  const first = store.createList({ name: 'Weekend', from: `template:${PACKING_TEMPLATES[0].key}` });
  assert.deepEqual(names(store.lists()[0]), PACKING_TEMPLATES[0].items);
  store.packItem(store.lists()[0].items[0].id, true);
  store.createList({ name: 'Weekend 2', from: `list:${first}` });
  const copy = store.lists().find((l) => l.name === 'Weekend 2');
  assert.deepEqual(names(copy), PACKING_TEMPLATES[0].items);
  assert.ok(copy.items.every((i) => !i.packed));
});

test('bad input is refused and deleting a list takes its things along', () => {
  const store = fresh();
  assert.throws(() => store.createList({ name: '  ' }), { status: 400 });
  assert.throws(() => store.createList({ name: 'X', date: 'jutro' }), { status: 400 });
  assert.throws(() => store.createList({ name: 'X', from: 'list:99' }), { status: 404 });
  assert.throws(() => store.addListItems(99, 'koc'), { status: 404 });
  const id = store.createList({ name: 'Morze', date: '' });
  assert.throws(() => store.addListItems(id, ' '), { status: 400 });
  store.addListItems(id, 'Koc');
  const item = store.lists()[0].items[0].id;
  store.remove('lists', id);
  assert.throws(() => store.packItem(item, true), { status: 404 });
  assert.deepEqual(store.lists(), []);
});

test('lists ahead come soonest first, past ones latest first', () => {
  const list = (name, date) => ({ name, date });
  const { ahead, past } = sortLists([list('bez daty', null), list('ferie', '2027-01-20'), list('dziś', '2026-12-25'),
    list('lato', '2026-07-01'), list('jesień', '2026-10-01')], '2026-12-25');
  assert.deepEqual(ahead.map((l) => l.name), ['dziś', 'ferie', 'bez daty']);
  assert.deepEqual(past.map((l) => l.name), ['jesień', 'lato']);
});
