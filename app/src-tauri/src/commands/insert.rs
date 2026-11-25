//! `insert_text`: el panel pide insertar el emoji elegido con un clic. La app lo valida y escribe UN
//! marco por el canal privado; la extensión decide si inserta (sesión, permiso de gesto, destino) y
//! no contesta, así que el éxito solo significa «enviado». El contenido nunca va a ningún log.

use std::sync::Arc;

use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

use super::picker::{check_picker_label, EmojiSet};
use crate::dbus::channel::{ChannelEnd, SendError};

/// Tope de `extension/lib/insertFilter.js` (MAX_BYTES).
const MAX_INSERT_BYTES: usize = 36;

/// Lo que la app puede comprobar del filtro de la extensión sin reimplementar su regla de emoji: el
/// tope de bytes y la ausencia de controles. La regla de «una secuencia de emoji» la cubre que el
/// texto sea exactamente un emoji del catálogo; la puerta real sigue siendo la extensión.
fn fits_extension_limits(text: &str) -> bool {
    text.len() <= MAX_INSERT_BYTES && !text.chars().any(char::is_control)
}

fn insert_text_with(
    caller_label: &str,
    panel_active: bool,
    set: &EmojiSet,
    text: &str,
    send: impl FnOnce(&str) -> Result<(), SendError>,
) -> Result<(), String> {
    check_picker_label(caller_label).map_err(|_| "not_picker".to_string())?;
    if !panel_active {
        return Err("panel_inactive".to_string());
    }
    if !set.contains(text) || !fits_extension_limits(text) {
        return Err("not_insertable".to_string());
    }
    send(text).map_err(|_| "channel_unavailable".to_string())
}

/// Solo desde el panel visible y con foco: el clic que lo pide acaba de ocurrir en él. Si el gestor
/// de ventanas no responde, el panel no cuenta como activo.
fn panel_is_active(visible: tauri::Result<bool>, focused: tauri::Result<bool>) -> bool {
    visible.unwrap_or(false) && focused.unwrap_or(false)
}

#[tauri::command]
pub async fn insert_text<R: Runtime>(
    window: WebviewWindow<R>,
    app: AppHandle<R>,
    channel: State<'_, Arc<ChannelEnd>>,
    text: String,
) -> Result<(), String> {
    let set = app.try_state::<EmojiSet>().ok_or_else(|| "insert_unavailable".to_string())?;
    let panel_active = panel_is_active(window.is_visible(), window.is_focused());
    insert_text_with(window.label(), panel_active, &set, &text, |t| channel.send_text(t))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::picker::{EmojiSet, PICKER_LABEL};
    use crate::dbus::channel::SendError;

    const EMOJIS: &str = r#"[{"char":"🧉"},{"char":"👨‍👩‍👧‍👦"},{"char":"😀\n"},{"char":"😀😀😀😀😀😀😀😀😀😀"}]"#;

    fn insert(label: &str, panel_active: bool, text: &str, sent: &mut Vec<String>) -> Result<(), String> {
        let set = EmojiSet::from_json(EMOJIS).unwrap();
        insert_text_with(label, panel_active, &set, text, |t| {
            sent.push(t.to_string());
            Ok(())
        })
    }

    #[test]
    fn a_catalog_emoji_from_the_active_panel_goes_out_as_is() {
        let mut sent = Vec::new();
        assert_eq!(insert(PICKER_LABEL, true, "🧉", &mut sent), Ok(()));
        assert_eq!(insert(PICKER_LABEL, true, "👨‍👩‍👧‍👦", &mut sent), Ok(()));
        assert_eq!(sent, ["🧉", "👨‍👩‍👧‍👦"]);
    }

    #[test]
    fn nothing_is_sent_from_another_window_or_an_inactive_panel() {
        let mut sent = Vec::new();
        assert_eq!(insert("main", true, "🧉", &mut sent), Err("not_picker".to_string()));
        assert_eq!(insert(PICKER_LABEL, false, "🧉", &mut sent), Err("panel_inactive".to_string()));
        assert!(sent.is_empty());
    }

    #[test]
    fn only_a_single_short_catalog_emoji_without_controls_is_insertable() {
        let mut sent = Vec::new();
        for text in ["🍕", "a", "", "😀\n", "😀😀😀😀😀😀😀😀😀😀"] {
            assert_eq!(insert(PICKER_LABEL, true, text, &mut sent), Err("not_insertable".to_string()), "{text:?}");
        }
        assert!(sent.is_empty());
    }

    #[test]
    fn the_panel_is_active_only_when_visible_and_focused() {
        assert!(panel_is_active(Ok(true), Ok(true)));
        assert!(!panel_is_active(Ok(true), Ok(false)), "tapado o sin foco");
        assert!(!panel_is_active(Ok(false), Ok(true)), "oculto");
        assert!(!panel_is_active(Err(tauri::Error::WindowNotFound), Ok(true)), "sin respuesta del gestor de ventanas");
        assert!(!panel_is_active(Ok(true), Err(tauri::Error::WindowNotFound)));
    }

    // El panel no compone tonos: como `pick_emoji`, solo vale el emoji tal como está en el catálogo.
    #[test]
    fn a_skin_tone_the_catalog_does_not_list_is_not_insertable() {
        let mut sent = Vec::new();
        let set = EmojiSet::from_json(r#"[{"char":"👍"}]"#).unwrap();
        for toned in ["👍🏽", "👍🏻", "🏽"] {
            let outcome = insert_text_with(PICKER_LABEL, true, &set, toned, |t| {
                sent.push(t.to_string());
                Ok(())
            });
            assert_eq!(outcome, Err("not_insertable".to_string()), "{toned}");
        }
        assert!(sent.is_empty());
    }

    #[test]
    fn without_a_channel_the_error_is_stable() {
        let set = EmojiSet::from_json(EMOJIS).unwrap();
        let outcome = insert_text_with(PICKER_LABEL, true, &set, "🧉", |_| Err(SendError::Unavailable));
        assert_eq!(outcome, Err("channel_unavailable".to_string()));
    }

    #[test]
    fn every_emoji_of_the_catalog_fits_the_extension_filter_limits() {
        #[derive(serde::Deserialize)]
        struct Entry {
            char: String,
        }
        let entries: Vec<Entry> = serde_json::from_str(include_str!("../../../src/lib/emoji/emoji-data.json")).unwrap();
        for entry in entries {
            assert!(fits_extension_limits(&entry.char), "{:?}", entry.char);
        }
    }
}
