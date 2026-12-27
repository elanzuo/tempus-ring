pub mod reminders;
pub mod storage;
pub mod timer;
pub mod tray;
pub mod updates;
pub mod window;

pub use reminders::{reminder_unavailable, test_notification};
pub use storage::{
    clear_statistics, commit_statistics, get_storage_size, load_preferences, load_statistics,
    save_preferences,
};
pub use timer::{control_timer, get_timer_state};
pub use tray::set_tray_language;
pub use window::{close_settings_window, open_settings_window, reveal_settings_window};

/// Keep channel waits and filesystem calls off both the UI and async workers.
async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| format!("Desktop command worker failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::blocking;

    #[tokio::test(flavor = "current_thread")]
    async fn blocking_work_leaves_the_calling_thread_and_preserves_errors() {
        let caller = std::thread::current().id();
        let worker = blocking(|| Ok(std::thread::current().id())).await.unwrap();
        assert_ne!(caller, worker);
        assert_eq!(
            blocking(|| Err::<(), _>("disk full".into()))
                .await
                .unwrap_err(),
            "disk full"
        );
    }
}
