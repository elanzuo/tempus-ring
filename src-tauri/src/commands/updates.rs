use crate::services::updates::{Action, Status, Updates};
use tauri::{AppHandle, State};

#[tauri::command]
pub fn update_status(updates: State<'_, Updates>) -> Status {
    updates.snapshot()
}

#[tauri::command]
pub async fn update_action(
    app: AppHandle,
    window: tauri::WebviewWindow,
    updates: State<'_, Updates>,
    action: Action,
) -> Result<(), String> {
    if !window.label().starts_with("settings-") {
        return Err("Updates require the settings window".into());
    }
    updates.run(&app, action, false).await
}
