import { InsertController } from "../lib/insertController.js";
import { InsertFlow } from "../lib/insertFlow.js";
import { END_REASONS } from "../lib/insertSession.js";

// Corre con `gjs -m extension/tests/insertFlow.test.js`. Controlador real con reloj simulado; el Shell
// (foco y método de entrada) son dobles que anotan cada llamada.

const APP_PID = 500;
const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};
const win = (id, pid = 100 + id, title = `ventana ${id}`) => ({ id, pid, title, parentId: null });
const editor = win(1);
const PANEL = 9;
const FRAME = { x: 0, y: 0, width: 100, height: 100 };
const EMOJI = "😀";

function make({ focusArrives = true } = {}) {
  const state = { now: 1_000_000, finished: [], calls: [], login: true, focusId: PANEL };
  // Lo que el Shell informa al comprobar; cada test lo cambia.
  state.shell = { focus: editor, modalCount: 0, overviewVisible: false, input: { purpose: "free_form", sensitive: false } };
  const controller = new InsertController({
    clock: () => state.now,
    monotonic: () => state.now,
    closePicker: () => {},
    onFinish: (reason) => state.finished.push(reason),
  });
  const note = (name, value) => {
    state.calls.push(name);
    return value;
  };
  const flow = new InsertFlow({
    session: controller,
    loginWatched: () => state.login,
    activateTarget: () => note("activate"),
    returnToPanel: (stillValid) => {
      state.stillValid = stillValid;
      note("panel");
    },
    focusedWindowId: () => state.focusId,
    waitForTargetFocus: async () => note("wait", state.onWait ? state.onWait() : focusArrives),
    readState: () => note("state", { ...state.shell }),
    commit: (text) => {
      note(`commit:${text}`);
      if (state.commitThrows) throw new Error("fallo de prueba");
      if (state.afterInsert) state.afterInsert();
    },
  });
  const open = () => {
    controller.open(editor, APP_PID);
    controller.registerPanel(PANEL);
  };
  const click = () => {
    controller.samplePointer({ x: 10, y: 10, pressed: false, frame: FRAME });
    controller.samplePointer({ x: 10, y: 10, pressed: true, frame: FRAME });
    controller.samplePointer({ x: 10, y: 10, pressed: false, frame: FRAME });
  };
  return { state, controller, flow, open, click };
}

const same = (got, want, label) => check(JSON.stringify(got) === JSON.stringify(want), `${label}: ${JSON.stringify(got)}`);

check(END_REASONS.includes("insert_failed"), "END_REASONS incluye insert_failed");

// Camino feliz por el método de entrada: orden exacto de los pasos.
{
  const { state, controller, flow, open, click } = make();
  open();
  click();
  same(await flow.insert(EMOJI), { ok: true }, "inserta por el método de entrada");
  same(state.calls, ["activate", "wait", "state", `commit:${EMOJI}`, "state", "panel"], "orden de los pasos: el foco vuelve al panel");
  check(controller.isActive(), "la sesión sigue viva tras insertar");
  same(await flow.insert(EMOJI), { ok: false, reason: "no_gesture" }, "el permiso era de un solo uso");
  click();
  same(await flow.insert(EMOJI), { ok: true }, "otro clic en el panel inserta otro emoji");
}

// La vuelta al panel es diferida: solo ocurre si sigue la misma sesión y el foco sigue en el destino.
{
  const { state, controller, flow, open, click } = make();
  open();
  click();
  same(await flow.insert(EMOJI), { ok: true }, "inserta");
  state.focusId = editor.id;
  check(state.stillValid() === true, "foco en el destino y sesión viva: vuelve al panel");
  state.focusId = win(5).id;
  check(state.stillValid() === false, "el usuario se fue a otra ventana: no vuelve al panel");
  state.focusId = editor.id;
  controller.endSession("locked");
  check(state.stillValid() === false, "sesión cerrada: no vuelve al panel");
}
{
  const { state, flow, open, click } = make();
  open();
  click();
  same(await flow.insert(EMOJI), { ok: true }, "inserta");
  const firstReturn = state.stillValid;
  click();
  let release;
  state.onWait = () => new Promise((resolve) => (release = resolve));
  const second = flow.insert(EMOJI);
  state.focusId = editor.id;
  check(firstReturn() === false, "durante otra inserción la vuelta pendiente no se activa");
  release(true);
  same(await second, { ok: true }, "la segunda inserción termina");
  check(firstReturn() === false, "la vuelta de una inserción anterior queda anulada");
  check(state.stillValid() === true, "la vuelta de la última inserción sigue valiendo");
}
{
  const { state, controller, flow, open, click } = make();
  open();
  click();
  same(await flow.insert(EMOJI), { ok: true }, "inserta");
  state.focusId = editor.id;
  controller.open(editor, APP_PID);
  check(state.stillValid() === false, "otra sesión abierta: no vuelve al panel");
}

