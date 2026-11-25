//! Canal privado con la extensión: la app crea un `socketpair`, se queda con un extremo y entrega
//! el otro por D-Bus (`AttachChannel`, descriptor `h`). Ni el texto ni las órdenes viajan por el
//! bus de sesión, solo el descriptor. Marco: longitud de 4 bytes big-endian + cuerpo UTF-8; gemelo
//! de `extension/lib/channelCodec.js`.

use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use zbus::fdo;
use zbus::names::BusName;

use super::{peer_info_of, CallerTrust, Callers};

pub const MAX_MESSAGE_BYTES: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameError {
    BadLength,
    NotUtf8,
}

pub fn encode_frame(text: &str) -> Result<Vec<u8>, FrameError> {
    let body = text.as_bytes();
    if body.is_empty() || body.len() > MAX_MESSAGE_BYTES {
        return Err(FrameError::BadLength);
    }
    let mut frame = (body.len() as u32).to_be_bytes().to_vec();
    frame.extend_from_slice(body);
    Ok(frame)
}

/// Acumula bytes y devuelve los mensajes completos; ante un marco inválido da error.
#[derive(Default)]
pub struct FrameDecoder {
    buffer: Vec<u8>,
}

impl FrameDecoder {
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<String>, FrameError> {
        self.buffer.extend_from_slice(bytes);
        let mut messages = Vec::new();
        let mut start = 0;
        while self.buffer.len() - start >= 4 {
            let header: [u8; 4] = self.buffer[start..start + 4].try_into().expect("4 bytes");
            let length = u32::from_be_bytes(header) as usize;
            if length == 0 || length > MAX_MESSAGE_BYTES {
                return Err(FrameError::BadLength);
            }
            if self.buffer.len() - start < 4 + length {
                break;
            }
            let body = &self.buffer[start + 4..start + 4 + length];
            messages.push(String::from_utf8(body.to_vec()).map_err(|_| FrameError::NotUtf8)?);
            start += 4 + length;
        }
        self.buffer.drain(..start);
        Ok(messages)
    }
}

const EXTENSION_NAME: &str = "org.knivchit.ClipboardService";
const SHELL_ONLY: Callers = Callers { shell: true, own_binary: false };
const ATTACH_ATTEMPTS: u32 = 5;
const ATTACH_RETRY_DELAY: Duration = Duration::from_millis(300);

/// Extremo de la app del canal privado: se mantiene vivo mientras haya extensión; por ahora nadie
/// lo lee ni escribe (el comando que escribe es de #50).
#[derive(Default)]
pub struct ChannelEnd(pub Mutex<Option<UnixStream>>);

/// Crea el `socketpair`, entrega un extremo a la extensión y devuelve el de la app. Antes resuelve
/// al dueño de `org.knivchit.ClipboardService`, exige que sea `gnome-shell` (sin `LD_PRELOAD` ni
/// `LD_LIBRARY_PATH` en su entorno) y llama a SU NOMBRE ÚNICO: así el descriptor no puede ir a otro
/// proceso que tome el nombre entre la comprobación y la llamada. La extensión, por su lado, solo
/// atiende el adjunto si el dueño de `org.knivchit.App` es el ejecutable `knivchit`.
pub async fn attach_channel(connection: &zbus::Connection, trust: &CallerTrust) -> zbus::Result<UnixStream> {
    let proxy = fdo::DBusProxy::new(connection).await?;
    let owner = proxy.get_name_owner(EXTENSION_NAME.try_into()?).await?;
    let owner_name = BusName::Unique(owner.clone().into_inner());
    let peer = peer_info_of(connection, owner_name.clone()).await;
    if !peer.is_some_and(|peer| trust.allows(&peer, SHELL_ONLY)) {
        return Err(zbus::Error::Failure("el dueño de la extensión no es gnome-shell".into()));
    }
    if let CallerTrust::Enforced { .. } = trust {
        let pid = proxy.get_connection_credentials(owner_name).await?.process_id();
        if !pid.is_some_and(process_environ_is_clean) {
            return Err(zbus::Error::Failure("el gnome-shell dueño de la extensión carga bibliotecas ajenas".into()));
        }
    }
    let (app_end, extension_end) = UnixStream::pair()?;
    let fd = zbus::zvariant::OwnedFd::from(OwnedFd::from(extension_end));
    connection
        .call_method(
            Some(owner.as_str()),
            "/org/knivchit/ClipboardService",
            Some(EXTENSION_NAME),
            "AttachChannel",
            &(fd,),
        )
        .await?;
    Ok(app_end)
}

/// Barrera parcial: un proceso del mismo usuario puede lanzar el `gnome-shell` real con una
/// biblioteca propia. ¿Define el entorno `LD_PRELOAD` o `LD_LIBRARY_PATH` (aunque estén vacías)?
pub fn environ_overrides_loader(environ: &[u8]) -> bool {
    environ
        .split(|byte| *byte == 0)
        .any(|entry| entry.starts_with(b"LD_PRELOAD=") || entry.starts_with(b"LD_LIBRARY_PATH="))
}

/// Entorno con que arrancó el proceso (`/proc/<pid>/environ`); si no se puede leer, no es limpio.
pub fn process_environ_is_clean(pid: u32) -> bool {
    std::fs::read(format!("/proc/{pid}/environ")).is_ok_and(|environ| !environ_overrides_loader(&environ))
}

/// Adjunta el canal cuando la extensión ya está y cada vez que `org.knivchit.ClipboardService`
/// cambia de dueño (reinicio de la extensión o de la sesión). Sin dueño no queda extremo. Reintenta
/// unas veces porque la app puede aún no haber registrado `org.knivchit.App`, que la extensión exige.
pub async fn keep_attached(connection: zbus::Connection, trust: CallerTrust, end: Arc<ChannelEnd>) -> zbus::Result<()> {
    let proxy = fdo::DBusProxy::new(&connection).await?;
    let mut changes = proxy
        .receive_name_owner_changed_with_args(&[(0, EXTENSION_NAME)])
        .await?;
    if proxy.name_has_owner(EXTENSION_NAME.try_into()?).await? {
        attach_with_retries(&connection, &trust, &end).await;
    }
    while let Some(change) = changes.next().await {
        if change.args()?.new_owner().is_some() {
            attach_with_retries(&connection, &trust, &end).await;
        } else {
            *end.0.lock().unwrap() = None;
        }
    }
    Ok(())
}

async fn attach_with_retries(connection: &zbus::Connection, trust: &CallerTrust, end: &ChannelEnd) {
    *end.0.lock().unwrap() = None;
    for attempt in 1..=ATTACH_ATTEMPTS {
        match attach_channel(connection, trust).await {
            Ok(stream) => {
                *end.0.lock().unwrap() = Some(stream);
                return;
            }
            Err(e) if attempt == ATTACH_ATTEMPTS => {
                eprintln!("knivchit: no se pudo adjuntar el canal con la extensión: {e}");
            }
            Err(_) => tokio::time::sleep(ATTACH_RETRY_DELAY).await,
        }
    }
}
