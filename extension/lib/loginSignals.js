import Gio from "gi://Gio";

export const LOGIN_NAME = "org.freedesktop.login1";
const LOGIN_MANAGER = "org.freedesktop.login1.Manager";
const REASON_OF_SIGNAL = { PrepareForSleep: "suspend", PrepareForShutdown: "logout" };

// Avisa con `onReason("suspend" | "logout")` cuando logind anuncia que el sistema se suspende o apaga
// (el argumento `true`; `false` es el despertar o el apagado cancelado). `connection` es el bus del
// SISTEMA; el remitente se fija al nombre de logind para que otro proceso no pueda cerrar la sesión.
// Devuelve la función que deja de vigilar.
export function watchLoginManager(connection, onReason, sender) {
  const ids = Object.keys(REASON_OF_SIGNAL).map((signal) =>
    connection.signal_subscribe(sender, LOGIN_MANAGER, signal, "/org/freedesktop/login1", null, Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, name, params) => {
      if (params.deepUnpack()[0] === true) onReason(REASON_OF_SIGNAL[name]);
    }),
  );
  return () => ids.forEach((id) => connection.signal_unsubscribe(id));
}
