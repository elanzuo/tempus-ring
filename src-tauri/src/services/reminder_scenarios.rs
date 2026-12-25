use super::*;
use crate::services::timer_state::TimerPhase;
use serde_json::Value;
#[test]
fn shared_delivery_scenarios() {
    let rows: Vec<Value> =
        serde_json::from_str(include_str!("../../../tests/completion-reminders.json")).unwrap();
    for row in rows {
        let policy = Policy::default();
        let mut prefs = UserPreferences {
            language: "ja".into(),
            volume: 0.2,
            notifications_enabled: row["notification"].as_bool().unwrap(),
            sound_enabled: row["sound"].as_bool().unwrap(),
            ..Default::default()
        };
        let now = Instant::now();
        let event = Completion {
            id: 1,
            phase: TimerPhase::Work,
            duration: 60,
            total_completed: 2,
        };
        let first = policy.complete(event, &prefs, now).unwrap();
        prefs.language = "en".into();
        prefs.volume = 1.;
        prefs.notifications_enabled = false;
        prefs.sound_enabled = false;
        assert_eq!((&*first.language, first.volume), ("ja", 0.2));
        assert!(policy.complete(event, &prefs, now).is_none());
        if row["newer"] == true {
            policy.complete(Completion { id: 2, ..event }, &prefs, now);
        }
        let at = now + Duration::from_millis(row["delay"].as_u64().unwrap());
        let result = [
            first.claim(Channel::Notification, row["denied"] != true, at),
            first.claim(Channel::Sound, true, at),
        ];
        assert_eq!(serde_json::json!(result), row["expected"], "{row}");
        assert!(!first.claim(Channel::Notification, true, at));
        assert!(!first.claim(Channel::Sound, true, at));
        assert_eq!(
            policy
                .complete(Completion { id: 3, ..event }, &prefs, at)
                .unwrap()
                .language,
            "en"
        );
    }
}

#[test]
fn one_blocked_channel_does_not_delay_the_other_or_replay_obsolete_work() {
    use std::sync::mpsc::channel;
    let (entered, waiting) = channel();
    let (release, wait) = channel();
    let (sent, observed) = channel();
    let (audio, played) = channel();
    let limit = Duration::from_secs(2);
    let module = CompletionReminder::new(
        move |ticket| {
            if ticket.event.id == 1 {
                entered.send(()).unwrap();
                wait.recv_timeout(limit).unwrap();
            }
            if ticket.claim(Channel::Notification, true, Instant::now()) {
                sent.send(ticket.event.id).unwrap();
            }
        },
        move |ticket| {
            if ticket.claim(Channel::Sound, true, Instant::now()) {
                audio.send(ticket.event.id).unwrap();
            }
        },
    )
    .unwrap();
    let finish = |id| {
        module.complete(
            Completion {
                id,
                phase: TimerPhase::Work,
                duration: 60,
                total_completed: id,
            },
            &UserPreferences::default(),
            Instant::now(),
        )
    };
    finish(1);
    waiting.recv_timeout(limit).unwrap();
    assert_eq!(played.recv_timeout(limit).unwrap(), 1);
    finish(2);
    finish(3);
    finish(3);
    release.send(()).unwrap();
    assert_eq!(observed.recv_timeout(limit).unwrap(), 3);
    drop(module);
    assert!(observed.recv_timeout(limit).is_err());
}
