// Air quality: the Polish index for particulates (GIOŚ) and what it means for airing the rooms.
// Shared by the server, the browser and the tests.

// Upper bounds in µg/m³ of each class but the last, from „bardzo dobry” to „zły”.
const PM25 = [13, 35, 55, 75, 110];
const PM10 = [20, 50, 80, 110, 150];
const GOOD = 1; // up to this class the windows can stay open
const AHEAD_MS = 12 * 60 * 60_000;

export const AIR_LEVELS = [
  { label: 'Bardzo dobre', tone: 'ok' }, { label: 'Dobre', tone: 'ok' },
  { label: 'Umiarkowane', tone: 'soon' }, { label: 'Dostateczne', tone: 'soon' },
  { label: 'Złe', tone: 'overdue' }, { label: 'Bardzo złe', tone: 'overdue' },
];

const classOf = (value, bounds) => {
  if (value == null) return -1;
  const i = bounds.findIndex((max) => value <= max);
  return i < 0 ? bounds.length : i;
};

// 0 (very good) … 5 (very bad), the worse of the two dusts; null when neither is known.
export function airLevel({ pm25, pm10 }) {
  const level = Math.max(classOf(pm25, PM25), classOf(pm10, PM10));
  return level < 0 ? null : level;
}

// From hourly entries { at, pm25, pm10 }: the current hour, and when within 12 hours
// the air first turns from good to worse or the other way round.
export function airNow(hours, now) {
  const known = hours.filter((h) => airLevel(h) != null);
  const current = known.filter((h) => h.at <= now && now - h.at < 60 * 60_000).pop();
  if (!current) return null;
  const good = (h) => airLevel(h) <= GOOD;
  const change = known.find((h) => h.at > now && h.at <= now + AHEAD_MS && good(h) !== good(current));
  return { pm25: current.pm25, pm10: current.pm10, change: change?.at ?? null };
}

// The hint next to the level. `time` is the formatted hour of the change, or empty.
export function airAdvice(level, time = '') {
  if (level <= GOOD) return time ? `można wietrzyć do ${time}` : 'można wietrzyć';
  return `${level === 2 ? 'wietrz krótko' : 'nie wietrz'}${time ? `, lepiej od ${time}` : ''}`;
}
