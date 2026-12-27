use super::timer_state::{Action, Clock, TimerConfig, TimerUpdate};
use super::{
    completion_reminder::CompletionReminder, storage::PreparedPreferences, UserPreferences,
};
use std::sync::{Arc, RwLock};
use std::{
    sync::mpsc::{self, RecvTimeoutError, Sender},
    thread,
    time::Instant,
};

type Reply = Result<TimerUpdate, String>;
enum Operation {
    Timer(Action),
    Commit(PreparedPreferences),
}
type Request = (Operation, Sender<Reply>);

impl From<&UserPreferences> for TimerConfig {
    fn from(p: &UserPreferences) -> Self {
        Self {
            work_duration: p.work_duration,
            short_break_duration: p.short_break_duration,
            long_break_duration: p.long_break_duration,
            sessions_until_long_break: p.sessions_until_long_break,
            auto_start_breaks: p.auto_start_breaks,
            auto_start_pomodoros: p.auto_start_pomodoros,
        }
    }
}

#[derive(Clone)]
pub struct TimerManager(Sender<Request>, Arc<RwLock<()>>);

impl TimerManager {
    /// The clock keeps running without a window, polling or an active JS event loop.
    pub fn desktop(
        prefs: UserPreferences,
        reminder: CompletionReminder,
        mut publish: impl FnMut(TimerUpdate) + Send + 'static,
    ) -> std::io::Result<Self> {
        let clock = Clock::new((&prefs).into())
            .map_err(|reason| std::io::Error::new(std::io::ErrorKind::InvalidInput, reason))?;
        let (tx, rx) = mpsc::channel::<Request>();
        thread::Builder::new()
            .name("timer-clock".into())
            .spawn(move || {
                let mut runtime = Runtime {
                    clock,
                    prefs,
                    reminder,
                };
                loop {
                    let request = match runtime.clock.wake_at() {
                        None => match rx.recv() {
                            Ok(msg) => Some(msg),
                            Err(_) => break,
                        },
                        Some(at) => {
                            match rx.recv_timeout(at.saturating_duration_since(Instant::now())) {
                                Ok(msg) => Some(msg),
                                Err(RecvTimeoutError::Timeout) => None,
                                Err(RecvTimeoutError::Disconnected) => break,
                            }
                        }
                    };

                    let (operation, reply) = match request {
                        Some((operation, reply)) => (operation, Some(reply)),
                        None => (Operation::Timer(Action::Read), None),
                    };
                    let response = runtime.process(operation, Instant::now, &mut publish);
                    if let Some(reply) = reply {
                        if let Err(err) = reply.send(response) {
                            eprintln!("Timer reply dropped: {err}");
                        }
                    }
                }
            })?;
        Ok(Self(tx, Default::default()))
    }

    /// Serialize tray and window input with deadline transitions.
    pub fn send(&self, action: Action) -> Reply {
        self.request(Operation::Timer(action))
    }
    pub fn commit(&self, write: PreparedPreferences) -> Result<(), String> {
        self.request(Operation::Commit(write)).map(drop)
    }
    /// Reserve the idle clock until replacement finishes or the installer fails.
    pub fn while_idle(&self, install: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        let _guard = self.1.try_write().map_err(|_| "busy")?;
        if self
            .dispatch(Operation::Timer(Action::Read))?
            .snapshot
            .status
            != super::timer_state::TimerStatus::Waiting
        {
            return Err("busy".into());
        }
        install()
    }
    fn request(&self, action: Operation) -> Reply {
        let _guard = self.1.try_read().map_err(|_| "Installing update")?;
        self.dispatch(action)
    }
    fn dispatch(&self, action: Operation) -> Reply {
        let (tx, rx) = mpsc::channel();
        self.0
            .send((action, tx))
            .map_err(|e| format!("Timer unavailable: {e}"))?;
        rx.recv().map_err(|e| format!("Missing timer reply: {e}"))?
    }
}