// Sin campo de texto en el método de entrada (null o sin informar) no se inserta: queda copiado.
for (const input of [null, undefined]) {
  const { state, controller, flow, open, click } = make();
  open();
  click();
  state.shell.input = input;
  same(await flow.insert(EMOJI), { ok: false, reason: "copy_only" }, `campo ${input}: solo queda copiado`);
  check(!state.calls.some((c) => c.startsWith("commit")), `campo ${input}: sin confirmar texto`);
  check(state.calls.at(-1) === "panel", `campo ${input}: el foco vuelve al panel`);
  check(controller.isActive(), `campo ${input}: la sesión sigue`);
}

// Sin sesión viva el mensaje se descarta sin tocar nada del Shell.
{
  const { state, flow, click } = make();
  click();
  same(await flow.insert(EMOJI), { ok: false, reason: "no_session" }, "sin sesión se descarta");
  same(state.calls, [], "sin sesión no se llama al Shell");
}

// Rechazos previos a tocar el foco: no cierran la sesión y no gastan el permiso salvo el propio.
for (const [label, setup, text, reason] of [
  ["logind sin vigilar", (s) => (s.login = false), EMOJI, "login_unwatched"],
  ["texto que no es emoji", () => {}, "hola", "not_emoji"],
  ["más de 36 bytes", () => {}, "😀😀😀😀😀😀😀😀😀😀", "not_emoji"],
]) {
  const { state, controller, flow, open, click } = make();
  open();
  click();
  setup(state);
  same(await flow.insert(text), { ok: false, reason }, label);
  same(state.calls, [], `${label}: no toca el Shell`);
  check(controller.isActive(), `${label}: la sesión sigue`);
  check(controller.consumePermit() === true, `${label}: el permiso sigue disponible`);
}
{
  const { state, controller, flow, open } = make();
  open();
  same(await flow.insert(EMOJI), { ok: false, reason: "no_gesture" }, "sin clic no se inserta");
  same(state.calls, [], "sin clic no toca el Shell");
  check(controller.isActive(), "sin clic la sesión sigue");
}
// El permiso exige además que el foco siga en el panel registrado.
for (const focusId of [editor.id, null]) {
  const { state, controller, flow, open, click } = make();
  open();
  click();
  state.focusId = focusId;
  same(await flow.insert(EMOJI), { ok: false, reason: "no_gesture" }, `foco en ${focusId}: sin permiso`);
  same(state.calls, [], `foco en ${focusId}: no toca el Shell`);
  check(controller.isActive(), `foco en ${focusId}: la sesión sigue`);
}
{
  const { state, flow, open, click } = make();
  open();
  click();
  state.now += 2000;
  same(await flow.insert(EMOJI), { ok: false, reason: "no_gesture" }, "un permiso de hace 2 s caducó");
}

// Topes por minuto de la sesión: la inserción 21 del minuto se rechaza.
{
  const { state, controller, flow, open, click } = make();
  open();
  for (let i = 0; i < 20; i++) {
    click();
    await flow.insert(EMOJI);
  }
  click();
  state.calls = [];
  same(await flow.insert(EMOJI), { ok: false, reason: "rate_limit" }, "la 21 del minuto se rechaza");
  same(state.calls, [], "rechazada por tope no toca el Shell");
  check(controller.isActive(), "el tope no cierra la sesión");
}

// El foco no vuelve al destino a tiempo: cierra la sesión.
{
  const { state, flow, open, click } = make({ focusArrives: false });
  open();
  click();
  same(await flow.insert(EMOJI), { ok: false, reason: "focus_timeout" }, "sin foco en el destino no se inserta");
  same(state.finished, ["target_changed"], "y la sesión termina");
  check(!state.calls.includes("panel"), "sin sesión el foco no vuelve al panel");
  check(!state.calls.some((c) => c.startsWith("commit")), "sin insertar");
}

// La sesión termina mientras se espera el foco: no se inserta.
{
  const { state, controller, flow, open, click } = make();
  open();
  click();
  state.onWait = () => (controller.endSession("locked"), true);
  same(await flow.insert(EMOJI), { ok: false, reason: "no_session" }, "sesión cerrada durante la espera");
  check(!state.calls.some((c) => c.startsWith("commit")), "sin insertar");
  check(!state.calls.includes("panel"), "sesión cerrada: el foco no vuelve al panel");
}

