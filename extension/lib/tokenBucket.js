// Cubo de fichas: admite una ráfaga corta (`capacity`) y luego solo `perSecond` sostenidas.
// Función pura con reloj inyectado en ms; un reloj que retrocede no recarga.
export class TokenBucket {
  #capacity;
  #perMs;
  #clock;
  #tokens;
  #last;

  constructor({ capacity, perSecond, clock }) {
    this.#capacity = capacity;
    this.#perMs = perSecond / 1000;
    this.#clock = clock;
    this.#tokens = capacity;
    this.#last = clock();
  }

  // Gasta `count` fichas si las hay todas; si no, no gasta ninguna.
  take(count = 1) {
    const now = this.#clock();
    const elapsed = Math.max(0, now - this.#last);
    this.#last = Math.max(this.#last, now);
    this.#tokens = Math.min(this.#capacity, this.#tokens + elapsed * this.#perMs);
    if (this.#tokens < count) return false;
    this.#tokens -= count;
    return true;
  }
}
