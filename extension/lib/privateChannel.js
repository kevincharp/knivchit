import Gio from "gi://Gio";
import GLib from "gi://GLib";
import { FrameDecoder, MAX_MESSAGE_BYTES } from "./channelCodec.js";

// Marcos de 1 byte caben cientos por lectura y cada mensaje ejecuta lógica en el Shell:
// por encima de este tope en una sola lectura el canal se cierra por abuso.
export const MAX_MESSAGES_PER_READ = 64;

// Extremo de la extensión del canal privado con la app: lee mensajes enmarcados del fd y los
// entrega a `onMessage(texto)`. Cualquier EOF, error o marco inválido cierra el canal; `onClose()`
// se llama una sola vez. Solo lee: la extensión no devuelve nada por aquí.
export class PrivateChannel {
  constructor(fd, { onMessage, onClose }) {
    // Gio.Socket (no Gio.UnixInputStream, en transición a GioUnix) y cerrar la conexión cierra el fd.
    // Si el fd no es un socket, new_from_fd lanza y el propio Gio.Socket lo cierra al descartarse:
    // cerrarlo aquí también sería un doble cierre.
    this._connection = Gio.Socket.new_from_fd(fd).connection_factory_create_connection();
    this._stream = this._connection.get_input_stream();
    this._cancellable = new Gio.Cancellable();
    this._decoder = new FrameDecoder();
    this._onMessage = onMessage;
    this._onClose = onClose;
    this._closed = false;
    this._read();
  }

  _read() {
    this._stream.read_bytes_async(4 + MAX_MESSAGE_BYTES, GLib.PRIORITY_DEFAULT, this._cancellable, (stream, res) => {
      let messages;
      try {
        const bytes = stream.read_bytes_finish(res);
        if (bytes.get_size() === 0) return this.close();
        messages = this._decoder.push(bytes.toArray());
        if (messages.length > MAX_MESSAGES_PER_READ) return this.close();
      } catch {
        return this.close();
      }
      for (const text of messages) {
        if (this._closed) return;
        try {
          this._onMessage(text);
        } catch {
          console.error("Knivchit: falló la entrega de un mensaje del canal; se cierra");
          return this.close();
        }
      }
      if (!this._closed) this._read();
    });
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    this._cancellable.cancel();
    this._connection.close_async(GLib.PRIORITY_DEFAULT, null, null);
    this._onClose();
  }
}
