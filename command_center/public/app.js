import { addDays, addMonths, parseDay, daysBetween, RANK, UNITS } from './shared/schedule.js';
import { isNight, wasteNotice } from './shared/wall.js';
import { PACKING_TEMPLATES, sortLists } from './shared/packing.js';
import { AIR_LEVELS, airAdvice, airLevel } from './shared/air.js';
import { WEEKDAYS, dayOff, hasPlan, hours, nextPlanDay, offRange, offText, parseOff, parsePlan, planText, weekdayOf } from './shared/timetable.js';
import { countdownText, countdowns, parseCountdown } from './shared/countdown.js';
import { isGarage, tileName } from './shared/tiles.js';

/* ---------- tiny helpers ---------- */

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const piece = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(piece).join('') : v == null || v === false ? '' : esc(v));
const html = (strings, ...vals) => new Raw(strings.reduce((out, s, i) => out + s + (i < vals.length ? piece(vals[i]) : ''), ''));

// Polish plural forms: 1 dzień, 2–4 dni (except 12–14), 5+ dni.
const plForm = (n, [one, few, many]) => {
  const a = Math.abs(n);
  if (a === 1) return one;
  const d = a % 10;
  const h = a % 100;
  return d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
};
const count = (n, forms) => `${n} ${plForm(n, forms)}`;
const W = {
  day: ['dzień', 'dni', 'dni'],
  week: ['tydzień', 'tygodnie', 'tygodni'],
  month: ['miesiąc', 'miesiące', 'miesięcy'],
  year: ['rok', 'lata', 'lat'],
  task: ['zadanie', 'zadania', 'zadań'],
  part: ['część', 'części', 'części'],
  thing: ['rzecz', 'rzeczy', 'rzeczy'],
  entry: ['pozycja', 'pozycje', 'pozycji'],
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const CATEGORIES = [['vehicle', 'Pojazd'], ['home', 'Dom'], ['appliance', 'Urządzenie'], ['garden', 'Ogród'], ['other', 'Inne']];
const UNIT_LABELS = { day: 'dni', week: 'tygodni', month: 'miesięcy', year: 'lat' };
const EVERY_ONE = { day: 'codziennie', week: 'co tydzień', month: 'co miesiąc', year: 'co rok' };
const STATUS_LABEL = { overdue: 'Zaległe', soon: 'Wkrótce', ok: 'W porządku', none: 'Bez terminu' };

let S = null;                 // server state
const events = new Map();     // 'from|to' -> { events, errors } | 'pending'
let calMonth = null;          // 'YYYY-MM'
let calSelected = null;       // 'YYYY-MM-DD'
let taskFilter = 'attention';
let spendYear = null;
let schoolEdit = false;
let healthPerson = null;
let haData = null;            // last /api/ha answer: { connected, entities, error }
let haFailed = false;         // the last poll did not reach the app server
let haList = null;            // entity ids + names for the settings picker
let weather = null;           // last /api/weather answer: { connected, entity, now, days, error }
let weatherAt = 0;            // when it was last asked for
let air = null;               // last /api/air answer: { source, pm25, pm10, change, error }
let airAt = 0;                // when it was last asked for
let offlineSince = null;      // 'HH:MM' of the first failed refresh, while the server is unreachable
let wallAwakeUntil = 0;       // a tap at night lifts the dimming until then

let listWrites = 0;           // counts list changes, so a slower poll cannot bring back an older list
let listsStale = false;       // the last poll of the open list did not reach the server

// The Spending tab is switched off for now; costs are still recorded and shown per thing.
const SPENDING_ENABLED = false;

/* ---------- formatting ---------- */

const locale = () => S?.settings.locale || 'pl-PL';
const fmtDate = (s, opts = { day: 'numeric', month: 'short' }) =>
  new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', ...opts }).format(parseDay(s));
const fmtFullDate = (s) => fmtDate(s, { day: 'numeric', month: 'short', year: 'numeric' });
const num = (n) => new Intl.NumberFormat(locale()).format(n);
const money = (n, opts = {}) => {
  try {
    return new Intl.NumberFormat(locale(), { style: 'currency', currency: S.settings.currency || 'PLN', ...opts }).format(n);
  } catch {
    return `${num(n)} ${S.settings.currency}`;
  }
};
const itemOf = (id) => S.items.find((i) => i.id === id);
// What a task belongs to, as shown next to it: a person for health visits, else the thing.
const taskWhere = (t) => (t.kind === 'health' ? t.person || 'Zdrowie' : !t.item_id && t.kind === 'garden' ? 'Ogród' : thingName(t.item_id));
const thingName = (id) => itemOf(id)?.name ?? 'Ogólne';
const worst = (list) => list.reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'none');

function dueText(sc) {
  const out = [];
  const d = sc.days_left;
  if (d != null) {
    if (d < -1) out.push(`Spóźnione o ${count(-d, W.day)}`);
    else if (d === -1) out.push('Termin minął wczoraj');
    else if (d === 0) out.push('Na dziś');
    else if (d === 1) out.push('Na jutro');
    else if (d <= 45) out.push(`Za ${count(d, W.day)}, ${fmtDate(sc.due_date)}`);
    else out.push(`Termin ${fmtFullDate(sc.due_date)}`);
  }
  if (sc.km_left != null) out.push(sc.km_left <= 0 ? `${num(-sc.km_left)} km po terminie` : `zostało ${num(sc.km_left)} km`);
  return out.join(' · ') || 'Brak terminu';
}

function everyText(n, unit) {
  return n === 1 ? EVERY_ONE[unit] : `co ${count(n, W[unit])}`;
}

function repeatText(t) {
  const parts = [];
  if (t.repeat_every && t.repeat_unit) parts.push(everyText(t.repeat_every, t.repeat_unit));
  if (t.interval_km) parts.push(`co ${num(t.interval_km)} km`);
  return parts.length ? `Powtarza się ${parts.join(' lub ')}` : 'Jednorazowe';
}

function partText(p) {
  const sc = p.schedule;
  if (sc.days_left == null) return null;
  const d = sc.days_left;
  if (d < 0) return `Wymiana spóźniona o ${count(-d, W.day)}`;
  if (d === 0) return 'Wymień dziś';
  return d <= 45 ? `Wymiana za ${count(d, W.day)}` : `Wymiana do ${fmtFullDate(sc.replace_date)}`;
}

function stockText(p) {
  const sc = p.schedule;
  if (sc.stock === 'out') return 'Brak w zapasie';
  if (sc.stock === 'low') return `${p.stock} w zapasie, trzymaj ${p.min_stock}`;
  return `${p.stock} w zapasie`;
}

/* ---------- server ---------- */

const READ_TIMEOUT_MS = 20 * 1000;
const READ_RETRY_MS = [500, 2000];
const OFFLINE = 'Brak połączenia z panelem. Sprawdź Wi-Fi.';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// AbortSignal.timeout() would do, but iPads that stay on iPadOS 15 do not have it.
async function fetchInTime(url, options) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), READ_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: abort.signal });
  } finally {
    clearTimeout(timer);
  }
}

// fetch() itself rejects only when no answer came (Safari then says just "Load failed").
// A tablet waking up often loses its first request, so reads get two more tries;
// writes do not, because the first one may have been saved.
async function request(url, options) {
  const read = options.method === 'GET';
  for (let i = 0; ; i++) {
    try {
      return await (read ? fetchInTime(url, options) : fetch(url, options));
    } catch {
      if (!read || i >= READ_RETRY_MS.length) throw Object.assign(new Error(OFFLINE), { offline: true });
      await pause(READ_RETRY_MS[i]);
    }
  }
}

// Relative URLs so the app also works behind Home Assistant ingress.
async function api(method, url, body) {
  const res = await request(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    location.href = 'login';
    throw new Error('Zaloguj się ponownie.');
  }
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(data?.error || `Serwer odpowiedział błędem ${res.status}.`);
  return data;
}

// Every write returns the full state, so the page re-renders from one source of truth.
async function send(method, url, body, message) {
  S = await api(method, url, body);
  render();
  if (message) toast(message);
}

async function attempt(fn) {
  try {
    await fn();
  } catch (e) {
    toast(e.message, true);
  }
}

const EVENTS_FRESH_MS = 10 * 60 * 1000;
function loadEvents(from, to, { refresh = false } = {}) {
  if (!S.settings.calendars.length) return { events: [], errors: [], none: true };
  const key = `${from}|${to}`;
  const hit = events.get(key);
  if (hit === 'pending') return null;
  if (hit && !refresh && Date.now() - hit.at < EVENTS_FRESH_MS) return hit;
  // An old answer stays on screen while a new one loads.
  if (hit && !refresh) hit.at = Date.now();
  else events.set(key, 'pending');
  api('GET', `api/events?from=${from}&to=${to}${refresh ? '&refresh' : ''}`)
    .then((r) => events.set(key, { ...r, at: Date.now() }))
    .catch((e) => { if (events.get(key) === 'pending') events.set(key, { events: [], errors: [e.message], at: Date.now() }); })
    .finally(() => { if (['today', 'wall', 'calendar'].includes(route().name)) render(); });
  return hit && !refresh ? hit : null;
}

/* ---------- toast ---------- */

let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 5000 : 2600);
}

/* ---------- forms ---------- */

function fieldHtml(f, value) {
  const id = `f-${f.name}`;
  const v = value ?? f.default ?? '';
  let control;
  if (f.type === 'select') {
    control = html`<select id="${id}" name="${f.name}">${f.options.map(([val, label]) =>
      html`<option value="${val}" ${String(val) === String(v) ? new Raw('selected') : ''}>${label}</option>`)}</select>`;
  } else if (f.type === 'textarea') {
    control = html`<textarea id="${id}" name="${f.name}" placeholder="${f.placeholder || ''}">${v}</textarea>`;
  } else if (f.suggest) {
    control = html`<input id="${id}" name="${f.name}" value="${v}" list="${id}-list" autocomplete="off" placeholder="${f.placeholder || ''}">
      <datalist id="${id}-list">${f.suggest.map((o) => html`<option value="${o}"></option>`)}</datalist>`;
  } else {
    control = html`<input id="${id}" name="${f.name}" type="${f.type || 'text'}" value="${v}"
      ${f.required ? new Raw('required') : ''} ${f.step ? new Raw(`step="${f.step}"`) : ''} ${f.min != null ? new Raw(`min="${f.min}"`) : ''}
      placeholder="${f.placeholder || ''}" ${f.type === 'number' ? new Raw('inputmode="decimal"') : ''}>`;
  }
  return html`<div class="field ${f.half ? 'half' : ''} ${f.cls || ''}">
    <label for="${id}">${f.label}</label>${control}${f.hint ? html`<span class="hint">${f.hint}</span>` : ''}
  </div>`;
}

function readForm(form, fields) {
  const out = {};
  for (const f of fields) {
    const raw = form.elements[f.name].value.trim();
    out[f.name] = raw === '' ? null : f.type === 'number' ? Number(raw.replace(',', '.')) : raw;
  }
  return out;
}

function openForm({ title, fields, values = {}, submitLabel = 'Zapisz', onSubmit, onDelete, onOpen }) {
  const dlg = $('#dialog');
  dlg.innerHTML = html`<form class="sheet" novalidate>
    <header><h2>${title}</h2><button type="button" class="icon-btn" data-close aria-label="Zamknij">×</button></header>
    <div class="fields">${fields.map((f) => fieldHtml(f, values[f.name]))}</div>
    <footer>
      <p class="form-error" hidden></p>
      ${onDelete ? html`<button type="button" class="btn danger" data-delete>Usuń</button>` : ''}
      <span class="grow"></span>
      <button type="button" class="btn ghost" data-close>Anuluj</button>
      <button class="btn primary">${submitLabel}</button>
    </footer>
  </form>`.s;
  const form = $('form', dlg);
  const error = $('.form-error', dlg);
  const fail = (e) => { error.textContent = e.message; error.hidden = false; error.style.flexBasis = '100%'; };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const missing = fields.find((f) => f.required && !form.elements[f.name].value.trim());
    if (missing) return fail(new Error(`Pole „${missing.label}” jest wymagane.`));
    try {
      await onSubmit(readForm(form, fields));
      dlg.close();
    } catch (err) {
      fail(err);
    }
  });
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dlg.close()));
  const del = $('[data-delete]', dlg);
  if (del) {
    del.addEventListener('click', async () => {
      if (!del.classList.contains('armed')) {
        del.classList.add('armed');
        del.textContent = 'Kliknij ponownie, aby usunąć';
        return;
      }
      try {
        await onDelete();
        dlg.close();
      } catch (err) {
        fail(err);
      }
    });
  }
  onOpen?.(form);
  dlg.showModal();
  form.querySelector('input, select, textarea')?.focus();
}

const thingOptions = (general = 'Ogólne (bez przypisania)') =>
  [['', general], ...S.items.map((i) => [i.id, i.name])];
const unitOptions = UNITS.map((u) => [u, UNIT_LABELS[u]]);
const toId = (v) => (v == null ? null : Number(v));
const cur = () => S.settings.currency;

/* ---------- dialogs ---------- */

// `preset` pre-fills a new task (e.g. quick-add on the Garden tab) and can carry its kind.
function taskDialog(task = null, itemId = null, preset = {}) {
  const t = task || { item_id: itemId, repeat_unit: 'month', ...preset };
  const fields = [
    { name: 'title', label: 'Co trzeba zrobić', required: true, placeholder: 'np. Serwis kotła' },
    { name: 'item_id', label: 'Rzecz', type: 'select', options: thingOptions() },
    { name: 'repeat_every', label: 'Powtarzaj co', type: 'number', min: 1, half: true, hint: 'Puste = zadanie jednorazowe' },
    { name: 'repeat_unit', label: 'Jednostka', type: 'select', options: unitOptions, half: true },
    { name: 'interval_km', label: 'Lub co … km', type: 'number', min: 1, half: true, hint: 'Co nastąpi pierwsze', cls: 'km-only' },
    { name: 'last_done_km', label: 'Przebieg przy ostatnim razie', type: 'number', min: 0, half: true, cls: 'km-only' },
    { name: 'last_done_date', label: 'Ostatnio zrobione', type: 'date', half: true },
    { name: 'due_date', label: 'Następny termin', type: 'date', half: true, hint: 'Puste = wyliczony z ostatniego razu' },
    { name: 'due_km', label: 'Lub przy przebiegu (km)', type: 'number', min: 0, half: true, hint: 'np. 90 000', cls: 'km-only' },
    { name: 'budget_category', label: 'Kategoria budżetu', placeholder: 'np. Samochód, Dom', half: true },
    { name: 'notes', label: 'Notatki', type: 'textarea' },
  ];
  openForm({
    title: task ? 'Edytuj zadanie' : 'Nowe zadanie',
    fields,
    values: t,
    submitLabel: task ? 'Zapisz' : 'Dodaj zadanie',
    onSubmit: (d) => {
      d.item_id = toId(d.item_id);
      if (!d.repeat_every) d.repeat_unit = null;
      return task ? send('PUT', `api/tasks/${task.id}`, d, 'Zapisano zadanie') : send('POST', 'api/tasks', { ...d, kind: preset.kind ?? null }, 'Dodano zadanie');
    },
    onDelete: task && (() => send('DELETE', `api/tasks/${task.id}`, null, 'Usunięto zadanie')),
    // Mileage only makes sense for vehicles: show those fields when a car is picked.
    onOpen: (form) => {
      const select = form.elements.item_id;
      const sync = () => {
        const vehicle = itemOf(Number(select.value))?.category === 'vehicle';
        form.querySelectorAll('.km-only').forEach((el) => { el.hidden = !vehicle; });
      };
      select.addEventListener('change', sync);
      sync();
    },
  });
}

