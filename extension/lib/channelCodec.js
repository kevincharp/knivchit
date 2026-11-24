// Marco del canal privado con la app: longitud de 4 bytes big-endian + cuerpo UTF-8.
// Gemelo del códec de app/src-tauri/src/dbus/channel.rs. Función pura, sin gi://.

export const MAX_MESSAGE_BYTES = 4096;

export class FrameError extends Error {}

export function encodeFrame(text) {
  const body = new TextEncoder().encode(text);
  if (body.length === 0 || body.length > MAX_MESSAGE_BYTES) throw new FrameError("tamaño de mensaje inválido");
  const frame = new Uint8Array(4 + body.length);
  new DataView(frame.buffer).setUint32(0, body.length);
  frame.set(body, 4);
  return frame;
}

// Acumula bytes y devuelve los mensajes completos; ante un marco inválido lanza FrameError.
export class FrameDecoder {
  #buffer = new Uint8Array(0);

  push(bytes) {
    const merged = new Uint8Array(this.#buffer.length + bytes.length);
    merged.set(this.#buffer);
    merged.set(bytes, this.#buffer.length);
    let rest = merged;
    const messages = [];
    while (rest.length >= 4) {
      const length = new DataView(rest.buffer, rest.byteOffset).getUint32(0);
      if (length === 0 || length > MAX_MESSAGE_BYTES) throw new FrameError("tamaño de mensaje inválido");
      if (rest.length < 4 + length) break;
      try {
        messages.push(new TextDecoder("utf-8", { fatal: true }).decode(rest.subarray(4, 4 + length)));
      } catch {
        throw new FrameError("cuerpo no UTF-8");
      }
      rest = rest.subarray(4 + length);
    }
    this.#buffer = rest;
    return messages;
  }
}
