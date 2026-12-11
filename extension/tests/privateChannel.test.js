import Gio from "gi://Gio";
import GLib from "gi://GLib";
import { authorizeBusCaller, ClipboardService } from "../lib/clipboardService.js";
import { encodeFrame } from "../lib/channelCodec.js";

// Corre con `dbus-run-session -- gjs -m extension/tests/privateChannel.test.js` (bus privado).
// AttachChannel(h fd): la app entrega un extremo de un socketpair; los mensajes llegan por el fd,
// nunca por el bus. Solo se atiende si el dueño de org.knivchit.App es un ejecutable `knivchit`.

const fail = (msg) => {
  printerr(`FAIL: ${msg}`);
  imports.system.exit(1);
};
const eq = (got, want, label) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${label}: obtuve ${JSON.stringify(got)}, esperaba ${JSON.stringify(want)}`);
};
const bus = () =>
  Gio.DBusConnection.new_for_address_sync(
    GLib.getenv("DBUS_SESSION_BUS_ADDRESS"),
    Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
const loop = new GLib.MainLoop(null, false);
const pump = (ms) => {
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { loop.quit(); return GLib.SOURCE_REMOVE; });
  loop.run();
};
const IFACE = "org.knivchit.ClipboardService";
const PATH = "/org/knivchit/ClipboardService";

// El proceso de la prueba es `gjs`: el ejecutable del dueño se inyecta y se cambia por caso.
let exe = "/tmp/.mount_x/usr/bin/knivchit";
const received = [];
let closes = 0;
const closeReasons = [];
const connection = bus();
// Reloj del cubo de fichas del servicio (ms): quieto salvo que el test lo avance.
let rateNow = 0;
const service = new ClipboardService({
  rateClock: () => rateNow,
  authorize: authorizeBusCaller(connection, () => exe),
  onMessage: (text) => {
    received.push(text);
    if (text === "boom") throw new Error("fallo de prueba");
  },
  onClose: (why) => {
    closes++;
    closeReasons.push(why);
  },
});
service.export(connection, PATH);
connection.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
  new GLib.Variant("(su)", [IFACE, 0]), null, Gio.DBusCallFlags.NONE, -1, null);
const appConn = bus();
const client = bus();

// Par de sockets Unix conectados (en GJS no hay socketpair directo): [extremo app, extremo extensión].
const dir = GLib.dir_make_tmp("knivchit-channel-XXXXXX");
let seq = 0;
const socketPair = () => {
  const path = `${dir}/s${seq++}`;
  const listener = new Gio.SocketListener();
  listener.add_address(Gio.UnixSocketAddress.new(path), Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT, null);
  const app = new Gio.SocketClient().connect(Gio.UnixSocketAddress.new(path), null);
  const extension = listener.accept(null)[0];
  listener.close();
  return { app, extension };
};

// Entrega el extremo de la extensión por D-Bus (en la lista de descriptores) y devuelve la respuesta.
// `from`: conexión que llama; `count`/`handle`: descriptores en la lista y el índice declarado;
// `notSocket`: entrega un archivo temporal en vez de un socket.
const attach = ({ from = client, handle = 0, count = 1, notSocket = false } = {}) => {
  const { app, extension } = socketPair();
  const list = Gio.UnixFDList.new();
  for (let i = 0; i < count; i++) {
    if (notSocket) {
      // file_open_tmp y no GLib.open: el GJS de Ubuntu 22.04 (CI) no expone GLib.open.
      const [fd, path] = GLib.file_open_tmp(null);
      list.append(fd);
      GLib.close(fd);
      GLib.unlink(path);
    } else {
      list.append(extension.get_socket().get_fd());
    }
  }
  extension.close(null);
  let out = null;
  from.call_with_unix_fd_list(IFACE, PATH, IFACE, "AttachChannel", new GLib.Variant("(h)", [handle]), null,
    Gio.DBusCallFlags.NONE, 5000, list, null, (c, res) => {
      try { out = c.call_with_unix_fd_list_finish(res)[0]; } catch (e) { out = e; }
      loop.quit();
    });
  loop.run();
  list.steal_fds().forEach((fd) => GLib.close(fd)); // sin copias vivas el cierre se ve como EOF
  return { out, app };
};
const fdCount = () => {
  const entries = Gio.File.new_for_path("/proc/self/fd").enumerate_children("standard::name", Gio.FileQueryInfoFlags.NONE, null);
  let n = 0;
  while (entries.next_file(null)) n++;
  entries.close(null);
  return n;
};
const send = (app, ...frames) => {
  for (const f of frames) app.get_output_stream().write_all(f, null);
  pump(150);
};
// El extremo de la app ve EOF cuando la extensión cierra su lado.
const peerClosed = (app) => {
  if (!(app.get_socket().condition_check(GLib.IOCondition.IN | GLib.IOCondition.HUP))) return false;
  return app.get_input_stream().read_bytes(1, null).get_size() === 0;
};
const denied = (r, label) => {
  if (typeof r?.message !== "string" || !/AccessDenied/.test(r.message)) fail(`${label}: debía dar AccessDenied y dio ${r?.message ?? r}`);
};

// 1. Sin la app en el bus no se adjunta nada.
{
  const r = attach();
  denied(r.out, "sin app");
  eq(peerClosed(r.app), true, "un adjunto denegado cierra el descriptor que recibió");
  eq(received, [], "un adjunto denegado no entrega mensajes");
}

// El dueño del nombre llama desde OTRA conexión suya (como la app real), con ejecutable `knivchit`.
appConn.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
  new GLib.Variant("(su)", ["org.knivchit.App", 0]), null, Gio.DBusCallFlags.NONE, -1, null);

// 2. Impostor: el dueño del nombre tiene otro ejecutable (C10) -> AccessDenied, también en atajos (H3).
{
  exe = "/usr/bin/gjs";
  denied(attach().out, "dueño con otro ejecutable");
  let r = null;
  client.call(IFACE, PATH, IFACE, "GetShortcuts", null, new GLib.VariantType("(a{ss})"), Gio.DBusCallFlags.NONE, 5000, null,
    (c, res) => { try { r = c.call_finish(res); } catch (e) { r = e; } loop.quit(); });
  loop.run();
  denied(r, "GetShortcuts con dueño impostor");
  // El impostor que llegó primero llama desde la MISMA conexión que posee el nombre.
  denied(attach({ from: appConn }).out, "dueño impostor llamando desde su propia conexión");
  exe = null;
  denied(attach().out, "ejecutable ilegible");
  exe = "/tmp/.mount_x/usr/bin/knivchit (deleted)";
  denied(attach().out, "knivchit (deleted)");

  // Un llamante denegado no deja sus descriptores retenidos en el mensaje hasta el GC.
  exe = "/usr/bin/gjs";
  const before = fdCount();
  for (let i = 0; i < 30; i++) {
    const r = attach();
    denied(r.out, "denegado repetido");
    r.app.close(null);
  }
  pump(100);
  if (fdCount() - before >= 10) fail(`los adjuntos denegados retienen descriptores: ${before} -> ${fdCount()}`);
}

// 3. Dueño legítimo: los mensajes llegan por el fd, tal cual, en orden.
exe = "/tmp/.mount_x/usr/bin/knivchit";
const first = attach();
if (typeof first.out?.message === "string") fail(`adjunto legítimo: ${first.out.message}`);
send(first.app, encodeFrame("uno"), encodeFrame("😀 dos"));
eq(received, ["uno", "😀 dos"], "mensajes entregados al callback");

// 4. La comprobación se repite en CADA adjunto: si el ejecutable del dueño cambió, se deniega y el canal vigente sigue.
exe = "/usr/bin/gjs";
denied(attach().out, "reverificación en cada adjunto");
exe = "/tmp/.mount_x/usr/bin/knivchit";
send(first.app, encodeFrame("sigue vivo"));
eq(received.at(-1), "sigue vivo", "un adjunto denegado no toca el canal vigente");
eq(closes, 0, "sin cierres todavía");

// 5. Un segundo adjunto reemplaza al primero y lo cierra (avisa por onClose).
const second = attach();
if (typeof second.out?.message === "string") fail(`segundo adjunto: ${second.out.message}`);
pump(100);
eq(closes, 1, "reemplazar cierra el anterior y avisa");
eq(closeReasons, ["replaced"], "un cierre por reemplazo se distingue del cierre real");
eq(peerClosed(first.app), true, "el primer canal ve EOF");
send(second.app, encodeFrame("por el segundo"));
eq(received.at(-1), "por el segundo", "el segundo canal funciona");

// 5b. Un adjunto autorizado pero inválido no toca el canal vigente.
{
  const before = closes;
  const bad = attach({ notSocket: true });
  if (!/Failed/.test(bad.out?.message ?? "")) fail(`un fd que no es socket debía dar Failed y dio ${bad.out?.message ?? bad.out}`);
  for (const [label, opts] of [["índice distinto de 0", { handle: 1 }], ["sin descriptores", { count: 0 }], ["dos descriptores", { count: 2 }]]) {
    const r = attach(opts);
    if (!/InvalidArgs/.test(r.out?.message ?? "")) fail(`${label}: debía dar InvalidArgs y dio ${r.out?.message ?? r.out}`);
  }
  pump(100);
  eq(closes, before, "los adjuntos inválidos no cierran el canal vigente");
  // Los descriptores de un adjunto inválido se cierran, no esperan al GC.
  const fdsBefore = fdCount();
  for (let i = 0; i < 15; i++) {
    const r = attach({ count: 2 });
    r.app.close(null);
  }
  pump(100);
  if (fdCount() - fdsBefore >= 10) fail(`los adjuntos inválidos retienen descriptores: ${fdsBefore} -> ${fdCount()}`);
  send(second.app, encodeFrame("sigue el segundo"));
  eq(received.at(-1), "sigue el segundo", "el canal vigente sigue entregando");
}

// 6. Un marco mal formado cierra el canal.
for (const [label, bad] of [
  ["longitud 0", Uint8Array.of(0, 0, 0, 0)],
  ["sobre el tope", Uint8Array.of(0, 0, 0x10, 1)],
  ["no UTF-8", Uint8Array.of(0, 0, 0, 2, 0xff, 0xfe)],
]) {
  const c = attach();
  pump(100);
  const before = [received.length, closes];
  send(c.app, bad);
  pump(100);
  eq([received.length, closes], [before[0], before[1] + 1], `${label}: sin mensaje y un cierre más`);
  eq(peerClosed(c.app), true, `${label}: el par ve EOF`);
}

// 6b. Si onMessage lanza, el canal se cierra y avisa en vez de quedar colgado.
{
  const c = attach();
  pump(100);
  const before = closes;
  send(c.app, encodeFrame("boom"));
  pump(100);
  eq(closes, before + 1, "una excepción en onMessage cierra el canal");
  eq(peerClosed(c.app), true, "el par ve EOF tras la excepción");
}

// 7. Si la app cierra su extremo, el canal avisa.
{
  const c = attach();
  pump(100);
  const before = closes;
  c.app.close(null);
  pump(150);
  eq(closes, before + 1, "EOF de la app cierra el canal y avisa");
  eq(closeReasons.at(-1), "closed", "el EOF es un cierre real");
}

// 7b. Límite de ritmo: un cubo de fichas del servicio (ráfaga de 10, 2 por segundo sostenidos). Si los
// mensajes de una lectura no caben, el canal se cierra por abuso sin entregar ninguno de esa lectura.
const flood = (n) => {
  const frames = Array.from({ length: n }, () => encodeFrame("x"));
  const all = new Uint8Array(frames.reduce((sum, f) => sum + f.length, 0));
  frames.reduce((at, f) => (all.set(f, at), at + f.length), 0);
  return all;
};
const abused = (c, before, delivered, label) => {
  eq([received.length - before[0], closes - before[1]], [delivered, 1], `${label}: entregados y un cierre`);
  eq(closeReasons.at(-1), "closed", `${label}: el abuso es un cierre real`);
  eq(peerClosed(c.app), true, `${label}: el par ve EOF tras el abuso`);
};
const refill = () => (rateNow += 10_000);
for (const [label, count] of [["65 en una lectura", 65], ["11 en una lectura", 11]]) {
  refill();
  const c = attach();
  pump(100);
  const before = [received.length, closes];
  send(c.app, flood(count));
  abused(c, before, 0, label);
}
{
  refill();
  const c = attach();
  pump(100);
  const before = [received.length, closes];
  send(c.app, flood(10));
  eq([received.length, closes], [before[0] + 10, before[1]], "una ráfaga de 10 se entrega");
  c.app.close(null);
  pump(100);
}
// Muchas lecturas seguidas, una cada 250 ms (media ficha): 10 de ráfaga + 9 recargadas, la 20.ª corta.
{
  refill();
  const c = attach();
  pump(100);
  const before = [received.length, closes];
  for (let i = 0; i < 30 && closes === before[1]; i++) {
    if (i > 0) rateNow += 250;
    c.app.get_output_stream().write_all(encodeFrame("x"), null);
    pump(20);
  }
  pump(100);
  abused(c, before, 19, "muchas lecturas");
}
// Volver a adjuntar no recarga el cubo: es del servicio, no del canal.
{
  const c = attach();
  pump(100);
  const before = [received.length, closes];
  send(c.app, encodeFrame("x"));
  abused(c, before, 0, "tras volver a adjuntar");
}

// 7c. onMessage y onClose son obligatorios.
for (const missing of ["onMessage", "onClose"]) {
  const handlers = { authorize: async () => ({ ok: true, reason: "" }), onMessage: () => {}, onClose: () => {} };
  delete handlers[missing];
  let threw = false;
  try {
    new ClipboardService(handlers);
  } catch {
    threw = true;
  }
  eq(threw, true, `sin ${missing} el servicio no se construye`);
}

// 8. Abrir y cerrar canales legítimos no acumula descriptores en la extensión.
{
  const before = fdCount();
  for (let i = 0; i < 15; i++) {
    const c = attach();
    pump(60);
    c.app.close(null);
    pump(60);
  }
  if (fdCount() - before >= 10) fail(`los canales cerrados retienen descriptores: ${before} -> ${fdCount()}`);
}

// 9. Quitar el servicio cierra el canal abierto.
{
  const c = attach();
  pump(100);
  const before = closes;
  service.unexport();
  pump(100);
  eq(closes, before + 1, "unexport cierra el canal y avisa");
  eq(closeReasons.at(-1), "closed", "unexport es un cierre real");
  eq(peerClosed(c.app), true, "el par ve EOF tras unexport");
}

GLib.spawn_command_line_sync(`rm -rf ${dir}`);
