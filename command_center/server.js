import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './lib/db.js';
import { createStore, HttpError } from './lib/store.js';
import { calendarEvents } from './lib/calendars.js';
import { CSV_HEADER, csvLine, expenseRow } from './lib/budget.js';
import { localToday, addDays } from './shared/schedule.js';
import { createWaste } from './lib/waste.js';
import { createHa } from './lib/ha.js';
import { createAir } from './lib/air.js';
import { createLimiter, hasSession, passwordMatches, sessionCookie, clearCookie } from './lib/auth.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4300;
// Unset means every address, IPv6 included (IPv4 only where IPv6 is off). Home Assistant's
// add-on network carries both, and homeassistant.local can send a tablet over either one.
const HOST = process.env.HOST || undefined;
const DB_FILE = process.env.DB_FILE || path.join(ROOT, 'data', 'command-center.db');
const PASSWORD = process.env.CC_PASSWORD || '';

// Lets a wall screen that never closes notice an update and reload itself.
const { version: VERSION } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));

const store = createStore(openDb(DB_FILE));

const STATIC = { '/': 'public', '/shared/': 'shared' };
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler, ...opts });
const id = (m) => Number(m[1]);
const waste = createWaste(() => store.settings().waste);
const ha = createHa(() => store.settings().ha_entities, { getWeather: () => store.settings().ha_weather });
const air = createAir(ha, () => store.settings().ha_air);
const state = () => {
  const s = store.state();
  return { ...s, version: VERSION, auth: Boolean(PASSWORD), waste: waste.snapshot(s.today), ha_connected: ha.connected() };
};

route('GET', '/api/state', () => state());
// Compact numbers for Home Assistant REST sensors and automations.
route('GET', '/api/summary', () => {
  const s = state();
  const thing = new Map(s.items.map((i) => [i.id, i.name]));
  const due = [
    ...s.tasks.map((t) => ({ title: t.title, thing: thing.get(t.item_id) ?? null, status: t.schedule.status, due_date: t.schedule.due_date, days_left: t.schedule.days_left, km_left: t.schedule.km_left })),
    ...s.parts.filter((p) => p.schedule.replace_date).map((p) => ({ title: `Wymień: ${p.name}`, thing: thing.get(p.item_id) ?? null, status: p.schedule.life, due_date: p.schedule.replace_date, days_left: p.schedule.days_left, km_left: null })),
  ].filter((x) => x.status === 'overdue' || x.status === 'soon')
    .sort((a, b) => (a.days_left ?? 1e9) - (b.days_left ?? 1e9));
  const month = s.today.slice(0, 7);
  return {
    today: s.today,
    overdue: due.filter((x) => x.status === 'overdue').length,
    due_soon: due.filter((x) => x.status === 'soon').length,
    parts_to_buy: s.parts.filter((p) => p.schedule.stock !== 'ok').map((p) => p.name),
    spent_this_month: Math.round(s.log.filter((l) => l.cost != null && l.date.startsWith(month)).reduce((a, l) => a + l.cost, 0) * 100) / 100,
    currency: s.settings.currency,
    next: due[0] ?? null,
    attention: due,
  };
});
// Home Assistant: read-only states of the entities chosen in settings, polled by the Today screen.
route('GET', '/api/ha', () => ha.states());
route('GET', '/api/ha/entities', () => ha.entities());
route('GET', '/api/weather', () => ha.weather());
route('GET', '/api/air', () => air());
route('POST', '/api/demo', () => {
  if (!store.isEmpty()) throw new HttpError(409, 'Przykładowe dane można wczytać tylko do pustej aplikacji.');
  store.seedExamples();
  return state();
});

for (const table of ['items', 'tasks', 'parts', 'log', 'settlements']) {
  route('POST', `/api/${table}`, (_, body) => { store.insert(table, body); return state(); });
  route('PUT', `/api/${table}/(\\d+)`, (m, body) => { store.update(table, id(m), body); return state(); });
  route('DELETE', `/api/${table}/(\\d+)`, (m) => { store.remove(table, id(m)); return state(); });
}
// Manual expenses go through addLog so they reach the budget file too.
route('POST', '/api/expenses', (_, body) => { store.addLog(body); return state(); });

