import { FrameDecoder, FrameError, MAX_MESSAGE_BYTES, encodeFrame } from "../lib/channelCodec.js";

// Corre con `gjs -m extension/tests/channelCodec.test.js`.

const fail = (msg) => {
  printerr(`FAIL: ${msg}`);
  imports.system.exit(1);
};
const eq = (got, want, label) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${label}: obtuve ${JSON.stringify(got)}, esperaba ${JSON.stringify(want)}`);
};
const throwsFrameError = (fn, label) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FrameError) return;
    fail(`${label}: lanzó ${e}, esperaba FrameError`);
  }
  fail(`${label}: debía lanzar FrameError`);
};
const header = (len) => new Uint8Array([(len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255]);
const concat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));

eq(MAX_MESSAGE_BYTES, 4096, "tope de 4 KiB");

// Formato: 4 bytes big-endian de longitud + cuerpo UTF-8.
eq([...encodeFrame("hola")], [0, 0, 0, 4, 104, 111, 108, 97], "marco de «hola»");
eq([...encodeFrame("é")], [0, 0, 0, 2, 0xc3, 0xa9], "la longitud cuenta bytes, no caracteres");

// Ida y vuelta, incluido un mensaje en el tope exacto.
const full = "a".repeat(MAX_MESSAGE_BYTES);
eq(new FrameDecoder().push(encodeFrame("😀 ñ")), ["😀 ñ"], "ida y vuelta");
eq(new FrameDecoder().push(encodeFrame(full)), [full], "mensaje de exactamente 4096 bytes");

// Varios mensajes en un bloque y un mensaje partido en trozos.
{
  const d = new FrameDecoder();
  eq(d.push(concat(encodeFrame("uno"), encodeFrame("dos"))), ["uno", "dos"], "dos mensajes juntos");
  const bytes = encodeFrame("fragmentado");
  const out = [];
  for (const b of bytes) out.push(...d.push(Uint8Array.of(b)));
  eq(out, ["fragmentado"], "byte a byte");
}

// Rechazos: el decodificador lanza y el canal se cierra.
throwsFrameError(() => new FrameDecoder().push(header(0)), "longitud 0");
throwsFrameError(() => new FrameDecoder().push(header(MAX_MESSAGE_BYTES + 1)), "longitud sobre el tope sin esperar el cuerpo");
throwsFrameError(() => new FrameDecoder().push(header(0xffffffff)), "longitud enorme");
throwsFrameError(() => new FrameDecoder().push(concat(header(2), Uint8Array.of(0xff, 0xfe))), "cuerpo no UTF-8");
throwsFrameError(() => encodeFrame(""), "no se codifica el vacío");
throwsFrameError(() => encodeFrame("a".repeat(MAX_MESSAGE_BYTES + 1)), "no se codifica sobre el tope");
