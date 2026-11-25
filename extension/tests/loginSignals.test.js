import Gio from "gi://Gio";
import GLib from "gi://GLib";
import { LOGIN_NAME, watchLoginManager } from "../lib/loginSignals.js";

// Corre con `dbus-run-session -- gjs -m extension/tests/loginSignals.test.js` (bus privado que
// hace de bus del sistema): PrepareForSleep y PrepareForShutdown de org.freedesktop.login1.Manager.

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

const login = bus();
login.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
  new GLib.Variant("(su)", [LOGIN_NAME, 0]), null, Gio.DBusCallFlags.NONE, -1, null);
const emit = (conn, name, active, iface = "org.freedesktop.login1.Manager", path = "/org/freedesktop/login1") =>
  conn.emit_signal(null, path, iface, name, new GLib.Variant("(b)", [active]));

const reasons = [];
const watcher = bus();
const unwatch = watchLoginManager(watcher, (reason) => reasons.push(reason), LOGIN_NAME);
pump(200); // la regla de coincidencia (AddMatch) se instala de forma asíncrona

emit(login, "PrepareForSleep", true);
pump(100);
eq(reasons, ["suspend"], "PrepareForSleep(true) cierra por suspend");
emit(login, "PrepareForSleep", false);
pump(100);
eq(reasons, ["suspend"], "PrepareForSleep(false) (al despertar) no cierra");
emit(login, "PrepareForShutdown", true);
pump(100);
eq(reasons, ["suspend", "logout"], "PrepareForShutdown(true) cierra por logout");
emit(login, "PrepareForShutdown", false);
pump(100);
eq(reasons, ["suspend", "logout"], "PrepareForShutdown(false) (apagado cancelado) no cierra");

// Una señal igual de otro proceso (no el dueño de login1) no cuenta.
const stranger = bus();
emit(stranger, "PrepareForSleep", true);
pump(100);
eq(reasons, ["suspend", "logout"], "otro emisor no cierra");

unwatch();
emit(login, "PrepareForSleep", true);
pump(100);
eq(reasons, ["suspend", "logout"], "tras dejar de vigilar no llega nada");

print("PASS: loginSignals traduce PrepareForSleep/PrepareForShutdown a motivos de cierre");
