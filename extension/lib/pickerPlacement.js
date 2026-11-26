// Dónde colocar el panel flotante. Función pura, sin gi://Shell ni gi://Meta:
// extension.js pasa el área de trabajo, el cursor de texto y el puntero, y
// aplica el { x, y } que devuelve esto.
import { placeMainWindow } from "./windowPlacement.js";

const GAP = 8;
// Sin cursor de texto el panel va bajo el puntero, lo bastante lejos para no tapar el campo.
const POINTER_GAP = 24;

const contains = (area, x, y) =>
  x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height;

// Un cursor de 0×0 o fuera del área es una lectura inútil del método de entrada.
const isUsableCaret = (caret, workArea) =>
  caret !== null && (caret.width > 0 || caret.height > 0) && contains(workArea, caret.x, caret.y);

/**
 * Con foco de texto el panel va a la derecha del cursor, alineado arriba; si no
 * cabe sube o pasa a la izquierda. Si el cursor no sirve va debajo del puntero y,
 * si no cabe, encima.
 * Sin foco de texto queda donde la ventana principal. Nunca sale por arriba ni
 * por la izquierda del área, aunque el panel no quepa.
 *
 * workArea, size, caret: { x, y, width, height } (size sin x, y); pointer: { x, y };
 * caret puede ser null. Devuelve { x, y } enteros.
 */
export function placePicker({ workArea, size, caret, pointer, textFocus }) {
  let x;
  let y;
  if (!textFocus) {
    const main = placeMainWindow(workArea, size);
    x = main ? main.x : workArea.x;
    y = main ? main.y : workArea.y;
  } else if (isUsableCaret(caret, workArea)) {
    x = caret.x + caret.width + GAP;
    y = caret.y;
    if (x + size.width > workArea.x + workArea.width) x = caret.x - GAP - size.width;
  } else {
    x = pointer.x;
    y = pointer.y + POINTER_GAP;
    if (y + size.height > workArea.y + workArea.height) y = pointer.y - POINTER_GAP - size.height;
  }
  y = Math.min(y, workArea.y + workArea.height - size.height);
  x = Math.min(x, workArea.x + workArea.width - size.width);
  // El cursor de texto llega con decimales con escala fraccionaria.
  return {
    x: Math.round(Math.max(x, workArea.x)),
    y: Math.round(Math.max(y, workArea.y)),
  };
}