route('POST', '/api/tasks/(\\d+)/complete', (m, body) => { store.completeTask(id(m), body); return state(); });
route('POST', '/api/parts/(\\d+)/replace', (m, body) => { store.replacePart(id(m), body); return state(); });
route('POST', '/api/parts/(\\d+)/restock', (m, body) => { store.restockPart(id(m), body); return state(); });
route('POST', '/api/items/(\\d+)/odometer', (m, body) => { store.updateOdometer(id(m), body); return state(); });
route('POST', '/api/cars', (_, body) => { store.saveCar(null, body); return state(); });
route('PUT', '/api/cars/(\\d+)', (m, body) => { store.saveCar(id(m), body); return state(); });
// Trip lists. Phones showing one poll /api/lists, so it stays much smaller than the whole state.
route('GET', '/api/lists', () => ({ lists: store.lists() }));
route('POST', '/api/lists', (_, body) => { const created = store.createList(body); return { ...state(), created }; });
route('PUT', '/api/lists/(\\d+)', (m, body) => { store.updateList(id(m), body); return state(); });
route('DELETE', '/api/lists/(\\d+)', (m) => { store.remove('lists', id(m)); return state(); });
route('POST', '/api/lists/(\\d+)/items', (m, body) => { const { already } = store.addListItems(id(m), body.text); return { ...state(), already }; });
route('PUT', '/api/list_items/(\\d+)', (m, body) => { store.packItem(id(m), body.packed); return state(); });
route('DELETE', '/api/list_items/(\\d+)', (m) => { store.remove('list_items', id(m)); return state(); });

// Uploaded images (the timetable photo). The browser shrinks photos before sending them.
const FILE_KEYS = new Set(['timetable']);
const MAX_FILE = 8 * 1024 * 1024;
const fileKey = (m) => {
  if (!FILE_KEYS.has(m[1])) throw new HttpError(404, 'Nie ma takiego pliku.');
  return m[1];
};
route('PUT', '/api/files/([a-z]+)', (m, body, _, req) => {
  const mime = (req.headers['content-type'] || '').split(';')[0].trim();
  if (!/^image\/(jpeg|png|webp|gif)$/.test(mime)) throw new HttpError(415, 'Wgraj zdjęcie (JPG, PNG lub WebP).');
  if (!body.length) throw new HttpError(400, 'Plik jest pusty.');
  store.putFile(fileKey(m), mime, body);
  return state();
}, { raw: MAX_FILE });
route('GET', '/api/files/([a-z]+)', (m) => {
  const file = store.getFile(fileKey(m));
  if (!file) throw new HttpError(404, 'Brak zdjęcia.');
  return { raw: Buffer.from(file.data), type: file.mime, headers: { 'Cache-Control': 'private, max-age=31536000' } };
});
route('DELETE', '/api/files/([a-z]+)', (m) => { store.deleteFile(fileKey(m)); return state(); });

route('PUT', '/api/settings', async (_, body) => {
  const before = JSON.stringify(store.settings().waste);
  store.saveSettings(body);
  if ('waste' in body && JSON.stringify(store.settings().waste) !== before) await waste.reset();
  return state();
});

route('GET', '/api/events', async (_, __, url) => {
  const from = url.searchParams.get('from') || localToday();
  const to = url.searchParams.get('to') || addDays(from, 30);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new HttpError(400, 'Daty w formacie RRRR-MM-DD.');
  return calendarEvents(store.settings().calendars, from, to, { force: url.searchParams.has('refresh') });
});

route('GET', '/api/expenses.csv', (_, __, url) => {
  const year = url.searchParams.get('year');
  const { log, items, settings } = store.state();
  const names = new Map(items.map((i) => [i.id, i.name]));
  const rows = log
    .filter((l) => l.cost != null && (!year || l.date.startsWith(year)))
    .reverse()
    .map((l) => csvLine(expenseRow(l, settings.currency, names.get(l.item_id))));
  return {
    raw: csvLine(CSV_HEADER) + rows.join(''),
    type: 'text/csv; charset=utf-8',
    headers: { 'Content-Disposition': `attachment; filename="wydatki-dom${year ? `-${year}` : ''}.csv"` },
  };
});