function completeDialog(task) {
  const item = itemOf(task.item_id);
  const tracksKm = item?.category === 'vehicle' || task.interval_km;
  const fields = [
    { name: 'date', label: 'Zrobione dnia', type: 'date', required: true, half: true },
    tracksKm && { name: 'km', label: 'Przebieg (km)', type: 'number', min: 0, half: true },
    { name: 'cost', label: `Koszt (${cur()})`, type: 'number', step: '0.01', min: 0, half: true, hint: 'Zapisze się w historii' },
    { name: 'budget_category', label: 'Kategoria budżetu', half: true },
    { name: 'note', label: 'Notatka', type: 'textarea', placeholder: 'Kto robił, co znalazł…' },
  ].filter(Boolean);
  const recurring = task.schedule.recurring;
  openForm({
    title: `Zrobione: ${task.title}`,
    fields,
    values: { date: S.today, km: item?.odometer_km, budget_category: task.budget_category },
    submitLabel: recurring ? 'Zapisz i zaplanuj następne' : 'Zapisz i zamknij',
    onSubmit: (d) => send('POST', `api/tasks/${task.id}/complete`, d, recurring ? 'Zapisano. Następny termin zaplanowany.' : 'Zapisano i zamknięto'),
  });
}

function itemDialog(item = null) {
  const fields = [
    { name: 'name', label: 'Nazwa', required: true, placeholder: 'np. Samochód, Kocioł, Ekspres do kawy' },
    { name: 'category', label: 'Rodzaj', type: 'select', options: CATEGORIES, half: true },
    { name: 'odometer_km', label: 'Przebieg (km)', type: 'number', min: 0, half: true, hint: 'Tylko pojazdy' },
    { name: 'details', label: 'Szczegóły', type: 'textarea', placeholder: 'Model, numer seryjny, rejestracja, instalator, koniec gwarancji…' },
  ];
  openForm({
    title: item ? 'Edytuj rzecz' : 'Nowa rzecz',
    fields,
    values: item || { category: 'home' },
    submitLabel: item ? 'Zapisz' : 'Dodaj rzecz',
    onSubmit: (d) => {
      if (d.odometer_km != null && d.odometer_km !== item?.odometer_km) d.odometer_date = S.today;
      return item ? send('PUT', `api/items/${item.id}`, d, 'Zapisano') : send('POST', 'api/items', d, `Dodano: ${d.name}`);
    },
    onDelete: item && (async () => {
      await send('DELETE', `api/items/${item.id}`, null, `Usunięto: ${item.name}`);
      location.hash = '#/things';
    }),
  });
}

const carTask = (carId, kind) => S.tasks.find((t) => t.item_id === carId && t.kind === kind);

function carDialog(car = null) {
  const inspection = car && carTask(car.id, 'inspection');
  const service = car && carTask(car.id, 'service');
  const fields = [
    { name: 'name', label: 'Samochód', required: true, placeholder: 'np. Skoda Octavia' },
    { name: 'plate', label: 'Nr rejestracyjny', half: true, placeholder: 'np. WE 12345' },
    { name: 'odometer_km', label: 'Przebieg (km)', type: 'number', min: 0, half: true },
    { name: 'inspection_next', label: 'Następne badanie techniczne', type: 'date', hint: 'Data z dowodu rejestracyjnego lub zaświadczenia ze stacji kontroli' },
    { name: 'service_due', label: 'Następny przegląd: data', type: 'date', half: true },
    { name: 'service_km', label: 'Następny przegląd: przy przebiegu (km)', type: 'number', min: 0, half: true,
      hint: 'Wpisz datę, przebieg albo oba; liczy się to, co pierwsze' },
  ];
  openForm({
    title: car ? `Edytuj: ${car.name}` : 'Nowy samochód',
    fields,
    values: car ? {
      name: car.name, plate: car.plate, odometer_km: car.odometer_km,
      inspection_next: inspection?.schedule.due_date,
      service_due: service?.schedule.due_date, service_km: service?.schedule.due_km,
    } : {},
    submitLabel: car ? 'Zapisz' : 'Dodaj samochód',
    onSubmit: (d) => (car ? send('PUT', `api/cars/${car.id}`, d, 'Zapisano') : send('POST', 'api/cars', d, `Dodano: ${d.name}`)),
    onDelete: car && (() => send('DELETE', `api/items/${car.id}`, null, `Usunięto: ${car.name}`)),
  });
}

function odometerDialog(item) {
  openForm({
    title: `Przebieg: ${item.name}`,
    fields: [
      { name: 'km', label: 'Stan licznika (km)', type: 'number', min: 0, required: true, half: true },
      { name: 'date', label: 'Odczyt z dnia', type: 'date', half: true },
    ],
    values: { km: item.odometer_km, date: S.today },
    submitLabel: 'Aktualizuj',
    onSubmit: (d) => send('POST', `api/items/${item.id}/odometer`, d, 'Zaktualizowano przebieg'),
  });
}

function partDialog(part = null, itemId = null) {
  const fields = [
    { name: 'name', label: 'Część', required: true, placeholder: 'np. Filtr wody' },
    { name: 'item_id', label: 'Używana w', type: 'select', options: thingOptions('Bez przypisania') },
    { name: 'sku', label: 'Model / rozmiar', half: true, placeholder: 'np. CA6702' },
    { name: 'unit_cost', label: `Cena za sztukę (${cur()})`, type: 'number', step: '0.01', min: 0, half: true },
    { name: 'stock', label: 'Sztuk w zapasie', type: 'number', min: 0, half: true },
    { name: 'min_stock', label: 'Trzymaj co najmniej', type: 'number', min: 0, half: true },
    { name: 'life_every', label: 'Wymieniaj co', type: 'number', min: 1, half: true, hint: 'Puste, jeśli się nie zużywa' },
    { name: 'life_unit', label: 'Jednostka', type: 'select', options: unitOptions, half: true },
    { name: 'installed_date', label: 'Obecna założona dnia', type: 'date', half: true },
    { name: 'budget_category', label: 'Kategoria budżetu', half: true },
    { name: 'buy_url', label: 'Gdzie kupić', type: 'url', placeholder: 'https://' },
    { name: 'notes', label: 'Notatki', type: 'textarea' },
  ];
  openForm({
    title: part ? 'Edytuj część' : 'Nowa część',
    fields,
    values: part || { item_id: itemId, stock: 0, min_stock: 1, life_unit: 'month' },
    submitLabel: part ? 'Zapisz' : 'Dodaj część',
    onSubmit: (d) => {
      d.item_id = toId(d.item_id);
      d.stock ??= 0;
      d.min_stock ??= 0;
      if (!d.life_every) d.life_unit = null;
      return part ? send('PUT', `api/parts/${part.id}`, d, 'Zapisano część') : send('POST', 'api/parts', d, 'Dodano część');
    },
    onDelete: part && (() => send('DELETE', `api/parts/${part.id}`, null, 'Usunięto część')),
  });
}

function replaceDialog(part) {
  openForm({
    title: `Wymieniono: ${part.name}`,
    fields: [
      { name: 'date', label: 'Wymieniono dnia', type: 'date', required: true },
      { name: 'note', label: 'Notatka', type: 'textarea' },
    ],
    values: { date: S.today },
    submitLabel: part.stock > 0 ? 'Zapisz (zużywa 1 z zapasu)' : 'Zapisz wymianę',
    onSubmit: (d) => send('POST', `api/parts/${part.id}/replace`, d, `Wymieniono: ${part.name}`),
  });
}

function restockDialog(part) {
  const fields = [
    { name: 'quantity', label: 'Ile sztuk', type: 'number', min: 1, required: true, half: true },
    { name: 'cost', label: `Zapłacono razem (${cur()})`, type: 'number', step: '0.01', min: 0, half: true },
    { name: 'date', label: 'Kupiono dnia', type: 'date', required: true, half: true },
    { name: 'budget_category', label: 'Kategoria budżetu', half: true },
  ];
  const need = Math.max(1, part.min_stock - part.stock);
  openForm({
    title: `Kupiono: ${part.name}`,
    fields,
    values: { quantity: need, cost: part.unit_cost ? +(part.unit_cost * need).toFixed(2) : null, date: S.today, budget_category: part.budget_category },
    submitLabel: 'Dodaj do zapasu',
    onSubmit: (d) => send('POST', `api/parts/${part.id}/restock`, d, 'Zaktualizowano zapas'),
  });
}

function expenseDialog(entry = null) {
  const fields = [
    { name: 'title', label: 'Za co', required: true, placeholder: 'np. Hydraulik, kran w kuchni' },
    { name: 'cost', label: `Kwota (${cur()})`, type: 'number', step: '0.01', required: true, half: true },
    { name: 'date', label: 'Data', type: 'date', required: true, half: true },
    { name: 'item_id', label: 'Rzecz', type: 'select', options: thingOptions('Ogólne'), half: true },
    { name: 'budget_category', label: 'Kategoria budżetu', half: true },
    { name: 'note', label: 'Notatka', type: 'textarea' },
  ];
  openForm({
    title: entry ? 'Edytuj wpis' : 'Dodaj wydatek',
    fields,
    values: entry || { date: S.today },
    submitLabel: entry ? 'Zapisz' : 'Dodaj wydatek',
    onSubmit: (d) => {
      d.item_id = toId(d.item_id);
      return entry ? send('PUT', `api/log/${entry.id}`, d, 'Zapisano') : send('POST', 'api/expenses', d, 'Dodano wydatek');
    },
    onDelete: entry && (() => send('DELETE', `api/log/${entry.id}`, null, 'Usunięto wpis')),
  });
}

const meName = () => S.settings.me_name || 'Ja';
const partnerName = () => S.settings.partner_name || 'Partner';
const personOptions = () => [['me', meName()], ['partner', partnerName()]];
const SPLITS = () => [['half', 'Po połowie'], ['full', 'Całość za drugą osobę']];

function settlementDialog(entry = null) {
  const fields = [
    { name: 'title', label: 'Za co', required: true, placeholder: 'np. Zakupy w Lidlu, bilety do kina' },
    { name: 'amount', label: `Kwota (${cur()})`, type: 'number', step: '0.01', min: 0.01, required: true, half: true },
    { name: 'date', label: 'Data', type: 'date', required: true, half: true },
    { name: 'paid_by', label: 'Kto zapłacił', type: 'select', options: personOptions(), half: true },
    { name: 'split', label: 'Jak dzielimy', type: 'select', options: SPLITS(), half: true,
      hint: '„Całość” = zapłacono w całości za drugą osobę' },
    { name: 'note', label: 'Notatka', type: 'textarea' },
  ];
  openForm({
    title: entry ? 'Edytuj wpis' : 'Nowy wspólny wydatek',
    fields,
    values: entry || { date: S.today, paid_by: 'me', split: 'half' },
    submitLabel: entry ? 'Zapisz' : 'Dodaj',
    onSubmit: (d) => (entry
      ? send('PUT', `api/settlements/${entry.id}`, d, 'Zapisano')
      : send('POST', 'api/settlements', { ...d, kind: 'expense' }, 'Dodano do rozliczenia')),
    onDelete: entry && (() => send('DELETE', `api/settlements/${entry.id}`, null, 'Usunięto wpis')),
  });
}

// Records a repayment that brings the balance back to zero (or part of the way).
function settleUpDialog() {
  const owedToMe = S.balance > 0;
  const from = owedToMe ? partnerName() : meName();
  const to = owedToMe ? meName() : partnerName();
  openForm({
    title: `Zwrot: ${from} → ${to}`,
    fields: [
      { name: 'amount', label: `Kwota (${cur()})`, type: 'number', step: '0.01', min: 0.01, required: true, half: true },
      { name: 'date', label: 'Data', type: 'date', required: true, half: true },
      { name: 'note', label: 'Notatka', type: 'textarea', placeholder: 'np. przelew, gotówka' },
    ],
    values: { amount: Math.abs(S.balance), date: S.today },
    submitLabel: 'Zapisz zwrot',
    onSubmit: (d) => send('POST', 'api/settlements', {
      ...d, title: `Zwrot: ${from} → ${to}`, paid_by: owedToMe ? 'partner' : 'me', split: 'full', kind: 'payment',
    }, 'Zapisano zwrot'),
  });
}

/* ---------- shared fragments ---------- */

// Deleting from a list takes two clicks: the first arms the button, the second deletes.
let armedDelete = null;
let armTimer;
function deleteButton(kind, id, label, done) {
  const key = `${kind}:${id}`;
  const armed = armedDelete === key;
  return html`<button class="btn small ghost danger ${armed ? 'armed' : ''}" data-act="delete" data-kind="${kind}" data-id="${id}"
    data-done="${done}" aria-label="Usuń: ${label}">${armed ? 'Na pewno?' : 'Usuń'}</button>`;
}

function taskRow(t, { showThing = true } = {}) {
  const sc = t.schedule;
  return html`<li class="row" data-status="${sc.status}">
    <div class="main">
      <span class="title">${t.title}</span>
      <span class="meta">
        <span class="due">${dueText(sc)}</span>
        ${showThing ? html`<span>${taskWhere(t)}</span>` : ''}
        <span>${repeatText(t)}</span>
      </span>
    </div>
    <div class="row-actions">
      <button class="btn small" data-act="done-task" data-id="${t.id}">Zrobione</button>
      <button class="btn small ghost" data-act="edit-task" data-id="${t.id}" aria-label="Edytuj: ${t.title}">Edytuj</button>
      ${deleteButton('tasks', t.id, t.title, 'Usunięto zadanie')}
    </div>
  </li>`;
}

function partAttentionRow(p) {
  const reasons = [partText(p), p.schedule.stock !== 'ok' ? stockText(p) : null].filter(Boolean);
  const life = ['overdue', 'soon'].includes(p.schedule.life);
  return html`<li class="row" data-status="${p.schedule.status}">
    <div class="main">
      <span class="title">${p.name}</span>
      <span class="meta"><span class="due">${reasons.join(' · ')}</span><span>${thingName(p.item_id)}</span></span>
    </div>
    <div class="row-actions">
      ${life ? html`<button class="btn small" data-act="replace-part" data-id="${p.id}">Wymieniono</button>` : ''}
      ${p.schedule.stock !== 'ok' ? html`<button class="btn small" data-act="buy-part" data-id="${p.id}">Kupiono</button>` : ''}
    </div>
  </li>`;
}

function stockCells(p) {
  const total = Math.max(p.stock, p.min_stock);
  if (total > 8) return html`<span class="txt">${stockText(p)}</span>`;
  const cells = Array.from({ length: total }, (_, i) => (i < p.stock ? 'full' : 'need'));
  return html`${cells.map((c) => html`<i class="cell ${c}"></i>`)}<span class="txt">${stockText(p)}</span>`;
}

