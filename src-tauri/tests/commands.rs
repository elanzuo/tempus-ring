use std::{
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri_app_lib::services::{
    completion_reminder::{Channel, CompletionReminder},
    timer_state::{Intent, Outcome, TimerControl, TimerPhase, TimerStatus},
    Action, StorageService, TimerConfig, TimerManager, UserPreferences,
};

fn quiet_reminders() -> CompletionReminder {
    CompletionReminder::new(|_| {}, |_| {}).unwrap()
}

#[test]
fn defaults_and_configuration() {
    let config = UserPreferences::default();
    assert_eq!(
        (
            config.work_duration,
            config.short_break_duration,
            config.long_break_duration,
            config.sessions_until_long_break
        ),
        (1500, 300, 900, 4)
    );
    let timer = TimerManager::desktop(config, quiet_reminders(), |_| {}).unwrap();
    let idle = timer.send(Action::Read).unwrap().snapshot;
    assert_eq!(idle.status, TimerStatus::Waiting);
    assert_eq!(idle.progress, 0.0);
    assert_eq!(idle.remaining_time, 1500);
    assert!(timer
        .send(Action::Configure(TimerConfig {
            work_duration: 0,
            ..Default::default()
        }))
        .is_err());
    let updated = timer
        .send(Action::Configure(TimerConfig {
            work_duration: 1800,
            sessions_until_long_break: 3,
            ..Default::default()
        }))
        .unwrap()
        .snapshot;
    assert_eq!((updated.remaining_time, updated.cycle.target), (1800, 3));
}

#[test]
fn commands_and_tray_use_one_clock() {
    let timer = TimerManager::desktop(Default::default(), quiet_reminders(), |_| {}).unwrap();
    let send = |intent, target| timer.send(Action::Control(intent, target)).unwrap();
    assert_eq!(
        send(Intent::Pause, TimerControl::INITIAL).outcome,
        Outcome::Unchanged
    );
    let start = send(Intent::Start, TimerControl::INITIAL);
    assert_eq!(start.snapshot.phase, TimerPhase::Work);
    assert_eq!(start.snapshot.status, TimerStatus::Running);
    let duplicate = send(Intent::Start, start.control);
    assert_eq!(duplicate.outcome, Outcome::Unchanged);
    assert_eq!(duplicate.revision, start.revision);
    std::thread::sleep(Duration::from_millis(100));
    let pause = send(Intent::Pause, start.control);
    assert_eq!(pause.snapshot.status, TimerStatus::Paused);
    let resume = send(Intent::Resume, pause.control);
    assert_eq!(resume.snapshot.status, TimerStatus::Running);
    assert_eq!(
        pause.snapshot.remaining_time,
        resume.snapshot.remaining_time
    );
    let stale = send(Intent::Pause, start.control);
    assert_eq!(stale.outcome, Outcome::Stale);
    assert_eq!(stale.snapshot.status, TimerStatus::Running);
    let paused = send(Intent::Pause, resume.control);
    assert_eq!(paused.snapshot.status, TimerStatus::Paused);
    let reset = send(Intent::Reset, paused.control);
    assert_eq!(reset.snapshot.status, TimerStatus::Waiting);
    assert_eq!(reset.snapshot.total_completed, 0);
    assert!(reset.completion.is_none());
}

#[test]
fn tray_start_completes_without_webview_or_polling() {
    let (tx, rx) = mpsc::channel();
    let (notify, notices) = mpsc::channel();
    let timer = TimerManager::desktop(
        UserPreferences {
            work_duration: 1,
            ..Default::default()
        },
        CompletionReminder::new(
            move |ticket| {
                assert!(ticket.claim(Channel::Notification, true, Instant::now()));
                assert!(!ticket.claim(Channel::Notification, true, Instant::now()));
                notify.send(ticket.event).unwrap()
            },
            |_| {},
        )
        .unwrap(),
        move |event| tx.send(event).unwrap(),
    )
    .unwrap();
    timer
        .send(Action::Control(Intent::Start, TimerControl::INITIAL))
        .unwrap();
    let start = rx.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(start.completion.is_none());
    let event = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(
        notices.recv_timeout(Duration::from_secs(2)).unwrap(),
        event.completion.unwrap()
    );
    assert_eq!(event.completion.unwrap().phase, TimerPhase::Work);
    assert_eq!(event.snapshot.phase, TimerPhase::ShortBreak);
    assert_eq!(event.snapshot.remaining_time, 300);
    assert_eq!(event.snapshot.total_completed, 1);
    assert_eq!(event.snapshot.status, TimerStatus::Waiting);
    assert!(timer.send(Action::Read).unwrap().completion.is_none());
    assert!(rx.recv_timeout(Duration::from_millis(100)).is_err());
}

#[test]
fn invalid_initial_config_is_rejected_before_starting_a_worker() {
    for config in [
        UserPreferences {
            work_duration: 0,
            ..Default::default()
        },
        UserPreferences {
            short_break_duration: 0,
            ..Default::default()
        },
        UserPreferences {
            long_break_duration: 0,
            ..Default::default()
        },
        UserPreferences {
            sessions_until_long_break: 11,
            ..Default::default()
        },
    ] {
        assert!(
            matches!(TimerManager::desktop(config, quiet_reminders(), |_| {}), Err(e) if e.kind() == std::io::ErrorKind::InvalidInput)
        );
    }
}

#[test]
fn desktop_thread_commits_settings_and_delivers_the_next_completion() {
    let dir = tempfile::tempdir().unwrap();
    let store = StorageService::open(dir.path()).unwrap();
    let (tx, rx) = mpsc::channel();
    let reminder = CompletionReminder::new(
        move |ticket| tx.send(ticket.language.clone()).unwrap(),
        |_| {},
    )
    .unwrap();
    let manager = TimerManager::desktop(UserPreferences::default(), reminder, |_| {}).unwrap();
    let next = UserPreferences {
        work_duration: 1,
        short_break_duration: 90,
        language: "ja".into(),
        sound_enabled: false,
        ..Default::default()
    };
    manager.commit(store.prepare(&next).unwrap()).unwrap();
    assert_eq!(store.load_preferences().unwrap().language, "ja");
    let current = manager.send(Action::Read).unwrap();
    assert_eq!(current.snapshot.remaining_time, 1);
    manager
        .send(Action::Control(Intent::Start, current.control))
        .unwrap();
    assert_eq!(rx.recv_timeout(Duration::from_secs(4)).unwrap(), "ja");
    let after = manager.send(Action::Read).unwrap();
    assert_eq!(after.snapshot.total_completed, 1);
    assert_eq!(after.snapshot.remaining_time, 90);
    assert_eq!(after.snapshot.status, TimerStatus::Waiting);
}
