use crate::services::timer_state::{Intent, TimerControl};
use crate::services::{Action, TimerManager, TimerUpdate};
use tauri::State;

/// A window must identify the controls it displayed before the IPC round trip.
#[tauri::command]
pub async fn control_timer(
    timer: State<'_, TimerManager>,
    intent: Intent,
    target: TimerControl,
) -> Result<TimerUpdate, String> {
    let timer = timer.inner().clone();
    super::blocking(move || timer.send(Action::Control(intent, target))).await
}

#[tauri::command]
pub async fn get_timer_state(timer: State<'_, TimerManager>) -> Result<TimerUpdate, String> {
    let timer = timer.inner().clone();
    super::blocking(move || timer.send(Action::Read)).await
}
