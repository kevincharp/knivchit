mod common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use common::private_bus::PrivateBus;
use knivchit_lib::dbus::{AppService, CallerTrust};
use zbus::fdo::RequestNameFlags;

#[tokio::test]
async fn toggle_popup_flips_visibility_state() {
    let bus = PrivateBus::spawn();
    let visible = Arc::new(AtomicBool::new(false));
    let service = AppService {
        visible: visible.clone(),
        on_start_capture: Arc::new(|_| {}),
        on_show_main: Arc::new(|| {}),
        on_show_picker: Arc::new(|_| {}),
        trust: CallerTrust::AllowAny,
    };

    let server_conn = bus.connect().await;
    server_conn
        .object_server()
        .at("/org/knivchit/App", service)
        .await
        .expect("failed to register the org.knivchit.App object");
    server_conn
        .request_name("org.knivchit.App")
        .await
        .expect("failed to request org.knivchit.App on the private session bus");

    let client_conn = bus.connect().await;
    let proxy = zbus::Proxy::new(
        &client_conn,
        "org.knivchit.App",
        "/org/knivchit/App",
        "org.knivchit.App",
    )
    .await
    .unwrap();

    assert!(!visible.load(Ordering::SeqCst));

    proxy.call_method("TogglePopup", &()).await.unwrap();
    assert!(
        visible.load(Ordering::SeqCst),
        "expected visible=true after first TogglePopup"
    );

    proxy.call_method("TogglePopup", &()).await.unwrap();
    assert!(
        !visible.load(Ordering::SeqCst),
        "expected visible=false after second TogglePopup (toggle, not always-on)"
    );
}

#[tokio::test]
async fn start_capture_dbus_method_invokes_the_callback() {
    let bus = PrivateBus::spawn();
    let called = Arc::new(AtomicBool::new(false));
    let called_clone = called.clone();
    let service = AppService {
        visible: Arc::new(AtomicBool::new(false)),
        on_start_capture: Arc::new(move |_| called_clone.store(true, Ordering::SeqCst)),
        on_show_main: Arc::new(|| {}),
        on_show_picker: Arc::new(|_| {}),
        trust: CallerTrust::AllowAny,
    };

    let server_conn = bus.connect().await;
    server_conn
        .object_server()
        .at("/org/knivchit/App", service)
        .await
        .expect("failed to register the org.knivchit.App.StartCaptureTest object");
    server_conn
        .request_name("org.knivchit.App.StartCaptureTest")
        .await
        .expect("failed to request org.knivchit.App.StartCaptureTest on the private session bus");

    let client_conn = bus.connect().await;
    let proxy = zbus::Proxy::new(
        &client_conn,
        "org.knivchit.App.StartCaptureTest",
        "/org/knivchit/App",
        "org.knivchit.App",
    )
    .await
    .unwrap();

    assert!(!called.load(Ordering::SeqCst));
    proxy.call_method("StartCapture", &()).await.unwrap();
    assert!(
        called.load(Ordering::SeqCst),
        "expected StartCapture to invoke the on_start_capture callback"
    );
}

#[tokio::test]
async fn start_capture_at_passes_the_pointer_and_start_capture_passes_none() {
    let bus = PrivateBus::spawn();
    let received = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = received.clone();
    let service = AppService {
        visible: Arc::new(AtomicBool::new(false)),
        on_start_capture: Arc::new(move |pointer| sink.lock().unwrap().push(pointer)),
        on_show_main: Arc::new(|| {}),
        on_show_picker: Arc::new(|_| {}),
        trust: CallerTrust::AllowAny,
    };
    let server_conn = bus.connect().await;
    server_conn.object_server().at("/org/knivchit/App", service).await.unwrap();
    server_conn.request_name("org.knivchit.App.StartCaptureAtTest").await.unwrap();

    let client_conn = bus.connect().await;
    let proxy = zbus::Proxy::new(
        &client_conn,
        "org.knivchit.App.StartCaptureAtTest",
        "/org/knivchit/App",
        "org.knivchit.App",
    )
    .await
    .unwrap();

    proxy.call_method("StartCaptureAt", &(120i32, 1500i32)).await.unwrap();
    proxy.call_method("StartCapture", &()).await.unwrap();
    assert_eq!(*received.lock().unwrap(), vec![Some((120, 1500)), None]);
}

