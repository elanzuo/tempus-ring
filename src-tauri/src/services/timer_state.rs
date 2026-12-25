use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum TimerPhase {
    Work,
    ShortBreak,
    LongBreak,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimerConfig {
    pub work_duration: u32,             // seconds (default: 1500 = 25min)
    pub short_break_duration: u32,      // seconds (default: 300 = 5min)
    pub long_break_duration: u32,       // seconds (default: 900 = 15min)
    pub sessions_until_long_break: u32, // default: 4
    pub auto_start_breaks: bool,
    pub auto_start_pomodoros: bool,
}

pub(super) const MAX_SESSIONS: u32 = 10;

impl TimerConfig {
    /// The clock uses positive u32 seconds. Preferences impose a smaller product limit.
    pub(super) fn validate(&self, max_seconds: u32) -> Result<(), &'static str> {
        if !(1..=MAX_SESSIONS).contains(&self.sessions_until_long_break) {
            return Err("Cycle target must be 1 to 10");
        }
        if [
            self.work_duration,
            self.short_break_duration,
            self.long_break_duration,
        ]
        .iter()
        .any(|n| !(1..=max_seconds).contains(n))
        {
            return Err("Timer duration outside the allowed range");
        }
        Ok(())
    }
}

impl Default for TimerConfig {
    fn default() -> Self {
        Self {
            work_duration: 1500,       // 25 minutes
            short_break_duration: 300, // 5 minutes
            long_break_duration: 900,  // 15 minutes
            sessions_until_long_break: 4,
            auto_start_breaks: false,
            auto_start_pomodoros: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TimerStatus {
    Waiting,
    Running,
    Paused,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct Cycle {
    pub target: u32,
    pub completed: u32,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimerSnapshot {
    pub phase: TimerPhase,
    pub status: TimerStatus,
    pub duration: u32,
    pub remaining_time: u32,
    pub progress: f64,
    pub cycle: Cycle,
    pub total_completed: u64,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Completion {
    pub id: u64,
    pub phase: TimerPhase,
    pub duration: u32,
    pub total_completed: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TimerControl {
    pub period_id: u64,
    pub control_version: u64,
}
impl TimerControl {
    pub const INITIAL: Self = Self {
        period_id: 1,
        control_version: 0,
    };
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Intent {
    Start,
    Resume,
    Pause,
    Reset,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Applied,
    Unchanged,
    Stale,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct TimerUpdate {
    pub revision: u64,
    pub snapshot: TimerSnapshot,
    pub control: TimerControl,
    pub outcome: Outcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completion: Option<Completion>,
}

pub enum Action {
    Read,
    Control(Intent, TimerControl),
    Configure(TimerConfig),
}

pub(super) struct Transition {
    pub update: TimerUpdate,
    pub changed: bool,
    pub error: Option<&'static str>,
}

/// A single owner serializes clocks, commands and tray actions.
pub(super) struct Clock {
    config: TimerConfig,
    snapshot: TimerSnapshot,
    deadline: Option<Instant>,
    remaining: Duration,
    cycle_started: bool,
    control: TimerControl,
    revision: u64,
}

impl Clock {
    pub(super) fn new(config: TimerConfig) -> Result<Self, &'static str> {
        config.validate(u32::MAX)?;
        let duration = config.work_duration;
        let target = config.sessions_until_long_break;
        Ok(Self {
            config,
            snapshot: TimerSnapshot {
                phase: TimerPhase::Work,
                status: TimerStatus::Waiting,
                duration,
                remaining_time: duration,
                progress: 0.0,
                cycle: Cycle {
                    target,
                    completed: 0,
                },
                total_completed: 0,
            },
            deadline: None,
            remaining: Duration::from_secs(duration.into()),
            cycle_started: false,
            control: TimerControl::INITIAL,
            revision: 0,
        })
    }

    fn prepare(&mut self, phase: TimerPhase, new_cycle: bool) {
        if new_cycle {
            self.cycle_started = false;
        }
        let s = &mut self.snapshot;
        if !self.cycle_started {
            s.cycle = Cycle {
                target: self.config.sessions_until_long_break,
                completed: 0,
            };
        }
        s.phase = phase;
        s.status = TimerStatus::Waiting;
        s.duration = match phase {
            TimerPhase::Work => self.config.work_duration,
            TimerPhase::ShortBreak => self.config.short_break_duration,
            TimerPhase::LongBreak => self.config.long_break_duration,
        };
        s.progress = 0.0;
        s.remaining_time = s.duration;
        self.remaining = Duration::from_secs(s.duration.into());
        self.deadline = None;
    }

    fn begin(&mut self, now: Instant) {
        if self.snapshot.status == TimerStatus::Waiting {
            self.cycle_started = true;
        }
        self.snapshot.status = TimerStatus::Running;
        self.deadline = Some(now + self.remaining);
    }

    fn finish(&mut self, now: Instant) -> Completion {
        let s = &mut self.snapshot;
        let work = s.phase == TimerPhase::Work;
        let next = if work {
            s.total_completed += 1;
            s.cycle.completed += 1;
            if s.cycle.completed == s.cycle.target {
                TimerPhase::LongBreak
            } else {
                TimerPhase::ShortBreak
            }
        } else {
            TimerPhase::Work
        };
        let completion = Completion {
            id: self.control.period_id,
            phase: s.phase,
            duration: s.duration,
            total_completed: s.total_completed,
        };
        self.next_period(next, completion.phase == TimerPhase::LongBreak);
        if (work && self.config.auto_start_breaks) || (!work && self.config.auto_start_pomodoros) {
            self.begin(now);
        }
        completion
    }

    /// Sleep until the displayed second changes. An incoming command interrupts the wait.
    pub(super) fn wake_at(&self) -> Option<Instant> {
        self.deadline
            .map(|end| end - Duration::from_secs((self.snapshot.remaining_time - 1).into()))
    }

    fn advance(&mut self, now: Instant) -> Option<Completion> {
        let deadline = self.deadline?;
        self.remaining = deadline.saturating_duration_since(now);
        if self.remaining.is_zero() {
            return Some(self.finish(now));
        }
        let seconds = self.remaining.as_nanos().div_ceil(1_000_000_000) as u32;
        let s = &mut self.snapshot;
        if seconds == s.remaining_time {
            return None;
        }
        s.remaining_time = seconds;
        s.progress = f64::from(s.duration - seconds) / f64::from(s.duration);
        None
    }

    fn next_period(&mut self, phase: TimerPhase, new_cycle: bool) {
        self.control.period_id += 1;
        self.control.control_version += 1;
        self.prepare(phase, new_cycle);
    }

    fn execute(&mut self, intent: Intent, target: TimerControl, now: Instant) -> Outcome {
        if target != self.control {
            return Outcome::Stale;
        }
        match (intent, self.snapshot.status) {
            (Intent::Start, TimerStatus::Waiting) | (Intent::Resume, TimerStatus::Paused) => {
                self.begin(now)
            }
            (Intent::Pause, TimerStatus::Running) => {
                self.deadline = None;
                self.snapshot.status = TimerStatus::Paused;
            }
            (Intent::Reset, TimerStatus::Running | TimerStatus::Paused) => {
                self.next_period(
                    TimerPhase::Work,
                    self.snapshot.phase == TimerPhase::LongBreak,
                );
                return Outcome::Applied;
            }
            _ => return Outcome::Unchanged,
        }
        self.control.control_version += 1;
        Outcome::Applied
    }

    /// A rejected command cannot roll back elapsed time or erase completion.
    pub(super) fn process(&mut self, action: Action, now: Instant) -> Transition {
        let before = self.snapshot;
        let completion = self.advance(now);
        let mut error = None;
        let outcome = match action {
            Action::Read => Outcome::Unchanged,
            Action::Control(intent, target) => self.execute(intent, target, now),
            Action::Configure(config) => {
                if let Err(reason) = config.validate(u32::MAX) {
                    error = Some(reason);
                    Outcome::Unchanged
                } else if config == self.config {
                    Outcome::Unchanged
                } else {
                    self.config = config;
                    if self.snapshot.status == TimerStatus::Waiting {
                        self.prepare(self.snapshot.phase, false)
                    }
                    Outcome::Applied
                }
            }
        };
        let changed = before != self.snapshot || completion.is_some();
        if changed {
            self.revision += 1
        }
        Transition {
            changed,
            error,
            update: TimerUpdate {
                revision: self.revision,
                snapshot: self.snapshot,
                control: self.control,
                outcome,
                completion,
            },
        }
    }
}

#[cfg(test)]
#[path = "timer_scenarios.rs"]
mod tests;
