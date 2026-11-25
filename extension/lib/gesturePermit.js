// Permiso de gesto: cada inserción exige un clic reciente dentro del panel de la sesión. La extensión
// no ve los eventos de una ventana Wayland ajena, así que sondea el puntero; un clic es el paso de
// botón suelto a pulsado. Función pura con reloj inyectado en ms.
export const PERMIT_MS = 2000;

export function isInsideFrame({ x, y }, frame) {
  if (!frame) return false;
  return x >= frame.x && x < frame.x + frame.width && y >= frame.y && y < frame.y + frame.height;
}

export class GesturePermit {
  #clock;
  // Hasta ver el botón suelto se supone pulsado: un botón que ya lo estaba al abrir no es un clic.
  #pressed = true;
  #grantedAt = null;

  constructor(clock) {
    this.#clock = clock;
  }

  // Una muestra del sondeo. `allowed`: hay sesión viva con panel registrado. Devuelve si fue un
  // clic que concede permiso; mantener el botón o entrar con él pulsado no cuenta.
  sample({ pressed, inside, allowed }) {
    const click = pressed && !this.#pressed;
    this.#pressed = pressed;
    if (!click || !inside || !allowed) return false;
    this.#grantedAt = this.#clock();
    return true;
  }

  // Un solo uso: consumir lo borra, esté vigente o no.
  consume() {
    const valid = this.#grantedAt !== null && this.#clock() - this.#grantedAt < PERMIT_MS;
    this.#grantedAt = null;
    return valid;
  }

  reset() {
    this.#pressed = true;
    this.#grantedAt = null;
  }
}
