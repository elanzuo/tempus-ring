use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const SETTINGS_WINDOW_LABEL: &str = "settings";
const SETTINGS_WINDOW_CLOSED_EVENT: &str = "settings:window-closed";

#[tauri::command]
pub fn set_tray_language(app: AppHandle, language: String) -> Result<(), String> {
    crate::tray::set_language(&app, &language)
}

fn settings_url(theme: Option<&str>) -> String {
    match theme {
        Some(name) if crate::services::storage::THEMES.contains(&name) => {
            format!("index.html?window=settings&theme={name}")
        }
        _ => "index.html?window=settings".to_string(),
    }
}

/// Show an existing settings window or create a dedicated preferences window.
pub fn show_settings_window<R: Runtime>(
    app: &AppHandle<R>,
    theme: Option<&str>,
) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }

    let window = WebviewWindowBuilder::new(
        app,
        SETTINGS_WINDOW_LABEL,
        WebviewUrl::App(settings_url(theme).into()),
    )
    .title("Settings")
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
            if let Err(e) = handle.emit_to(MAIN_WINDOW_LABEL, SETTINGS_WINDOW_CLOSED_EVENT, ()) {
                eprintln!("Settings closed notification failed: {e}");
            }
        }
    });

    Ok(())
}

/// Destroy the dedicated settings window programmatically (e.g. after Save or Cancel).
pub fn destroy_settings_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        window.destroy()?;
    }
    Ok(())
}

#[tauri::command]
pub async fn open_settings_window(app: AppHandle, theme: Option<String>) -> Result<(), String> {
    show_settings_window(&app, theme.as_deref())
        .map_err(|e| format!("Failed to open settings window: {e}"))
}

#[tauri::command]
pub async fn close_settings_window(app: AppHandle) -> Result<(), String> {
    let Some(settings) = app.get_webview_window(SETTINGS_WINDOW_LABEL) else {
        return Ok(());
    };
    let was_focused = settings
        .is_focused()
        .map_err(|e| format!("Cannot read settings focus: {e}"))?;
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
    use super::settings_url;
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
