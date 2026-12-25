use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager, Runtime,
};

use crate::services::timer_state::{
    Action, Intent, TimerControl, TimerPhase, TimerStatus, TimerUpdate,
};
use crate::services::{locale::dictionary, TimerManager, UserPreferences};

struct Controls<R: Runtime> {
    primary: MenuItem<R>,
    reset: MenuItem<R>,
    settings: MenuItem<R>,
    show_hide: MenuItem<R>,
    quit: MenuItem<R>,
    displayed: Mutex<Displayed>,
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
    fn text(self, section: &str, key: &str) -> &'static str {
        self.locale[section][key]
            .as_str()
            .or_else(|| dictionary("en")[section][key].as_str())
            .expect("missing built-in tray translation")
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
        displayed: Mutex::new(displayed),
    });
    // Create tray icon with menu
    let _tray = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .icon(app.default_window_icon().unwrap().clone())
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
                Ok(displayed) => displayed.action(menu_id),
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

fn toggle_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        eprintln!("Main window unavailable");
        return;
    };
    let result = window.is_visible().and_then(|visible| {
        if visible {
            window.hide()
        } else {
            window.show()?;
            window.set_focus()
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

// Both writers run on the main thread. Never hold the action lock across menu calls.
fn refresh<R: Runtime>(
    app: &AppHandle<R>,
    change: impl FnOnce(&mut Displayed),
) -> Result<(), String> {
    let controls = app
        .try_state::<Controls<R>>()
        .ok_or("Tray not initialized")?;
    let current = || controls.displayed.lock().map_err(|e| e.to_string());
    let previous = *current()?;
    let mut next = previous;
    change(&mut next);
    let err = |e: tauri::Error| e.to_string();
    if !std::ptr::eq(previous.locale, next.locale) {
        for (item, key) in [
            (&controls.reset, "reset"),
            (&controls.settings, "settings"),
            (&controls.show_hide, "showHide"),
            (&controls.quit, "quit"),
        ] {
            item.set_text(next.text("tray", key)).map_err(err)?;
        }
    }
    if previous.primary().0 != next.primary().0 {
        controls.primary.set_text(next.primary().0).map_err(err)?;
    }
    *current()? = next;
    if previous.status != next.status {
        controls
            .reset
            .set_enabled(next.status != TimerStatus::Waiting)
            .map_err(err)?;
    }
    app.tray_by_id("main-tray")
        .ok_or("Tray icon unavailable")?
        .set_tooltip(Some(next.tooltip()))
        .map_err(err)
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
mod tests {
    use super::*;

    #[test]
    fn menu_actions_retain_the_displayed_intent_and_target() {
        let target = TimerControl {
            period_id: 4,
            control_version: 9,
        };
        for (status, label, intent) in [
            (TimerStatus::Waiting, "Start Timer", Intent::Start),
            (TimerStatus::Running, "Pause Timer", Intent::Pause),
            (TimerStatus::Paused, "Resume Timer", Intent::Resume),
        ] {
            let displayed = Displayed {
                status,
                target,
                phase: TimerPhase::Work,
                remaining: 65,
                locale: dictionary("en"),
            };
            assert_eq!(displayed.primary().0, label);
            for (id, expected) in [("start_pause", intent), ("reset", Intent::Reset)] {
                let Some(Action::Control(actual, captured)) = displayed.action(id) else {
                    panic!("Missing tray action")
                };
                assert_eq!((actual, captured), (expected, target));
            }
        }
    }

    #[test]
    fn tray_locales_cover_all_actions_and_clock_states() {
        for (lang, start) in [
            ("en", "Start Timer"),
            ("zh-CN", "开始计时"),
            ("zh-TW", "開始計時"),
            ("ja", "タイマーを開始"),
            ("unknown", "Start Timer"),
        ] {
            let locale = dictionary(lang);
            for key in [
                "start", "pause", "resume", "reset", "settings", "showHide", "quit", "waiting",
                "running",
            ] {
                assert!(locale["tray"][key].as_str().is_some_and(|v| !v.is_empty()));
            }
            let mut d = Displayed {
                status: TimerStatus::Waiting,
                target: TimerControl::INITIAL,
                phase: TimerPhase::Work,
                remaining: 65,
                locale,
            };
            assert_eq!(d.primary().0, start);
            for (status, phase, phase_key, section, key, action) in [
                (
                    TimerStatus::Waiting,
                    TimerPhase::Work,
                    "work",
                    "tray",
                    "waiting",
                    "start",
                ),
                (
                    TimerStatus::Running,
                    TimerPhase::ShortBreak,
                    "shortBreak",
                    "tray",
                    "running",
                    "pause",
                ),
                (
                    TimerStatus::Paused,
                    TimerPhase::LongBreak,
                    "longBreak",
                    "timer",
                    "paused",
                    "resume",
                ),
            ] {
                d.status = status;
                d.phase = phase;
                assert_eq!(d.primary().0, locale["tray"][action]);
                assert_eq!(
                    d.tooltip(),
                    format!(
                        "Tempus Ring - {} ({}) 1:05",
                        locale["timer"][phase_key].as_str().unwrap(),
                        locale[section][key].as_str().unwrap()
                    )
                );
            }
        }
    }
}