function partCard(p) {
  const sc = p.schedule;
  return html`<article class="part">
    <div class="top">
      <div>
        <h3>${p.name}</h3>
        <p class="sub">${[thingName(p.item_id), p.sku].filter(Boolean).join(' · ')}</p>
      </div>
      ${sc.status === 'overdue' || sc.status === 'soon'
        ? html`<span class="pill ${sc.status}">${sc.status === 'overdue' ? 'Zaległe' : 'Do uwagi'}</span>`
        : html`<span class="pill ok">OK</span>`}
    </div>
    ${sc.life_left != null ? html`<div class="gauge" data-status="${sc.life}">
      <div class="track"><div class="fill" style="width:${Math.round(sc.life_left * 100)}%"></div></div>
      <div class="legend"><span>${partText(p)}</span><span>założona ${fmtDate(p.installed_date)}</span></div>
    </div>` : ''}
    <div class="stock" aria-label="${stockText(p)}">${stockCells(p)}</div>
    <div class="row-actions">
      ${p.life_every ? html`<button class="btn small" data-act="replace-part" data-id="${p.id}">Wymieniono</button>` : ''}
      <button class="btn small" data-act="buy-part" data-id="${p.id}">Kupiono</button>
      ${p.buy_url ? html`<a class="btn small ghost" href="${p.buy_url}" target="_blank" rel="noopener">Sklep</a>` : ''}
      <button class="btn small ghost" data-act="edit-part" data-id="${p.id}">Edytuj</button>
    </div>
  </article>`;
}

// Everything that happens on a given day: calendar events plus task and part due dates.
function dayEntries(from, to, evs) {
  const byDay = new Map();
  const put = (day, entry) => {
    if (day < from || day > to) return;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(entry);
  };
  for (const e of evs) {
    if (e.allDay) {
      for (let d = e.start; d < e.end && d <= to; d = addDays(d, 1)) put(d, { kind: 'event', title: e.title, allDay: true, color: e.color, where: e.location });
    } else {
      put(e.start.slice(0, 10), { kind: 'event', title: e.title, time: e.start.slice(11, 16), end: e.end, color: e.color, where: e.location });
    }
  }
  for (const d of S.waste?.dates || []) {
    put(d.date, { kind: 'event', allDay: true, title: `Śmieci: ${d.types.map((t) => t.name.toLowerCase()).join(', ')}`, color: d.types[0]?.color });
  }
  for (const t of S.tasks) {
    const due = t.schedule.due_date;
    if (!due) continue;
    // Overdue items sit on today so they don't hide in the past.
    const day = due < S.today && to >= S.today && from <= S.today ? S.today : due;
    put(day, { kind: 'task', title: t.title, status: t.schedule.status, where: taskWhere(t), id: t.id });
  }
  for (const p of S.parts) {
    const due = p.schedule.replace_date;
    if (!due) continue;
    const day = due < S.today && to >= S.today && from <= S.today ? S.today : due;
    put(day, { kind: 'part', title: `Wymień: ${p.name}`, status: p.schedule.life, where: thingName(p.item_id), id: p.id });
  }
  const sortKey = (e) => (e.kind === 'event' && !e.allDay ? e.time : '');
  for (const list of byDay.values()) list.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  return byDay;
}

function entryHtml(e) {
  const time = e.kind === 'event' ? (e.allDay ? 'cały dzień' : e.time) : e.status === 'overdue' ? 'zaległe' : 'termin';
  const style = e.kind === 'event' && e.color ? new Raw(`style="--c:${esc(e.color)}"`) : '';
  return html`<div class="entry ${e.kind}" data-status="${e.status || ''}" ${style}>
    <span class="time">${time}</span><i class="dot"></i>
    <span class="what">${e.title}${e.where ? html` <span class="where">· ${e.where}</span>` : ''}</span>
  </div>`;
}

function dayLabel(day) {
  const diff = daysBetween(S.today, day);
  const name = fmtDate(day, { weekday: 'long', day: 'numeric', month: 'short' });
  return diff === 0 ? `Dziś · ${name}` : diff === 1 ? `Jutro · ${name}` : name;
}

function agendaHtml(from, to, data) {
  const byDay = dayEntries(from, to, data?.events || []);
  const days = [...byDay.keys()].sort();
  return html`
    ${data?.errors?.length ? html`<p class="note error">Nie udało się wczytać: ${data.errors.join('; ')}</p>` : ''}
    ${days.length ? html`<ul class="agenda">${days.map((d) => html`<li class="day">
      <div class="day-label ${d === S.today ? 'is-today' : ''}">${dayLabel(d)}</div>
      ${byDay.get(d).map(entryHtml)}
    </li>`)}</ul>` : html`<p class="note">Nic nie zaplanowano.</p>`}
    ${data === null ? html`<p class="note">Wczytuję kalendarz…</p>` : ''}
    ${data?.none ? html`<p class="note">Widać tylko zadania. <a href="#/settings">Podłącz kalendarz</a>, żeby zobaczyć tu wydarzenia.</p>` : ''}`;
}

/* ---------- views ---------- */

function attentionList() {
  const list = [
    ...S.tasks.filter((t) => RANK[t.schedule.status] >= RANK.soon).map((t) => ({ kind: 'task', rank: RANK[t.schedule.status], days: t.schedule.days_left ?? 0, t })),
    ...S.parts.filter((p) => RANK[p.schedule.status] >= RANK.soon).map((p) => ({ kind: 'part', rank: RANK[p.schedule.status], days: p.schedule.days_left ?? 99, p })),
  ];
  return list.sort((a, b) => b.rank - a.rank || a.days - b.days);
}

const longToday = () => cap(fmtDate(S.today, { weekday: 'long', day: 'numeric', month: 'long' }));

function welcomeView() {
  return html`<header class="page-head"><div><p class="eyebrow">${longToday()}</p><h1>Witaj w domu</h1></div></header>
  ${wasteAlert()}
  ${weatherSection()}
  ${statusRow()}
  <section class="panel welcome">
    <h2>Dom, samochód i sprzęty w jednym miejscu</h2>
    <p class="muted">Zacznij od dodania rzeczy, o które dbasz. Każda może mieć powtarzalne zadania (serwis, przeglądy, odkamienianie) i części, których trzymasz zapas (filtry, wycieraczki, baterie).</p>
    <ul>
      <li>Zadania mają termin w dniach, a w samochodzie także w kilometrach.</li>
      <li>Koszt wpisany przy zadaniu trafia do Wydatków i do pliku budżetu.</li>
      <li>W Ustawieniach podłączysz kalendarz rodzinny z iCloud lub Google.</li>
      ${S.ha_connected && !S.settings.ha_entities.length ? html`<li>Stan bramy i innych urządzeń: wybierz je w <a href="#/settings">Ustawieniach</a>, w części Home Assistant.</li>` : ''}
    </ul>
    <div class="actions">
      <button class="btn primary" data-act="new-item">Dodaj pierwszą rzecz</button>
      <button class="btn" data-act="load-demo">Wczytaj przykładowy dom</button>
    </div>
  </section>`;
}

function todayView() {
  if (!S.items.length && !S.tasks.length && !S.parts.length) return welcomeView();
  const attention = attentionList();
  const overdue = attention.filter((a) => a.rank === RANK.overdue).length;
  const soon = attention.length - overdue;
  const reorder = S.parts.filter((p) => p.schedule.stock !== 'ok').length;
  const month = S.today.slice(0, 7);
  const spent = S.log.filter((l) => l.cost != null && l.date.startsWith(month)).reduce((s, l) => s + l.cost, 0);
  const hour = new Date().getHours();
  const greeting = hour < 5 ? 'Dobranoc' : hour < 18 ? 'Dzień dobry' : 'Dobry wieczór';
  const weekEnd = addDays(S.today, 7);
  const data = loadEvents(S.today, weekEnd);

  return html`<header class="page-head">
    <div><p class="eyebrow">${longToday()}</p><h1>${greeting}</h1></div>
    <div class="actions">
      <button class="btn" data-act="wall-on">Tryb na ścianę</button>
      <button class="btn ${SPENDING_ENABLED ? '' : 'primary'}" data-act="new-task">Nowe zadanie</button>
      ${SPENDING_ENABLED ? html`<button class="btn primary" data-act="new-expense">Dodaj wydatek</button>` : ''}
    </div>
  </header>
  ${wasteAlert()}
  ${weatherSection()}
  ${statusRow()}
  <div class="summary ${SPENDING_ENABLED ? '' : 'three'}">
    <a class="stat ${overdue ? 'overdue' : ''}" href="#/tasks"><span class="value">${overdue}</span><span class="label">Zaległe</span></a>
    <a class="stat ${soon ? 'soon' : ''}" href="#/tasks"><span class="value">${soon}</span><span class="label">W ciągu 14 dni</span></a>
    <a class="stat ${reorder ? 'soon' : ''}" href="#/parts"><span class="value">${reorder}</span><span class="label">Części do kupienia</span></a>
    ${SPENDING_ENABLED ? html`<a class="stat" href="#/spending"><span class="value">${money(spent, { maximumFractionDigits: 0 })}</span><span class="label">Wydane w tym miesiącu</span></a>` : ''}
  </div>
  <div class="columns">
    <section class="panel">
      <header><h2>Wymaga uwagi</h2><span class="count">${attention.length || ''}</span></header>
      ${attention.length
        ? html`<ul class="rows">${attention.map((a) => (a.kind === 'task' ? taskRow(a.t) : partAttentionRow(a.p)))}</ul>`
        : html`<p class="empty">Wszystko w porządku. Przez najbliższe dwa tygodnie nic nie wypada.</p>`}
    </section>
    <div>
      ${tripsPanel()}
      <section class="panel">
        <header><h2>Najbliższe 7 dni</h2><a class="btn small ghost" href="#/calendar">Kalendarz</a></header>
        ${agendaHtml(S.today, weekEnd, data)}
      </section>
      ${lessonsPanel()}
      ${wastePanel()}
    </div>
  </div>
  <section class="section" style="margin-top:28px">
    <header><h2>Rzeczy</h2><a class="btn small ghost" href="#/things">Wszystkie</a></header>
    ${thingsGrid()}
  </section>`;
}

function thingsGrid() {
  if (!S.items.length) return html`<div class="panel empty">Nie ma jeszcze żadnych rzeczy.<button class="btn primary" data-act="new-item">Dodaj rzecz</button></div>`;
  return html`<div class="things">${S.items.map((i) => {
    const tasks = S.tasks.filter((t) => t.item_id === i.id);
    const parts = S.parts.filter((p) => p.item_id === i.id);
    const status = worst([...tasks.map((t) => t.schedule.status), ...parts.map((p) => p.schedule.status)]);
    const kind = CATEGORIES.find(([k]) => k === i.category)?.[1] || 'Inne';
    return html`<a class="thing" href="#/things/${i.id}">
      <div class="top"><div><p class="kind">${kind}</p><h3>${i.name}</h3></div><span class="pill ${status}">${STATUS_LABEL[status]}</span></div>
      <div class="facts">
        <span>${count(tasks.length, W.task)}</span><span>${count(parts.length, W.part)}</span>
        ${i.odometer_km != null ? html`<span class="num">${num(i.odometer_km)} km</span>` : ''}
      </div>
    </a>`;
  })}</div>`;
}

const relDays = (d) => (d < 0 ? `spóźnione o ${count(-d, W.day)}` : d === 0 ? 'dziś' : d === 1 ? 'jutro' : `za ${count(d, W.day)}`);

function carDateRow(label, task, emptyText, car) {
  if (!task || task.schedule.status === 'none') {
    return html`<div class="car-date" data-status="none">
      <span class="label">${label}</span><span class="when muted">${emptyText}</span>
      <button class="btn small ghost" data-act="edit-car" data-id="${car.id}">Uzupełnij</button>
    </div>`;
  }
  const sc = task.schedule;
  const kmText = (k) => (k <= 0 ? `${num(-k)} km po terminie` : `zostało ${num(k)} km`);
  const lines = [
    sc.due_date && html`<strong>${fmtFullDate(sc.due_date)}</strong> <span class="due">${relDays(sc.days_left)}</span>`,
    sc.due_km != null && html`<strong>przy ${num(sc.due_km)} km</strong> <span class="due">${sc.km_left != null ? kmText(sc.km_left) : 'uzupełnij przebieg auta'}</span>`,
  ].filter(Boolean);
  return html`<div class="car-date" data-status="${sc.status}">
    <span class="label">${label}</span>
    <span class="when">${lines.map((l, i) => html`${i ? html`<br><span class="muted">lub </span>` : ''}${l}`)}
      ${task.last_done_date ? html`<br><span class="muted">ostatnio ${fmtFullDate(task.last_done_date)}</span>` : ''}</span>
    <button class="btn small" data-act="done-task" data-id="${task.id}">Zrobione</button>
  </div>`;
}

function carsView() {
  const cars = S.items.filter((i) => i.category === 'vehicle');
  return html`<header class="page-head">
    <div><p class="eyebrow">Badania techniczne i przeglądy</p><h1>Samochody</h1></div>
    <div class="actions"><button class="btn primary" data-act="new-car">Dodaj samochód</button></div>
  </header>
  ${cars.length ? html`<div class="cars">${cars.map((car) => html`<article class="car panel">
      <header class="car-head">
        <div>
          <h2>${car.name}</h2>
          <p class="muted">${[car.plate, car.odometer_km != null ? `${num(car.odometer_km)} km` : null].filter(Boolean).join(' · ') || 'Brak numeru i przebiegu'}</p>
        </div>
        <div class="actions">
          <button class="btn small ghost" data-act="odometer" data-id="${car.id}">Aktualizuj przebieg</button>
          <a class="btn small ghost" href="#/things/${car.id}">Szczegóły</a>
          <button class="btn small ghost" data-act="edit-car" data-id="${car.id}">Edytuj</button>
        </div>
      </header>
      ${carDateRow('Badanie techniczne', carTask(car.id, 'inspection'), 'Wpisz datę następnego badania', car)}
      ${carDateRow('Przegląd', carTask(car.id, 'service'), 'Wpisz datę albo przebieg', car)}
    </article>`)}</div>`
    : html`<div class="panel empty">Dodaj samochód, a aplikacja przypomni o badaniu technicznym i przeglądzie.
        <button class="btn primary" data-act="new-car">Dodaj samochód</button></div>`}`;
}

/* ---------- waste collection ---------- */

const wasteChips = (types) => html`<span class="waste-types">${types.map((t) => html`<span class="waste-type" style="--c:${esc(t.color)}">${t.name}</span>`)}</span>`;

// "Jutro: plastik" banner: large in the evening before and on the morning of a collection.
function wasteAlert({ bigOnly = false } = {}) {
  const w = wasteNotice(S.waste?.dates || [], S.today, nowHM());
  if (!w || (bigOnly && !w.big)) return '';
  const day = { today: 'Dziś', tomorrow: 'Jutro' };
  return html`<section class="waste-alert ${w.big ? 'big' : ''}">
    ${w.when ? html`<span class="waste-dots">${w.types.map((t) => html`<i style="--c:${esc(t.color)}"></i>`)}</span>
      <strong>${day[w.when]}: ${w.types.map((t) => t.name.toLowerCase()).join(', ')}</strong>` : ''}
    ${w.when === 'tomorrow' && !bigOnly ? html`<span class="muted">Wystaw pojemniki wieczorem.</span>` : ''}
    ${w.fee ? html`<span class="muted">${day[w.fee]} mija termin płatności za śmieci</span>` : ''}
  </section>`;
}

function wastePanel() {
  const w = S.waste;
  if (!w?.configured) return '';
  const list = w.dates.slice(0, 5);
  return html`<section class="panel" style="margin-top:24px">
    <header><h2>Wywóz śmieci</h2><a class="btn small ghost" href="#/settings">Adres</a></header>
    ${w.error && !list.length ? html`<p class="note error">${w.error}</p>` : ''}
    ${list.length ? html`<ul class="agenda"><li class="day">${list.map((d) => html`<div class="waste-row">
      <span class="when">${cap(dayLabel(d.date))}</span>${wasteChips(d.types)}
    </div>`)}</li></ul>` : !w.error ? html`<p class="note">Wczytuję harmonogram…</p>` : ''}
  </section>`;
}

