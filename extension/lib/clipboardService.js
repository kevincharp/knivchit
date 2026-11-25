import Gio from "gi://Gio";
import GLib from "gi://GLib";
import { isAppExecutable } from "./appExecutable.js";
import { APP_BUS_NAME, authorizeCaller } from "./callerAuth.js";
import { PrivateChannel } from "./privateChannel.js";
import { TokenBucket } from "./tokenBucket.js";

const BURST_MESSAGES = 10;
const SUSTAINED_PER_SECOND = 2;

// Lógica pura del servicio D-Bus de la extensión (atajos de teclado e icono
// de la barra). NUNCA importa gi://Shell, gi://Meta
// ni Main — eso es lo que permite testear este archivo con `gjs -m` a secas,
// fuera del proceso real de GNOME Shell. El contrato D-Bus está resumido en extension/README.md.

const IFACE_XML = `
<node>
  <interface name="org.knivchit.ClipboardService">
    <method name="GetShortcuts">
      <arg type="a{ss}" direction="out" name="shortcuts"/>
    </method>
    <method name="SetShortcut">
      <arg type="s" direction="in" name="action"/>
      <arg type="s" direction="in" name="accel"/>
      <arg type="b" direction="out" name="ok"/>
      <arg type="s" direction="out" name="error"/>
    </method>
    <method name="CheckConflicts">
      <arg type="s" direction="in" name="accel"/>
      <arg type="as" direction="out" name="conflicts"/>
    </method>
    <method name="GetPanelIcon">
      <arg type="b" direction="out" name="enabled"/>
    </method>
    <method name="SetPanelIcon">
      <arg type="b" direction="in" name="enabled"/>
      <arg type="b" direction="out" name="ok"/>
      <arg type="s" direction="out" name="error"/>
    </method>
    <method name="AttachChannel">
      <arg type="h" direction="in" name="fd"/>
    </method>
    <method name="RecordShortcut">
      <arg type="s" direction="out" name="accel"/>
      <arg type="s" direction="out" name="status"/>
    </method>
  </interface>
</node>`;

export class ClipboardService {
  // `shortcuts`: el ShortcutManager de lib/shortcuts.js y `recorder`: el
  // ShortcutRecorder de lib/shortcutRecorder.js (los crea extension.js, que es
  // quien conoce el GSettings y el Shell).
  // `authorize(sender) -> Promise<{ok, reason}>`: ver authorizeBusCaller.
  // `onMessage(texto)` y `onClose(motivo)`: mensajes y cierre del canal privado con la app;
  // `motivo` es "replaced" (lo sustituyó un adjunto nuevo) o "closed" (cierre real).
  // `rateClock`: reloj en ms del límite de ritmo (monotónico; los tests lo sustituyen).
  constructor({ shortcuts = null, recorder = null, panelIcon = null, authorize, onMessage, onClose, rateClock = () => GLib.get_monotonic_time() / 1000 }) {
    if (typeof authorize !== "function") throw new Error("ClipboardService necesita authorize()");
    if (typeof onMessage !== "function" || typeof onClose !== "function") throw new Error("ClipboardService necesita onMessage() y onClose()");
    this._authorize = authorize;
    this._shortcuts = shortcuts;
    this._recorder = recorder;
    this._panelIcon = panelIcon;
    this._onMessage = onMessage;
    this._onClose = onClose;
    this._channel = null;
    // Uno para el servicio: volver a adjuntar no recarga las fichas. Ráfaga corta y ritmo bajo
    // porque cada mensaje es un clic del usuario.
    this._bucket = new TokenBucket({ capacity: BURST_MESSAGES, perSecond: SUSTAINED_PER_SECOND, clock: rateClock });
    this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(IFACE_XML, this);
  }

  export(connection, objectPath) {
    this._dbusImpl.export(connection, objectPath);
  }

  unexport() {
    this._channel?.close();
    this._dbusImpl.unexport();
  }

  // Los cuatro métodos de atajos solo los atiende al dueño de org.knivchit.App
  // (callerAuth.js). Cualquier otro recibe AccessDenied: no puede reasignar
  // atajos ni tomar el grab modal del Shell.
  // `release` libera lo que el mensaje trae (descriptores) si la llamada se deniega o falla antes de `run`.
  _guarded(invocation, run, release = () => {}) {
    const fail = (e) => invocation.return_dbus_error("org.freedesktop.DBus.Error.Failed", `Knivchit: ${e.message ?? e}`);
    this._authorize(invocation.get_sender()).then(
      ({ ok, reason }) => {
        if (!ok) {
          release();
          invocation.return_dbus_error("org.freedesktop.DBus.Error.AccessDenied", `Knivchit: ${reason}`);
          return;
        }
        try {
          run();
        } catch (e) {
          fail(e);
        }
      },
      (e) => {
        release();
        fail(e);
      },
    );
  }

