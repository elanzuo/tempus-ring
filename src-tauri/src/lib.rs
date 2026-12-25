pub mod commands;
pub mod services;
mod tray;

use commands::{
    clear_statistics, close_settings_window, commit_statistics, control_timer, get_storage_size,
    get_timer_state, load_preferences, load_statistics, open_settings_window, reminder_unavailable,
    save_preferences, save_statistic, set_tray_language, test_notification,
};
use services::{native_reminders, StorageService, TimerManager};
use tauri::{Emitter, Manager, WindowEvent};
use tray::create_tray;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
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
                let app = handle.clone();
                if let Err(e) =
                    handle.run_on_main_thread(move || tray::update_tray_menu(&app, update))
                {
                    eprintln!("Tray refresh failed: {e}");
                }
            })?);

            // Close any open settings window when the main window closes.
            if let Some(main_window) = app.get_webview_window(commands::window::MAIN_WINDOW_LABEL) {
                let app_handle = app.handle().clone();
                main_window.on_window_event(move |event| {
                    if matches!(event, WindowEvent::Destroyed) {
                        if let Err(e) = commands::window::destroy_settings_window(&app_handle) {
                            eprintln!("Failed to close settings window on shutdown: {e}");
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            reminder_unavailable,
            test_notification,
            set_tray_language,
            control_timer,
            get_timer_state,
            save_preferences,
            load_preferences,
            save_statistic,
            load_statistics,
            clear_statistics,
            commit_statistics,
            get_storage_size,
            open_settings_window,
            close_settings_window
        ]);

    // 只在桌面端添加 opener 插件
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_opener::init());
    }

    if let Err(error) = builder.run(tauri::generate_context!()) {
        eprintln!("Tempus Ring failed to run: {error}");
        std::process::exit(1);
    }
}
