//! Canal privado con la extensión: la app crea un `socketpair`, se queda con un extremo y entrega
//! el otro por D-Bus (`AttachChannel`, descriptor `h`). Ni el texto ni las órdenes viajan por el
//! bus de sesión, solo el descriptor. Marco: longitud de 4 bytes big-endian + cuerpo UTF-8; gemelo
//! de `extension/lib/channelCodec.js`.

use std::io::{Read, Write};
use std::net::Shutdown;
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
/// Pausa antes de volver a adjuntar tras un cierre: un canal que se cierra enseguida no gira en vacío.
const REATTACH_DELAY: Duration = Duration::from_millis(500);
/// Si la extensión cierra el canal más de `REATTACH_LIMIT` veces en `REATTACH_WINDOW` algo lo está
/// rompiendo a propósito: se deja de insistir hasta el final de la ventana o hasta que cambie el dueño.
const REATTACH_LIMIT: usize = 3;
const REATTACH_WINDOW: Duration = Duration::from_secs(60);

#[derive(Default)]
struct ReattachBudget(Vec<std::time::Instant>);

impl ReattachBudget {
    fn allow(&mut self, now: std::time::Instant) -> bool {
        self.0.retain(|at| now.duration_since(*at) < REATTACH_WINDOW);
        if self.0.len() >= REATTACH_LIMIT {
            return false;
        }
        self.0.push(now);
        true
    }

    fn reset(&mut self) {
        self.0.clear();
    }
}

/// Un marco es diminuto: si no entra en este tiempo, la extensión dejó de leer y el canal se da por roto.
const WRITE_TIMEOUT: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendError {
    /// No hay canal adjuntado (sin extensión, rechazado o recién cerrado).
    Unavailable,
    BadLength,
}

struct Attached {
    generation: u64,
    stream: UnixStream,
}

/// Extremo de la app del canal privado. Solo escribe; un hilo por adjunto espera el EOF para avisar
/// a `keep_attached` de que la extensión cerró el canal.
#[derive(Default)]
pub struct ChannelEnd {
    current: Mutex<Option<Attached>>,
    generations: std::sync::atomic::AtomicU64,
    closed: tokio::sync::Notify,
}

impl ChannelEnd {
    pub fn is_attached(&self) -> bool {
        self.current.lock().unwrap().is_some()
    }

    /// Escribe UN marco. El contenido no se registra en ningún caso.
    pub fn send_text(&self, text: &str) -> Result<(), SendError> {
        let frame = encode_frame(text).map_err(|_| SendError::BadLength)?;
        let mut current = self.current.lock().unwrap();
        let attached = current.as_mut().ok_or(SendError::Unavailable)?;
        if attached.stream.write_all(&frame).is_ok() {
            return Ok(());
        }
        if let Some(broken) = current.take() {
            let _ = broken.stream.shutdown(Shutdown::Both);
        }
        self.closed.notify_one();
        Err(SendError::Unavailable)
    }

    fn attach(self: &Arc<Self>, stream: UnixStream) -> std::io::Result<()> {
        stream.set_write_timeout(Some(WRITE_TIMEOUT))?;
        let mut watcher = stream.try_clone()?;
        let generation = self.generations.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        self.replace(Some(Attached { generation, stream }));
        let end = Arc::clone(self);
        std::thread::spawn(move || {
            // La extensión nunca escribe: la lectura solo vuelve con el EOF (o el cierre propio).
            let mut sink = [0u8; 64];
            while matches!(watcher.read(&mut sink), Ok(n) if n > 0) {}
            let mut current = end.current.lock().unwrap();
            if current.as_ref().is_some_and(|attached| attached.generation == generation) {
                *current = None;
                end.closed.notify_one();
            }
        });
        Ok(())
    }

    fn detach(&self) {
        self.replace(None);
    }

    /// El extremo anterior se cierra del todo para que su hilo vigilante termine.
    fn replace(&self, next: Option<Attached>) {
        let previous = std::mem::replace(&mut *self.current.lock().unwrap(), next);
        if let Some(previous) = previous {
            let _ = previous.stream.shutdown(Shutdown::Both);
        }
    }
}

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
            return Err(zbus::Error::Failure(
                "gnome-shell arrancó con LD_PRELOAD o LD_LIBRARY_PATH; sin inserción, el panel solo copia".into(),
            ));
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

