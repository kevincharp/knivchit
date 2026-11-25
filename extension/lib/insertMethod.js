// Qué campo de texto informa el método de entrada del Shell. Función pura: los enums de IBus los
// inyecta extension.js. Main.inputMethod guarda propósito y pistas ya traducidos a IBus; el nombre
// resultante es el de insertTarget.js y un valor fuera del enum es «unknown» y bloquea. El Shell
// traduce PIN, fecha y hora a FREE_FORM: de los propósitos solo PASSWORD protege, además de las pistas.
export function describeInput({ purpose, hints }, { Purpose, Hints }) {
  const name = Object.keys(Purpose).find((key) => Purpose[key] === purpose);
  const sensitive = !Number.isInteger(hints) || (hints & (Hints.PRIVATE | Hints.HIDDEN_TEXT)) !== 0;
  return { purpose: name?.toLowerCase() ?? "unknown", sensitive };
}