#[tokio::test]
async fn enforced_denies_start_capture_at_from_a_process_that_is_not_gnome_shell() {
    let bus = PrivateBus::spawn();
    let called = Arc::new(AtomicBool::new(false));
    let (my_uid, _) = this_process();
    let trust = CallerTrust::Enforced { my_uid, my_exe_name: "knivchit".into() };
    let proxy = enforced_proxy(&bus, "org.knivchit.App.DenyAtTest", trust, called.clone()).await;

    let err = proxy.call_method("StartCaptureAt", &(1i32, 2i32)).await.unwrap_err();
    assert!(err.to_string().contains("AccessDenied"), "{err}");
    assert!(!called.load(Ordering::SeqCst));
}

#[tokio::test]
async fn show_main_dbus_method_invokes_the_callback() {
    let called = Arc::new(AtomicBool::new(false));
    let called_clone = called.clone();
    let service = AppService {
        visible: Arc::new(AtomicBool::new(false)),
        on_start_capture: Arc::new(|_| {}),
        on_show_main: Arc::new(move || called_clone.store(true, Ordering::SeqCst)),
        on_show_picker: Arc::new(|_| {}),
        trust: CallerTrust::AllowAny,
    };

    let bus = PrivateBus::spawn();
    let server_conn = bus.connect().await;
    server_conn
        .object_server()
        .at("/org/knivchit/App", service)
        .await
        .expect("failed to register the org.knivchit.App.ShowMainTest object");
    server_conn
        .request_name("org.knivchit.App.ShowMainTest")
        .await
        .expect("failed to request org.knivchit.App.ShowMainTest on the private session bus");

    let client_conn = bus.connect().await;
    let proxy = zbus::Proxy::new(
        &client_conn,
        "org.knivchit.App.ShowMainTest",
        "/org/knivchit/App",
        "org.knivchit.App",
    )
    .await
    .unwrap();

    assert!(!called.load(Ordering::SeqCst));
    proxy.call_method("ShowMain", &()).await.unwrap();
    assert!(
        called.load(Ordering::SeqCst),
        "expected ShowMain to invoke the on_show_main callback"
    );
}

// ------------------------------------------- autenticación del llamante (BE-03)
// Estas pruebas usan las credenciales REALES que da el daemon del bus: el
// «llamante» es este mismo binario de test.

async fn enforced_proxy(
    bus: &PrivateBus,
    name: &str,
    trust: CallerTrust,
    called: Arc<AtomicBool>,
) -> zbus::Proxy<'static> {
    let (c1, c2) = (called.clone(), called);
    let service = AppService {
        visible: Arc::new(AtomicBool::new(false)),
        on_start_capture: Arc::new(move |_| c1.store(true, Ordering::SeqCst)),
        on_show_main: Arc::new(move || c2.store(true, Ordering::SeqCst)),
        on_show_picker: Arc::new(|_| {}),
        trust,
    };
    let server_conn = bus.connect().await;
    server_conn.object_server().at("/org/knivchit/App", service).await.unwrap();
    server_conn.request_name(name.to_string()).await.unwrap();
    // la conexión del servidor debe seguir viva mientras dura el test
    std::mem::forget(server_conn);
    let client_conn = bus.connect().await;
    zbus::Proxy::new(&client_conn, name.to_string(), "/org/knivchit/App", "org.knivchit.App")
        .await
        .unwrap()
}

fn this_process() -> (u32, String) {
    use std::os::unix::fs::MetadataExt;
    let uid = std::fs::metadata("/proc/self").unwrap().uid();
    let exe = knivchit_lib::dbus::exe_name_of(&std::env::current_exe().unwrap()).unwrap();
    (uid, exe)
}

