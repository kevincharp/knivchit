import { describeInput } from "../lib/insertMethod.js";
import { canInsert } from "../lib/insertTarget.js";

// Corre con `gjs -m extension/tests/insertMethod.test.js`. Los enums son copia de IBus.InputPurpose e
// IBus.InputHints, inyectados como en extension.js; solo los propósitos que Main.inputMethod de GNOME
// Shell 51 guarda (PIN, fecha y hora los traduce a FREE_FORM).

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

const Purpose = { FREE_FORM: 0, ALPHA: 1, DIGITS: 2, NUMBER: 3, PHONE: 4, URL: 5, EMAIL: 6, NAME: 7, PASSWORD: 8, TERMINAL: 10 };
const Hints = { NONE: 0, SPELLCHECK: 1, WORD_COMPLETION: 4, PRIVATE: 2048, HIDDEN_TEXT: 4096 };
const ibus = { Purpose, Hints };

// Propósito del campo -> nombre de insertTarget.js; lo desconocido bloquea.
for (const [purpose, hints, want] of [
  [Purpose.FREE_FORM, Hints.NONE, { purpose: "free_form", sensitive: false }],
  [Purpose.ALPHA, Hints.SPELLCHECK, { purpose: "alpha", sensitive: false }],
  [Purpose.DIGITS, 0, { purpose: "digits", sensitive: false }],
  [Purpose.NUMBER, 0, { purpose: "number", sensitive: false }],
  [Purpose.PHONE, 0, { purpose: "phone", sensitive: false }],
  [Purpose.URL, 0, { purpose: "url", sensitive: false }],
  [Purpose.EMAIL, 0, { purpose: "email", sensitive: false }],
  [Purpose.NAME, 0, { purpose: "name", sensitive: false }],
  [Purpose.TERMINAL, 0, { purpose: "terminal", sensitive: false }],
  [Purpose.PASSWORD, 0, { purpose: "password", sensitive: false }],
  [99, 0, { purpose: "unknown", sensitive: false }],
  [undefined, 0, { purpose: "unknown", sensitive: false }],
  [Purpose.FREE_FORM, Hints.PRIVATE, { purpose: "free_form", sensitive: true }],
  [Purpose.FREE_FORM, Hints.HIDDEN_TEXT | Hints.SPELLCHECK, { purpose: "free_form", sensitive: true }],
  [Purpose.FREE_FORM, undefined, { purpose: "free_form", sensitive: true }],
]) {
  const got = describeInput({ purpose, hints }, ibus);
  check(JSON.stringify(got) === JSON.stringify(want), `propósito ${purpose}, pistas ${hints}: ${JSON.stringify(got)}`);
}

// Encadenado con canInsert: solo los propósitos seguros y sin pistas sensibles dejan insertar.
const target = { id: 1, pid: 100, title: "Editor", parentId: null };
const allowed = (purpose, hints = 0) =>
  canInsert({ target, focus: target, modalCount: 0, overviewVisible: false, input: describeInput({ purpose, hints }, ibus) }).ok;
check(allowed(Purpose.FREE_FORM) && allowed(Purpose.TERMINAL) && allowed(Purpose.URL), "texto libre, terminal y URL se pueden rellenar");
for (const [label, purpose, hints] of [
  ["contraseña", Purpose.PASSWORD, 0],
  ["desconocido", 99, 0],
  ["privado", Purpose.FREE_FORM, Hints.PRIVATE],
  ["texto oculto", Purpose.FREE_FORM, Hints.HIDDEN_TEXT],
]) {
  check(!allowed(purpose, hints), `${label}: bloquea`);
}

if (failures.length) {
  printerr(failures.join("\n"));
  imports.system.exit(1);
}
