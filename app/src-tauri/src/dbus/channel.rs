//! Canal privado con la extensión: la app crea un `socketpair`, se queda con un extremo y entrega
//! el otro por D-Bus (`AttachChannel`, descriptor `h`). Ni el texto ni las órdenes viajan por el
//! bus de sesión, solo el descriptor. Marco: longitud de 4 bytes big-endian + cuerpo UTF-8; gemelo
//! de `extension/lib/channelCodec.js`.

use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;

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

/// Crea el `socketpair`, entrega un extremo a la extensión y devuelve el de la app. La extensión
/// solo atiende el adjunto si el dueño de `org.knivchit.App` es el ejecutable `knivchit`.
pub async fn attach_channel(connection: &zbus::Connection) -> zbus::Result<UnixStream> {
    let (app_end, extension_end) = UnixStream::pair()?;
    let fd = zbus::zvariant::OwnedFd::from(OwnedFd::from(extension_end));
    connection
        .call_method(
            Some("org.knivchit.ClipboardService"),
            "/org/knivchit/ClipboardService",
            Some("org.knivchit.ClipboardService"),
            "AttachChannel",
            &(fd,),
        )
        .await?;
    Ok(app_end)
}
