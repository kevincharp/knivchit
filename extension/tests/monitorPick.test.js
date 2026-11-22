import { pickMonitorIndex } from "../lib/monitorPick.js";

// Corre con `gjs -m extension/tests/monitorPick.test.js` (no necesita bus).
// Monitores en coordenadas lógicas globales de Mutter.

const fail = (msg) => {
  printerr(`FAIL: ${msg}`);
  imports.system.exit(1);
};

const m = (x, y, width, height) => ({ x, y, width, height });
// Como la máquina de desarrollo: dos monitores apilados.
const stacked = [m(0, 1080, 1920, 1200), m(0, 0, 1920, 1080)];
const stackedTopFirst = [m(0, 0, 1920, 1080), m(0, 1080, 1920, 1200)];
const side = [m(0, 0, 1920, 1080), m(1920, 0, 1280, 720)];

const cases = [
  ["puntero en el primero", { monitors: side, pointer: { x: 100, y: 100 }, focusIndex: 1, primaryIndex: 0 }, 0],
  ["puntero en el segundo", { monitors: side, pointer: { x: 2000, y: 100 }, focusIndex: 0, primaryIndex: 0 }, 1],
  ["apilados: puntero arriba (índice 1)", { monitors: stacked, pointer: { x: 10, y: 10 }, focusIndex: 0, primaryIndex: 0 }, 1],
  ["apilados: puntero abajo (índice 0)", { monitors: stacked, pointer: { x: 10, y: 1500 }, focusIndex: 1, primaryIndex: 1 }, 0],
  ["borde derecho pertenece al vecino", { monitors: side, pointer: { x: 1920, y: 100 }, focusIndex: 0, primaryIndex: 0 }, 1],
  ["último píxel del primero", { monitors: side, pointer: { x: 1919, y: 100 }, focusIndex: 1, primaryIndex: 1 }, 0],
  ["borde inferior pertenece al vecino", { monitors: stacked, pointer: { x: 10, y: 1080 }, focusIndex: 1, primaryIndex: 1 }, 0],
  ["borde inferior con el de arriba primero en el arreglo", { monitors: stackedTopFirst, pointer: { x: 10, y: 1080 }, focusIndex: 0, primaryIndex: 0 }, 1],
  ["último píxel del de arriba, primero en el arreglo", { monitors: stackedTopFirst, pointer: { x: 10, y: 1079 }, focusIndex: 1, primaryIndex: 1 }, 0],
  ["sin puntero: foco", { monitors: side, pointer: null, focusIndex: 1, primaryIndex: 0 }, 1],
  ["puntero fuera de todos: foco", { monitors: side, pointer: { x: 5000, y: 5000 }, focusIndex: 1, primaryIndex: 0 }, 1],
  ["sin puntero ni foco: primario", { monitors: side, pointer: null, focusIndex: null, primaryIndex: 1 }, 1],
  ["foco inválido: primario", { monitors: side, pointer: null, focusIndex: 7, primaryIndex: 0 }, 0],
  ["un solo monitor", { monitors: [m(0, 0, 1920, 1080)], pointer: { x: 5, y: 5 }, focusIndex: null, primaryIndex: 0 }, 0],
];

for (const [label, input, expected] of cases) {
  const got = pickMonitorIndex(input);
  if (got !== expected) fail(`${label}: obtuve ${got}, esperaba ${expected}`);
}
