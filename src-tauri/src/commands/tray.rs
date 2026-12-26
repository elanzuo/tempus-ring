use tauri::AppHandle;

#[tauri::command]
pub fn set_tray_language(app: AppHandle, language: String) -> Result<(), String> {
    crate::tray::set_language(&app, &language)
}
