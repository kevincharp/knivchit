// Sesión de inserción de texto: la lleva la extensión, nunca la app (un webview
// comprometido o una app colgada no pueden mantenerla viva). Función pura con dos relojes
// inyectados: `clock` (de pared) cuenta la suspensión pero puede retroceder; `monotonic` nunca
// retrocede pero no cuenta la suspensión. El tiempo transcurrido es el mayor de los dos deltas, y
// si el de pared queda por debajo de la última actividad la sesión se cierra (clock_back).
const IDLE_MS = 120_000;
const CEILING_MS = 900_000;
const RATE_WINDOW_MS = 60_000;
const MAX_INSERTS_PER_WINDOW = 20;
const MAX_BYTES_PER_WINDOW = 16 * 1024;

export const END_REASONS = [
  "panel_closed",
  "panel_missing",
  "locked",
  "suspend",
  "logout",
  "channel_closed",
  "owner_changed",
  "idle",
  "ceiling",
  "reopened",
  "clock_back",
  "target_changed",
  "target_closed",
  "insert_failed",
];

export class InsertSession {
  #clock;
  #monotonic;
  #onEnd;
  #active = false;
  #openedAt = null;
  #lastActivity = null;
  #recent = [];

  constructor({ clock, monotonic, onEnd }) {
    this.#clock = clock;
    this.#monotonic = monotonic;
    this.#onEnd = onEnd;
  }

  #stamp() {
    return { real: this.#clock(), mono: this.#monotonic() };
  }

  #elapsedSince(since, now) {
    return Math.max(now.real - since.real, now.mono - since.mono);
  }

  open() {
    if (this.isActive()) this.end("reopened");
    this.#active = true;
    this.#openedAt = this.#lastActivity = this.#stamp();
    this.#recent = [];
  }

  // Comprueba los dos plazos y cierra la sesión vencida; el techo gana a la inactividad.
  isActive() {
    if (!this.#active) return false;
    const now = this.#stamp();
    if (now.real < this.#lastActivity.real) this.end("clock_back");
    else if (this.#elapsedSince(this.#openedAt, now) >= CEILING_MS) this.end("ceiling");
    else if (this.#elapsedSince(this.#lastActivity, now) >= IDLE_MS) this.end("idle");
    return this.#active;
  }

  touch() {
    if (!this.isActive()) return false;
    this.#lastActivity = this.#stamp();
    return true;
  }

  tryInsert(bytes) {
    if (!this.isActive()) return { ok: false, reason: "no_session" };
    if (!Number.isInteger(bytes) || bytes < 0) return { ok: false, reason: "invalid_bytes" };
    const now = this.#monotonic();
    this.#recent = this.#recent.filter((entry) => now - entry.at < RATE_WINDOW_MS);
    if (this.#recent.length >= MAX_INSERTS_PER_WINDOW) return { ok: false, reason: "rate_limit" };
    const used = this.#recent.reduce((sum, entry) => sum + entry.bytes, 0);
    if (used + bytes > MAX_BYTES_PER_WINDOW) return { ok: false, reason: "byte_limit" };
    this.#recent.push({ at: now, bytes });
    this.#lastActivity = this.#stamp();
    return { ok: true };
  }

  end(reason) {
    if (!this.#active) return;
    this.#active = false;
    this.#recent = [];
    this.#onEnd(reason);
  }
}
