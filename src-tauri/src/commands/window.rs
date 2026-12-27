use crate::services::locale;
use std::{collections::HashSet, sync::Mutex, time::Duration};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const MAIN_WINDOW_LABEL: &str = "main";
const SETTINGS_WINDOW_CLOSED_EVENT: &str = "settings:window-closed";

/// Restore the existing timer without recreating the webview or resetting its state.
pub(crate) fn restore_main<R: Runtime>(window: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

#[derive(Default)]
pub struct LoadingSettings(Mutex<HashSet<String>>);

impl LoadingSettings {
    fn pending(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.0.lock().expect("settings startup lock poisoned")
    }

    // Only one of the first render, timeout or teardown can claim this instance.
    fn finish(&self, label: &str) -> bool {
        self.pending().remove(label)
    }
}

// Match --settings-surface-bg while the native compositor attaches the WebView.
fn settings_background(theme: Option<&str>) -> Color {
    match theme {
        Some("nightfall") => Color(22, 32, 50, 255),
        Some("dawn-dusk") => Color(253, 251, 248, 255),
        _ => Color(255, 255, 255, 255),
    }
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
        // A second click during startup must not expose an unfinished window.
        if app
            .state::<LoadingSettings>()
            .pending()
            .contains(window.label())
        {
            return Ok(());
        }
        window.unminimize()?;
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }

    // A delayed focus request must never recreate an already destroyed instance.
    if focus_only {
        return Ok(());
    }
    let loading = app.state::<LoadingSettings>();
    let label = settings_label(id);
    loading.pending().insert(label.clone());
    let window = WebviewWindowBuilder::new(
        app,
        label.clone(),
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
    .background_color(settings_background(theme))
    .visible(false)
    .focused(false)
    .build()
    .inspect_err(|_| {
        loading.finish(&label);
    })?;

    let handle = app.clone();
    window.on_window_event(move |event| {
        // Never block native window close; let the main window roll back any unsaved preview.
        if !matches!(event, WindowEvent::Destroyed) {
            return;
        }
        handle
            .state::<LoadingSettings>()
            .finish(&settings_label(id));
        if handle.get_webview_window(MAIN_WINDOW_LABEL).is_some() {
            if let Err(e) = handle.emit_to(MAIN_WINDOW_LABEL, SETTINGS_WINDOW_CLOSED_EVENT, id) {
                eprintln!("Settings closed notification failed: {e}");
            }
        }
    });

    // Even a failed module import must release the editing session via Destroyed.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        if !app.state::<LoadingSettings>().finish(&label) {
            return;
        }
        if let Some(window) = app.get_webview_window(&label) {
            eprintln!("Settings window {label} did not finish loading");
            if let Err(error) = window.destroy() {
                eprintln!("Failed to dismiss unresponsive settings: {error}");
            }
        }
    });
    Ok(())
}

/// Only the calling settings instance can reveal itself after its first render.
#[tauri::command]
pub async fn reveal_settings_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if !window.state::<LoadingSettings>().finish(window.label()) {
        return Ok(());
    }
    if let Err(error) = window.show() {
        window.destroy().map_err(|cleanup| {
            format!("Settings show failed: {error}, cleanup failed: {cleanup}")
        })?;
        return Err(format!("Failed to show settings: {error}"));
    }
    window
        .set_focus()
        .map_err(|error| format!("Failed to focus settings: {error}"))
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
    use super::{
        settings_background, settings_label, settings_title, settings_url, LoadingSettings,
    };

    #[test]
    fn timeout_cannot_claim_a_rendered_window_or_consume_another_startup() {
        let loading = LoadingSettings::default();
        loading
            .pending()
            .extend([settings_label(1), settings_label(2)]);
        assert!(loading.finish("settings-1"));
        assert!(!loading.finish("settings-1"));
        assert!(loading.finish("settings-2"));
    }

    #[test]
    fn startup_colors_match_settings_surfaces() {
        let css = include_str!("../../../src/styles/theme-colors.css");
        for theme in crate::services::storage::THEMES {
            let color = settings_background(Some(theme));
            let surface = format!(
                "--settings-surface-bg: #{:02x}{:02x}{:02x};",
                color.0, color.1, color.2
            );
            let (_, section) = css.split_once(&format!(".theme-{theme} {{")).unwrap();
            assert!(
                section.split('}').next().unwrap().contains(&surface),
                "{theme}"
            );
        }
    }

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
