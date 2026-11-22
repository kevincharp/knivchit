// Qué monitor elige la extensión para abrir Knivchit. Función pura, sin Shell/Meta:
// el puntero y los monitores van en coordenadas lógicas globales de Mutter.

const contains = (monitor, { x, y }) =>
  x >= monitor.x && x < monitor.x + monitor.width && y >= monitor.y && y < monitor.y + monitor.height;

/**
 * Índice del monitor bajo el puntero; si no hay puntero o cae fuera de todos, el de la
 * ventana con foco; si tampoco, el primario. La contención es semiabierta: el borde derecho
 * o inferior de un monitor pertenece al vecino.
 */
export function pickMonitorIndex({ monitors, pointer, focusIndex, primaryIndex }) {
  if (pointer) {
    const index = monitors.findIndex((monitor) => contains(monitor, pointer));
    if (index >= 0) return index;
  }
  return monitors[focusIndex] ? focusIndex : primaryIndex;
}
