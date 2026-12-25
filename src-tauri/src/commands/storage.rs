use crate::services::{StorageService, TimerManager, TimerStatistic, UserPreferences};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn save_preferences(
    timer: State<'_, TimerManager>,
    storage: State<'_, Arc<StorageService>>,
    preferences: UserPreferences,
) -> Result<(), String> {
    let timer = timer.inner().clone();
    let storage = storage.inner().clone();
    super::blocking(move || timer.commit(storage.prepare(&preferences).map_err(|e| e.to_string())?))
        .await
}

#[tauri::command]
pub async fn load_preferences(
    storage: State<'_, Arc<StorageService>>,
) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let storage = storage.inner().clone();
    super::blocking(move || storage.preference_fields().map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn save_statistic(
    storage: State<'_, Arc<StorageService>>,
    statistic: TimerStatistic,
) -> Result<(), String> {
    let storage = storage.inner().clone();
    super::blocking(move || {
        storage
            .save_statistic(&statistic)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn commit_statistics(
    storage: State<'_, Arc<StorageService>>,
    records: Vec<TimerStatistic>,
    expected: Option<Vec<TimerStatistic>>,
) -> Result<(), String> {
    let storage = storage.inner().clone();
    super::blocking(move || {
        storage
            .commit_statistics(&records, expected.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn load_statistics(
    storage: State<'_, Arc<StorageService>>,
    from_date: Option<String>,
    to_date: Option<String>,
) -> Result<Vec<TimerStatistic>, String> {
    let storage = storage.inner().clone();
    super::blocking(move || {
        storage
            .load_statistics(from_date.as_deref(), to_date.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn clear_statistics(storage: State<'_, Arc<StorageService>>) -> Result<(), String> {
    let storage = storage.inner().clone();
    super::blocking(move || storage.clear_statistics().map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn get_storage_size(storage: State<'_, Arc<StorageService>>) -> Result<u64, String> {
    let storage = storage.inner().clone();
    super::blocking(move || storage.get_storage_size().map_err(|e| e.to_string())).await
}
