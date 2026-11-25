//! Canal privado con la extensión: marco del mensaje y entrega del descriptor por D-Bus contra una
//! extensión FALSA en un bus privado (`PrivateBus`, nunca el bus real).

mod common;

use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use zbus::{fdo, interface, zvariant::OwnedFd};

use common::private_bus::PrivateBus;
use knivchit_lib::dbus::{channel::{attach_channel, environ_overrides_loader, keep_attached, process_environ_is_clean, ChannelEnd, SendError, encode_frame, FrameDecoder, FrameError, MAX_MESSAGE_BYTES}, CallerTrust};

fn header(len: u32) -> Vec<u8> {
    len.to_be_bytes().to_vec()
}

#[test]
fn frame_is_a_big_endian_length_plus_utf8_body() {
    assert_eq!(encode_frame("hola").unwrap(), [0, 0, 0, 4, b'h', b'o', b'l', b'a']);
    assert_eq!(encode_frame("é").unwrap(), [0, 0, 0, 2, 0xc3, 0xa9], "la longitud cuenta bytes");
    assert_eq!(MAX_MESSAGE_BYTES, 4096);
}

#[test]
fn frames_round_trip_including_the_exact_limit_and_split_reads() {
    let full = "a".repeat(MAX_MESSAGE_BYTES);
    assert_eq!(FrameDecoder::default().push(&encode_frame("😀 ñ").unwrap()).unwrap(), ["😀 ñ"]);
    assert_eq!(FrameDecoder::default().push(&encode_frame(&full).unwrap()).unwrap(), [full]);

    let mut decoder = FrameDecoder::default();
    let both = [encode_frame("uno").unwrap(), encode_frame("dos").unwrap()].concat();
    assert_eq!(decoder.push(&both).unwrap(), ["uno", "dos"]);
    let mut out = Vec::new();
    for byte in encode_frame("fragmentado").unwrap() {
        out.extend(decoder.push(&[byte]).unwrap());
    }
    assert_eq!(out, ["fragmentado"]);
}

#[test]
fn malformed_frames_are_rejected() {
    let reject = |bytes: &[u8]| FrameDecoder::default().push(bytes);
    assert_eq!(reject(&header(0)), Err(FrameError::BadLength));
    assert_eq!(reject(&header(MAX_MESSAGE_BYTES as u32 + 1)), Err(FrameError::BadLength), "sin esperar el cuerpo");
    assert_eq!(reject(&header(u32::MAX)), Err(FrameError::BadLength));
    assert_eq!(reject(&[header(2), vec![0xff, 0xfe]].concat()), Err(FrameError::NotUtf8));
    assert_eq!(encode_frame(""), Err(FrameError::BadLength));
    assert_eq!(encode_frame(&"a".repeat(MAX_MESSAGE_BYTES + 1)), Err(FrameError::BadLength));
}

struct FakeExtension {
    received: Arc<Mutex<Option<UnixStream>>>,
    deny: bool,
}

#[interface(name = "org.knivchit.ClipboardService")]
impl FakeExtension {
    fn attach_channel(&self, fd: OwnedFd) -> fdo::Result<()> {
        if self.deny {
            return Err(fdo::Error::AccessDenied("no es la app".into()));
        }
        let owned: std::os::fd::OwnedFd = fd.into();
        *self.received.lock().unwrap() = Some(UnixStream::from(owned));
        Ok(())
    }
}

async fn start_fake(bus: &PrivateBus, deny: bool) -> (zbus::Connection, Arc<Mutex<Option<UnixStream>>>) {
    let received = Arc::new(Mutex::new(None));
    let connection = bus.connect().await;
    connection
        .object_server()
        .at("/org/knivchit/ClipboardService", FakeExtension { received: received.clone(), deny })
        .await
        .unwrap();
    connection.request_name("org.knivchit.ClipboardService").await.unwrap();
    (connection, received)
}

