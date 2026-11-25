import { fixTarget, trackFocus } from "./insertTarget.js";
import { InsertSession } from "./insertSession.js";

// Plazo para que el panel de la sesión exista: sin él nadie avisaría de su cierre.
const PANEL_WAIT_MS = 5000;

// Reúne la sesión, el destino y el dueño de la app en un solo punto de cierre. Sin gi://Shell ni
// Main: extension.js solo traduce señales del Shell a estas llamadas. `focus` es siempre la
// descripción de ventana de insertTarget.js, nunca el Meta.Window.
export class InsertController {
  #session;
  #closePicker;
  #onFinish;
  #target = null;
  #appPid = null;
  #panel = null;
  #clock;
  #monotonic;
  #openedAt = null;

  constructor({ clock, monotonic, closePicker, onFinish }) {
    this.#clock = clock;
    this.#monotonic = monotonic;
    this.#closePicker = closePicker;
    this.#onFinish = onFinish;
    this.#session = new InsertSession({ clock, monotonic, onEnd: (reason) => this.#finish(reason) });
  }

  // Solo la llama el atajo del panel. Sin destino válido (foco en Knivchit, sin ventana o sin la
  // app en el bus) no hay sesión y el panel solo copia; la sesión anterior, si la había, se cierra.
  // `panelId` es el panel que ya está visible (SwitchTab no crea ventana nueva), si lo hay.
  open(focus, appPid, panelId = null) {
    this.#session.end("reopened");
    const target = fixTarget(focus, appPid);
    if (!target) return false;
    this.#target = target;
    this.#appPid = appPid;
    this.#panel = panelId;
    this.#openedAt = { real: this.#clock(), mono: this.#monotonic() };
    this.#session.open();
    return true;
  }

  // El panel de la sesión es la ventana que aparece tras abrirla: se asocia a esta sesión y no a
  // una anterior que aún se esté cerrando. Solo el primero cuenta.
  registerPanel(id) {
    if (this.#target && this.#panel === null) this.#panel = id;
  }

  // Solo cuenta el cierre del panel de ESTA sesión: el aviso tardío de uno anterior se ignora.
  panelClosed(id) {
    if (this.#target && id === this.#panel) this.#session.end("panel_closed");
  }

  // El destino se fija una vez: un foco fuera del destino y del panel cierra la sesión.
  trackFocus(focus) {
    if (!this.#target) return;
    const verdict = trackFocus(this.#target, focus, this.#panel);
    if (verdict.fatal) this.#session.end(verdict.reason);
    else if (focus) this.#session.touch();
  }

  trackAppOwner(pid) {
    if (this.#target && pid !== this.#appPid) this.#session.end("owner_changed");
  }

  // Comprueba inactividad, techo y reloj; lo llama un temporizador mientras haya sesión.
  tick() {
    if (this.#session.isActive() && this.#panel === null && this.#sinceOpen() >= PANEL_WAIT_MS) this.#session.end("panel_missing");
  }

  #sinceOpen() {
    return Math.max(this.#clock() - this.#openedAt.real, this.#monotonic() - this.#openedAt.mono);
  }

  endSession(reason) {
    this.#session.end(reason);
  }

  // Único camino de cierre: sea cual sea el motivo, limpia destino y dueño, cierra el panel y avisa.
  // Reabrir no cierra el panel: es el que el atajo acaba de pedir.
  #finish(reason) {
    this.#target = null;
    this.#appPid = null;
    this.#panel = null;
    if (reason !== "reopened") this.#closePicker();
    this.#onFinish(reason);
  }
}
