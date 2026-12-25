use super::{timer_state::Completion, UserPreferences};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        mpsc::{sync_channel, SyncSender, TrySendError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug)]
pub enum Channel {
    Notification,
    Sound,
}

#[derive(Default)]
struct Policy {
    latest: Arc<AtomicU64>,
}

pub struct Ticket {
    pub event: Completion,
    pub language: String,
    pub volume: f64,
    issued: Instant,
    latest: Arc<AtomicU64>,
    notification: AtomicBool,
    sound: AtomicBool,
}

impl Policy {
    fn complete(
        &self,
        event: Completion,
        prefs: &UserPreferences,
        issued: Instant,
    ) -> Option<Arc<Ticket>> {
        if self.latest.fetch_max(event.id, SeqCst) >= event.id {
            return None;
        }
        Some(Arc::new(Ticket {
            event,
            language: prefs.language.clone(),
            volume: prefs.volume,
            issued,
            latest: self.latest.clone(),
            notification: prefs.notifications_enabled.into(),
            sound: prefs.sound_enabled.into(),
        }))
    }
}
impl Ticket {
    fn pending(&self, channel: Channel) -> &AtomicBool {
        match channel {
            Channel::Notification => &self.notification,
            Channel::Sound => &self.sound,
        }
    }
    fn fresh(&self, now: Instant) -> bool {
        self.latest.load(SeqCst) == self.event.id
            && now.duration_since(self.issued) < Duration::from_secs(30)
    }
    /// Reserve at the last possible moment, after device and resource preparation.
    pub fn claim(&self, channel: Channel, available: bool, now: Instant) -> bool {
        self.pending(channel).swap(false, SeqCst) && available && self.fresh(now)
    }
}

// The slot holds the latest value. A bounded signal wakes the worker even if a
// device library parks the same thread during playback.
struct Worker {
    pending: Arc<Mutex<Option<Arc<Ticket>>>>,
    wake: SyncSender<()>,
    channel: Channel,
}
impl Worker {
    fn spawn(
        channel: Channel,
        deliver: impl Fn(&Ticket) + Send + 'static,
    ) -> std::io::Result<Self> {
        let pending = Arc::new(Mutex::new(None::<Arc<Ticket>>));
        let inbox = pending.clone();
        let (wake, signals) = sync_channel(1);
        thread::Builder::new()
            .name(format!("reminder-{channel:?}"))
            .spawn(move || {
                while signals.recv().is_ok() {
                    let ticket = inbox.lock().expect("reminder slot").take();
                    if let Some(ticket) = ticket {
                        if ticket.fresh(Instant::now()) {
                            deliver(&ticket);
                        }
                    }
                }
            })?;
        Ok(Self {
            pending,
            wake,
            channel,
        })
    }
    fn submit(&self, ticket: &Arc<Ticket>) {
        let enabled = ticket.pending(self.channel).load(SeqCst);
        *self.pending.lock().expect("reminder slot") = enabled.then(|| ticket.clone());
        if enabled && matches!(self.wake.try_send(()), Err(TrySendError::Disconnected(_))) {
            eprintln!("Reminder worker stopped: {:?}", self.channel);
        }
    }
}
/// Only the clock owns this module. A slow device cannot delay the other channel.
pub struct CompletionReminder {
    policy: Policy,
    workers: [Worker; 2],
}
impl CompletionReminder {
    /// Attach the device handlers to independent delivery workers.
    pub fn new(
        notify: impl Fn(&Ticket) + Send + 'static,
        play: impl Fn(&Ticket) + Send + 'static,
    ) -> std::io::Result<Self> {
        Ok(Self {
            policy: Policy::default(),
            workers: [
                Worker::spawn(Channel::Notification, notify)?,
                Worker::spawn(Channel::Sound, play)?,
            ],
        })
    }
    pub(super) fn complete(&self, event: Completion, prefs: &UserPreferences, now: Instant) {
        if let Some(ticket) = self.policy.complete(event, prefs, now) {
            for worker in &self.workers {
                worker.submit(&ticket)
            }
        }
    }
}
impl Drop for CompletionReminder {
    fn drop(&mut self) {
        self.policy.latest.store(u64::MAX, SeqCst);
    }
}

#[cfg(test)]
#[path = "reminder_scenarios.rs"]
mod scenarios;