struct Runtime {
    clock: Clock,
    prefs: UserPreferences,
    reminder: CompletionReminder,
}
impl Runtime {
    /// Process the deadline before accepting the next policy, even on a failed write.
    fn process(
        &mut self,
        operation: Operation,
        now: impl FnOnce() -> Instant,
        publish: &mut impl FnMut(TimerUpdate),
    ) -> Reply {
        let commit = match operation {
            Operation::Timer(action) => return self.advance(action, now(), publish),
            Operation::Commit(write) => write.commit(),
        };
        let action = match &commit {
            Ok(value) => Action::Configure(value.into()),
            Err(_) => Action::Read,
        };
        let update = self.advance(action, now(), publish)?;
        let next = commit.map_err(|e| format!("Preferences commit failed: {e}"))?;
        self.prefs = next;
        Ok(update)
    }
    fn advance(
        &mut self,
        action: Action,
        now: Instant,
        publish: &mut impl FnMut(TimerUpdate),
    ) -> Reply {
        let result = self.clock.process(action, now);
        if let Some(event) = result.update.completion {
            self.reminder.complete(event, &self.prefs, now);
        }
        if result.changed {
            publish(result.update);
        }
        match result.error {
            Some(e) => Err(e.to_owned()),
            None => Ok(result.update),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::{
        timer_state::{Intent, TimerControl, TimerStatus},
        StorageService,
    };
    use std::time::Duration;

    #[test]
    fn restore_at_deadline_hands_off_and_notifies_with_previous_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let prefs = UserPreferences {
            work_duration: 1,
            auto_start_breaks: true,
            sound_enabled: false,
            language: "ja".into(),
            ..Default::default()
        };
        let next = UserPreferences {
            language: "zh-TW".into(),
            auto_start_breaks: false,
            ..prefs.clone()
        };
        let path = dir.path().join("backup.json");
        std::fs::write(&path, serde_json::json!({"preferences":next}).to_string()).unwrap();
        let prepared = store.restore_data(&path).unwrap().unwrap();
        let (tx, rx) = mpsc::channel();
        let reminder = CompletionReminder::new(
            move |ticket| tx.send(ticket.language.clone()).unwrap(),
            |_| {},
        )
        .unwrap();
        let mut runtime = Runtime {
            clock: Clock::new((&prefs).into()).unwrap(),
            prefs,
            reminder,
        };
        let start = Instant::now();
        let mut publish = |_| {};
        runtime
            .advance(
                Action::Control(Intent::Start, TimerControl::INITIAL),
                start,
                &mut publish,
            )
            .unwrap();
        let update = runtime
            .process(
                Operation::Commit(prepared),
                || start + Duration::from_secs(1),
                &mut publish,
            )
            .unwrap();
        assert_eq!(update.snapshot.status, TimerStatus::Running);
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), "ja");
        assert_eq!(store.load_preferences().unwrap().language, "zh-TW");
        runtime
            .advance(Action::Read, start + Duration::from_secs(301), &mut publish)
            .unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), "zh-TW");
    }

    #[test]
    fn failed_rename_cannot_erase_completion_or_change_future_reminders() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let prefs = UserPreferences {
            work_duration: 1,
            short_break_duration: 1,
            auto_start_breaks: true,
            sound_enabled: false,
            ..Default::default()
        };
        let write = store
            .prepare(&UserPreferences {
                notifications_enabled: false,
                ..prefs.clone()
            })
            .unwrap();
        std::fs::create_dir(dir.path().join("preferences.json")).unwrap();
        let (tx, rx) = mpsc::channel();
        let reminder =
            CompletionReminder::new(move |ticket| tx.send(ticket.event.id).unwrap(), |_| {})
                .unwrap();
        let mut runtime = Runtime {
            clock: Clock::new((&prefs).into()).unwrap(),
            prefs,
            reminder,
        };
        let start = Instant::now();
        let mut publish = |_| {};
        runtime
            .advance(
                Action::Control(Intent::Start, TimerControl::INITIAL),
                start,
                &mut publish,
            )
            .unwrap();
        assert!(runtime
            .process(
                Operation::Commit(write),
                || start + Duration::from_secs(1),
                &mut publish
            )
            .is_err());
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), 1);
        runtime
            .advance(Action::Read, start + Duration::from_secs(2), &mut publish)
            .unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), 2);
    }
}

#[test]
fn installation_requires_idle_and_blocks_new_starts() {
    use super::timer_state::{Intent, TimerControl};
    let timer = TimerManager::desktop(
        UserPreferences::default(),
        CompletionReminder::new(|_| {}, |_| {}).unwrap(),
        |_| {},
    )
    .unwrap();
    let start = || timer.send(Action::Control(Intent::Start, TimerControl::INITIAL));
    timer
        .while_idle(|| {
            assert!(start().is_err());
            Ok(())
        })
        .unwrap();
    let running = start().unwrap();
    assert!(timer.while_idle(|| Ok(())).is_err());
    timer
        .send(Action::Control(Intent::Pause, running.control))
        .unwrap();
    assert!(timer.while_idle(|| Ok(())).is_err());
}