async function readRaw(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Zdjęcie jest za duże (maks. 8 MB).');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new HttpError(413, 'Za duże żądanie.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Treść żądania musi być w formacie JSON.');
  }
}

async function serveStatic(pathname, res) {
  const prefix = pathname.startsWith('/shared/') ? '/shared/' : '/';
  const dir = path.join(ROOT, STATIC[prefix]);
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(prefix.length));
  const file = path.normalize(path.join(dir, rel));
  if (!file.startsWith(dir + path.sep)) return send(res, 403, 'Forbidden');
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    send(res, 404, 'Not found');
  }
}

function send(res, status, body, type = 'text/plain; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, ...headers });
  res.end(body);
}

function parseUrl(raw) {
  try {
    const url = new URL(raw, 'http://localhost');
    decodeURIComponent(url.pathname);
    return url;
  } catch {
    throw new HttpError(400, 'Nieprawidłowy adres.');
  }
}

async function handle(req, res) {
  const url = parseUrl(req.url);
  if (await handleAuth(req, res, url)) return;
  if (!url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(url.pathname, res);
  }
  for (const r of routes) {
    const m = r.method === req.method && r.re.exec(url.pathname);
    if (!m) continue;
    const body = r.raw ? await readRaw(req, r.raw) : ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
    const out = await r.handler(m, body, url, req);
    if (out?.raw !== undefined) return send(res, 200, out.raw, out.type, out.headers);
    return send(res, 200, JSON.stringify(out), 'application/json');
  }
  throw new HttpError(404, `Nie ma takiej ścieżki: ${req.method} ${url.pathname}.`);
}

const PUBLIC_PATHS = new Set(['/healthz', '/login', '/app.css', '/icon.svg']);
const limiter = createLimiter();
const clientIp = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https';
const redirect = (res, location, headers = {}) => send(res, 303, '', 'text/plain', { Location: location, ...headers });

async function readForm(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) break;
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

// Returns true when the request was answered here (login, logout, or turned away).
async function handleAuth(req, res, url) {
  if (url.pathname === '/healthz') return send(res, 200, 'ok'), true;
  if (!PASSWORD) return false;
  if (url.pathname === '/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (limiter.blocked(ip)) return redirect(res, 'login?error=locked'), true;
    const { password } = await readForm(req);
    if (passwordMatches(password, PASSWORD)) {
      limiter.reset(ip);
      return redirect(res, './', { 'Set-Cookie': sessionCookie(PASSWORD, isHttps(req)) }), true;
    }
    limiter.fail(ip);
    await new Promise((r) => setTimeout(r, 800));
    return redirect(res, `login?error=${limiter.blocked(ip) ? 'locked' : 'wrong'}`), true;
  }
  if (url.pathname === '/logout') return redirect(res, 'login', { 'Set-Cookie': clearCookie }), true;
  if (hasSession(req.headers.cookie, PASSWORD)) {
    if (url.pathname === '/login') return redirect(res, './'), true;
    return false;
  }
  if (url.pathname === '/login') return serveStatic('/login.html', res), true;
  if (PUBLIC_PATHS.has(url.pathname)) return false;
  if (url.pathname.startsWith('/api/')) return send(res, 401, JSON.stringify({ error: 'Zaloguj się ponownie.' }), 'application/json'), true;
  return redirect(res, 'login'), true;
}

const server = http.createServer(async (req, res) => {
  // Nothing may escape from here: an unhandled rejection would stop the whole server.
  try {
    await handle(req, res);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (res.headersSent) return res.destroy();
    send(res, status, JSON.stringify({ error: e.message }), 'application/json');
  }
});
// Longer than the 15 s between the page's polls, so they reuse one connection
// instead of racing the server as it closes an idle one (Node's default is 5 s).
server.keepAliveTimeout = 65_000;

waste.refresh();

server.listen(PORT, HOST, () => {
  console.log(`Centrum domu działa pod adresem http://localhost:${PORT}`);
  console.log(`Baza danych: ${DB_FILE}${PASSWORD ? ' (chronione hasłem)' : ''}`);
});