  // Acción -> acelerador GTK ("" si no hay ninguno asignado).
  GetShortcutsAsync(_params, invocation) {
    this._guarded(invocation, () =>
      invocation.return_value(new GLib.Variant("(a{ss})", [this._shortcuts?.getShortcuts() ?? {}])),
    );
  }

  // [ok, error]: la validación falla con ok=false y un motivo legible, no con
  // un error D-Bus. Un acelerador vacío quita el atajo.
  SetShortcutAsync([action, accel], invocation) {
    this._guarded(invocation, () => {
      const result = this._shortcuts?.setShortcut(action, accel) ?? [false, "Los atajos no están disponibles."];
      invocation.return_value(new GLib.Variant("(bs)", result));
    });
  }

  // Descripciones legibles de los atajos del sistema que chocan con `accel`.
  CheckConflictsAsync([accel], invocation) {
    this._guarded(invocation, () =>
      invocation.return_value(new GLib.Variant("(as)", [this._shortcuts?.checkConflicts(accel) ?? []])),
    );
  }

  // Icono opcional de la barra superior (lib/panelIcon.js): consulta y cambio, con
  // la misma autenticación que los atajos. Sin controlador devuelve «no disponible».
  GetPanelIconAsync(_params, invocation) {
    this._guarded(invocation, () =>
      invocation.return_value(new GLib.Variant("(b)", [this._panelIcon?.isEnabled() ?? false])),
    );
  }

  SetPanelIconAsync([enabled], invocation) {
    this._guarded(invocation, () => {
      const result = this._panelIcon?.setEnabled(enabled) ?? [false, "El icono de la barra superior no está disponible."];
      invocation.return_value(new GLib.Variant("(bs)", result));
    });
  }

  // La app entrega un extremo de un socketpair en la lista de descriptores del mensaje (`h` es su
  // índice). Texto y órdenes viajan por ese fd, no por el bus. Un adjunto nuevo cierra el anterior.
  AttachChannelAsync([handle], invocation) {
    // Los descriptores se sacan del mensaje ya: un llamante denegado no debe dejárselos retenidos
    // hasta el GC del Shell, y una copia viva impediría ver el EOF al cerrar el canal.
    const fds = invocation.get_message().get_unix_fd_list()?.steal_fds() ?? [];
    const release = () => fds.forEach((fd) => GLib.close(fd));
    this._guarded(
      invocation,
      () => {
        if (fds.length !== 1 || handle !== 0) {
          release();
          invocation.return_dbus_error("org.freedesktop.DBus.Error.InvalidArgs", "Knivchit: se esperaba un solo descriptor");
          return;
        }
        // El canal nuevo se crea antes de cerrar el vigente: si el fd no sirve, el vigente sigue.
        const channel = new PrivateChannel(fds[0], {
          onMessage: this._onMessage,
          onClose: () => this._onClose(this._channel === channel ? "closed" : "replaced"),
          bucket: this._bucket,
        });
        const previous = this._channel;
        this._channel = channel;
        previous?.close();
        invocation.return_value(new GLib.Variant("()", []));
      },
      release,
    );
  }

  // Graba UNA combinación con el teclado capturado por el Shell y la devuelve
  // como (accel, status); respuesta asíncrona. Si quien llama desaparece del
  // bus a mitad, se aborta la grabación para liberar el grab.
  RecordShortcutAsync(_params, invocation) {
    this._guarded(invocation, () => {
      if (!this._recorder) {
        invocation.return_value(new GLib.Variant("(ss)", ["", "unavailable"]));
        return;
      }
      const watch = Gio.bus_watch_name_on_connection(
        invocation.get_connection(),
        invocation.get_sender(),
        Gio.BusNameWatcherFlags.NONE,
        null,
        () => this._recorder.abort(),
      );
      this._recorder.begin((accel, status) => {
        Gio.bus_unwatch_name(watch);
        invocation.return_value(new GLib.Variant("(ss)", [accel, status]));
      });
    });
  }
}

// El daemon contesta GetConnectionCredentials con un pidfd (ProcessFD) que no se usa: se cierra al
// llegar, para no dejar un descriptor abierto por llamada hasta el GC (cualquier proceso podría
// provocar llamadas de autorización).
function callBus(connection, method, params, replyType, timeoutMs, done) {
  connection.call_with_unix_fd_list(
    "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", method, params,
    new GLib.VariantType(replyType), Gio.DBusCallFlags.NONE, timeoutMs, null, null,
    (c, res) => {
      let reply = null;
      let error = null;
      try {
        let fds;
        [reply, fds] = c.call_with_unix_fd_list_finish(res);
        fds?.steal_fds().forEach((fd) => GLib.close(fd));
      } catch (e) {
        error = e;
      }
      done(error, reply);
    },
  );
}

