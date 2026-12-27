use crate::services::locale;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const MAIN_WINDOW_LABEL: &str = "main";
const SETTINGS_WINDOW_CLOSED_EVENT: &str = "settings:window-closed";

/// Restore the existing timer without recreating the webview or resetting its state.
pub(crate) fn restore_main<R: Runtime>(window: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

fn settings_label(id: u32) -> String {
    format!("settings-{id}")
}

fn settings_url(theme: Option<&str>) -> String {
    match theme {
        Some(name) if crate::services::storage::THEMES.contains(&name) => {
            format!("index.html?window=settings&theme={name}")
        }
        _ => "index.html?window=settings".to_string(),
    }
}

fn settings_title(language: &str) -> String {
    let title = locale::lookup(locale::dictionary(language), |data| {
        data["settings"]["title"].as_str()
    })
    .unwrap_or("Settings");
    format!("{title} — Tempus Ring")
}

/// Show an existing settings window or create a dedicated preferences window.
pub fn show_settings_window<R: Runtime>(
    app: &AppHandle<R>,
    id: u32,
    theme: Option<&str>,
    language: &str,
    focus_only: bool,
) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(&settings_label(id)) {
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }

    // A delayed focus request must never recreate an already destroyed instance.
    if focus_only {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(
        app,
        settings_label(id),
        WebviewUrl::App(format!("{}&id={id}", settings_url(theme)).into()),
    )
    .title(settings_title(language))
    .on_document_title_changed(|window, title| {
        if title.ends_with(" — Tempus Ring") {
            if let Err(error) = window.set_title(&title) {
                eprintln!("Failed to localize settings title: {error}");
            }
        }
    })
    .inner_size(540.0, 460.0)
    .min_inner_size(460.0, 420.0)
    .resizable(true)
    .center()
    .focused(true)
    .build()?;

    let handle = app.clone();
    window.on_window_event(move |event| {
        // Never block native window close; let the main window roll back any unsaved preview.
        if matches!(event, WindowEvent::Destroyed)
            && handle.get_webview_window(MAIN_WINDOW_LABEL).is_some()
        {
            if let Err(e) = handle.emit_to(MAIN_WINDOW_LABEL, SETTINGS_WINDOW_CLOSED_EVENT, id) {
                eprintln!("Settings closed notification failed: {e}");
            }
        }
    });

    Ok(())
}

/// Clean up any remaining settings instances during main window shutdown.
pub fn destroy_settings_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    for (label, window) in app.webview_windows() {
        if label.starts_with("settings-") {
            window.destroy()?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn open_settings_window(
    app: AppHandle,
    id: u32,
    theme: Option<String>,
    language: String,
    focus_only: bool,
) -> Result<(), String> {
    show_settings_window(&app, id, theme.as_deref(), &language, focus_only)
        .map_err(|e| format!("Failed to open settings window: {e}"))
}

#[tauri::command]
pub async fn close_settings_window(app: AppHandle, id: u32) -> Result<(), String> {
    let Some(settings) = app.get_webview_window(&settings_label(id)) else {
        return Ok(());
    };
    let was_focused = settings.is_focused().unwrap_or_else(|error| {
        eprintln!("Cannot read settings focus before closing: {error}");
        false
    });
    settings
        .destroy()
        .map_err(|e| format!("Failed to close settings window: {e}"))?;
    // Return keyboard shortcuts to the timer without revealing a hidden tray window.
    if was_focused {
        if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
            if main
                .is_visible()
                .map_err(|e| format!("Cannot read timer visibility: {e}"))?
                && !main
                    .is_minimized()
                    .map_err(|e| format!("Cannot read timer minimized state: {e}"))?
            {
                main.set_focus()
                    .map_err(|e| format!("Cannot focus timer: {e}"))?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{settings_label, settings_title, settings_url};

    #[test]
    fn settings_instances_have_distinct_targets_and_localized_titles() {
        assert_eq!(settings_label(1), "settings-1");
        assert_ne!(settings_label(1), settings_label(2));
        for (lang, title) in [
            ("en", "Settings"),
            ("zh-CN", "设置"),
            ("zh-TW", "設定"),
            ("ja", "設定"),
        ] {
            assert_eq!(settings_title(lang), format!("{title} — Tempus Ring"));
        }
    }

    #[test]
    fn settings_urls_accept_only_supported_themes() {
        for name in crate::services::storage::THEMES {
            assert_eq!(
                settings_url(Some(name)),
                format!("index.html?window=settings&theme={name}")
            );
        }
        for name in [None, Some("nightfall&window=main"), Some("unknown")] {
            assert_eq!(settings_url(name), "index.html?window=settings");
        }
    }
}
