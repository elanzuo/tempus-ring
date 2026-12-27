use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager, Runtime,
};

use crate::commands::window::{restore_main, MAIN_WINDOW_LABEL};
use crate::services::timer_state::{
    Action, Intent, TimerControl, TimerPhase, TimerStatus, TimerUpdate,
};
use crate::services::{
    locale::{dictionary, lookup},
    TimerManager, UserPreferences,
};

#[cfg(target_os = "macos")]
const TRAY_TEMPLATE: tauri::image::Image<'static> =
    tauri::include_image!("icons/tray-template.png");

struct Controls<R: Runtime> {
    primary: MenuItem<R>,
    reset: MenuItem<R>,
    settings: MenuItem<R>,
    show_hide: MenuItem<R>,
    quit: MenuItem<R>,
    displayed: Mutex<TrayState>,
}

#[derive(Clone, Copy)]
struct Displayed {
    status: TimerStatus,
    target: TimerControl,
    phase: TimerPhase,
    remaining: u32,
    locale: &'static serde_json::Value,
}
impl Displayed {
    fn text(self, section: &str, key: &'static str) -> &'static str {
        lookup(self.locale, |data| data[section][key].as_str()).unwrap_or_else(|| {
            eprintln!("Missing built-in tray translation: {section}.{key}");
            key
        })
    }

    fn tooltip(self) -> String {
        let phase = self.text(
            "timer",
            match self.phase {
                TimerPhase::Work => "work",
                TimerPhase::ShortBreak => "shortBreak",
                TimerPhase::LongBreak => "longBreak",
            },
        );
        let status = match self.status {
            TimerStatus::Waiting => self.text("tray", "waiting"),
            TimerStatus::Running => self.text("tray", "running"),
            TimerStatus::Paused => self.text("timer", "paused"),
        };
        format!(
            "Tempus Ring - {phase} ({status}) {}:{:02}",
            self.remaining / 60,
            self.remaining % 60
        )
    }

    fn primary(self) -> (&'static str, Intent) {
        match self.status {
            TimerStatus::Waiting => (self.text("tray", "start"), Intent::Start),
            TimerStatus::Running => (self.text("tray", "pause"), Intent::Pause),
            TimerStatus::Paused => (self.text("tray", "resume"), Intent::Resume),
        }
    }
    fn action(self, id: &str) -> Option<Action> {
        let intent = match id {
            "reset" => Intent::Reset,
            "start_pause" => self.primary().1,
            _ => return None,
        };
        Some(Action::Control(intent, self.target))
    }
}

/// Creates and configures the system tray for the Tempus Ring application
pub fn create_tray<R: Runtime>(app: &App<R>, prefs: &UserPreferences) -> tauri::Result<()> {
    // Create menu items
    let displayed = Displayed {
        status: TimerStatus::Waiting,
        target: TimerControl::INITIAL,
        phase: TimerPhase::Work,
        remaining: prefs.work_duration,
        locale: dictionary(&prefs.language),
    };
    let start_pause = MenuItem::with_id(
        app,
        "start_pause",
        displayed.primary().0,
        true,
        None::<&str>,
    )?;
    let reset = MenuItem::with_id(
        app,
        "reset",
        displayed.text("tray", "reset"),
        false,
        None::<&str>,
    )?;
    let settings = MenuItem::with_id(
        app,
        "settings",
        displayed.text("tray", "settings"),
        true,
        None::<&str>,
    )?;
    let show_hide = MenuItem::with_id(
        app,
        "show_hide",
        displayed.text("tray", "showHide"),
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(
        app,
        "quit",
        displayed.text("tray", "quit"),
        true,
        None::<&str>,
    )?;

    // Create the menu
    let menu = Menu::with_items(
        app,
        &[
            &start_pause,
            &reset,
            &separator,
            &settings,
            &show_hide,
            &quit,
        ],
    )?;

    app.manage(Controls {
        primary: start_pause,
        reset,
        settings,
        show_hide,
        quit,
        displayed: Mutex::new(TrayState {
            applied: displayed,
            pending: None,
        }),
    });
    let builder = TrayIconBuilder::with_id("main-tray");
    #[cfg(target_os = "macos")]
    let builder = builder
        .icon_templated(TRAY_TEMPLATE)
        // AppKit's menu loop consumes mouse-up before the window toggle can run.
        .show_menu_on_left_click(false);
    #[cfg(not(target_os = "macos"))]
    let builder = {
        let icon = app.default_window_icon().ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "Missing default window icon for tray",
            )
        })?;
        builder.icon(icon.clone())
    };
    let _tray = builder
        .menu(&menu)
        .tooltip(displayed.tooltip())
        .on_menu_event(|app, event| {
            handle_menu_event(app, event.id.as_ref());
        })
        .on_tray_icon_event(|tray, event| {
            handle_tray_event(tray, event);
        })
        .build(app)?;

    Ok(())
}