/* ---------- Home Assistant (read-only) ---------- */

const OPENING = new Set(['door', 'window', 'opening']);

// Polish label and colour for one entity state. Covers are mostly gates and blinds (feminine).
function haLook(e) {
  const domain = e.entity_id.split('.')[0];
  const st = e.state;
  if (st === 'missing') return { label: 'Brak takiej encji w HA', tone: 'overdue' };
  if (st === 'unavailable' || st === 'unknown') return { label: 'Niedostępne', tone: 'none' };
  if (domain === 'cover') {
    return ({
      open: { label: 'Otwarta', tone: 'soon' },
      closed: { label: 'Zamknięta', tone: 'ok' },
      opening: { label: 'Otwiera się…', tone: 'soon' },
      closing: { label: 'Zamyka się…', tone: 'soon' },
      stopped: { label: 'Zatrzymana', tone: 'soon' },
    })[st] || { label: st, tone: 'none' };
  }
  if (domain === 'binary_sensor') {
    const on = st === 'on';
    if (isGarage(e)) return on ? { label: 'Otwarta', tone: 'soon' } : { label: 'Zamknięta', tone: 'ok' };
    if (OPENING.has(e.device_class)) return on ? { label: 'Otwarte', tone: 'soon' } : { label: 'Zamknięte', tone: 'ok' };
    if (e.device_class === 'motion' || e.device_class === 'occupancy') return on ? { label: 'Ruch', tone: 'soon' } : { label: 'Brak ruchu', tone: 'ok' };
    return { label: on ? 'Włączone' : 'Wyłączone', tone: on ? 'soon' : 'ok' };
  }
  if (domain === 'lock') {
    return ({ locked: { label: 'Zamknięty', tone: 'ok' }, unlocked: { label: 'Otwarty', tone: 'soon' }, jammed: { label: 'Zablokowany', tone: 'overdue' } })[st]
      || { label: st, tone: 'soon' };
  }
  if (st === 'on' || st === 'off') return { label: st === 'on' ? 'Włączone' : 'Wyłączone', tone: 'none' };
  const n = Number(st);
  return { label: `${Number.isFinite(n) ? num(n) : st}${e.unit ? ` ${e.unit}` : ''}`, tone: 'value' };
}

function sinceText(iso) {
  if (!iso) return '';
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return 'przed chwilą';
  if (min < 60) return `od ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `od ${h} godz.${min % 60 ? ` ${min % 60} min` : ''}`;
  return `od ${count(Math.floor(h / 24), W.day)}`;
}

const haTime = (iso) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

function haTilesHtml() {
  if (!haData) return html`<p class="note">Łączę z Home Assistantem…</p>`;
  if (!haData.connected) return html`<p class="note">Panel nie ma połączenia z Home Assistantem. Zobacz Ustawienia.</p>`;
  if (haData.error) return html`<p class="note error">${haData.error}</p>`;
  return html`${haFailed ? html`<p class="note error">Brak połączenia z serwerem panelu, pokazuję ostatni znany stan.</p>` : ''}
  <div class="ha-tiles">${haData.entities.map((e) => {
    const look = haLook(e);
    return html`<div class="ha-tile" data-tone="${look.tone}" title="${e.entity_id}${e.last_changed ? ` · zmiana ${haTime(e.last_changed)}` : ''}">
      <span class="name">${tileName(e, S.settings.ha_names)}</span>
      <span class="state">${look.label}</span>
      <span class="since">${sinceText(e.last_changed)}</span>
    </div>`;
  })}</div>`;
}

function haSection() {
  if (!S.settings.ha_entities.length) return '';
  return html`<section class="ha-section" id="ha-section">${haTilesHtml()}</section>`;
}

// Polls every 15 s while the Today screen is visible; redraws only the tiles.
async function pollHa() {
  if (!S?.settings.ha_entities.length || document.hidden || !['today', 'wall'].includes(route().name)) return;
  try {
    haData = await api('GET', 'api/ha');
    haFailed = false;
  } catch {
    haFailed = true;
  }
  const el = $('#ha-section');
  if (el) el.innerHTML = haTilesHtml().s;
  fitWall();
}
setInterval(pollHa, 15 * 1000);

function haEntityRow(id = '', i = Date.now()) {
  return html`<div class="ha-row">
    <input id="ha-entity-${i}" name="ha-entity" value="${id}" list="ha-entity-list" placeholder="np. cover.brama_garazowa" aria-label="Encja Home Assistant" autocomplete="off" spellcheck="false">
    <input name="ha-name" value="${S.settings.ha_names[id] || ''}" placeholder="Nazwa na kafelku" aria-label="Nazwa na kafelku" autocomplete="off" maxlength="40">
    <button type="button" class="icon-btn" data-act="ha-remove" aria-label="Usuń">×</button>
  </div>`;
}

function haSettingsPanel() {
  const s = S.settings;
  if (S.ha_connected && !haList) {
    haList = [];
    api('GET', 'api/ha/entities').then((list) => { haList = list; if (route().name === 'settings') fillHaList(); }).catch(() => { haList = null; });
  }
  return html`<section class="panel">
    <header><h2>Home Assistant</h2>${S.ha_connected ? html`<button type="button" class="btn small" data-act="ha-add">Dodaj urządzenie</button>` : ''}</header>
    <div class="help">
      ${S.ha_connected
        ? html`<p>Wybrane urządzenia pokazują się jako kafelki na ekranie „Dziś” i odświeżają co 15 sekund. Panel tylko odczytuje stan, niczego nie steruje.</p>
          <p>Zacznij wpisywać, np. <code>brama</code> albo <code>cover.</code>, i wybierz z listy. Obok możesz wpisać własną nazwę kafelka; puste pole oznacza nazwę z Home Assistanta.</p>`
        : html`<p>Brak połączenia z Home Assistantem. Jako dodatek HA panel łączy się sam (po aktualizacji dodatku do wersji 0.3.0).
          Na innym serwerze ustaw zmienne <code>HA_URL</code> (np. adres Nabu Casa) i <code>HA_TOKEN</code> (token długoterminowy z profilu HA).</p>`}
    </div>
    <div id="ha-rows">${s.ha_entities.map((id, i) => haEntityRow(id, i))}</div>
    <datalist id="ha-entity-list"></datalist>
    ${S.ha_connected ? html`<div class="fields">${fieldHtml({ name: 'ha_weather', label: 'Pogoda na ekranie „Dziś”', type: 'select',
      options: [['', 'Wybierz automatycznie'], ...(s.ha_weather ? [[s.ha_weather, s.ha_weather]] : [])] }, s.ha_weather)}
      ${fieldHtml({ name: 'ha_air', label: 'Jakość powietrza', type: 'select',
        options: [['', 'Prognoza dla położenia domu'], ['off', 'Nie pokazuj'], ...(s.ha_air && s.ha_air !== 'off' ? [[s.ha_air, s.ha_air]] : [])] }, s.ha_air)}</div>
    <div class="help">
      <p>Prognoza (CAMS przez <a href="https://open-meteo.com/en/docs/air-quality-api" target="_blank" rel="noopener">Open-Meteo</a>) obejmuje okolicę około 10 km i korzysta z położenia domu z Home Assistanta, zaokrąglonego tak, żeby nie zdradzać adresu.</p>
      <p>Dokładniejszy jest pomiar z czujnika w pobliżu: dodaj w Home Assistancie np. integrację Airly albo GIOŚ i wybierz tu jej czujnik PM2.5.</p>
    </div>` : ''}
  </section>`;
}

function fillHaList() {
  const dl = $('#ha-entity-list');
  if (!dl || !haList) return;
  const isWeather = (e) => e.entity_id.startsWith('weather.');
  dl.innerHTML = haList.filter((e) => !isWeather(e)).map((e) => html`<option value="${e.entity_id}">${e.name}</option>`.s).join('');
  const offer = (select, list) => {
    for (const e of list) {
      const known = [...select.options].find((o) => o.value === e.entity_id);
      if (known) known.textContent = e.name;
      else select.add(new Option(e.name, e.entity_id));
    }
  };
  offer($('#f-ha_weather'), haList.filter(isWeather));
  offer($('#f-ha_air'), haList.filter((e) => e.device_class === 'pm25'));
}

/* ---------- weather (from Home Assistant) ---------- */

const CLOUD = '<path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 11.1 3.5 3.5 0 0 0 7 18z"/>';
const HIGH_CLOUD = '<path d="M7 14h10a3.7 3.7 0 0 0 .5-7.4A5.6 5.6 0 0 0 6.8 7.6 3.2 3.2 0 0 0 7 14z"/>';
const WEATHER_ICONS = {
  sun: '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2 12h2.5M19.5 12H22M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
  partly: '<path d="M8 3v1.5M3.8 4.8l1 1M2 9h1.5M12.2 4.8l-1 1M5 10.5A3.2 3.2 0 0 1 10.9 8"/><path d="M9 19h8.5a3.5 3.5 0 0 0 .4-7A5 5 0 0 0 8.4 13 3 3 0 0 0 9 19z"/>',
  cloud: CLOUD,
  rain: `${HIGH_CLOUD}<path d="M8 17.5 7 20.5M12.5 17.5l-1 3M17 17.5l-1 3"/>`,
  snow: `${HIGH_CLOUD}<path d="M8 17.5v.01M12 19v.01M16 17.5v.01M8 21v.01M16 21v.01" stroke-width="2.6"/>`,
  storm: `${HIGH_CLOUD}<path d="m12.8 15.5-2.6 3.3h3.6l-2.4 3.2"/>`,
  fog: '<path d="M4 8h16M6 12h12M4 16h16M8 20h8M9 4h6"/>',
  wind: '<path d="M3 9h11a3 3 0 1 0-2.8-4M3 13h15.5a2.7 2.7 0 1 1-2.5 3.7M3 17h8a2.2 2.2 0 1 1-2 3"/>',
  alert: '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4.5M12 17.3v.01"/>',
};
// Home Assistant's fixed list of weather conditions.
const WEATHER = {
  sunny: ['Słonecznie', 'sun'], 'clear-night': ['Bezchmurnie', 'moon'], partlycloudy: ['Przejaśnienia', 'partly'],
  cloudy: ['Pochmurno', 'cloud'], fog: ['Mgła', 'fog'], rainy: ['Deszcz', 'rain'], pouring: ['Ulewa', 'rain'],
  snowy: ['Śnieg', 'snow'], 'snowy-rainy': ['Deszcz ze śniegiem', 'snow'], hail: ['Grad', 'snow'],
  lightning: ['Burza', 'storm'], 'lightning-rainy': ['Burza z deszczem', 'storm'],
  windy: ['Wietrznie', 'wind'], 'windy-variant': ['Wietrznie, chmury', 'wind'], exceptional: ['Ostrzeżenie pogodowe', 'alert'],
};
const weatherLook = (c) => WEATHER[c] || ['', 'cloud'];
const weatherIcon = (c) => html`<svg class="w-icon" viewBox="0 0 24 24" aria-hidden="true">${new Raw(WEATHER_ICONS[weatherLook(c)[1]])}</svg>`;
const degrees = (n) => (n == null ? '–' : `${num(Math.round(n) || 0)}°`);

function rainText(d) {
  if (d.rain_chance != null) return d.rain_chance >= 10 ? `opady ${Math.round(d.rain_chance)}%` : 'bez opadów';
  if (d.rain != null) return d.rain > 0 ? `opady ${num(d.rain)} mm` : 'bez opadów';
  return '';
}

function weatherHtml() {
  if (!weather?.connected || (!weather.entity && !weather.error)) return '';
  if (weather.error) return html`<p class="note error">${weather.error}</p>`;
  const { now } = weather;
  // Labels follow the calendar, so a forecast kept past midnight is not shown under the wrong day.
  const days = weather.days.filter((d) => d.date === S.today || d.date === addDays(S.today, 1));
  return html`<div class="weather">
    <div class="w-now">${weatherIcon(now.condition)}
      <div><span class="w-name">Teraz</span><span class="w-temp">${degrees(now.temperature)}</span><span class="w-label">${weatherLook(now.condition)[0]}</span></div></div>
    ${days.map((d) => html`<div class="w-day">${weatherIcon(d.condition)}
      <div><span class="w-name">${d.date === S.today ? 'Dziś' : 'Jutro'}</span>
        <span class="w-range"><strong>${degrees(d.high)}</strong>${d.low != null ? html` <span class="muted">${degrees(d.low)}</span>` : ''}</span>
        <span class="w-label">${[weatherLook(d.condition)[0], rainText(d)].filter(Boolean).join(', ')}</span></div></div>`)}
  </div>`;
}

const weatherSection = () => html`<section id="weather">${weatherHtml()}</section>`;

async function pollWeather() {
  if (!S?.ha_connected || document.hidden || Date.now() - weatherAt < 5 * 60 * 1000) return;
  weatherAt = Date.now();
  try {
    weather = await api('GET', 'api/weather');
  } catch {
    return; // the last forecast stays; the wall screen says separately that the server is away
  }
  const el = $('#weather');
  if (el) el.innerHTML = weatherHtml().s;
  fitWall();
}

/* ---------- trip lists ---------- */

const listOf = (id) => S.lists.find((l) => l.id === id);
const packedCount = (l) => l.items.filter((i) => i.packed).length;
const listProgress = (l) => (l.items.length ? `Spakowane ${packedCount(l)} z ${l.items.length}` : 'Lista jest pusta');
const listWhen = (l) => {
  if (!l.date) return '';
  const days = daysBetween(S.today, l.date);
  return days < 0 ? fmtFullDate(l.date) : `${fmtDate(l.date, { weekday: 'long', day: 'numeric', month: 'short' })}, ${relDays(days)}`;
};
const progressBar = (l) => html`<span class="track"><span class="fill" style="width:${l.items.length ? (packedCount(l) / l.items.length) * 100 : 0}%"></span></span>`;

function listCard(l) {
  return html`<a class="thing" href="#/lists/${l.id}">
    <div>${l.date ? html`<p class="kind">${listWhen(l)}</p>` : ''}<h3>${l.name}</h3></div>
    ${progressBar(l)}
    <div class="facts"><span>${listProgress(l)}</span></div>
  </a>`;
}

function listsView() {
  const { ahead, past } = sortLists(S.lists, S.today);
  return html`<header class="page-head">
    <div><p class="eyebrow">Co zabrać na wyjazd</p><h1>Listy</h1></div>
    <div class="actions"><button class="btn primary" data-act="new-list">Nowa lista</button></div>
  </header>
  ${ahead.length ? html`<section class="section"><div class="things">${ahead.map(listCard)}</div></section>` : ''}
  ${past.length ? html`<section class="section"><h2>Wcześniejsze</h2><div class="things">${past.map(listCard)}</div></section>` : ''}
  ${S.lists.length ? '' : html`<div class="panel empty">Zrób listę rzeczy na wyjazd. Każdy domownik może do niej dopisywać i odhaczać ze swojego telefonu.
    <button class="btn primary" data-act="new-list">Nowa lista</button></div>`}`;
}

function listRow(i) {
  const armed = armedDelete === `list_items:${i.id}`;
  return html`<li class="pack ${i.packed ? 'packed' : ''}">
    <label><input type="checkbox" id="pack-${i.id}" data-change="pack" data-id="${i.id}" ${i.packed ? new Raw('checked') : ''}><span>${i.name}</span></label>
    <button class="${armed ? 'btn small danger armed' : 'icon-btn'}" data-act="delete" data-kind="list_items" data-id="${i.id}"
      data-done="Usunięto: ${i.name}" aria-label="Usuń: ${i.name}">${armed ? 'Usunąć?' : '×'}</button>
  </li>`;
}

const listHeadHtml = (l) => html`<a class="back" href="#/lists">← Listy</a>
  <div class="page-head" style="margin:0">
    <div>${l.date ? html`<p class="eyebrow">${listWhen(l)}</p>` : ''}<h1>${l.name}</h1></div>
    <div class="actions"><button class="btn" data-act="edit-list" data-id="${l.id}">Edytuj</button></div>
  </div>`;

function listBodyHtml(l) {
  const left = l.items.filter((i) => !i.packed);
  const packed = l.items.filter((i) => i.packed);
  return html`${listsStale ? html`<p class="note error">Brak połączenia z panelem, lista może być nieaktualna.</p>` : ''}
  ${l.items.length ? html`<div class="pack-progress">${progressBar(l)}<span class="muted">${left.length ? listProgress(l) : 'Wszystko spakowane'}</span></div>` : ''}
  ${left.length ? html`<ul class="panel packs">${left.map(listRow)}</ul>` : ''}
  ${packed.length ? html`<section class="section"><h2>Spakowane</h2><ul class="panel packs">${packed.map(listRow)}</ul></section>` : ''}
  ${l.items.length ? '' : html`<div class="panel empty">Lista jest pusta. Wpisz pierwszą rzecz powyżej.</div>`}`;
}

function listView(id) {
  const l = listOf(id);
  if (!l) return html`<p class="empty">Tej listy już nie ma. <a href="#/lists">Wróć do list</a></p>`;
  return html`<div class="list-page" id="list-page" data-id="${id}">
    <header class="detail-head" id="list-head">${listHeadHtml(l)}</header>
    <form class="pack-add" id="list-add" novalidate>
      <input id="list-new" name="text" placeholder="Co zabrać?" aria-label="Co zabrać" autocomplete="off" enterkeyhint="done" maxlength="2000">
      <button class="btn primary">Dodaj</button>
      <p class="muted">Kilka rzeczy naraz rozdziel przecinkami.</p>
    </form>
    <div id="list-body">${listBodyHtml(l)}</div>
  </div>`;
}

// Redraws an open list around its input, so a change made on another phone
// neither clears what is being typed here nor closes the keyboard.
function redrawList(id) {
  const l = listOf(id);
  if (!l || $('#list-page')?.dataset.id !== String(id)) return false;
  const focused = document.activeElement?.id;
  $('#list-head').innerHTML = listHeadHtml(l).s;
  $('#list-body').innerHTML = listBodyHtml(l).s;
  if (focused && document.activeElement?.id !== focused) document.getElementById(focused)?.focus({ preventScroll: true });
  return true;
}

function listDialog(list = null) {
  const { ahead, past } = sortLists(S.lists, S.today);
  const fields = [
    { name: 'name', label: 'Dokąd lub po co', required: true, placeholder: 'np. Do rodziców, Wycieczka w góry' },
    { name: 'date', label: 'Data wyjazdu', type: 'date', hint: 'Niewymagana. Na 14 dni przed wyjazdem lista pokaże się na ekranie „Dziś”.' },
    !list && { name: 'from', label: 'Zacznij od', type: 'select', options: [
      ['', 'Pusta lista'],
      ...PACKING_TEMPLATES.map((t) => [`template:${t.key}`, `Gotowa: ${t.name}`]),
      ...[...ahead, ...past].filter((l) => l.items.length).map((l) => [`list:${l.id}`, `Kopia: ${l.name}${l.date ? `, ${fmtFullDate(l.date)}` : ''}`]),
    ] },
  ].filter(Boolean);
  openForm({
    title: list ? 'Edytuj listę' : 'Nowa lista',
    fields,
    values: list || {},
    submitLabel: list ? 'Zapisz' : 'Utwórz listę',
    onSubmit: async (d) => {
      listWrites++;
      if (list) return send('PUT', `api/lists/${list.id}`, d, 'Zapisano');
      await send('POST', 'api/lists', d, `Dodano: ${d.name}`);
      location.hash = `#/lists/${S.created}`;
    },
    onDelete: list && (async () => {
      listWrites++;
      await send('DELETE', `api/lists/${list.id}`, null, `Usunięto: ${list.name}`);
      location.hash = '#/lists';
    }),
  });
}