#[tokio::test]
async fn the_other_end_of_the_socketpair_reaches_the_extension_and_carries_messages() {
    let bus = PrivateBus::spawn();
    let (_extension, received) = start_fake(&bus, false).await;
    let client = bus.connect().await;

    let mut app_end = attach_channel(&client, &CallerTrust::AllowAny).await.unwrap();
    let mut extension_end = received.lock().unwrap().take().expect("la extensión recibió el descriptor");

    app_end.write_all(&encode_frame("texto 😀").unwrap()).unwrap();
    let mut buf = [0u8; 64];
    let n = extension_end.read(&mut buf).unwrap();
    assert_eq!(FrameDecoder::default().push(&buf[..n]).unwrap(), ["texto 😀"]);
}

#[tokio::test]
async fn a_denied_attach_returns_the_error_and_leaves_no_channel() {
    let bus = PrivateBus::spawn();
    let (_extension, received) = start_fake(&bus, true).await;
    let client = bus.connect().await;

    assert!(attach_channel(&client, &CallerTrust::AllowAny).await.is_err());
    assert!(received.lock().unwrap().is_none());
}

#[tokio::test]
async fn without_the_extension_attach_fails() {
    let bus = PrivateBus::spawn();
    let client = bus.connect().await;
    assert!(attach_channel(&client, &CallerTrust::AllowAny).await.is_err());
}

#[tokio::test]
async fn an_owner_that_is_not_gnome_shell_never_receives_the_descriptor() {
    let bus = PrivateBus::spawn();
    let (_extension, received) = start_fake(&bus, false).await;
    let client = bus.connect().await;

    // El dueño del nombre es este proceso de prueba, no `gnome-shell`.
    let result = attach_channel(&client, &CallerTrust::enforced_for_this_process()).await;
    assert!(result.is_err(), "no se adjunta el canal a quien no es el Shell");
    assert!(received.lock().unwrap().is_none(), "el descriptor no llegó");
}

