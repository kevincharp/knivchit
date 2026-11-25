import { GesturePermit, isInsideFrame, PERMIT_MS } from "../lib/gesturePermit.js";

// Corre con `gjs -m extension/tests/gesturePermit.test.js`. Reloj simulado en ms; cada `sample` es
// una muestra del sondeo del puntero.

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

function make() {
  const state = { now: 10_000 };
  const permit = new GesturePermit(() => state.now);
  permit.sample({ pressed: false, inside: true, allowed: true }); // el botón se ve suelto antes del clic
  // Pulsar y soltar dentro del panel con sesión viva.
  const click = ({ inside = true, allowed = true } = {}) => {
    const granted = permit.sample({ pressed: true, inside, allowed });
    permit.sample({ pressed: false, inside, allowed });
    return granted;
  };
  return { state, permit, click };
}

check(PERMIT_MS === 2000, "el permiso dura 2 s");

// Concesión y un solo uso.
{
  const { permit, click } = make();
  check(permit.consume() === false, "sin clic no hay permiso");
  check(click() === true, "un clic dentro del panel con sesión concede");
  check(permit.consume() === true, "el permiso se consume");
  check(permit.consume() === false, "y solo una vez");
}

// Caducidad a los 2 s.
{
  const { state, permit, click } = make();
  click();
  state.now += 1999;
  check(permit.consume() === true, "a los 1999 ms sigue vigente");
  click();
  state.now += 2000;
  check(permit.consume() === false, "a los 2000 ms caducó");
}

// Clic fuera del panel o con la sesión cerrada: no concede.
{
  const { permit, click } = make();
  check(click({ inside: false }) === false, "un clic fuera del panel no concede");
  check(permit.consume() === false, "ni deja permiso");
  check(click({ allowed: false }) === false, "un clic con la sesión cerrada no concede");
  check(permit.consume() === false, "ni deja permiso con la sesión cerrada");
}

// Solo cuenta el paso a pulsado: mantener el botón no renueva el permiso.
{
  const { state, permit } = make();
  check(permit.sample({ pressed: true, inside: true, allowed: true }) === true, "el paso a pulsado concede");
  permit.consume();
  state.now += 100;
  check(permit.sample({ pressed: true, inside: true, allowed: true }) === false, "el botón mantenido no vuelve a conceder");
  check(permit.consume() === false, "ni deja permiso");
  // Un botón pulsado fuera que se arrastra dentro del panel tampoco es un clic en el panel.
  permit.sample({ pressed: false, inside: false, allowed: true });
  permit.sample({ pressed: true, inside: false, allowed: true });
  check(permit.sample({ pressed: true, inside: true, allowed: true }) === false, "arrastrar dentro no concede");
}

// Sin haber visto antes el botón suelto, la primera muestra pulsada no es un clic: puede ser un
// botón que ya estaba pulsado al abrir la sesión.
{
  const permit = new GesturePermit(() => 0);
  check(permit.sample({ pressed: true, inside: true, allowed: true }) === false, "la primera muestra pulsada no concede");
  permit.sample({ pressed: false, inside: true, allowed: true });
  check(permit.sample({ pressed: true, inside: true, allowed: true }) === true, "tras verlo suelto, sí");
}

// Reiniciar (al abrir o terminar la sesión) borra el permiso y vuelve a exigir el botón suelto.
{
  const { permit, click } = make();
  click();
  permit.reset();
  check(permit.consume() === false, "reiniciar borra el permiso");
  check(permit.sample({ pressed: true, inside: true, allowed: true }) === false, "tras reiniciar, pulsado no concede");
}

// Marco del panel: borde superior izquierdo dentro, el opuesto fuera; sin marco nunca dentro.
{
  const frame = { x: 100, y: 50, width: 300, height: 200 };
  check(isInsideFrame({ x: 100, y: 50 }, frame) === true, "la esquina superior izquierda está dentro");
  check(isInsideFrame({ x: 399, y: 249 }, frame) === true, "el último píxel está dentro");
  check(isInsideFrame({ x: 400, y: 100 }, frame) === false, "x = x + ancho está fuera");
  check(isInsideFrame({ x: 200, y: 250 }, frame) === false, "y = y + alto está fuera");
  check(isInsideFrame({ x: 99, y: 100 }, frame) === false, "a la izquierda está fuera");
  check(isInsideFrame({ x: 200, y: 100 }, null) === false, "sin marco no hay dentro");
}

if (failures.length) {
  printerr(failures.join("\n"));
  imports.system.exit(1);
}
