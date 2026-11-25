import { InsertController } from "../lib/insertController.js";
import { END_REASONS } from "../lib/insertSession.js";

// Corre con `gjs -m extension/tests/insertController.test.js`. Reloj, ventanas y panel simulados.

const SECOND = 1000;
const IDLE = 120 * SECOND;
const CEILING = 900 * SECOND;
const APP_PID = 500;
const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

const win = (id, pid = 100 + id, title = `ventana ${id}`) => ({ id, pid, title, parentId: null });
const editor = win(1);
const other = win(2);
const picker = win(9, APP_PID, "knivchit-picker");

function make({ sharedClock = true } = {}) {
  const state = { now: 1_000_000, mono: 1_000_000, closedPickers: 0, finished: [] };
  const controller = new InsertController({
    clock: () => state.now,
    monotonic: () => (sharedClock ? state.now : state.mono),
    closePicker: () => state.closedPickers++,
    onFinish: (reason) => state.finished.push(reason),
  });
  return { state, controller };
}

// Apertura: el foco en una ventana ajena fija el destino y arranca la sesión.
{
  const { state, controller } = make();
  check(controller.open(editor, APP_PID) === true, "con foco en una ventana ajena se abre la sesión");
  controller.registerPanel(picker.id);
  controller.trackFocus(picker);
  check(state.finished.length === 0, "el foco al panel no cierra");
}

// Sin destino válido no hay sesión: foco en Knivchit, sin ventana, sin PID de la app, ventana sin pid.
for (const [label, focus, appPid] of [
  ["foco en el panel", picker, APP_PID],
  ["foco en la ventana principal", win(7, APP_PID, "Knivchit"), APP_PID],
  ["sin ventana con foco", null, APP_PID],
  ["app fuera del bus", editor, null],
  ["ventana sin pid", { ...editor, pid: 0 }, APP_PID],
]) {
  const { state, controller } = make();
  check(controller.open(focus, appPid) === false, `${label}: no se abre sesión`);
  controller.trackFocus(other);
  controller.tick();
  check(state.finished.length === 0 && state.closedPickers === 0, `${label}: no hay nada que cerrar`);
}

// Un atajo sin destino válido cierra la sesión anterior (no queda un destino viejo) sin cerrar el panel nuevo.
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  check(controller.open(picker, APP_PID) === false, "reabrir con foco en el panel no abre sesión");
  check(state.finished.join() === "reopened", `la anterior cierra con reopened, dio ${state.finished}`);
  check(state.closedPickers === 0, "reopened no cierra el panel que se está abriendo");
}

// Reabrir con otro destino válido: reopened y destino nuevo.
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  controller.open(other, APP_PID);
  controller.registerPanel(picker.id);
  check(state.finished.join() === "reopened", "reabrir cierra la anterior con reopened");
  check(state.closedPickers === 0, "reabrir no cierra el panel");
  controller.trackFocus(editor);
  check(state.finished.at(-1) === "target_changed", "el destino viejo ya no vale");
}

// Cada motivo cierra todo por el mismo camino: sesión, destino, panel y gancho.
for (const reason of END_REASONS.filter((r) => r !== "reopened")) {
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  controller.endSession(reason);
  check(state.finished.join() === reason, `${reason}: onFinish una sola vez con el motivo, dio ${state.finished}`);
  check(state.closedPickers === 1, `${reason}: cierra el panel`);
  controller.endSession(reason);
  controller.trackFocus(other);
  check(state.finished.length === 1 && state.closedPickers === 1, `${reason}: un segundo cierre no hace nada`);
  check(controller.open(other, APP_PID) === true, `${reason}: se puede abrir otra sesión después`);
}

// Seguimiento de foco: el panel y el destino son válidos; la ventana nueva o un modal, fatales.
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  controller.trackFocus(picker);
  controller.trackFocus(null);
  controller.trackFocus(editor);
  check(state.finished.length === 0, "panel, nada y destino no cierran");
  controller.trackFocus(other);
  check(state.finished.join() === "target_changed", `otra ventana cierra con target_changed, dio ${state.finished}`);
  check(state.closedPickers === 1, "y cierra el panel");
}
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  controller.trackFocus({ ...win(3), parentId: 1 });
  check(state.finished.join() === "target_changed", "un modal hijo del destino cierra");
}

