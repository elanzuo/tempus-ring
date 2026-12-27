use super::*;

#[cfg(target_os = "macos")]
#[test]
fn menu_bar_template_has_a_transparent_dial_instead_of_an_app_tile() {
    let icon = TRAY_TEMPLATE;
    assert_eq!((icon.width(), icon.height()), (44, 44));
    let pixels = icon.rgba().chunks_exact(4);
    assert!(pixels.clone().all(|pixel| pixel[..3] == [0, 0, 0]));
    // AppKit uses alpha alone. A filled background would obscure the hands.
    let ink = pixels.filter(|pixel| pixel[3] >= 128).count();
    assert!(
        (200..600).contains(&ink),
        "Unexpected template coverage: {ink}"
    );
}

#[test]
fn minimized_or_hidden_windows_are_restored() {
    assert!(should_hide(true, false));
    assert!(!should_hide(true, true));
    assert!(!should_hide(false, true));
    assert!(!should_hide(false, false));
}

#[test]
fn partial_failure_forces_full_retry_without_losing_the_timer_target() {
    let applied = Displayed {
        status: TimerStatus::Waiting,
        target: TimerControl::INITIAL,
        phase: TimerPhase::Work,
        remaining: 60,
        locale: dictionary("en"),
    };
    let state = Mutex::new(TrayState {
        applied,
        pending: None,
    });
    let target = TimerControl {
        period_id: 2,
        control_version: 3,
    };
    let failed = update_display(
        &state,
        |next| {
            next.status = TimerStatus::Running;
            next.target = target;
        },
        |_, _| Err("reset unavailable".into()),
    );
    assert!(failed.is_err());
    assert_eq!(state.lock().unwrap().applied.status, TimerStatus::Waiting);
    update_display(
        &state,
        |next| next.locale = dictionary("ja"),
        |previous, next| {
            assert!(previous.is_none());
            assert_eq!(next.target, target);
            assert_eq!(next.status, TimerStatus::Running);
            Ok(())
        },
    )
    .unwrap();
    let state = state.lock().unwrap();
    assert!(state.pending.is_none());
    assert_eq!(state.applied.target, target);
    assert_eq!(state.applied.locale, dictionary("ja"));
}

#[test]
fn menu_actions_retain_the_displayed_intent_and_target() {
    let target = TimerControl {
        period_id: 4,
        control_version: 9,
    };
    for (status, label, intent) in [
        (TimerStatus::Waiting, "Start Timer", Intent::Start),
        (TimerStatus::Running, "Pause Timer", Intent::Pause),
        (TimerStatus::Paused, "Resume Timer", Intent::Resume),
    ] {
        let displayed = Displayed {
            status,
            target,
            phase: TimerPhase::Work,
            remaining: 65,
            locale: dictionary("en"),
        };
        assert_eq!(displayed.primary().0, label);
        for (id, expected) in [("start_pause", intent), ("reset", Intent::Reset)] {
            let Some(Action::Control(actual, captured)) = displayed.action(id) else {
                panic!("Missing tray action")
            };
            assert_eq!((actual, captured), (expected, target));
        }
    }
}

#[test]
fn tray_locales_cover_all_actions_and_clock_states() {
    for (lang, start) in [
        ("en", "Start Timer"),
        ("zh-CN", "开始计时"),
        ("zh-TW", "開始計時"),
        ("ja", "タイマーを開始"),
        ("unknown", "Start Timer"),
    ] {
        let locale = dictionary(lang);
        for key in [
            "start", "pause", "resume", "reset", "settings", "showHide", "quit", "waiting",
            "running",
        ] {
            assert!(locale["tray"][key].as_str().is_some_and(|v| !v.is_empty()));
        }
        let mut d = Displayed {
            status: TimerStatus::Waiting,
            target: TimerControl::INITIAL,
            phase: TimerPhase::Work,
            remaining: 65,
            locale,
        };
        assert_eq!(d.primary().0, start);
        for (status, phase, phase_key, section, key, action) in [
            (
                TimerStatus::Waiting,
                TimerPhase::Work,
                "work",
                "tray",
                "waiting",
                "start",
            ),
            (
                TimerStatus::Running,
                TimerPhase::ShortBreak,
                "shortBreak",
                "tray",
                "running",
                "pause",
            ),
            (
                TimerStatus::Paused,
                TimerPhase::LongBreak,
                "longBreak",
                "timer",
                "paused",
                "resume",
            ),
        ] {
            d.status = status;
            d.phase = phase;
            assert_eq!(d.primary().0, locale["tray"][action]);
            assert_eq!(
                d.tooltip(),
                format!(
                    "Tempus Ring - {} ({}) 1:05",
                    locale["timer"][phase_key].as_str().unwrap(),
                    locale[section][key].as_str().unwrap()
                )
            );
        }
    }
}
