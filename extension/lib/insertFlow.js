import { checkInsertable } from "./insertFilter.js";
import { canInsert, verifyAfterInsert } from "./insertTarget.js";

const encoder = new TextEncoder();

// Orden de una inserción pedida por el canal. Pura: el Shell llega inyectado. Lo previo a tocar el
// foco solo rechaza; desde que se devuelve el foco al destino, lo que indica que el destino ya no es
// el fijado (o un fallo del Shell) cierra la sesión. El texto nunca se registra.
export class InsertFlow {
  #deps;
  #busy = false;
  #insertions = 0;

  // `session`: InsertController. `focusedWindowId()` da el id de la ventana con foco;
  // `waitForTargetFocus()` resuelve si el foco llegó al destino a tiempo; `readState()` da foco,
  // modales, vista de actividades y campo de texto (`input` null si no hay foco de texto);
  // `returnToPanel(stillValid)` devuelve el foco al panel un poco después, si `stillValid()` sigue siendo cierto.
  constructor(deps) {
    this.#deps = deps;
  }

  async insert(text) {
    const { session, loginWatched, focusedWindowId } = this.#deps;
    if (!session.isActive()) return reject("no_session");
    // Sin logind vigilado una suspensión o un apagado no cerrarían la sesión.
    if (!loginWatched()) return reject("login_unwatched");
    if (this.#busy) return reject("busy");
    if (!checkInsertable(text).ok) return reject("not_emoji");
    // El clic cuenta si el panel registrado sigue con el foco: lo que pasó después no lo pidió el usuario.
    const permitted = session.consumePermit();
    if (!permitted || focusedWindowId() !== session.panelId) return reject("no_gesture");
    const quota = session.tryInsert(encoder.encode(text).length);
    if (!quota.ok) return reject(quota.reason);
    this.#busy = true;
    const generation = session.generation;
    const insertion = ++this.#insertions;
    let outcome;
    try {
      outcome = await this.#deliver(text, generation);
    } catch {
      this.#end("insert_failed", generation);
      outcome = reject("insert_failed");
    } finally {
      this.#busy = false;
    }
    // Tras insertar (o quedar copiado) el panel recupera el foco para seguir eligiendo; tras un rechazo, no:
    // puede haber un modal del Shell o la vista de actividades.
    if (outcome.ok || outcome.reason === "copy_only") this.#deps.returnToPanel(() => this.#canReturn(generation, insertion));
    return outcome;
  }

  // Una inserción posterior anula la vuelta pendiente: su propio cambio de foco no debe interrumpirse.
  #canReturn(generation, insertion) {
    const { session, focusedWindowId } = this.#deps;
    if (insertion !== this.#insertions || this.#busy) return false;
    return this.#sameSession(generation) && focusedWindowId() === session.target?.id;
  }

  async #deliver(text, generation) {
    const { session, activateTarget, waitForTargetFocus, readState, commit } = this.#deps;
    activateTarget();
    const arrived = await waitForTargetFocus();
    // Tras la espera solo sigue la misma sesión: cerrada o sustituida, nada más se ejecuta.
    if (!this.#sameSession(generation)) return reject("no_session");
    if (!arrived) return this.#end("target_changed", generation, "focus_timeout");
    const state = readState();
    const verdict = canInsert({ target: session.target, ...state });
    if (!verdict.ok) return verdict.fatal ? this.#end("target_changed", generation, verdict.reason) : reject(verdict.reason);
    if (state.input == null) return reject("copy_only");
    commit(text);
    const after = verifyAfterInsert({ target: session.target, ...readState() });
    return after.ok ? { ok: true } : this.#end("target_changed", generation, after.reason);
  }

  #sameSession(generation) {
    const { session } = this.#deps;
    return session.generation === generation && session.isActive();
  }

  #end(endReason, generation, reason = endReason) {
    if (this.#sameSession(generation)) this.#deps.session.endSession(endReason);
    return reject(reason);
  }
}

function reject(reason) {
  return { ok: false, reason };
}