/// Handles menu item click events from the system tray
fn handle_menu_event<R: Runtime>(app: &AppHandle<R>, menu_id: &str) {
    match menu_id {
        "start_pause" | "reset" => {
            // Capture the label's meaning before the blocking task can be delayed.
            let controls = app.state::<Controls<R>>();
            let action = match controls.displayed.lock() {
                Ok(state) => state.applied.action(menu_id),
                Err(e) => {
                    eprintln!("Tray controls unavailable: {e}");
                    return;
                }
            };
            let Some(action) = action else { return };
            let Some(timer) = app.try_state::<TimerManager>() else {
                eprintln!("Timer is not initialized");
                return;
            };
            let timer = timer.inner().clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(e) = timer.send(action) {
                    eprintln!("Tray timer action failed: {e}");
                }
            });
        }
        "settings" => {
            if let Err(e) = app.emit_to("main", "settings:open-requested", ()) {
                eprintln!("Tray settings open failed: {e}");
            }
        }
        "show_hide" => toggle_window(app),
        "quit" => app.exit(0),
        _ => {}
    }
}

fn should_hide(visible: bool, minimized: bool) -> bool {
    visible && !minimized
}

fn toggle_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        eprintln!("Main window unavailable");
        return;
    };
    let result = window.is_visible().and_then(|visible| {
        if should_hide(visible, window.is_minimized()?) {
            window.hide()
        } else {
            restore_main(&window)
        }
    });
    if let Err(e) = result {
        eprintln!("Could not toggle main window: {e}");
    }
}

fn handle_tray_event<R: Runtime>(tray: &tauri::tray::TrayIcon<R>, event: TrayIconEvent) {
    if let TrayIconEvent::Click {
        button: MouseButton::Left,
        button_state: MouseButtonState::Up,
        ..
    } = event
    {
        toggle_window(tray.app_handle());
    }
}

struct TrayState {
    applied: Displayed,
    pending: Option<Displayed>,
}

// Keep the desired state after partial writes, but only advertise a fully applied action.
// Both writers run on the main thread. Never hold the action lock across menu calls.
fn update_display(
    state: &Mutex<TrayState>,
    change: impl FnOnce(&mut Displayed),
    apply: impl FnOnce(Option<Displayed>, Displayed) -> Result<(), String>,
) -> Result<(), String> {
    let lock = || state.lock().map_err(|e| e.to_string());
    let (previous, mut next) = {
        let state = lock()?;
        (
            state.pending.is_none().then_some(state.applied),
            state.pending.unwrap_or(state.applied),
        )
    };
    change(&mut next);
    let result = apply(previous, next);
    let mut state = lock()?;
    if result.is_ok() {
        state.applied = next;
        state.pending = None;
    } else {
        state.pending = Some(next);
    }
    result
}

fn refresh<R: Runtime>(
    app: &AppHandle<R>,
    change: impl FnOnce(&mut Displayed),
) -> Result<(), String> {
    let controls = app
        .try_state::<Controls<R>>()
        .ok_or("Tray not initialized")?;
    update_display(&controls.displayed, change, |previous, next| {
        let err = |e: tauri::Error| format!("Failed to update tray: {e}");
        if previous.is_none_or(|old| !std::ptr::eq(old.locale, next.locale)) {
            for (item, key) in [
                (&controls.reset, "reset"),
                (&controls.settings, "settings"),
                (&controls.show_hide, "showHide"),
                (&controls.quit, "quit"),
            ] {
                item.set_text(next.text("tray", key)).map_err(err)?;
            }
        }
        if previous.is_none_or(|old| old.status != next.status) {
            controls
                .reset
                .set_enabled(next.status != TimerStatus::Waiting)
                .map_err(err)?;
        }
        app.tray_by_id("main-tray")
            .ok_or("Tray icon unavailable")?
            .set_tooltip(Some(next.tooltip()))
            .map_err(err)?;
        // Keep the visible primary intent in sync with the committed action target.
        if previous.is_none_or(|old| old.primary().0 != next.primary().0) {
            controls.primary.set_text(next.primary().0).map_err(err)?;
        }
        Ok(())
    })
}

pub(crate) fn set_language<R: Runtime>(app: &AppHandle<R>, language: &str) -> Result<(), String> {
    refresh(app, |next| next.locale = dictionary(language))
}

/// Refresh the action target even when only the timer generation changes.
pub fn update_tray_menu<R: Runtime>(app: &AppHandle<R>, update: TimerUpdate) {
    if let Err(e) = refresh(app, |next| {
        next.target = update.control;
        next.phase = update.snapshot.phase;
        next.remaining = update.snapshot.remaining_time;
        next.status = update.snapshot.status;
    }) {
        eprintln!("Tray refresh failed: {e}");
    }
}

#[cfg(test)]
mod tests;
