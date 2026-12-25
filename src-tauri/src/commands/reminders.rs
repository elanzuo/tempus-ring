use crate::services::native_reminders::{self, Health, Unavailable};
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn reminder_unavailable(
    app: AppHandle,
    health: State<'_, Health>,
    retry: bool,
) -> Result<Unavailable, String> {
    native_reminders::check_availability(&app, &health, retry).await
}

#[tauri::command]
pub async fn test_notification(
    app: AppHandle,
    health: State<'_, Health>,
    language: String,
) -> Result<(), String> {
    let health = health.inner().clone();
    super::blocking(move || native_reminders::send_test(&app, &health, &language)).await
}