// canInsert con el estado real: lo no fatal solo rechaza, lo fatal cierra.
for (const [label, shell, reason, fatal] of [
  ["modal del Shell", { modalCount: 1 }, "shell_modal", false],
  ["vista de actividades", { overviewVisible: true }, "overview", false],
  ["campo de contraseña", { input: { purpose: "password", sensitive: false } }, "sensitive_field", false],
  ["campo sensible", { input: { purpose: "free_form", sensitive: true } }, "sensitive_field", false],
  ["foco en otra ventana", { focus: win(2) }, "target_changed", true],
  ["modal hijo del destino", { focus: { ...win(3), parentId: 1 } }, "modal_child", true],
  ["título cambiado", { focus: { ...editor, title: "otro" } }, "title_changed", true],
]) {
  const { state, controller, flow, open, click } = make();
  open();
  click();
  Object.assign(state.shell, shell);
  same(await flow.insert(EMOJI), { ok: false, reason }, label);
  check(!state.calls.some((c) => c.startsWith("commit")), `${label}: sin insertar`);
  check(controller.isActive() === !fatal, `${label}: la sesión ${fatal ? "termina" : "sigue"}`);
  check(!state.calls.includes("panel"), `${label}: el foco no vuelve al panel`);
  if (fatal) same(state.finished, ["target_changed"], `${label}: motivo de cierre`);
}

// Tras insertar se revalida: cualquier fallo cierra la sesión.
{
  const { state, controller, flow, open, click } = make();
  open();
  click();
  state.afterInsert = () => (state.shell.modalCount = 1);
  same(await flow.insert(EMOJI), { ok: false, reason: "shell_modal" }, "la revalidación tras insertar falla");
  check(!controller.isActive(), "y cierra la sesión aunque el fallo no sea fatal antes");
  same(state.finished, ["target_changed"], "con target_changed");
  check(!state.calls.includes("panel"), "sesión cerrada: el foco no vuelve al panel");
}

// Un fallo del Shell al insertar cierra la sesión.
{
  const { state, flow, open, click } = make();
  open();
  click();
  state.commitThrows = true;
  same(await flow.insert(EMOJI), { ok: false, reason: "insert_failed" }, "una excepción al insertar");
  same(state.finished, ["insert_failed"], "cierra la sesión con insert_failed");
  check(!state.calls.includes("panel"), "tras un fallo el foco no vuelve al panel");
}

// Si durante la espera se abre otra sesión, el fallo de la vieja no cierra la nueva.
{
  const { state, controller, flow, open, click } = make();
  open();
  click();
  state.onWait = () => {
    controller.open(win(4), APP_PID);
    return false;
  };
  same(await flow.insert(EMOJI), { ok: false, reason: "no_session" }, "la sesión que empezó ya no está");
  same(state.finished, ["reopened"], "la sesión nueva no se cierra");
  check(controller.isActive(), "la sesión nueva sigue viva");
  check(!state.calls.includes("state"), "ni se comprueba ni se inserta");
  check(!state.calls.includes("panel"), "ni se toca el foco de la sesión nueva");
}

// Deshabilitar la extensión a mitad (cierra con logout): lo que quedaba no se ejecuta.
{
  const { state, controller, flow, open, click } = make();
  open();
  click();
  let release;
  state.onWait = () => new Promise((resolve) => (release = resolve));
  const pending = flow.insert(EMOJI);
  controller.endSession("logout");
  release(true);
  same(await pending, { ok: false, reason: "no_session" }, "tras deshabilitar no sigue");
  same(state.calls, ["activate", "wait"], "nada después de la espera");
  same(state.finished, ["logout"], "solo el cierre de disable");
}

// Mientras una inserción espera el foco, otra se rechaza sin gastar su permiso.
{
  const { state, controller, flow, open, click } = make();
  open();
  click();
  let release;
  state.onWait = () => new Promise((resolve) => (release = resolve));
  const first = flow.insert(EMOJI);
  click();
  same(await flow.insert(EMOJI), { ok: false, reason: "busy" }, "una segunda inserción a la vez se rechaza");
  release(true);
  same(await first, { ok: true }, "la primera termina");
  check(controller.consumePermit() === true, "el segundo clic sigue disponible");
}

if (failures.length) {
  printerr(failures.join("\n"));
  imports.system.exit(1);
}