#[tokio::test]
async fn enforced_denies_start_capture_from_a_process_that_is_not_gnome_shell() {
    let bus = PrivateBus::spawn();
    let called = Arc::new(AtomicBool::new(false));
    let (my_uid, _) = this_process();
    let trust = CallerTrust::Enforced { my_uid, my_exe_name: "knivchit".into() };
    let proxy = enforced_proxy(&bus, "org.knivchit.App.DenyTest", trust, called.clone()).await;

    let err = proxy.call_method("StartCapture", &()).await.unwrap_err();
    assert!(err.to_string().contains("AccessDenied"), "{err}");
    assert!(!called.load(Ordering::SeqCst), "el callback no debe ejecutarse");
}

#[tokio::test]
async fn enforced_denies_show_main_from_another_user_or_another_binary() {
    let bus = PrivateBus::spawn();
    let (my_uid, exe) = this_process();
    for (name, trust) in [
        (
            "org.knivchit.App.WrongUid",
            CallerTrust::Enforced { my_uid: my_uid + 1, my_exe_name: exe.clone() },
        ),
        (
            "org.knivchit.App.WrongExe",
            CallerTrust::Enforced { my_uid, my_exe_name: "otro-binario".into() },
        ),
    ] {
        let called = Arc::new(AtomicBool::new(false));
        let proxy = enforced_proxy(&bus, name, trust, called.clone()).await;
        assert!(proxy.call_method("ShowMain", &()).await.is_err(), "{name}");
        assert!(!called.load(Ordering::SeqCst), "{name}");
    }
}

#[tokio::test]
async fn enforced_allows_show_main_from_the_same_user_and_binary() {
    let bus = PrivateBus::spawn();
    let called = Arc::new(AtomicBool::new(false));
    let (my_uid, exe) = this_process();
    let trust = CallerTrust::Enforced { my_uid, my_exe_name: exe };
    let proxy = enforced_proxy(&bus, "org.knivchit.App.AllowTest", trust, called.clone()).await;

    proxy.call_method("ShowMain", &()).await.unwrap();
    assert!(called.load(Ordering::SeqCst));
}

// ------------------------------------------------------------ ShowPicker

type PickerTabs = Arc<std::sync::Mutex<Vec<String>>>;

async fn picker_proxy(bus: &PrivateBus, name: &str, trust: CallerTrust) -> (zbus::Proxy<'static>, PickerTabs) {
    let tabs = PickerTabs::default();
    let sink = tabs.clone();
    let service = AppService {
        visible: Arc::new(AtomicBool::new(false)),
        on_start_capture: Arc::new(|_| {}),
        on_show_main: Arc::new(|| {}),
        on_show_picker: Arc::new(move |tab| sink.lock().unwrap().push(tab)),
        trust,
    };
    let server_conn = bus.connect().await;
    server_conn.object_server().at("/org/knivchit/App", service).await.unwrap();
    server_conn.request_name(name.to_string()).await.unwrap();
    std::mem::forget(server_conn);
    let client_conn = bus.connect().await;
    let proxy = zbus::Proxy::new(&client_conn, name.to_string(), "/org/knivchit/App", "org.knivchit.App")
        .await
        .unwrap();
    (proxy, tabs)
}

#[tokio::test]
async fn show_picker_passes_a_known_tab_to_the_callback() {
    let bus = PrivateBus::spawn();
    let (proxy, tabs) = picker_proxy(&bus, "org.knivchit.App.PickerTab", CallerTrust::AllowAny).await;

    proxy.call_method("ShowPicker", &("emoji",)).await.unwrap();
    proxy.call_method("ShowPicker", &("clipboard",)).await.unwrap();
    assert_eq!(*tabs.lock().unwrap(), ["emoji", "clipboard"]);
}

#[tokio::test]
async fn show_picker_rejects_an_unknown_tab_without_calling_back() {
    let bus = PrivateBus::spawn();
    let (proxy, tabs) = picker_proxy(&bus, "org.knivchit.App.PickerBadTab", CallerTrust::AllowAny).await;

    for bad in ["otra", "", "Emoji", "emoji\n"] {
        let err = proxy.call_method("ShowPicker", &(bad,)).await.unwrap_err();
        assert!(err.to_string().contains("InvalidArgs"), "{bad:?}: {err}");
    }
    assert!(tabs.lock().unwrap().is_empty());
}

