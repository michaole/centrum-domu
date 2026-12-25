// Lists of things to take on a trip. Shared by the server, the browser and the tests.

// Starting points for a new list. Ordinary things only; each household adds its own.
export const PACKING_TEMPLATES = [
  { key: 'overnight', name: 'Wyjazd z noclegiem', items: [
    'Dokumenty', 'Portfel', 'Klucze', 'Telefony i ładowarki', 'Leki', 'Szczoteczki i pasta do zębów', 'Kosmetyki', 'Ręczniki',
    'Piżamy', 'Bielizna i skarpetki', 'Ubrania na zmianę', 'Kurtki', 'Buty na zmianę', 'Woda i przekąski na drogę'] },
  { key: 'daytrip', name: 'Wycieczka na jeden dzień', items: [
    'Dokumenty', 'Portfel', 'Klucze', 'Woda', 'Kanapki i przekąski', 'Chusteczki', 'Plastry', 'Powerbank',
    'Kurtki przeciwdeszczowe', 'Czapki', 'Krem z filtrem'] },
];

export const sameName = (a, b) => a.toLocaleLowerCase('pl') === b.toLocaleLowerCase('pl');

// "ładowarka, 1,5 l wody" -> two things. A comma only separates when a space follows it,
// so decimal numbers stay whole. Pasted lines are split too, and repeats are dropped.
export function splitItems(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/\n|,\s+/)) {
    const name = raw.replace(/^[-•*\s]+|[,\s]+$/g, '').slice(0, 120);
    if (name && !out.some((o) => sameName(o, name))) out.push(name);
  }
  return out;
}

// Lists still ahead (soonest first, then those without a date) and past ones (latest first).
export function sortLists(lists, today) {
  const past = lists.filter((l) => l.date && l.date < today).sort((a, b) => b.date.localeCompare(a.date));
  const ahead = lists.filter((l) => !l.date || l.date >= today).sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
  return { ahead, past };
}