// Los cambios de foco válidos renuevan la inactividad; el techo gana.
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  state.now += IDLE - 1;
  controller.trackFocus(picker);
  state.now += IDLE - 1;
  controller.tick();
  check(state.finished.length === 0, "un foco válido renovó la inactividad");
  controller.trackFocus(null);
  state.now += 1;
  controller.tick();
  check(state.finished.join() === "idle", `foco en nada no renueva: idle, dio ${state.finished}`);
}
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  for (let t = 0; t < CEILING; t += 60 * SECOND) {
    state.now += 60 * SECOND;
    controller.trackFocus(picker);
    controller.tick();
  }
  check(state.finished.join() === "ceiling", `techo de 900 s, dio ${state.finished}`);
}

// Los plazos y el reloj los dispara tick().
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  state.now -= 1;
  controller.tick();
  check(state.finished.join() === "clock_back" && state.closedPickers === 1, `reloj atrás: clock_back, dio ${state.finished}`);
}

// El panel de la sesión es el que se registra tras abrirla: un foco en una ventana con título o id
// parecidos pero no registrada es fatal, y el cierre TARDÍO de un panel anterior no toca la sesión nueva.
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.trackFocus(picker);
  check(state.finished.join() === "target_changed", "un panel sin registrar no es válido");
}
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(9);
  controller.open(other, APP_PID); // atajo nuevo con el panel A aún cerrándose
  controller.registerPanel(10); // panel B
  controller.panelClosed(9); // unmanaged tardío de A
  check(state.finished.join() === "reopened" && state.closedPickers === 0, `el cierre tardío de A no toca la sesión de B, dio ${state.finished}`);
  controller.trackFocus({ ...picker, id: 10 });
  check(state.finished.length === 1, "el foco en B es válido");
  controller.panelClosed(10);
  check(state.finished.at(-1) === "panel_closed", "el cierre de B sí termina la sesión");
}
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.panelClosed(9);
  check(state.finished.length === 0, "un panel que no se registró no cierra nada");
  controller.endSession("locked");
  controller.registerPanel(11);
  controller.panelClosed(11);
  check(state.finished.join() === "locked", "sin sesión registrar y cerrar un panel no hace nada");
}

// El panel que ya estaba visible al abrir se registra en el mismo gesto: su cierre termina la sesión.
{
  const { state, controller } = make();
  controller.open(editor, APP_PID, 9);
  controller.trackFocus(picker);
  check(state.finished.length === 0, "el panel ya existente es el de la sesión");
  controller.open(other, APP_PID, 9); // SwitchTab con el panel visible: no hay ventana nueva
  controller.panelClosed(9);
  check(state.finished.join() === "reopened,panel_closed", `no queda sesión huérfana, dio ${state.finished}`);
}
// Un segundo registro no sustituye al primero.
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(9);
  controller.registerPanel(10);
  controller.panelClosed(10);
  check(state.finished.length === 0, "el segundo registro se ignora");
  controller.panelClosed(9);
  check(state.finished.join() === "panel_closed", "sigue valiendo el primero");
}
// Sin panel a los 5 s la sesión se cierra; con panel, no.
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  state.now += 4_999;
  controller.tick();
  check(state.finished.length === 0, "a 4,999 s aún se espera al panel");
  state.now += 1;
  controller.tick();
  check(state.finished.join() === "panel_missing" && state.closedPickers === 1, `a 5 s sin panel: panel_missing, dio ${state.finished}`);
}
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(9);
  state.now += 6_000;
  controller.tick();
  check(state.finished.length === 0, "con panel registrado no hay plazo");
}

