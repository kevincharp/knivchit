import { placePicker } from "../lib/pickerPlacement.js";

// Corre con `gjs -m extension/tests/pickerPlacement.test.js` (no necesita bus).

const fail = (msg) => {
  printerr(`FAIL: ${msg}`);
  imports.system.exit(1);
};

const rect = (x, y, width, height) => ({ x, y, width, height });
const SIZE = { width: 320, height: 400 };
const AREA = rect(0, 32, 1920, 1048);
const POINTER = { x: 700, y: 400 };

const check = (label, input, expected) => {
  const got = placePicker({ workArea: AREA, size: SIZE, caret: null, pointer: POINTER, textFocus: true, ...input });
  if (got.x !== expected.x || got.y !== expected.y)
    fail(`${label}: obtuve ${JSON.stringify(got)}, esperaba ${JSON.stringify(expected)}`);
};

check("cursor válido: a la derecha y alineado arriba", { caret: rect(500, 300, 2, 18) }, { x: 510, y: 300 });
check("no cabe por abajo: sube hasta el borde inferior", { caret: rect(500, 900, 2, 18) }, { x: 510, y: 680 });
check("no cabe por la derecha: pasa a la izquierda del cursor", { caret: rect(1800, 300, 2, 18) }, { x: 1472, y: 300 });
check("cursor de 0×0 con foco de texto: debajo del puntero a 24 px", { caret: rect(500, 300, 0, 0) }, { x: 700, y: 424 });
check("cursor fuera del área: debajo del puntero", { caret: rect(5000, 300, 2, 18) }, { x: 700, y: 424 });
check("sin cursor: debajo del puntero", {}, { x: 700, y: 424 });
check("puntero abajo y a la derecha: encima del puntero y dentro del área", { pointer: { x: 1900, y: 1000 } }, { x: 1600, y: 576 });
check("puntero abajo: no cabe debajo, el panel termina 24 px encima", { pointer: { x: 700, y: 900 } }, { x: 700, y: 476 });
check("justo cabe debajo: se queda debajo", { pointer: { x: 700, y: 656 } }, { x: 700, y: 680 });
check("un píxel más y no cabe: pasa encima", { pointer: { x: 700, y: 657 } }, { x: 700, y: 233 });
check("no cabe ni debajo ni encima: queda arriba del área", { workArea: rect(0, 32, 1920, 300), pointer: { x: 700, y: 100 } }, { x: 700, y: 32 });
check("sin foco de texto: la posición de la ventana principal", { textFocus: false, caret: rect(500, 300, 2, 18) }, { x: 1568, y: 356 });
check("área menor que el panel: no sale por arriba ni por la izquierda", { workArea: rect(0, 32, 200, 300), caret: rect(100, 100, 2, 18) }, { x: 0, y: 32 });
check("área menor y sin foco de texto", { workArea: rect(0, 32, 200, 300), textFocus: false }, { x: 0, y: 32 });
check("área con origen desplazado", { workArea: rect(1920, 32, 1920, 1048), caret: rect(2000, 300, 2, 18) }, { x: 2010, y: 300 });
check("cursor con decimales (escala fraccionaria): coordenadas enteras", { caret: rect(217.4, 339.95, 0, 158.86) }, { x: 225, y: 340 });
check("puntero con decimales", { pointer: { x: 700.5, y: 400.4 } }, { x: 701, y: 424 });

print("PASS: placePicker coloca el panel junto al cursor, debajo del puntero (o encima si no cabe) o como la ventana principal");
