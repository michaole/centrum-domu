// Names of Home Assistant tiles. Shared by the browser and the tests.

const GARAGE = new Set(['garage', 'garage_door']);
// What integrations call a gate nobody has named: "Door 1", "Garage Door Opener Door 1".
const TECHNICAL_NAME = /\bdoor[ _]?\d*$/i;

export const isGarage = (e) => GARAGE.has(e.device_class);

// The name chosen in the panel, else the one from HA, unless that is only a technical name of a garage gate.
export function tileName(e, names = {}) {
  if (names[e.entity_id]) return names[e.entity_id];
  return isGarage(e) && TECHNICAL_NAME.test(e.name) ? 'Brama garażowa' : e.name;
}