async fn until_attached(end: &ChannelEnd) {
    for _ in 0..100 {
        if end.is_attached() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("la app no adjuntó el canal a tiempo");
}

#[tokio::test]
async fn the_app_attaches_when_the_extension_name_gets_an_owner_and_again_when_it_restarts() {
    let bus = PrivateBus::spawn();
    let client = bus.connect().await;
    let end = Arc::new(ChannelEnd::default());
    let watcher = tokio::spawn(keep_attached(client, CallerTrust::AllowAny, end.clone()));

    // La extensión llega después que la app: se adjunta al aparecer el dueño del nombre.
    let (extension, received) = start_fake(&bus, false).await;
    until_attached(&end).await;
    assert!(received.lock().unwrap().is_some(), "la extensión recibió su extremo");

    // Reinicio de la extensión: otro dueño del nombre, otro canal.
    drop(extension);
    for _ in 0..100 {
        if !end.is_attached() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!end.is_attached(), "sin dueño no queda extremo");
    let (_extension, received) = start_fake(&bus, false).await;
    until_attached(&end).await;
    assert!(received.lock().unwrap().is_some(), "el dueño nuevo recibió otro descriptor");
    watcher.abort();
}

#[tokio::test]
async fn the_app_attaches_at_startup_when_the_extension_is_already_there() {
    let bus = PrivateBus::spawn();
    let (_extension, received) = start_fake(&bus, false).await;
    let end = Arc::new(ChannelEnd::default());
    let watcher = tokio::spawn(keep_attached(bus.connect().await, CallerTrust::AllowAny, end.clone()));
    until_attached(&end).await;
    assert!(received.lock().unwrap().is_some());
    watcher.abort();
}

#[tokio::test]
async fn the_app_end_sends_one_frame_and_fails_stably_without_a_channel() {
    assert_eq!(ChannelEnd::default().send_text("🧉"), Err(SendError::Unavailable));

    let bus = PrivateBus::spawn();
    let (_extension, received) = start_fake(&bus, false).await;
    let end = Arc::new(ChannelEnd::default());
    let watcher = tokio::spawn(keep_attached(bus.connect().await, CallerTrust::AllowAny, end.clone()));
    until_attached(&end).await;

    assert_eq!(end.send_text("🧉"), Ok(()));
    let mut extension_end = received.lock().unwrap().take().unwrap();
    let mut buf = [0u8; 16];
    let n = extension_end.read(&mut buf).unwrap();
    assert_eq!(FrameDecoder::default().push(&buf[..n]).unwrap(), ["🧉"]);
    watcher.abort();
}

#[tokio::test]
async fn the_app_attaches_again_when_the_extension_closes_the_channel() {
    let bus = PrivateBus::spawn();
    let (_extension, received) = start_fake(&bus, false).await;
    let end = Arc::new(ChannelEnd::default());
    let watcher = tokio::spawn(keep_attached(bus.connect().await, CallerTrust::AllowAny, end.clone()));
    until_attached(&end).await;

    // La extensión cierra su extremo (abuso de ritmo o marco inválido) sin cambiar de dueño.
    drop(received.lock().unwrap().take());
    for _ in 0..100 {
        if received.lock().unwrap().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(received.lock().unwrap().is_some(), "la app volvió a adjuntar el canal");
    until_attached(&end).await;
    assert_eq!(end.send_text("😀"), Ok(()));
    watcher.abort();
}

/// Extensión falsa que cierra al instante cada canal que recibe y cuenta los adjuntos.
struct ClosingExtension(Arc<std::sync::atomic::AtomicUsize>);

#[interface(name = "org.knivchit.ClipboardService")]
impl ClosingExtension {
    fn attach_channel(&self, fd: OwnedFd) {
        drop(fd);
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
}

#[tokio::test]
async fn an_extension_that_keeps_closing_the_channel_stops_getting_reattached() {
    let bus = PrivateBus::spawn();
    let attaches = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let extension = bus.connect().await;
    extension
        .object_server()
        .at("/org/knivchit/ClipboardService", ClosingExtension(attaches.clone()))
        .await
        .unwrap();
    extension.request_name("org.knivchit.ClipboardService").await.unwrap();
    let end = Arc::new(ChannelEnd::default());
    let watcher = tokio::spawn(keep_attached(bus.connect().await, CallerTrust::AllowAny, end.clone()));

    // Adjunto inicial y tres readjuntos con 500 ms de pausa; luego se deja de insistir.
    tokio::time::sleep(Duration::from_millis(4000)).await;
    assert_eq!(attaches.load(std::sync::atomic::Ordering::SeqCst), 4);
    assert!(!end.is_attached());
    watcher.abort();
}

#[test]
fn an_environment_that_overrides_the_dynamic_loader_is_detected() {
    assert!(environ_overrides_loader(b"HOME=/home/u\0LD_PRELOAD=/tmp/x.so\0"));
    assert!(environ_overrides_loader(b"LD_LIBRARY_PATH=/tmp\0PATH=/usr/bin\0"));
    assert!(environ_overrides_loader(b"LD_PRELOAD=\0"), "basta con que esté definida");
    assert!(!environ_overrides_loader(b"HOME=/home/u\0PATH=/usr/bin\0"));
    assert!(!environ_overrides_loader(b"MY_LD_PRELOAD=1\0XLD_LIBRARY_PATH=/tmp\0"), "solo el nombre exacto");
    assert!(!environ_overrides_loader(b""));
}

#[test]
fn the_real_environment_of_a_process_is_read_from_proc_and_fails_closed() {
    let spawn = |env: &[(&str, &str)]| {
        std::process::Command::new("sleep").arg("5").env_clear().envs(env.iter().copied()).spawn().unwrap()
    };
    let mut clean = spawn(&[("HOME", "/nonexistent")]);
    let mut preloaded = spawn(&[("LD_LIBRARY_PATH", "/nonexistent")]);
    assert!(process_environ_is_clean(clean.id()), "sin variables del cargador");
    assert!(!process_environ_is_clean(preloaded.id()), "con LD_LIBRARY_PATH");
    assert!(!process_environ_is_clean(u32::MAX), "si no se puede leer, no es limpio");
    for child in [&mut clean, &mut preloaded] {
        child.kill().unwrap();
        child.wait().unwrap();
    }
}