/// Adjunta el canal cuando la extensión ya está, cada vez que `org.knivchit.ClipboardService`
/// cambia de dueño (reinicio de la extensión o de la sesión) y cuando la extensión lo cierra (EOF o
/// error de escritura). Sin dueño no queda extremo. Reintenta unas veces porque la app puede aún no
/// haber registrado `org.knivchit.App`, que la extensión exige.
pub async fn keep_attached(connection: zbus::Connection, trust: CallerTrust, end: Arc<ChannelEnd>) -> zbus::Result<()> {
    let proxy = fdo::DBusProxy::new(&connection).await?;
    let mut changes = proxy
        .receive_name_owner_changed_with_args(&[(0, EXTENSION_NAME)])
        .await?;
    if proxy.name_has_owner(EXTENSION_NAME.try_into()?).await? {
        attach_with_retries(&connection, &trust, &end).await;
    }
    let mut budget = ReattachBudget::default();
    // Con el tope agotado, un único reintento diferido al final de la ventana.
    let mut deferred = None;
    loop {
        tokio::select! {
            change = changes.next() => {
                let Some(change) = change else { return Ok(()) };
                budget.reset();
                deferred = None;
                if change.args()?.new_owner().is_some() {
                    attach_with_retries(&connection, &trust, &end).await;
                } else {
                    end.detach();
                }
            }
            () = end.closed.notified() => {
                if !budget.allow(std::time::Instant::now()) {
                    eprintln!("knivchit: la extensión cerró el canal demasiadas veces; el panel solo copiará un rato");
                    deferred = Some(tokio::time::Instant::now() + REATTACH_WINDOW);
                    continue;
                }
                tokio::time::sleep(REATTACH_DELAY).await;
                reattach_if_owned(&proxy, &connection, &trust, &end).await;
            }
            () = tokio::time::sleep_until(deferred.unwrap_or_else(tokio::time::Instant::now)), if deferred.is_some() => {
                deferred = None;
                reattach_if_owned(&proxy, &connection, &trust, &end).await;
            }
        }
    }
}

/// Si la extensión se fue, el próximo dueño llega por `NameOwnerChanged`. Un fallo pasajero del bus
/// solo se registra: terminar aquí apagaría los readjuntos para siempre.
async fn reattach_if_owned(proxy: &fdo::DBusProxy<'_>, connection: &zbus::Connection, trust: &CallerTrust, end: &Arc<ChannelEnd>) {
    let name = BusName::try_from(EXTENSION_NAME).expect("nombre de bus válido, fijo en el código");
    match proxy.name_has_owner(name).await {
        Ok(true) => attach_with_retries(connection, trust, end).await,
        Ok(false) => {}
        Err(e) => eprintln!("knivchit: no se pudo consultar la extensión para readjuntar el canal: {e}"),
    }
}

async fn attach_with_retries(connection: &zbus::Connection, trust: &CallerTrust, end: &Arc<ChannelEnd>) {
    end.detach();
    for attempt in 1..=ATTACH_ATTEMPTS {
        let attached = match attach_channel(connection, trust).await {
            Ok(stream) => end.attach(stream).map_err(zbus::Error::from),
            Err(e) => Err(e),
        };
        match attached {
            Ok(()) => return,
            Err(e) if attempt == ATTACH_ATTEMPTS => {
                eprintln!("knivchit: no se pudo adjuntar el canal con la extensión: {e}");
            }
            Err(_) => tokio::time::sleep(ATTACH_RETRY_DELAY).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn reattaching_after_closes_is_capped_per_window_and_resets_with_a_new_owner() {
        let start = Instant::now();
        let mut budget = ReattachBudget::default();
        for i in 0..REATTACH_LIMIT {
            assert!(budget.allow(start + Duration::from_secs(i as u64)), "cierre {i}");
        }
        assert!(!budget.allow(start + Duration::from_secs(5)), "demasiados cierres seguidos");
        assert!(budget.allow(start + REATTACH_WINDOW + Duration::from_secs(1)), "pasada la ventana vuelve a intentarlo");

        let mut budget = ReattachBudget::default();
        for _ in 0..REATTACH_LIMIT {
            budget.allow(start);
        }
        budget.reset();
        assert!(budget.allow(start), "un dueño nuevo empieza de cero");
    }
}