#[tokio::test]
async fn enforced_denies_show_picker_from_a_process_that_is_not_gnome_shell() {
    let bus = PrivateBus::spawn();
    let (my_uid, _) = this_process();
    let trust = CallerTrust::Enforced { my_uid, my_exe_name: "knivchit".into() };
    let (proxy, tabs) = picker_proxy(&bus, "org.knivchit.App.PickerDeny", trust).await;

    let err = proxy.call_method("ShowPicker", &("emoji",)).await.unwrap_err();
    assert!(err.to_string().contains("AccessDenied"), "{err}");
    assert!(tabs.lock().unwrap().is_empty());
}

fn allow_any_service() -> AppService {
    AppService {
        visible: Arc::new(AtomicBool::new(false)),
        on_start_capture: Arc::new(|_| {}),
        on_show_main: Arc::new(|| {}),
        on_show_picker: Arc::new(|_| {}),
        trust: CallerTrust::AllowAny,
    }
}

#[tokio::test]
async fn serve_app_fails_when_a_stranger_owns_the_name_and_never_queues() {
    let bus = PrivateBus::spawn();
    let stranger = bus.connect().await;
    stranger.request_name("org.knivchit.App").await.unwrap();

    let result = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        knivchit_lib::dbus::serve_app_on(bus.builder(), allow_any_service()),
    )
    .await
    .expect("serve_app_on debe fallar al instante, no esperar en cola");
    assert!(
        matches!(result, Err(zbus::Error::NameTaken)),
        "con el nombre ocupado serve_app_on debe devolver NameTaken, dio {result:?}"
    );

    // Si hubiera quedado en cola, heredaría el nombre cuando el extraño muere.
    stranger.graceful_shutdown().await;
    let observer = bus.connect().await;
    let dbus = zbus::fdo::DBusProxy::new(&observer).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let has_owner = dbus
        .name_has_owner("org.knivchit.App".try_into().unwrap())
        .await
        .unwrap();
    assert!(!has_owner, "el nombre debe quedar libre: la app no hereda de la cola");
}

// El defecto de zbus permite reemplazar y reemplazarse: la app no debe hacer ninguna de las dos cosas.
#[tokio::test]
async fn serve_app_does_not_take_the_name_from_an_owner_that_allows_replacement() {
    let bus = PrivateBus::spawn();
    let stranger = bus.connect().await;
    stranger
        .request_name_with_flags("org.knivchit.App", RequestNameFlags::AllowReplacement | RequestNameFlags::DoNotQueue)
        .await
        .unwrap();

    let result = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        knivchit_lib::dbus::serve_app_on(bus.builder(), allow_any_service()),
    )
    .await
    .expect("serve_app_on debe fallar al instante");
    assert!(matches!(result, Err(zbus::Error::NameTaken)), "dio {result:?}");

    let dbus = zbus::fdo::DBusProxy::new(&stranger).await.unwrap();
    let owner = dbus.get_name_owner("org.knivchit.App".try_into().unwrap()).await.unwrap();
    assert_eq!(owner.as_str(), stranger.unique_name().unwrap().as_str(), "el dueño sigue siendo el extraño");
}

#[tokio::test]
async fn a_stranger_cannot_replace_the_app_as_owner_of_the_name() {
    let bus = PrivateBus::spawn();
    let app_builder = bus.builder();
    tokio::spawn(knivchit_lib::dbus::serve_app_on(app_builder, allow_any_service()));

    let stranger = bus.connect().await;
    let dbus = zbus::fdo::DBusProxy::new(&stranger).await.unwrap();
    let name: zbus::names::BusName = "org.knivchit.App".try_into().unwrap();
    let mut app_owner = None;
    for _ in 0..50 {
        if let Ok(owner) = dbus.get_name_owner(name.clone()).await {
            app_owner = Some(owner);
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let app_owner = app_owner.expect("la app debe llegar a poseer el nombre");

    let attempt = stranger
        .request_name_with_flags("org.knivchit.App", RequestNameFlags::ReplaceExisting | RequestNameFlags::DoNotQueue)
        .await;
    assert!(attempt.is_err(), "un extraño con ReplaceExisting no debe poder tomar el nombre: {attempt:?}");
    let owner = dbus.get_name_owner(name).await.unwrap();
    assert_eq!(owner, app_owner, "el dueño sigue siendo la app");
}
