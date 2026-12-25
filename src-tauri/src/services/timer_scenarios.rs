use super::*;
use serde_json::{json, Value};

#[test]
fn shared_scenarios() {
    let scenarios: Value =
        serde_json::from_str(include_str!("../../../tests/timer-scenarios.json")).unwrap();
    for scenario in scenarios.as_array().unwrap() {
        let mut now = Instant::now();
        let mut clock = Clock::new(TimerConfig {
            work_duration: 4,
            short_break_duration: 2,
            long_break_duration: 8,
            sessions_until_long_break: 2,
            ..Default::default()
        })
        .unwrap();
        for row in scenario["steps"].as_array().unwrap() {
            let mut completion = None;
            let action = match &row["action"] {
                Value::Number(n) => {
                    for _ in 0..n.as_u64().unwrap() {
                        now += Duration::from_secs(1);
                        if let Some(event) = clock.process(Action::Read, now).update.completion {
                            assert!(completion.replace(event.phase).is_none());
                        }
                    }
                    Action::Read
                }
                Value::Object(patch) => {
                    let mut config = json!(clock.config);
                    config.as_object_mut().unwrap().extend(patch.clone());
                    Action::Configure(serde_json::from_value(config).unwrap())
                }
                other => match other.as_str().unwrap() {
                    "start" => Action::Control(
                        if clock.snapshot.status == TimerStatus::Paused {
                            Intent::Resume
                        } else {
                            Intent::Start
                        },
                        clock.control,
                    ),
                    "pause" => Action::Control(Intent::Pause, clock.control),
                    "reset" => Action::Control(Intent::Reset, clock.control),
                    _ => panic!("Unknown action"),
                },
            };
            let result = clock.process(action, now);
            assert!(result.error.is_none());
            let update = result.update;
            assert!(update.completion.is_none());
            assert_eq!(json!(completion), row["finished"], "{row}");
            assert_eq!(json!(update.snapshot), row["expected"], "{row}");
        }
    }
}

#[test]
fn delayed_commands() {
    let scenarios: Value =
        serde_json::from_str(include_str!("../../../tests/timer-deadlines.json")).unwrap();
    for scenario in scenarios.as_array().unwrap() {
        let mut now = Instant::now();
        let mut clock = Clock::new(TimerConfig {
            work_duration: 4,
            short_break_duration: 2,
            long_break_duration: 8,
            sessions_until_long_break: 2,
            ..Default::default()
        })
        .unwrap();
        for row in scenario["steps"].as_array().unwrap() {
            now += Duration::from_millis(row["ms"].as_u64().unwrap_or_default());
            let before = clock.control;
            let target = if row["target"].is_array() {
                TimerControl {
                    period_id: row["target"][0].as_u64().unwrap(),
                    control_version: row["target"][1].as_u64().unwrap(),
                }
            } else {
                before
            };
            let action = match row["action"].as_str().unwrap() {
                "read" => Action::Read,
                "configure" => {
                    let mut config = json!(clock.config);
                    config
                        .as_object_mut()
                        .unwrap()
                        .extend(row["patch"].as_object().unwrap().clone());
                    Action::Configure(serde_json::from_value(config).unwrap())
                }
                _ => Action::Control(
                    serde_json::from_value(row["action"].clone()).unwrap(),
                    target,
                ),
            };
            let result = clock.process(action, now);
            let update = result.update;
            assert_eq!(result.error.is_some(), row["error"] == true, "{row}");
            let default = if row["action"] == "read" || result.error.is_some() {
                "unchanged"
            } else {
                "applied"
            };
            assert_eq!(
                json!(update.outcome),
                row["outcome"].as_str().unwrap_or(default),
                "{row}"
            );
            assert_eq!(
                json!(update.completion.map(|c| c.phase)),
                row["finished"],
                "{row}"
            );
            if let Some(c) = update.completion {
                assert_eq!(c.id, before.period_id);
                assert!(result.changed)
            }
            if row["control"].is_array() {
                assert_eq!(
                    json!([update.control.period_id, update.control.control_version]),
                    row["control"],
                    "{row}"
                );
            }
            if let Some(fields) = row["expect"].as_object() {
                let snapshot = json!(update.snapshot);
                for (k, v) in fields {
                    assert_eq!(&snapshot[k], v, "{row}");
                }
            }
        }
    }
}
