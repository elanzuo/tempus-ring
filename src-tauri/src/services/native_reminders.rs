use super::{
    completion_reminder::{Channel, CompletionReminder, Ticket},
    timer_state::TimerPhase,
};
use rodio::{Decoder, OutputStream, OutputStreamBuilder, Sink};
use std::{
    io::Cursor,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

#[derive(Clone, Default)]
pub struct Health(Arc<Mutex<Failures>>);
#[derive(Default)]
struct Failures {
    sound: u8,
    notification: u8,
}
#[derive(Clone, Copy, serde::Serialize, PartialEq, Debug, Default)]
pub struct Unavailable {
    sound: bool,
    notification: bool,
}
impl Failures {
    fn status(&self) -> Unavailable {
        Unavailable {
            sound: self.sound >= 2,
            notification: self.notification >= 2,
        }
    }
    fn record(&mut self, channel: Channel, success: bool) {
        let count = match channel {
            Channel::Sound => &mut self.sound,
            Channel::Notification => &mut self.notification,
        };
        *count = if success { 0 } else { count.saturating_add(1) };
    }
}
impl Health {
    fn status(&self) -> Unavailable {
        self.0.lock().expect("reminder status").status()
    }
    fn record(&self, app: &AppHandle, channel: Channel, success: bool) {
        let mut failures = self.0.lock().expect("reminder status");
        let before = failures.status();
        failures.record(channel, success);
        let after = failures.status();
        drop(failures);
        if before != after {
            if let Err(e) = app.emit("reminder-unavailable", after) {
                eprintln!("Reminder status event failed: {e}");
            }
        }
    }
}

fn message(locale: &str, key: &str, count: u64) -> (String, String) {
    super::locale::lookup(super::locale::dictionary(locale), |data| {
        let entry = &data["notifications"][key];
        Some((entry["title"].as_str()?, entry["body"].as_str()?))
    })
    .map(|(title, body)| {
        (
            title.to_owned(),
            body.replace("{sessions}", &count.to_string()),
        )
    })
    .unwrap_or_else(|| ("Tempus Ring".into(), String::new()))
}

fn notify(app: &AppHandle, health: &Health, ticket: &Ticket) {
    let key = match ticket.event.phase {
        TimerPhase::Work => "workComplete",
        TimerPhase::ShortBreak => "breakComplete",
        TimerPhase::LongBreak => "longBreakComplete",
    };
    let (title, body) = message(&ticket.language, key, ticket.event.total_completed);
    let builder = app.notification().builder().title(title).body(body);
    if ticket.claim(Channel::Notification, true, Instant::now()) {
        let sent = builder.show();
        health.record(app, Channel::Notification, sent.is_ok());
        if let Err(e) = sent {
            eprintln!("Notification {} failed: {e}", ticket.event.id)
        } else {
            debug_attempt(ticket, "notification");
        }
    }
}
fn debug_attempt(ticket: &Ticket, channel: &str) {
    if cfg!(debug_assertions) {
        eprintln!(
            "Reminder {} {:?} {channel} dispatched",
            ticket.event.id, ticket.event.phase
        );
    }
}
fn audio(phase: TimerPhase) -> &'static [u8] {
    match phase {
        TimerPhase::Work => include_bytes!("../../../public/sounds/work-complete.mp3"),
        TimerPhase::ShortBreak | TimerPhase::LongBreak => {
            include_bytes!("../../../public/sounds/break-complete.mp3")
        }
    }
}
fn open_output() -> Result<OutputStream, String> {
    let mut stream = OutputStreamBuilder::open_default_stream()
        .map_err(|e| format!("Audio output unavailable: {e}"))?;
    stream.log_on_drop(false);
    Ok(stream)
}
fn play(ticket: &Ticket) -> Result<(), String> {
    let decoder = Decoder::try_from(Cursor::new(audio(ticket.event.phase)))
        .map_err(|e| format!("Invalid reminder audio: {e}"))?;
    let stream = open_output()?;
    let sink = Sink::connect_new(stream.mixer());
    sink.set_volume(ticket.volume as f32);
    if ticket.claim(Channel::Sound, true, Instant::now()) {
        sink.append(decoder);
        debug_attempt(ticket, "sound");
        sink.sleep_until_end();
    }
    Ok(())
}
/// Devices are opened only on the audio worker and released after playback.
pub fn desktop(app: AppHandle, health: Health) -> std::io::Result<CompletionReminder> {
    let notifier = app.clone();
    let notices = health.clone();
    CompletionReminder::new(
        move |ticket| notify(&notifier, &notices, ticket),
        move |ticket| {
            let result = play(ticket);
            health.record(&app, Channel::Sound, result.is_ok());
            if let Err(e) = result {
                eprintln!("Sound {} failed: {e}", ticket.event.id)
            }
        },
    )
}

/// Probe a failed audio device only when the user explicitly retries.
pub(crate) async fn check_availability(
    app: &AppHandle,
    health: &Health,
    retry: bool,
) -> Result<Unavailable, String> {
    if retry && health.status().sound {
        let result = tauri::async_runtime::spawn_blocking(|| open_output().map(drop))
            .await
            .map_err(|e| e.to_string())?;
        health.record(app, Channel::Sound, result.is_ok());
        result?;
    }
    Ok(health.status())
}

/// A manual test leaves the current completion ticket untouched.
pub(crate) fn send_test(app: &AppHandle, health: &Health, language: &str) -> Result<(), String> {
    let (title, body) = message(language, "test", 0);
    let sent = app.notification().builder().title(title).body(body).show();
    health.record(app, Channel::Notification, sent.is_ok());
    sent.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn single_failures_do_not_disable_either_channel() {
        let mut errors = Failures::default();
        errors.record(Channel::Sound, false);
        errors.record(Channel::Notification, false);
        assert_eq!(errors.status(), Unavailable::default());
        errors.record(Channel::Sound, false);
        assert!(errors.status().sound);
        errors.record(Channel::Sound, true);
        errors.record(Channel::Notification, false);
        assert!(!errors.status().sound && errors.status().notification);
    }
    #[test]
    fn assets_are_ready_without_webview() {
        for lang in ["en", "zh-CN", "zh-TW", "ja"] {
            for key in ["workComplete", "breakComplete", "longBreakComplete", "test"] {
                let (title, body) = message(lang, key, 42);
                assert!(!title.is_empty() && !body.is_empty(), "{lang} {key}");
                if key == "workComplete" {
                    assert!(body.contains("42"));
                }
            }
        }
        for phase in [
            TimerPhase::Work,
            TimerPhase::ShortBreak,
            TimerPhase::LongBreak,
        ] {
            assert!(Decoder::try_from(Cursor::new(audio(phase)))
                .unwrap()
                .next()
                .is_some());
        }
    }
}