async function addToList(input) {
  const text = input.value.trim();
  input.focus();
  if (!text) return;
  // Cleared at once so the next thing can be typed; put back if it could not be saved.
  input.value = '';
  listWrites++;
  try {
    await send('POST', `api/lists/${Number($('#list-page').dataset.id)}/items`, { text });
    if (S.already.length) toast(`Już jest na liście: ${S.already.join(', ')}`);
  } catch (e) {
    if (!input.value) input.value = text;
    toast(e.message, true);
  }
}

async function packItem(box) {
  listWrites++;
  try {
    await send('PUT', `api/list_items/${box.dataset.id}`, { packed: box.checked });
  } catch (e) {
    toast(e.message, true);
    render(); // the tick goes back to what the server last said
  }
}

// Others may be adding at the same moment, so an open list is refreshed every 3 seconds.
async function pollLists() {
  if (!S || document.hidden || route().name !== 'lists') return;
  const writes = listWrites;
  let lists = S.lists;
  let stale = false;
  try {
    ({ lists } = await api('GET', 'api/lists'));
  } catch {
    stale = true;
  }
  if (writes !== listWrites || (stale === listsStale && JSON.stringify(lists) === JSON.stringify(S.lists))) return;
  listsStale = stale;
  S.lists = lists;
  if (route().name === 'lists') render();
}
(function loop() { setTimeout(() => pollLists().finally(loop), 3000); })();

// Trips within two weeks, on the Today screen.
function tripsPanel() {
  const soon = sortLists(S.lists, S.today).ahead.filter((l) => l.date && l.date <= addDays(S.today, 14));
  if (!soon.length) return '';
  return html`<section class="panel" style="margin-bottom:24px">
    <header><h2>Do spakowania</h2><a class="btn small ghost" href="#/lists">Listy</a></header>
    <ul class="rows plain-list">${soon.map((l) => html`<li class="row">
      <div class="main"><span class="title">${l.name}</span><span class="meta"><span>${listWhen(l)}</span><span>${listProgress(l)}</span></span></div>
      <div class="row-actions"><a class="btn small" href="#/lists/${l.id}">Otwórz</a></div>
    </li>`)}</ul>
  </section>`;
}

/* ---------- air quality ---------- */

function airHtml() {
  if (!air || (!air.source && !air.error)) return '';
  const town = S.settings.waste.town;
  const name = html`<span class="name">Powietrze${town ? `, ${town}` : ''}</span>`;
  if (air.error) return html`<div class="ha-tile" data-tone="none" title="${air.error}">${name}<span class="state">Brak danych</span></div>`;
  const level = airLevel(air);
  const look = AIR_LEVELS[level];
  const time = air.change > Date.now() ? new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(air.change) : '';
  const dust = [['PM2.5', air.pm25], ['PM10', air.pm10]].filter(([, v]) => v != null).map(([k, v]) => `${k}: ${num(Math.round(v))}`).join(', ');
  return html`<div class="ha-tile" data-tone="${look.tone}" title="${dust} µg/m³">
    ${name}
    <span class="state">${look.label}</span>
    <span class="since">${airAdvice(level, time)}</span>
    <span class="since source">${air.source === 'forecast' ? 'prognoza CAMS / Open-Meteo' : 'pomiar z czujnika'}</span>
  </div>`;
}

// Air quality and the Home Assistant tiles share a row where there is room.
const statusRow = () => html`<div class="status-row"><section class="ha-section" id="air">${airHtml()}</section>${haSection()}</div>`;

async function pollAir() {
  if (!S?.ha_connected || document.hidden || Date.now() - airAt < 5 * 60 * 1000) return;
  airAt = Date.now();
  try {
    air = await api('GET', 'api/air');
  } catch {
    return;
  }
  const el = $('#air');
  if (el) el.innerHTML = airHtml().s ?? '';
  fitWall();
}

/* ---------- wall screen ---------- */

const WALL_KEY = 'centrum-domu-wall';
// Storage can be blocked (private window); the mode then lasts until the page is closed.
function rememberWall(on) {
  try { if (on) localStorage.setItem(WALL_KEY, '1'); else localStorage.removeItem(WALL_KEY); } catch { /* not remembered */ }
}
function wallRemembered() {
  try { return localStorage.getItem(WALL_KEY) === '1'; } catch { return false; }
}

function applyWall(on) {
  const night = on && Date.now() > wallAwakeUntil && isNight(nowHM(), S.settings.wall_night_from, S.settings.wall_night_to);
  document.body.classList.toggle('wall-on', on);
  document.body.classList.toggle('wall-night', night);
  if (night) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
}

const wallCard = (title, items, empty, kind = '') => html`<section class="wall-card ${kind}">
  <h2>${title}</h2>
  ${items.length ? html`<ul>${items.map((i) => (i.day ? html`<li class="wall-day">${i.day}</li>` : html`<li>${i}</li>`))}</ul>` : html`<p class="muted">${empty}</p>`}
</section>`;

// Today's plan, or tomorrow's once today's has ended. Before a day off, today's stays, greyed out.
function planCard(now) {
  const { child, days, off } = S.settings.timetable;
  if (!hasPlan(days)) return '';
  const free = dayOff(off, S.today);
  const next = nextPlanDay(S.settings.timetable, S.today, now);
  const { offset, entries } = next && next.offset < 2 ? next : { offset: 0, entries: free ? [] : days[weekdayOf(S.today)] };
  return wallCard(`${child || 'Plan'} ${offset ? 'jutro' : 'dziś'}`, entries.map((e) => planEntry(e, offset === 0, now)), free ? `Wolne: ${free}.` : 'Dziś bez zajęć.', 'plan');
}

// The nearest breaks, birthdays and trips. More than five would not be readable from across the room.
function countdownRow() {
  const list = countdowns(S.settings.countdown, S.settings.timetable.off, S.today).slice(0, 5);
  if (!list.length) return '';
  const when = (c) => (c.left ? `jeszcze ${count(c.left, W.day)}` : c.days === 0 ? 'dziś!' : c.days === 1 ? 'jutro' : `za ${count(c.days, W.day)}`);
  return html`<section class="wall-countdown" aria-label="Odliczanie">
    ${list.map((c) => html`<div class="${c.days ? '' : 'on'}"><span class="what">${c.what}</span><strong>${when(c)}</strong></div>`)}
  </section>`;
}

// Everything on one screen, read from across the room. Lists that do not fit end with "+N więcej".
function wallView() {
  const weekEnd = addDays(S.today, 6);
  const data = loadEvents(S.today, weekEnd);
  const byDay = dayEntries(S.today, weekEnd, data?.events || []);
  const now = nowHM();
  const over = (e) => e.end && e.end <= `${S.today}T${now}`;
  const eventsOn = (day) => (byDay.get(day) || []).filter((e) => e.kind === 'event' && !over(e)).map(entryHtml);
  const ready = data && !data.errors?.length;
  // Each day with events opens with its name. Today is always there, so an empty one is not mistaken for tomorrow.
  const week = Array.from({ length: 7 }, (_, i) => addDays(S.today, i)).flatMap((day) => {
    const list = eventsOn(day);
    if (day === S.today && ready && !list.length) list.push(html`<span class="muted">Nic więcej na dziś.</span>`);
    return list.length ? [{ day: cap(dayLabel(day)) }, ...list] : [];
  });
  const attention = attentionList().map((a) => html`<div class="wall-due" data-status="${a.rank === RANK.overdue ? 'overdue' : 'soon'}">
    <span class="what">${a.kind === 'task' ? a.t.title : a.p.name}</span>
    <span class="due">${a.kind === 'task' ? dueText(a.t.schedule) : [partText(a.p), a.p.schedule.stock !== 'ok' ? stockText(a.p) : null].filter(Boolean).join(' · ')}</span>
  </div>`);
  const nothing = data === null ? 'Wczytuję kalendarz…' : 'Nie udało się wczytać kalendarza.';
  return html`<div class="wall">
    <header class="wall-top">
      <div><time class="wall-clock">${now}</time><p class="wall-date">${longToday()}</p></div>
      ${weatherSection()}
    </header>
    ${wasteAlert({ bigOnly: true })}
    ${statusRow()}
    ${countdownRow()}
    <div class="wall-cards">
      ${wallCard('Najbliższe 7 dni', week, nothing, 'wide')}
      ${planCard(now)}
      ${wallCard('Wymaga uwagi', attention, 'Wszystko w porządku.')}
    </div>
    <footer class="wall-foot">
      <span class="error-text">${offlineSince ? `Brak połączenia z panelem od ${offlineSince}. Dane mogą być nieaktualne.` : ''}</span>
      <button class="btn small ghost" data-act="wall-off">Pełny panel</button>
    </footer>
  </div>`;
}

// Hides list items that do not fit and says how many there are. Day names are not counted,
// and one left without any of its events is hidden too.
function fitWall() {
  for (const ul of document.querySelectorAll('.wall-card ul')) {
    ul.querySelector('.more')?.remove();
    const items = [...ul.children];
    items.forEach((li) => { li.hidden = false; });
    const fits = () => ul.scrollHeight <= ul.clientHeight + 1;
    if (fits()) continue;
    const more = document.createElement('li');
    more.className = 'more';
    ul.append(more);
    for (let shown = items.length - 1; shown >= 0; shown--) {
      items[shown].hidden = true;
      if (shown && items[shown - 1].matches('.wall-day')) continue;
      more.textContent = `+${items.slice(shown).filter((li) => !li.matches('.wall-day')).length} więcej`;
      if (fits()) break;
    }
  }
}

// Once a minute: the clock, the night dimming and the evening waste banner.
let wallMinute = '';
setInterval(() => {
  if (route().name !== 'wall' || nowHM() === wallMinute) return;
  wallMinute = nowHM();
  render();
}, 1000);
window.addEventListener('resize', fitWall);
document.fonts?.ready.then(fitWall);
document.addEventListener('pointerdown', () => {
  if (!document.body.classList.contains('wall-night')) return;
  wallAwakeUntil = Date.now() + 60 * 1000;
  applyWall(true);
});

/* ---------- health ---------- */