// Autorizador real: consulta al bus (GetNameOwner / GetConnectionCredentials).
export function authorizeBusCaller(connection, exeOf = readProcessExecutable) {
  const busCall = (method, params, replyType) =>
    new Promise((resolve, reject) =>
      callBus(connection, method, params, replyType, 2000, (error, reply) => (error ? reject(error) : resolve(reply.deepUnpack()))),
    );
  const deps = {
    ownerOf: async (name) => {
      try {
        return (await busCall("GetNameOwner", new GLib.Variant("(s)", [name]), "(s)"))[0];
      } catch {
        return null; // NameHasNoOwner
      }
    },
    credentialsOf: async (unique) => {
      try {
        const [info] = await busCall("GetConnectionCredentials", new GLib.Variant("(s)", [unique]), "(a{sv})");
        return { pid: info.ProcessID?.deepUnpack() ?? null, uid: info.UnixUserID?.deepUnpack() ?? null };
      } catch {
        return null;
      }
    },
  };
  deps.exeOf = exeOf;
  deps.ownUid = async () => (await deps.credentialsOf(connection.get_unique_name()))?.uid ?? -1;
  return (sender) => authorizeCaller(sender, deps);
}

// Nombre del servicio en el bus de sesión.
export const SERVICE_BUS_NAME = "org.knivchit.ClipboardService";

// Códigos de respuesta de RequestName (org.freedesktop.DBus).
const NAME_PRIMARY_OWNER = 1;
const NAME_ALREADY_OWNER = 4;
const FLAG_DO_NOT_QUEUE = 4;

/**
 * Pide SERVICE_BUS_NAME SIN entrar en la cola de espera (DO_NOT_QUEUE): si otro
 * proceso ya lo tiene (un okupa que llegó antes, EXT-05) la petición falla en el
 * acto y, aunque ese proceso muera después, la extensión no hereda el nombre
 * sin que nadie lo note. `onResult({ owned, code })` se llama una vez; `owned`
 * es false también si la llamada al bus falla.
 */
export function requestServiceName(connection, onResult) {
  connection.call(
    "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
    new GLib.Variant("(su)", [SERVICE_BUS_NAME, FLAG_DO_NOT_QUEUE]), new GLib.VariantType("(u)"),
    Gio.DBusCallFlags.NONE, -1, null,
    (c, res) => {
      let code = 0;
      try {
        code = c.call_finish(res).deepUnpack()[0];
      } catch (e) {
        console.error(`Knivchit: RequestName falló: ${e.message ?? e}`);
      }
      onResult({ owned: code === NAME_PRIMARY_OWNER || code === NAME_ALREADY_OWNER, code });
    },
  );
}

// Destino del enlace /proc/<pid>/exe, o null si no se puede leer (falla cerrado).
function readProcessExecutable(pid) {
  try {
    return Gio.File.new_for_path(`/proc/${pid}/exe`)
      .query_info("standard::symlink-target", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null)
      .get_symlink_target();
  } catch {
    return null;
  }
}

// Vigila quién es el dueño de org.knivchit.App y llama a `onChange(pid)` con el PID de su proceso
// (o null cuando la app no está en el bus). Sirve para comprobar que una ventana titulada
// «Knivchit» es de verdad de la app. Si el ejecutable de ese proceso no es `knivchit` (o no se
// puede leer: otro namespace de PID, proceso ya muerto) cuenta como «la app no está».
// Devuelve la función que deja de vigilar.
export function watchAppProcess(connection, onChange, exeOf = readProcessExecutable) {
  let current = null;
  const set = (pid) => {
    if (pid !== current) {
      current = pid;
      onChange(pid);
    }
  };
  const id = Gio.bus_watch_name_on_connection(
    connection,
    APP_BUS_NAME,
    Gio.BusNameWatcherFlags.NONE,
    (conn, _name, owner) => {
      callBus(conn, "GetConnectionCredentials", new GLib.Variant("(s)", [owner]), "(a{sv})", 2000, (error, reply) => {
        if (error) return set(null);
        const [info] = reply.deepUnpack();
        const pid = info.ProcessID?.deepUnpack() ?? null;
        set(pid !== null && isAppExecutable(exeOf(pid)) ? pid : null);
      });
    },
    () => set(null),
  );
  return () => Gio.bus_unwatch_name(id);
}
