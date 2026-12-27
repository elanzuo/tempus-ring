pub mod commands;
pub mod services;
mod tray;

use commands::{
    clear_statistics, close_settings_window, commit_statistics, control_timer, get_storage_size,
    get_timer_state, load_preferences, load_statistics, open_settings_window, reminder_unavailable,
    reveal_settings_window, save_preferences, set_tray_language, test_notification,
};
use services::{native_reminders, StorageService, TimerManager};
use tauri::{Emitter, Manager, WindowEvent};
use tray::create_tray;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(commands::window::LoadingSettings::default())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            // Initialize storage service and add to app state
            let storage_service = StorageService::new(app.handle())
                .map_err(|error| format!("Failed to initialize storage service: {error}"))?;
            let prefs = storage_service.startup_preferences();
            let health = native_reminders::Health::default();
            let reminders = native_reminders::desktop(app.handle().clone(), health.clone())?;
            app.manage(health);
            app.manage(std::sync::Arc::new(storage_service));
            create_tray(app, &prefs)?;
            let handle = app.handle().clone();
            app.manage(TimerManager::desktop(prefs, reminders, move |update| {
                if let Err(e) = handle.emit("timer-update", update) {
                    eprintln!("Timer event failed: {e}");
                }
                if update.snapshot.status == services::timer_state::TimerStatus::Waiting {
                    if let Some(updates) = handle.try_state::<services::updates::Updates>() {
                        updates.timer_idle(&handle);
                    }
                }
                let app = handle.clone();
                if let Err(e) =
                    handle.run_on_main_thread(move || tray::update_tray_menu(&app, update))
                {
                    eprintln!("Tray refresh failed: {e}");
                }
            })?);

            services::updates::Updates::start(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != commands::window::MAIN_WINDOW_LABEL {
                return;
            }
            match event {
                // Keep the timer and its WebView alive. Explicit quit bypasses window close.
                #[cfg(desktop)]
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    if let Err(e) = window.hide() {
                        eprintln!("Failed to hide main window in tray: {e}");
                    }
                }
                WindowEvent::Destroyed => {
                    if let Err(e) = commands::window::destroy_settings_window(window.app_handle()) {
                        eprintln!("Failed to close settings window on shutdown: {e}");
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::updates::update_status,
            commands::updates::update_action,
            reminder_unavailable,
            test_notification,
            set_tray_language,
            control_timer,
            get_timer_state,
            save_preferences,
            load_preferences,
            load_statistics,
            clear_statistics,
            commit_statistics,
            get_storage_size,
            open_settings_window,
            reveal_settings_window,
            close_settings_window
        ]);

    // 只在桌面端添加 opener 插件
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_opener::init());
    }

    let app = builder
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| {
            eprintln!("Tempus Ring failed to run: {error}");
            std::process::exit(1);
        });
    app.run(|_app, _event| {
        // Reopen always targets the timer, even when a settings window is visible.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = _event {
            let Some(main) = _app.get_webview_window(commands::window::MAIN_WINDOW_LABEL) else {
                eprintln!("Cannot reopen Tempus Ring: main window unavailable");
                return;
            };
            if let Err(error) = commands::window::restore_main(&main) {
                eprintln!("Cannot restore main window from Dock: {error}");
            }
        }
    });
}