const people = () => [...new Set([...S.tasks, ...S.log].map((x) => x.person).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pl'));

const HEALTH_PRESETS = [
  { title: 'Stomatolog, kontrola', repeat_every: 6, repeat_unit: 'month' },
  { title: 'Okulista', repeat_every: 1, repeat_unit: 'year' },
  { title: 'Bilans zdrowia' },
  { title: 'Szczepienie' },
  { title: 'Szczepienie na grypę', repeat_every: 1, repeat_unit: 'year' },
  { title: 'Ortodonta', repeat_every: 3, repeat_unit: 'month' },
  { title: 'Pediatra, kontrola' },
];

function healthDialog(task = null, preset = {}) {
  const fields = [
    { name: 'person', label: 'Kto', required: true, half: true, suggest: people(), placeholder: 'np. Ola' },
    { name: 'title', label: 'Wizyta lub badanie', required: true, half: true, placeholder: 'np. Stomatolog, kontrola' },
    { name: 'due_date', label: 'Następna wizyta', type: 'date', half: true, hint: 'Puste = wyliczona z ostatniej' },
    { name: 'last_done_date', label: 'Ostatnia wizyta', type: 'date', half: true },
    { name: 'repeat_every', label: 'Powtarzaj co', type: 'number', min: 1, half: true, hint: 'Puste = jednorazowo' },
    { name: 'repeat_unit', label: 'Jednostka', type: 'select', options: unitOptions, half: true },
    { name: 'notes', label: 'Notatki', type: 'textarea', placeholder: 'Lekarz, przychodnia, numer telefonu, zalecenia…' },
  ];
  openForm({
    title: task ? 'Edytuj wizytę' : 'Nowa wizyta',
    fields,
    values: task || { repeat_unit: 'month', person: healthPerson, ...preset },
    submitLabel: task ? 'Zapisz' : 'Dodaj',
    onSubmit: (d) => {
      if (!d.repeat_every) d.repeat_unit = null;
      return task
        ? send('PUT', `api/tasks/${task.id}`, d, 'Zapisano')
        : send('POST', 'api/tasks', { ...d, kind: 'health', budget_category: 'Zdrowie' }, 'Dodano wizytę');
    },
    onDelete: task && (() => send('DELETE', `api/tasks/${task.id}`, null, 'Usunięto wizytę')),
  });
}

function healthView() {
  const all = S.tasks.filter((t) => t.kind === 'health');
  const names = people();
  if (healthPerson && !names.includes(healthPerson)) healthPerson = null;
  const mine = (x) => !healthPerson || x.person === healthPerson;
  const tasks = all.filter(mine);
  const history = S.log.filter((l) => l.person && mine(l));
  const have = new Set(tasks.map((t) => t.title.toLowerCase()));
  const presets = HEALTH_PRESETS.filter((p) => !healthPerson || !have.has(p.title.toLowerCase()));
  const chip = (name, label) => html`<button class="chip" data-act="health-person" data-person="${name || ''}" aria-pressed="${(healthPerson || '') === (name || '')}">${label}</button>`;
  return html`<header class="page-head">
    <div><p class="eyebrow">Wizyty, szczepienia i badania</p><h1>Zdrowie</h1></div>
    <div class="actions"><button class="btn primary" data-act="new-health">Nowa wizyta</button></div>
  </header>
  ${names.length > 1 ? html`<div class="chips">${chip(null, 'Wszyscy')}${names.map((n) => chip(n, n))}</div>` : ''}
  <section class="section">
    <header><h2>Szybko dodaj${healthPerson ? ` dla: ${healthPerson}` : ''}</h2><span class="muted">Ustawisz osobę i datę w formularzu</span></header>
    <div class="chips">${presets.map((p) => html`<button class="chip" data-act="new-health" data-title="${p.title}" data-every="${p.repeat_every || ''}" data-unit="${p.repeat_unit || ''}">+ ${p.title}${p.repeat_every ? html`<span class="n">${everyText(p.repeat_every, p.repeat_unit)}</span>` : ''}</button>`)}</div>
  </section>
  ${taskSections(tasks, html`<div class="panel empty">Nie ma jeszcze zaplanowanych wizyt. Dodaj pierwszą, np. kontrolę u stomatologa.</div>`)}
  ${history.length ? html`<section class="section">
    <h2>Historia</h2>
    <div class="panel"><div class="table-wrap"><table>
      <thead><tr><th>Data</th><th>Kto</th><th>Co</th><th class="amount">Koszt</th></tr></thead>
      <tbody>${history.map((l) => html`<tr>
        <td class="date">${fmtFullDate(l.date)}</td><td>${l.person}</td>
        <td>${l.title}${l.note ? html`<br><span class="muted">${l.note}</span>` : ''}</td>
        <td class="amount">${l.cost != null ? money(l.cost) : '—'}</td>
      </tr>`)}</tbody>
    </table></div></div>
  </section>` : ''}`;
}

/* ---------- school timetable ---------- */

const timetable = () => S.settings.timetable;
const nowHM = () => new Date().toTimeString().slice(0, 5);

const planEntry = (e, isToday, now) => {
  const state = !isToday || !e.start || !e.end ? '' : now >= e.end ? 'past' : now >= e.start ? 'now' : '';
  return html`<div class="entry lesson ${state}"><span class="time">${hours(e)}</span><i class="dot"></i><span class="what">${e.what}</span></div>`;
};

function lessonsPanel() {
  const now = nowHM();
  const next = nextPlanDay(timetable(), S.today, now);
  if (!next) return '';
  const when = next.offset === 0 ? 'dziś' : next.offset === 1 ? 'jutro' : fmtDate(next.day, next.offset < 7 ? { weekday: 'long' } : { weekday: 'long', day: 'numeric', month: 'long' });
  return html`<section class="panel" style="margin-top:24px">
    <header><h2>Plan: ${when}</h2><a class="btn small ghost" href="#/school">${timetable().child || 'Plan lekcji'}</a></header>
    <ul class="agenda lessons"><li class="day">${next.entries.map((e) => planEntry(e, next.offset === 0, now))}</li></ul>
  </section>`;
}

function schoolView() {
  const t = timetable();
  const empty = !hasPlan(t.days);
  const photo = S.files.timetable;
  const free = dayOff(t.off, S.today);
  const todayWd = free ? 0 : weekdayOf(S.today);
  const now = nowHM();
  const breaks = t.off.filter((o) => o.to >= S.today);
  const photoPanel = html`<section class="panel school-photo">
    <header><h2>Zdjęcie planu</h2>
      <div class="actions">
        <label class="btn small" for="tt-photo">${photo ? 'Zmień zdjęcie' : 'Dodaj zdjęcie'}</label>
        ${photo ? deleteButton('files', 'timetable', 'zdjęcie planu', 'Usunięto zdjęcie') : ''}
      </div>
    </header>
    <input id="tt-photo" type="file" accept="image/*" hidden data-change="tt-photo">
    ${photo ? html`<a href="api/files/timetable?v=${encodeURIComponent(photo)}" target="_blank" rel="noopener">
        <img src="api/files/timetable?v=${encodeURIComponent(photo)}" alt="Zdjęcie planu lekcji" loading="lazy"></a>`
      : html`<p class="empty">Zrób zdjęcie planu telefonem i dodaj je tutaj. Możesz też wysłać je Claude'owi w czacie, a przygotuje plan do wklejenia.</p>`}
  </section>`;

  if (schoolEdit) {
    return html`<header class="page-head">
      <div><p class="eyebrow">Edycja</p><h1>Plan lekcji</h1></div>
      <div class="actions"><button class="btn ghost" data-act="school-cancel">Anuluj</button><button class="btn primary" data-act="school-save">Zapisz plan</button></div>
    </header>
    <form id="tt-form" class="panel" novalidate>
      <div class="fields" style="padding-top:16px">
        ${fieldHtml({ name: 'tt-child', label: 'Imię dziecka', half: true, placeholder: 'np. Ola' }, t.child)}
        <div class="field"><label for="tt-plan">Plan tygodnia</label>
          <textarea id="tt-plan" name="tt-plan" rows="18" spellcheck="false" placeholder="${'Poniedziałek\n8:00–12:35 Lekcje\n16:00–17:00 Basen\n\nWtorek\n8:55–13:20 Lekcje'}">${planText(t.days)}</textarea>
          <span class="hint">Najpierw dzień, pod nim zajęcia: godziny i nazwa, każde w osobnym wierszu. Możesz wkleić cały plan naraz.</span></div>
        <div class="field"><label for="tt-off">Dni wolne od szkoły</label>
          <textarea id="tt-off" name="tt-off" rows="6" spellcheck="false" placeholder="18.01.2027–31.01.2027 Ferie zimowe">${offText(t.off)}</textarea>
          <span class="hint">Przerwy, ferie i dni wolne szkoły: data albo daty od–do i nazwa, każde w osobnym wierszu. Święta państwowe panel zna sam. W dni wolne plan nie pokazuje żadnych zajęć.</span></div>
      </div>
    </form>`;
  }

  const shown = WEEKDAYS.map((name, i) => ({ name, wd: i + 1, entries: t.days[i + 1] })).filter((d) => d.wd <= 5 || d.entries.length);
  return html`<header class="page-head">
    <div><p class="eyebrow">${t.child || 'Szkoła'}</p><h1>Plan lekcji</h1></div>
    <div class="actions"><button class="btn ${empty ? 'primary' : ''}" data-act="school-edit">${empty ? 'Wpisz plan' : 'Edytuj plan'}</button></div>
  </header>
  ${empty ? html`<div class="panel empty">Planu jeszcze nie ma. Wpisz go ręcznie albo dodaj zdjęcie poniżej i wyślij je Claude'owi w czacie.</div>`
    : html`<div class="tt-days">${shown.map((d) => html`<section class="panel ${d.wd === todayWd ? 'today' : ''}">
        <header><h2>${d.name}</h2></header>
        ${d.entries.length ? html`<div class="lessons">${d.entries.map((e) => planEntry(e, d.wd === todayWd, now))}</div>` : html`<p class="note">Bez zajęć.</p>`}
      </section>`)}</div>`}
  ${empty ? '' : html`<section class="panel" style="margin-top:24px">
    <header><h2>Dni wolne</h2></header>
    ${free ? html`<p class="note">Dziś wolne: ${free}.</p>` : ''}
    ${breaks.length ? html`<p class="note">${breaks.map((o, i) => html`${i ? html`<br>` : ''}${offRange(o)} · ${o.what}`)}</p>` : ''}
    <p class="note muted">Święta państwowe są uwzględniane same.${breaks.length ? '' : ' Ferie i przerwy dopiszesz w „Edytuj plan”.'}</p>
  </section>`}
  <div style="margin-top:24px">${photoPanel}</div>`;
}

function readTimetableForm() {
  const form = $('#tt-form');
  const { days, errors } = parsePlan(form.elements['tt-plan'].value);
  const free = parseOff(form.elements['tt-off'].value);
  const error = errors[0] || free.errors[0];
  if (error) throw new Error(error);
  return { child: form.elements['tt-child'].value, days, off: free.off };
}

// Phone photos are large; shrink to 2000px on the long side before uploading.
async function uploadTimetablePhoto(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  const res = await fetch('api/files/timetable', { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Nie udało się wgrać zdjęcia.');
  S = data;
  render();
  toast('Dodano zdjęcie planu');
}

function thingsView() {
  return html`<header class="page-head">
    <div><p class="eyebrow">${count(S.items.length, W.thing)}</p><h1>Rzeczy</h1></div>
    <div class="actions"><button class="btn primary" data-act="new-item">Dodaj rzecz</button></div>
  </header>${thingsGrid()}`;
}

function thingView(id) {
  const item = itemOf(id);
  if (!item) return html`<p class="empty">Ta rzecz już nie istnieje. <a href="#/things">Wróć do listy</a></p>`;
  const tasks = S.tasks.filter((t) => t.item_id === id).sort((a, b) => RANK[b.schedule.status] - RANK[a.schedule.status] || (a.schedule.days_left ?? 1e9) - (b.schedule.days_left ?? 1e9));
  const parts = S.parts.filter((p) => p.item_id === id);
  const log = S.log.filter((l) => l.item_id === id);
  const kind = CATEGORIES.find(([k]) => k === item.category)?.[1] || 'Inne';
  const total = log.reduce((s, l) => s + (l.cost || 0), 0);
  return html`<header class="detail-head">
    <a class="back" href="#/things">← Rzeczy</a>
    <div class="page-head" style="margin:0">
      <div><p class="eyebrow">${kind}</p><h1>${item.name}</h1></div>
      <div class="actions"><button class="btn" data-act="edit-item" data-id="${id}">Edytuj</button></div>
    </div>
    ${item.details ? html`<p class="details">${item.details}</p>` : ''}
    ${item.category === 'vehicle' || item.odometer_km != null ? html`<div class="odometer">
      <span class="digits">${item.odometer_km != null ? num(item.odometer_km) : '—'} km</span>
      <span class="muted">${item.odometer_date ? `odczyt ${fmtDate(item.odometer_date)}` : 'brak odczytu'}</span>
      <button class="btn small" data-act="odometer" data-id="${id}">Aktualizuj</button>
    </div>` : ''}
  </header>
  <section class="section">
    <header><h2>Zadania</h2><button class="btn small" data-act="new-task" data-item="${id}">Dodaj zadanie</button></header>
    <div class="panel">${tasks.length ? html`<ul class="rows">${tasks.map((t) => taskRow(t, { showThing: false }))}</ul>`
      : html`<p class="empty">Brak zadań dla: ${item.name}.</p>`}</div>
  </section>
  <section class="section">
    <header><h2>Części i materiały</h2><button class="btn small" data-act="new-part" data-item="${id}">Dodaj część</button></header>
    ${parts.length ? html`<div class="part-grid">${parts.map(partCard)}</div>` : html`<div class="panel empty">Brak śledzonych części.</div>`}
  </section>
  <section class="section">
    <header><h2>Historia</h2>${total ? html`<span class="muted">Razem ${money(total)}</span>` : ''}</header>
    <div class="panel">${historyTable(log, { showThing: false })}</div>
  </section>`;
}

function historyTable(log, { showThing = true } = {}) {
  if (!log.length) return html`<p class="empty">Nic jeszcze nie zapisano. Wpisy pojawią się, gdy oznaczysz zadanie jako zrobione albo zapiszesz wymianę części.</p>`;
  return html`<div class="table-wrap"><table>
    <thead><tr><th>Data</th><th>Co</th>${showThing ? html`<th>Rzecz</th>` : ''}<th>Kategoria</th><th class="amount">Koszt</th><th></th></tr></thead>
    <tbody>${log.map((l) => html`<tr>
      <td class="date">${fmtFullDate(l.date)}</td>
      <td>${l.title}${l.km != null ? html` <span class="muted num">przy ${num(l.km)} km</span>` : ''}${l.note ? html`<br><span class="muted">${l.note}</span>` : ''}</td>
      ${showThing ? html`<td>${l.item_id ? thingName(l.item_id) : '—'}</td>` : ''}
      <td>${l.budget_category || '—'}</td>
      <td class="amount">${l.cost != null ? money(l.cost) : '—'}</td>
      <td><button class="btn small ghost" data-act="edit-log" data-id="${l.id}">Edytuj</button></td>
    </tr>`)}</tbody>
  </table></div>`;
}

function tasksView() {
  const groups = {
    attention: S.tasks.filter((t) => RANK[t.schedule.status] >= RANK.soon),
    general: S.tasks.filter((t) => t.item_id == null && !['garden', 'health'].includes(t.kind)),
    all: S.tasks,
  };
  const list = groups[taskFilter] || groups.all;
  const chip = (key, label) => html`<button class="chip" data-act="filter" data-filter="${key}" aria-pressed="${taskFilter === key}">${label}<span class="n">${groups[key].length}</span></button>`;
  return html`<header class="page-head">
    <div><p class="eyebrow">Serwis, konserwacja i przypomnienia</p><h1>Zadania</h1></div>
    <div class="actions"><button class="btn primary" data-act="new-task">Nowe zadanie</button></div>
  </header>
  <div class="chips">${chip('attention', 'Wymaga uwagi')}${chip('all', 'Wszystkie')}${chip('general', 'Przypomnienia')}</div>
  ${taskSections(list, html`<div class="panel empty">${taskFilter === 'attention' ? 'Nic teraz nie wymaga uwagi.' : 'Brak zadań.'}<button class="btn" data-act="new-task">Nowe zadanie</button></div>`)}`;
}

// Tasks grouped by urgency, soonest first within each group.
function taskSections(list, empty, rowOptions = {}) {
  const byDue = (a, b) => (a.schedule.days_left ?? 1e9) - (b.schedule.days_left ?? 1e9);
  const sections = [
    ['Zaległe', list.filter((t) => t.schedule.status === 'overdue')],
    ['Wkrótce', list.filter((t) => t.schedule.status === 'soon')],
    ['Później', list.filter((t) => t.schedule.status === 'ok')],
    ['Bez terminu', list.filter((t) => t.schedule.status === 'none')],
  ].filter(([, l]) => l.length);
  if (!sections.length) return empty;
  return sections.map(([title, l]) => html`<section class="section">
      <h2>${title}</h2>
      <div class="panel"><ul class="rows">${[...l].sort(byDue).map((t) => taskRow(t, rowOptions))}</ul></div>
    </section>`);
}

const GARDEN_PRESETS = [
  { title: 'Koszenie trawnika', repeat_every: 1, repeat_unit: 'week' },
  { title: 'Podlewanie', repeat_every: 3, repeat_unit: 'day' },
  { title: 'Nawożenie trawnika', repeat_every: 2, repeat_unit: 'month' },
  { title: 'Przycinanie żywopłotu', repeat_every: 6, repeat_unit: 'month' },
  { title: 'Wertykulacja trawnika', repeat_every: 1, repeat_unit: 'year' },
  { title: 'Grabienie liści', repeat_every: 1, repeat_unit: 'year' },
  { title: 'Przycinanie drzew owocowych', repeat_every: 1, repeat_unit: 'year' },
  { title: 'Zazimowanie ogrodu', repeat_every: 1, repeat_unit: 'year' },
];
const isGardenTask = (t) => t.kind === 'garden' || itemOf(t.item_id)?.category === 'garden';

function gardenView() {
  const tasks = S.tasks.filter(isGardenTask);
  const have = new Set(tasks.map((t) => t.title.toLowerCase()));
  const presets = GARDEN_PRESETS.filter((p) => !have.has(p.title.toLowerCase()));
  return html`<header class="page-head">
    <div><p class="eyebrow">${tasks.length ? count(tasks.length, W.task) : 'Prace w ogrodzie'}</p><h1>Ogród</h1></div>
    <div class="actions"><button class="btn primary" data-act="new-garden-task">Nowe zadanie ogrodowe</button></div>
  </header>
  ${presets.length ? html`<section class="section">
    <header><h2>Szybko dodaj</h2><span class="muted">Ustawisz datę i częstotliwość w formularzu</span></header>
    <div class="chips">${presets.map((p) => html`<button class="chip" data-act="new-garden-task" data-title="${p.title}" data-every="${p.repeat_every}" data-unit="${p.repeat_unit}">+ ${p.title}<span class="n">${everyText(p.repeat_every, p.repeat_unit)}</span></button>`)}</div>
  </section>` : ''}
  ${taskSections(tasks, html`<div class="panel empty">Nie ma jeszcze zadań ogrodowych. Wybierz coś z listy powyżej albo dodaj własne.</div>`)}`;
}

function partsView() {
  const sorted = [...S.parts].sort((a, b) => RANK[b.schedule.status] - RANK[a.schedule.status] || (a.schedule.days_left ?? 1e9) - (b.schedule.days_left ?? 1e9));
  const reorder = S.parts.filter((p) => p.schedule.stock !== 'ok');
  return html`<header class="page-head">
    <div><p class="eyebrow">${reorder.length ? `Do kupienia: ${count(reorder.length, W.part)}` : 'Zapasy w porządku'}</p><h1>Części</h1></div>
    <div class="actions"><button class="btn primary" data-act="new-part">Dodaj część</button></div>
  </header>
  ${reorder.length ? html`<section class="section"><div class="panel">
    <header><h2>Lista zakupów</h2></header>
    <ul class="rows plain-list">${reorder.map((p) => html`<li class="row">
      <div class="main"><span class="title">${Math.max(1, p.min_stock - p.stock)} × ${p.name}${p.sku ? html` <span class="muted">(${p.sku})</span>` : ''}</span>
      <span class="meta"><span>${thingName(p.item_id)}</span>${p.unit_cost ? html`<span>${money(p.unit_cost)} / szt.</span>` : ''}</span></div>
      <div class="row-actions">${p.buy_url ? html`<a class="btn small ghost" href="${p.buy_url}" target="_blank" rel="noopener">Sklep</a>` : ''}<button class="btn small" data-act="buy-part" data-id="${p.id}">Kupiono</button></div>
    </li>`)}</ul>
  </div></section>` : ''}
  ${sorted.length ? html`<div class="part-grid">${sorted.map(partCard)}</div>`
    : html`<div class="panel empty">Tu śledzisz filtry, wycieraczki, baterie i inne materiały eksploatacyjne.<button class="btn primary" data-act="new-part">Dodaj część</button></div>`}`;
}

// Monday-first grid covering the whole of calMonth.
function calRange() {
  const first = `${calMonth}-01`;
  const lead = (parseDay(first).getUTCDay() + 6) % 7;
  const start = addDays(first, -lead);
  const weeks = Math.ceil((lead + daysBetween(first, addMonths(first, 1))) / 7);
  return [start, addDays(start, weeks * 7 - 1), weeks];
}

function calendarView() {
  calMonth ||= S.today.slice(0, 7);
  const first = `${calMonth}-01`;
  const [start, end, weeks] = calRange();
  const data = loadEvents(start, end);
  const byDay = dayEntries(start, end, data?.events || []);
  calSelected ||= calMonth === S.today.slice(0, 7) ? S.today : first;
  const dows = Array.from({ length: 7 }, (_, i) => fmtDate(addDays('2024-01-01', i), { weekday: 'short' }));

  const cells = Array.from({ length: weeks * 7 }, (_, i) => {
    const day = addDays(start, i);
    const list = byDay.get(day) || [];
    const shown = list.slice(0, 3);
    const style = (e) => (e.kind === 'event' && e.color ? new Raw(`style="--c:${esc(e.color)}"`) : '');
    return html`<button class="cell ${day.slice(0, 7) !== calMonth ? 'out' : ''} ${day === S.today ? 'today' : ''}"
      data-act="cal-day" data-day="${day}" aria-pressed="${day === calSelected}" aria-label="${fmtFullDate(day)}, ${count(list.length, W.entry)}">
      <span class="n">${Number(day.slice(8))}</span>
      ${shown.map((e) => html`<span class="chipline" data-status="${e.kind === 'event' ? '' : e.status}" ${style(e)}>${e.kind === 'event' && !e.allDay ? `${e.time} ` : ''}${e.title}</span>`)}
      ${list.length > 3 ? html`<span class="more">+${list.length - 3} więcej</span>` : ''}
      <span class="dots">${list.slice(0, 5).map((e) => html`<i data-status="${e.kind === 'event' ? '' : e.status}" ${style(e)}></i>`)}</span>
    </button>`;
  });

  const selected = byDay.get(calSelected) || [];
  const legend = S.settings.calendars.map((c) => html`<span><i style="--c:${esc(c.color)}"></i>${c.name}</span>`);

  return html`<header class="page-head">
    <div class="cal-head">
      <h1>${cap(fmtDate(first, { month: 'long', year: 'numeric' }))}</h1>
    </div>
    <div class="actions">
      <button class="btn small" data-act="cal-move" data-n="-1" aria-label="Poprzedni miesiąc">←</button>
      <button class="btn small" data-act="cal-today">Dziś</button>
      <button class="btn small" data-act="cal-move" data-n="1" aria-label="Następny miesiąc">→</button>
      ${S.settings.calendars.length ? html`<button class="btn small ghost" data-act="cal-refresh">Odśwież</button>` : ''}
    </div>
  </header>
  ${data?.errors?.length ? html`<p class="note error" style="padding:0 0 12px">Nie udało się wczytać: ${data.errors.join('; ')}</p>` : ''}
  <div class="month">${dows.map((d) => html`<div class="dow">${d}</div>`)}${cells}</div>
  <div class="legend-row">${legend}<span><i style="--c:var(--overdue)"></i>Zaległe</span><span><i style="--c:var(--soon)"></i>Wkrótce</span><span><i style="--c:var(--ok)"></i>Zaplanowane zadanie</span></div>
  ${data?.none ? html`<p class="muted" style="margin-top:12px">Widać tylko zadania i części. <a href="#/settings">Podłącz kalendarz</a>, żeby dodać wydarzenia rodzinne.</p>` : ''}
  <section class="panel" style="margin-top:20px">
    <header><h2>${cap(dayLabel(calSelected))}</h2></header>
    ${selected.length ? html`<ul class="agenda"><li class="day">${selected.map(entryHtml)}</li></ul>` : html`<p class="note">Tego dnia nic nie ma.</p>`}
  </section>`;
}

function settleView() {
  const b = S.balance;
  const me = meName();
  const partner = partnerName();
  const headline = b > 0 ? `${partner} oddaje ${money(b)}` : b < 0 ? `Oddajesz ${partner} ${money(-b)}` : 'Jesteście kwita';
  const sub = b > 0 ? `${partner} → ${me}` : b < 0 ? `${me} → ${partner}` : 'Nikt nikomu nic nie jest winien';
  const flow = (e) => {
    const x = Math.abs(e.share);
    return e.share > 0 ? `${partner} → ${me}: ${money(x)}` : `${me} → ${partner}: ${money(x)}`;
  };
  return html`<header class="page-head">
    <div><p class="eyebrow">${me} i ${partner} · ${sub}</p><h1 class="${b === 0 ? '' : 'balance'}">${headline}</h1></div>
    <div class="actions">
      ${b !== 0 ? html`<button class="btn" data-act="settle-up">Zapisz zwrot</button>` : ''}
      <button class="btn primary" data-act="new-settlement">Dodaj wydatek</button>
    </div>
  </header>
  <section class="panel">
    <header><h2>Historia</h2><span class="count">${S.settlements.length || ''}</span></header>
    ${S.settlements.length ? html`<ul class="rows plain-list">${S.settlements.map((e) => html`<li class="row settle ${e.kind}">
      <div class="main">
        <span class="title">${e.title}</span>
        <span class="meta">
          <span class="num">${fmtFullDate(e.date)}</span>
          ${e.kind === 'payment' ? html`<span>Zwrot</span>` : html`<span>Zapłacił(a): ${e.paid_by === 'me' ? me : partner}</span><span>${e.split === 'half' ? 'po połowie' : 'w całości za drugą osobę'}</span>`}
          ${e.note ? html`<span>${e.note}</span>` : ''}
        </span>
      </div>
      <div class="settle-amounts">
        <span class="total num">${money(e.amount)}</span>
        ${e.kind === 'expense' ? html`<span class="flow">${flow(e)}</span>` : ''}
      </div>
      <div class="row-actions">
        <button class="btn small ghost" data-act="edit-settlement" data-id="${e.id}">Edytuj</button>
        ${deleteButton('settlements', e.id, e.title, 'Usunięto wpis')}
      </div>
    </li>`)}</ul>`
    : html`<div class="empty">Dodawaj tu wydatki, za które jedno z was zapłaciło za oboje albo za drugą osobę. Saldo policzy się samo.
        <button class="btn primary" data-act="new-settlement">Dodaj pierwszy wydatek</button></div>`}
  </section>`;
}

function spendingView() {
  const years = [...new Set([S.today.slice(0, 4), ...S.log.filter((l) => l.cost != null).map((l) => l.date.slice(0, 4))])].sort().reverse();
  spendYear ||= years[0];
  const entries = S.log.filter((l) => l.cost != null && l.date.startsWith(spendYear));
  const total = entries.reduce((s, l) => s + l.cost, 0);
  const months = Array.from({ length: 12 }, (_, m) => entries.filter((l) => Number(l.date.slice(5, 7)) === m + 1).reduce((s, l) => s + l.cost, 0));
  const step = niceStep(Math.max(...months, 1) / 4);
  const top = step * 4;
  const curMonth = spendYear === S.today.slice(0, 4) ? Number(S.today.slice(5, 7)) - 1 : -1;
  const groupBy = (key) => {
    const m = new Map();
    for (const l of entries) m.set(key(l), (m.get(key(l)) || 0) + l.cost);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const split = (rows) => html`<div class="split">${rows.map(([k, v]) => html`<div class="line">
    <span>${k}</span><span class="num">${money(v)}</span>
    <div class="track"><div class="fill" style="width:${total ? (v / total) * 100 : 0}%"></div></div>
  </div>`)}</div>`;
  const monthName = (i, opts) => fmtDate(`${spendYear}-${String(i + 1).padStart(2, '0')}-01`, opts);

  return html`<header class="page-head">
    <div><p class="eyebrow">Wydatki ${spendYear}</p><h1>${money(total)}</h1></div>
    <div class="actions">
      ${years.length > 1 ? html`<select id="spend-year" aria-label="Rok" data-change="year">${years.map((y) => html`<option ${y === spendYear ? new Raw('selected') : ''}>${y}</option>`)}</select>` : ''}
      <a class="btn" href="api/expenses.csv?year=${spendYear}">Pobierz CSV</a>
      <button class="btn primary" data-act="new-expense">Dodaj wydatek</button>
    </div>
  </header>
  <section class="panel" style="margin-bottom:24px">
    <div class="budget-link">${S.budget.path
      ? html`<span class="pill ${S.budget.error ? 'overdue' : 'ok'}">${S.budget.error ? 'Błąd pliku budżetu' : 'Plik budżetu podłączony'}</span>
        <span class="muted">Każdy koszt trafia też do</span> <code>${S.budget.resolved}</code>
        ${S.budget.error ? html`<span class="muted">${S.budget.error}</span>` : ''}`
      : html`<span class="pill">Plik budżetu niepodłączony</span><span class="muted">Koszty są zapisywane tylko tutaj.</span><a href="#/settings">Podłącz plik budżetu</a>`}
    </div>
  </section>
  <div class="columns">
    <section class="panel">
      <header><h2>Według miesięcy</h2></header>
      <div class="chart">
        <div class="axis">${[4, 3, 2, 1, 0].map((k) => html`<span>${money(step * k, { maximumFractionDigits: 0, notation: 'compact' })}</span>`)}</div>
        <div class="bars">${months.map((v, i) => html`<div class="bar ${i === curMonth ? 'current' : ''}" style="height:${(v / top) * 100}%" title="${cap(monthName(i, { month: 'long' }))}: ${money(v)}"></div>`)}</div>
        <div class="bar-labels">${months.map((_, i) => html`<span>${cap(monthName(i, { month: 'narrow' }))}</span>`)}</div>
      </div>
    </section>
    <section class="panel">
      <header><h2>Według kategorii</h2></header>
      ${entries.length ? split(groupBy((l) => l.budget_category || 'Bez kategorii')) : html`<p class="empty">Brak kosztów w ${spendYear}.</p>`}
      ${entries.length ? html`<header><h2>Według rzeczy</h2></header>${split(groupBy((l) => (l.item_id ? thingName(l.item_id) : 'Ogólne')))}` : ''}
    </section>
  </div>
  <section class="section" style="margin-top:28px">
    <h2>Wpisy</h2>
    <div class="panel">${historyTable(entries)}</div>
  </section>`;
}

function niceStep(raw) {
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
}

function calendarRow(c = { name: '', url: '', color: '#3b6ea5' }, i = Date.now()) {
  return html`<div class="cal-row">
    <input id="cal-name-${i}" name="cal-name" value="${c.name}" placeholder="Nazwa, np. Rodzina" aria-label="Nazwa kalendarza">
    <input id="cal-url-${i}" class="url" name="cal-url" value="${c.url}" placeholder="webcal://…icloud.com/published/… lub https://…/basic.ics" aria-label="Adres kalendarza">
    <input id="cal-color-${i}" name="cal-color" type="color" value="${c.color}" aria-label="Kolor">
    <button type="button" class="icon-btn" data-act="cal-remove" aria-label="Usuń kalendarz">×</button>
  </div>`;
}

function settingsView() {
  const s = S.settings;
  return html`<header class="page-head"><div><p class="eyebrow">Centrum domu</p><h1>Ustawienia</h1></div></header>
  <form class="settings" id="settings-form" novalidate>
    <section class="panel">
      <header><h2>Dom</h2></header>
      <div class="fields">
        ${fieldHtml({ name: 'household', label: 'Nazwa', half: true }, s.household)}
        ${fieldHtml({ name: 'me_name', label: 'Twoje imię', half: true, hint: 'Do rozliczeń' }, s.me_name)}
        ${fieldHtml({ name: 'partner_name', label: 'Druga osoba', half: true, hint: 'Do rozliczeń' }, s.partner_name)}
        ${fieldHtml({ name: 'currency', label: 'Waluta', half: true, hint: 'Trzyliterowy kod, np. PLN, EUR' }, s.currency)}
        ${fieldHtml({ name: 'locale', label: 'Format dat i liczb', type: 'select', half: true,
          options: [['pl-PL', 'Polski'], ['en-GB', 'English (UK)'], ['en-US', 'English (US)'], ['de-DE', 'Deutsch']] }, s.locale)}
      </div>
    </section>
    <section class="panel" ${SPENDING_ENABLED ? '' : new Raw('hidden')}>
      <header><h2>Plik budżetu</h2></header>
      <div class="fields">
        ${fieldHtml({ name: 'budget_csv_path', label: 'Plik CSV na tym komputerze', placeholder: '~/Documents/Budzet/wydatki-dom.csv',
          hint: 'Każde zadanie, część lub wydatek z kosztem dopisuje wiersz: Data, Kategoria, Opis, Kwota, Waluta, Rzecz. Plik zostanie utworzony, jeśli nie istnieje.' }, s.budget_csv_path)}
      </div>
    </section>
    <section class="panel">
      <header><h2>Wywóz śmieci</h2></header>
      <div class="fields">
        ${fieldHtml({ name: 'waste_town', label: 'Miejscowość', half: true, placeholder: 'np. Kraków' }, s.waste.town)}
        ${fieldHtml({ name: 'waste_district', label: 'Gmina', half: true, hint: 'Potrzebna, gdy jest kilka miejscowości o tej nazwie' }, s.waste.district)}
        ${fieldHtml({ name: 'waste_street', label: 'Ulica', half: true, placeholder: 'np. Długa' }, s.waste.street)}
        ${fieldHtml({ name: 'waste_number', label: 'Numer domu', half: true }, s.waste.number)}
      </div>
      <div class="help">
        ${S.waste?.error ? html`<p class="error-text">${S.waste.error}</p>`
          : S.waste?.place ? html`<p>Harmonogram z Ecoharmonogramu: <strong>${S.waste.place}</strong>.</p>`
          : html`<p>Harmonogram pobierany z Ecoharmonogramu (korzysta z niego wiele gmin).</p>`}
      </div>
    </section>
    ${haSettingsPanel()}
    <section class="panel">
      <header><h2>Ekran na ścianę</h2><button type="button" class="btn small" data-act="wall-on">Włącz na tym urządzeniu</button></header>
      <div class="fields">
        ${fieldHtml({ name: 'wall_night_from', label: 'Przyciemniaj od', type: 'time', half: true }, s.wall_night_from)}
        ${fieldHtml({ name: 'wall_night_to', label: 'Przyciemniaj do', type: 'time', half: true }, s.wall_night_to)}
        <div class="field"><label for="countdown">Odliczanie</label>
          <textarea id="countdown" name="countdown" rows="4" spellcheck="false" placeholder="${'3.05 Urodziny Oli\n12.07.2027 Wyjazd nad morze'}">${countdownText(s.countdown)}</textarea>
          <span class="hint">Urodziny i wyjazdy, każde w osobnym wierszu. Data bez roku wraca co rok. Ferie i wakacje panel bierze sam z dni wolnych w planie lekcji.</span></div>
      </div>
      <div class="help">
        <p>Duże kafelki bez przewijania. Dotknięcie przyciemnionego ekranu rozjaśnia go na minutę. Puste godziny wyłączają przyciemnianie.</p>
        <p>Urządzenie zapamiętuje ten tryb. Żeby iPad nie gasł: Ustawienia iPada → Ekran i jasność → Autoblokada → Nigdy.</p>
      </div>
    </section>
    <section class="panel">
      <header><h2>Kalendarze</h2><button type="button" class="btn small" data-act="cal-add">Dodaj kalendarz</button></header>
      <div class="help">
        <p><strong>iCloud (Apple):</strong> w aplikacji Kalendarz kliknij prawym przyciskiem kalendarz → „Udostępnij kalendarz…” → zaznacz „Kalendarz publiczny” i skopiuj adres.</p>
        <p><strong>Google:</strong> Ustawienia → wybierz kalendarz → „Integrowanie kalendarza” → skopiuj „Tajny adres w formacie iCal”.</p>
        <p>Dostęp jest tylko do odczytu. Adresy są zapisane wyłącznie w bazie tej aplikacji.</p>
      </div>
      <div id="cal-rows">${s.calendars.map((c, i) => calendarRow(c, i))}</div>
    </section>
    <div class="save-bar">
      <button class="btn primary">Zapisz ustawienia</button>
      ${!S.items.length && !S.tasks.length ? html`<button type="button" class="btn ghost" data-act="load-demo">Wczytaj przykładowy dom</button>` : ''}
      ${S.auth ? html`<span class="grow"></span><a class="btn ghost" href="logout">Wyloguj się</a>` : ''}
    </div>
  </form>`;
}

/* ---------- render + routing ---------- */

const TITLES = { today: 'Dziś', wall: 'Dziś', calendar: 'Kalendarz', tasks: 'Zadania', lists: 'Listy', cars: 'Samochody', garden: 'Ogród', health: 'Zdrowie', school: 'Plan lekcji', things: 'Rzeczy', parts: 'Części', settle: 'Rozliczenia', spending: 'Wydatki', settings: 'Ustawienia' };

function route() {
  const [, name = 'today', arg] = location.hash.split('/');
  return { name, arg };
}

function render() {
  if (!S) return;
  const { name, arg } = route();
  const views = { today: todayView, wall: wallView, calendar: calendarView, tasks: tasksView, lists: arg ? () => listView(Number(arg)) : listsView, cars: carsView, garden: gardenView, health: healthView, school: schoolView, things: arg ? () => thingView(Number(arg)) : thingsView, parts: partsView, settle: settleView, spending: SPENDING_ENABLED ? spendingView : todayView, settings: settingsView };
  const view = views[name] || todayView;
  const main = $('#view');
  const scroll = window.scrollY;
  applyWall(name === 'wall');
  if (!(name === 'lists' && arg && redrawList(Number(arg)))) main.innerHTML = view().s;
  window.scrollTo(0, scroll);
  if (name === 'settings') fillHaList();
  if (name === 'today' || name === 'wall') { pollHa(); pollWeather(); pollAir(); }
  fitWall();
  document.querySelectorAll('.nav [data-route]').forEach((a) => (a.dataset.route === name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const home = S.settings.household && S.settings.household !== 'Dom' ? S.settings.household : 'Centrum domu';
  $('#brand-name').textContent = home;
  document.title = `${TITLES[name] || 'Dziś'} · ${home}`;
}

const byId = (list, el) => list.find((x) => x.id === Number(el.dataset.id));

const actions = {
  'new-task': (el) => taskDialog(null, el.dataset.item ? Number(el.dataset.item) : null),
  'edit-task': (el) => { const t = byId(S.tasks, el); return t.kind === 'health' ? healthDialog(t) : taskDialog(t); },
  'done-task': (el) => completeDialog(byId(S.tasks, el)),
  'new-list': () => listDialog(),
  'edit-list': (el) => listDialog(byId(S.lists, el)),
  'new-item': () => itemDialog(),
  'new-car': () => carDialog(),
  'new-health': (el) => healthDialog(null, {
    title: el.dataset.title,
    repeat_every: el.dataset.every ? Number(el.dataset.every) : undefined,
    repeat_unit: el.dataset.unit || 'month',
  }),
  'health-person': (el) => { healthPerson = el.dataset.person || null; render(); },
  'school-edit': () => { schoolEdit = true; render(); },
  'school-cancel': () => { schoolEdit = false; render(); },
  'school-save': () => attempt(async () => {
    await send('PUT', 'api/settings', { timetable: readTimetableForm() }, 'Zapisano plan lekcji');
    schoolEdit = false;
    render();
  }),
  'new-garden-task': (el) => taskDialog(null, null, {
    kind: 'garden',
    title: el.dataset.title,
    repeat_every: el.dataset.every ? Number(el.dataset.every) : undefined,
    repeat_unit: el.dataset.unit || 'week',
    budget_category: 'Ogród',
  }),
  'edit-car': (el) => carDialog(byId(S.items, el)),
  'edit-item': (el) => itemDialog(byId(S.items, el)),
  odometer: (el) => odometerDialog(byId(S.items, el)),
  'new-part': (el) => partDialog(null, el.dataset.item ? Number(el.dataset.item) : null),
  'edit-part': (el) => partDialog(byId(S.parts, el)),
  'replace-part': (el) => replaceDialog(byId(S.parts, el)),
  'buy-part': (el) => restockDialog(byId(S.parts, el)),
  'new-expense': () => expenseDialog(),
  'new-settlement': () => settlementDialog(),
  'edit-settlement': (el) => settlementDialog(byId(S.settlements, el)),
  'settle-up': () => settleUpDialog(),
  delete: (el) => {
    const key = `${el.dataset.kind}:${el.dataset.id}`;
    clearTimeout(armTimer);
    if (armedDelete !== key) {
      armedDelete = key;
      render();
      armTimer = setTimeout(() => { armedDelete = null; render(); }, 4000);
      return;
    }
    armedDelete = null;
    listWrites++;
    attempt(() => send('DELETE', `api/${el.dataset.kind}/${el.dataset.id}`, null, el.dataset.done));
  },
  'edit-log': (el) => expenseDialog(byId(S.log, el)),
  'load-demo': () => attempt(() => send('POST', 'api/demo', null, 'Wczytano przykładowy dom')),
  filter: (el) => { taskFilter = el.dataset.filter; render(); },
  'cal-move': (el) => { calMonth = addMonths(`${calMonth}-01`, Number(el.dataset.n)).slice(0, 7); calSelected = null; render(); },
  'cal-today': () => { calMonth = S.today.slice(0, 7); calSelected = S.today; render(); },
  'cal-day': (el) => { calSelected = el.dataset.day; render(); },
  'cal-refresh': () => { events.clear(); const [from, to] = calRange(); loadEvents(from, to, { refresh: true }); render(); },
  'cal-add': () => $('#cal-rows').insertAdjacentHTML('beforeend', calendarRow().s),
  'cal-remove': (el) => el.closest('.cal-row').remove(),
  'ha-add': () => { $('#ha-rows').insertAdjacentHTML('beforeend', haEntityRow().s); $('#ha-rows .ha-row:last-child input').focus(); },
  'ha-remove': (el) => el.closest('.ha-row').remove(),
  'wall-on': () => { rememberWall(true); location.hash = '#/wall'; },
  'wall-off': () => { rememberWall(false); location.hash = '#/today'; },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !actions[el.dataset.act]) return;
  e.preventDefault();
  actions[el.dataset.act](el);
});

document.addEventListener('change', (e) => {
  if (e.target.dataset.change === 'year') { spendYear = e.target.value; render(); }
  if (e.target.dataset.change === 'pack') packItem(e.target);
  if (e.target.dataset.change === 'tt-photo' && e.target.files[0]) attempt(() => uploadTimetablePhoto(e.target.files[0]));
});

document.addEventListener('submit', (e) => {
  if (e.target.id === 'list-add') { e.preventDefault(); addToList(e.target.elements.text); return; }
  if (e.target.id !== 'settings-form') return;
  e.preventDefault();
  const f = e.target;
  const calendars = [...f.querySelectorAll('.cal-row')].map((row) => ({
    name: row.querySelector('[name="cal-name"]').value.trim() || 'Kalendarz',
    url: row.querySelector('[name="cal-url"]').value.trim(),
    color: row.querySelector('[name="cal-color"]').value,
  })).filter((c) => c.url);
  const bad = calendars.find((c) => !/^(https?|webcal):\/\//i.test(c.url));
  if (bad) return toast(`${bad.name}: adres powinien zaczynać się od https:// lub webcal://`, true);
  const ha_entities = [...f.querySelectorAll('[name="ha-entity"]')].map((i) => i.value.trim().toLowerCase()).filter(Boolean);
  const badEntity = ha_entities.find((e) => !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(e));
  if (badEntity) return toast(`„${badEntity}” nie wygląda na encję Home Assistant (np. cover.brama_garazowa).`, true);
  const ha_names = Object.fromEntries([...f.querySelectorAll('.ha-row')]
    .map((row) => [row.querySelector('[name="ha-entity"]').value.trim().toLowerCase(), row.querySelector('[name="ha-name"]').value.trim()])
    .filter(([id, name]) => id && name));
  events.clear();
  haData = null;
  weather = null;
  weatherAt = 0;
  air = null;
  airAt = 0;
  const countdown = parseCountdown(f.elements.countdown.value);
  if (countdown.errors.length) return toast(countdown.errors[0], true);
  attempt(() => send('PUT', 'api/settings', {
    household: f.elements.household.value,
    currency: f.elements.currency.value.toUpperCase(),
    locale: f.elements.locale.value,
    me_name: f.elements.me_name.value,
    waste: {
      town: f.elements.waste_town.value,
      district: f.elements.waste_district.value,
      street: f.elements.waste_street.value,
      number: f.elements.waste_number.value,
    },
    partner_name: f.elements.partner_name.value,
    budget_csv_path: f.elements.budget_csv_path.value,
    calendars,
    ha_entities,
    ha_names,
    ...(f.elements.ha_weather && { ha_weather: f.elements.ha_weather.value }),
    ...(f.elements.ha_air && { ha_air: f.elements.ha_air.value }),
    wall_night_from: f.elements.wall_night_from.value,
    wall_night_to: f.elements.wall_night_to.value,
    countdown: countdown.dates,
  }, 'Zapisano ustawienia'));
});

window.addEventListener('hashchange', () => { $('#view').focus({ preventScroll: true }); window.scrollTo(0, 0); render(); });

// Keep "today" honest on a wall-mounted screen: refresh state every 5 minutes and at midnight.
// Without a connection it tries again every 15 seconds instead.
const OFFLINE_RETRY_MS = 15 * 1000;
let retryTimer;
async function refresh() {
  clearTimeout(retryTimer);
  try {
    if ($('#dialog').open || $('#tt-form')) return; // something is being typed
    const before = S;
    S = await api('GET', 'api/state');
    offlineSince = null;
    // The wall screen is never closed, so it has to pick up a new version by itself.
    if (before && before.version !== S.version && route().name === 'wall') return location.reload();
    if (before && before.today !== S.today) events.clear();
    render();
  } catch (e) {
    const first = !offlineSince;
    offlineSince ||= nowHM();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(refresh, OFFLINE_RETRY_MS);
    if (!S) $('#view').innerHTML = html`<p class="loading">${e.message} Próbuję ponownie co 15 sekund.</p>`.s;
    else if (route().name === 'wall') render();
    else if (first) toast(e.message, true);
  }
}
if (!location.hash && wallRemembered()) location.replace('#/wall');
setInterval(refresh, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); pollHa(); } });

refresh();