// Una suspensión mueve solo el reloj real: el plazo de panel también debe contarla.
{
  const { state, controller } = make({ sharedClock: false });
  controller.open(editor, APP_PID);
  state.now += 5_000;
  controller.tick();
  check(state.finished.join() === "panel_missing", `con el reloj real +5 s y el monotónico quieto: panel_missing, dio ${state.finished}`);
}

// Dueño de org.knivchit.App: cualquier cambio de PID (o desaparición) cierra; el mismo PID no.
for (const pid of [null, 777]) {
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  controller.trackAppOwner(APP_PID);
  check(state.finished.length === 0, "el mismo dueño no cierra");
  controller.trackAppOwner(pid);
  check(state.finished.join() === "owner_changed", `dueño ${pid}: owner_changed, dio ${state.finished}`);
}
{
  const { state, controller } = make();
  controller.trackAppOwner(null);
  check(state.finished.length === 0, "sin sesión el cambio de dueño no hace nada");
}

// Permiso de gesto: el sondeo del puntero concede con un clic dentro del marco del panel REGISTRADO.
const FRAME = { x: 0, y: 0, width: 100, height: 100 };
const clickAt = (controller, x, frame = FRAME) => {
  controller.samplePointer({ x, y: 10, pressed: false, frame });
  controller.samplePointer({ x, y: 10, pressed: true, frame });
  controller.samplePointer({ x, y: 10, pressed: false, frame });
};
{
  const { controller } = make();
  controller.open(editor, APP_PID);
  clickAt(controller, 10);
  check(controller.consumePermit() === false, "sin panel registrado un clic no concede");
  controller.registerPanel(picker.id);
  clickAt(controller, 500);
  check(controller.consumePermit() === false, "un clic fuera del marco no concede");
  clickAt(controller, 10, null);
  check(controller.consumePermit() === false, "sin marco del panel no concede");
  clickAt(controller, 10);
  check(controller.consumePermit() === true, "un clic dentro del panel registrado concede");
  check(controller.consumePermit() === false, "un solo uso");
}
{
  const { state, controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  state.now += IDLE - 1;
  clickAt(controller, 10);
  state.now += IDLE - 1;
  controller.tick();
  check(state.finished.length === 0 && controller.isActive(), "un clic en el panel renueva la inactividad");
  check(controller.consumePermit() === false, "el permiso caducó (más de 2 s)");
}
{
  const { controller } = make();
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  clickAt(controller, 10);
  controller.endSession("locked");
  check(controller.consumePermit() === false, "terminar la sesión borra el permiso");
  clickAt(controller, 10);
  check(controller.consumePermit() === false, "un clic con la sesión cerrada no concede");
}

// Un botón ya pulsado al abrir la sesión no es un clic en el panel.
{
  const { controller } = make();
  controller.samplePointer({ x: 10, y: 10, pressed: false, frame: FRAME });
  controller.open(editor, APP_PID);
  controller.registerPanel(picker.id);
  controller.samplePointer({ x: 10, y: 10, pressed: true, frame: FRAME });
  check(controller.consumePermit() === false, "abrir la sesión exige ver el botón suelto primero");
}

// Cada apertura es una sesión distinta: quien empezó algo en la anterior lo puede saber.
{
  const { controller } = make();
  controller.open(editor, APP_PID);
  const first = controller.generation;
  controller.open(other, APP_PID);
  check(controller.generation !== first, "reabrir cambia la generación");
}

// La inserción consulta la sesión: viva, destino fijado y topes por minuto.
{
  const { controller } = make();
  check(controller.isActive() === false && controller.target === null, "sin sesión no hay destino");
  check(controller.tryInsert(4).ok === false, "sin sesión no hay inserción");
  controller.open(editor, APP_PID);
  check(controller.isActive() === true && controller.target.id === editor.id, "con sesión el destino es el fijado");
  check(controller.tryInsert(4).ok === true, "con sesión cuenta la inserción");
}

if (failures.length > 0) {
  for (const f of failures) printerr(`FAIL: ${f}`);
  imports.system.exit(1);
}

print("PASS: controlador de la sesión de inserción (apertura, foco, dueño y cierre por cada motivo)");
