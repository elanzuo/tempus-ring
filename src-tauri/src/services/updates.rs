mod download;
mod retry;
use super::TimerManager;
use retry::{Failure, Retry};
use std::{
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::{watch, Mutex};

use semver::Version;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    #[serde(default)]
    body: Option<String>,
}
impl Release {
    fn version(&self) -> Option<Version> {
        self.tag_name.strip_prefix('v')?.parse().ok()
    }
}
fn latest(releases: &[Release], preview: bool) -> Option<&Release> {
    releases
        .iter()
        .filter(|r| !r.draft && (preview || !r.prerelease))
        .filter_map(|r| Some((r.version()?, r)))
        .filter(|(v, _)| preview || v.pre.is_empty())
        .max_by(|a, b| a.0.cmp_precedence(&b.0))
        .map(|(_, r)| r)
}

const API: &str = "https://api.github.com/repos/elanzuo/tempus-ring/releases?per_page=100";
const ASSETS: &str = "https://github.com/elanzuo/tempus-ring/releases/download";
fn configured(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config["pubkey"].as_str())
        .is_some_and(|key| !key.trim().is_empty())
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    automatic: bool,
    auto_download: bool,
    preview: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            automatic: true,
            auto_download: true,
            preview: true,
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Preferences {
    options: Options,
    checked: u64,
    #[serde(default)]
    available: bool,
    #[serde(default)]
    retry: Option<Retry>,
}
impl Preferences {
    fn due(&self, time: u64, startup: bool) -> bool {
        if let Some(retry) = self.retry {
            return self.options.automatic && time >= retry.at;
        }
        self.options.automatic
            && ((startup && self.available) || time < self.checked || time - self.checked >= 86400)
    }
}

#[derive(Clone, Default, Serialize)]
pub struct Status {
    #[serde(flatten)]
    prefs: Preferences,
    phase: &'static str,
    #[serde(rename = "checkError")]
    check_error: Option<&'static str>,
    version: String,
    notes: String,
    percent: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Check,
    Download,
    Install,
    Configure(Options),
    Later,
}

#[derive(Default)]
struct Pending {
    candidate: Option<Update>,
    bytes: Option<Vec<u8>>,
}

pub struct Updates {
    path: PathBuf,
    status: watch::Sender<Status>,
    pending: Mutex<Pending>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl Updates {
    pub fn start(app: &AppHandle) -> tauri::Result<()> {
        let path = app.path().app_data_dir()?.join("updates.json");
        let prefs = match std::fs::read(&path) {
            Ok(data) => serde_json::from_slice(&data).unwrap_or_else(|e| {
                eprintln!("Invalid update preferences: {e}");
                Preferences {
                    options: Options {
                        automatic: false,
                        ..Default::default()
                    },
                    ..Default::default()
                }
            }),
            Err(e) => {
                let mut prefs = Preferences::default();
                if e.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("Cannot load update preferences: {e}");
                    prefs.options.automatic = false;
                }
                prefs
            }
        };
        let status = Status {
            prefs,
            phase: "idle",
            ..Default::default()
        };
        app.manage(Self {
            path,
            status: watch::channel(status).0,
            pending: Mutex::default(),
        });
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let service = app.state::<Self>();
            let mut changes = service.status.subscribe();
            loop {
                if let Err(e) = service.run(&app, Action::Check, true).await {
                    eprintln!("Scheduled update check: {e}");
                }
                // A manual failure can change the deadline while the scheduler is asleep.
                loop {
                    let prefs = changes.borrow_and_update().prefs.clone();
                    let delay = prefs
                        .retry
                        .filter(|_| prefs.options.automatic)
                        .map_or(900, |retry| retry.at.saturating_sub(now()).clamp(1, 900));
                    match tokio::time::timeout(Duration::from_secs(delay), changes.changed()).await
                    {
                        Ok(Ok(())) => continue,
                        Ok(Err(_)) => return,
                        Err(_) => break,
                    }
                }
            }
        });
        Ok(())
    }

    pub fn snapshot(&self) -> Status {
        self.status.borrow().clone()
    }

    fn publish(&self, app: &AppHandle, state: &mut Status, phase: &'static str) {
        state.phase = phase;
        self.status.send_replace(state.clone());
        if let Err(e) = app.emit("update-status", state.clone()) {
            eprintln!("Update status delivery failed: {e}");
        }
    }

    fn save(&self, prefs: &Preferences) -> Result<(), String> {
        let mut file = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())
            .map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut file, prefs).map_err(|e| e.to_string())?;
        file.persist(&self.path).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Restore the install prompt once a previously blocked timer has stopped.
    pub fn timer_idle(&self, app: &AppHandle) {
        if self.snapshot().phase == "busy" {
            if let Ok(_guard) = self.pending.try_lock() {
                let mut status = self.snapshot();
                if status.phase == "busy" {
                    self.publish(app, &mut status, "ready");
                }
            }
        }
    }

    pub async fn run(
        &self,
        app: &AppHandle,
        action: Action,
        scheduled: bool,
    ) -> Result<(), String> {
        let mut pending = self.pending.try_lock().map_err(|_| "occupied")?;
        let mut state = self.snapshot();
        if scheduled && state.phase == "deferred" && state.prefs.retry.is_none() {
            if now().saturating_sub(state.prefs.checked) >= 86400 {
                self.publish(app, &mut state, "ready");
            }
            return Ok(());
        }
        if scheduled
            && (!state.prefs.due(now(), state.phase == "idle")
                || (cfg!(debug_assertions) && !configured(app)))
        {
            return Ok(());
        }
        if matches!(action, Action::Install | Action::Download | Action::Later) {
            state.check_error = None;
        }
        match action {
            Action::Configure(options) => {
                let changed = state.prefs.options.preview != options.preview;
                state.prefs.options = options;
                if changed {
                    state.prefs.checked = 0;
                    state.prefs.available = false;
                }
                self.save(&state.prefs)?;
                if !changed {
                    let phase = state.phase;
                    self.publish(app, &mut state, phase);
                    return Ok(());
                }
                *pending = Pending::default();
                state = Status {
                    prefs: state.prefs,
                    ..Default::default()
                };
                self.publish(app, &mut state, "idle");
                return Ok(());
            }
            Action::Later => {
                if pending.bytes.is_none() {
                    return Err("No download".into());
                }
                self.publish(app, &mut state, "deferred");
                return Ok(());
            }
            Action::Install => {
                let update = pending.candidate.as_ref().ok_or("No update")?.clone();
                let bytes = pending.bytes.take().ok_or("No download")?;
                self.publish(app, &mut state, "installing");
                let handle = app.clone();
                let result = tauri::async_runtime::spawn_blocking(move || {
                    let result = handle.state::<TimerManager>().while_idle(|| {
                        update.install(&bytes).map_err(|e| e.to_string())?;
                        handle.restart()
                    });
                    (result, bytes)
                })
                .await;
                match result {
                    Ok((Err(e), bytes)) => {
                        pending.bytes = Some(bytes);
                        self.publish(
                            app,
                            &mut state,
                            if e == "busy" { "busy" } else { "installFailed" },
                        );
                        return Err(e);
                    }
                    Err(e) => {
                        self.publish(app, &mut state, "failed");
                        return Err(e.to_string());
                    }
                    _ => return Ok(()),
                }
            }
            Action::Check => {
                if state.prefs.retry.is_some_and(|r| r.limited && r.at > now()) {
                    state.check_error = Some("limited");
                    let phase = state.phase;
                    self.publish(app, &mut state, phase);
                    return Ok(());
                }
                let previous = state;
                state = Status {
                    prefs: previous.prefs.clone(),
                    ..Default::default()
                };
                if !scheduled {
                    self.publish(app, &mut state, "checking");
                }
                let found = match discover(app, &mut state).await {
                    Ok(found) => found,
                    Err(e) => {
                        let mut restored = previous;
                        restored.prefs.retry = Some(e.schedule(now(), restored.prefs.retry));
                        if let Err(err) = self.save(&restored.prefs) {
                            eprintln!("Saving retry deadline failed: {err}");
                        }
                        if !scheduled || restored.check_error.is_some() {
                            restored.check_error = Some(e.phase());
                        }
                        let phase = restored.phase;
                        self.publish(app, &mut restored, phase);
                        eprintln!("Update check failed: {e}");
                        return Ok(());
                    }
                };
                let cached = pending.bytes.take();
                pending.bytes = download::retain_verified(
                    pending.candidate.as_ref().map(download::identity),
                    found.as_ref().map(download::identity),
                    cached,
                );
                state.prefs.retry = None;
                state.prefs.checked = now();
                state.prefs.available = !state.version.is_empty();
                if let Err(e) = self.save(&state.prefs) {
                    eprintln!("Cannot save last check: {e}");
                }
                pending.candidate = found;
                if pending.bytes.is_some() {
                    self.publish(app, &mut state, "ready");
                    return Ok(());
                }
                if pending.candidate.is_none() {
                    let phase = if state.version.is_empty() {
                        "current"
                    } else {
                        "manual"
                    };
                    self.publish(app, &mut state, phase);
                    return Ok(());
                }
                if !state.prefs.options.auto_download {
                    self.publish(app, &mut state, "available");
                    return Ok(());
                }
            }
            Action::Download => {}
        }
        let update = pending.candidate.as_ref().ok_or("No update")?;
        state.percent = 0;
        self.publish(app, &mut state, "downloading");
        let mut received = 0;
        let bytes = update
            .download(
                |size, total| {
                    received += size as u64;
                    if let Some(total) = total.filter(|n| *n > 0) {
                        let percent = received * 100 / total;
                        if percent != state.percent {
                            state.percent = percent;
                            self.publish(app, &mut state, "downloading");
                        }
                    }
                },
                || {},
            )
            .await;
        match bytes {
            Ok(bytes) => {
                pending.bytes = Some(bytes);
                self.publish(app, &mut state, "ready");
                Ok(())
            }
            Err(e) => {
                let phase = if scheduled {
                    "silentDownload"
                } else {
                    retry::download_phase(&e)
                };
                self.publish(app, &mut state, phase);
                eprintln!("Update download failed: {e}");
                Ok(())
            }
        }
    }
}

async fn discover(app: &AppHandle, state: &mut Status) -> Result<Option<Update>, Failure> {
    let client = reqwest::Client::builder()
        .user_agent("Tempus-Ring")
        .timeout(Duration::from_secs(20))
        .build()?;
    let releases: Vec<Release> = retry::fetch(&client, API).await?;
    let Some(release) = latest(&releases, state.prefs.options.preview) else {
        return Ok(None);
    };
    let version = release.version().ok_or(Failure::Mismatch)?;
    if !version.cmp_precedence(&app.package_info().version).is_gt() {
        return Ok(None);
    }
    state.version = version.to_string();
    state.notes = release.body.clone().unwrap_or_default();
    if !configured(app) {
        return Ok(None);
    }
    #[cfg(target_os = "linux")]
    if app.env().appimage.is_none() {
        return Ok(None);
    }
    let base = format!("{ASSETS}/{}/", release.tag_name);
    let url = format!("{base}latest.json");
    let manifest = retry::fetch(&client, &url).await?;
    let mut update = app
        .updater_builder()
        .endpoints(vec![url.parse().map_err(|_| Failure::Mismatch)?])?
        .timeout(Duration::from_secs(25))
        .build()?
        .restore_update(manifest)?
        .ok_or(Failure::Mismatch)?;
    if update.version != state.version || !update.download_url.as_str().starts_with(&base) {
        return Err(Failure::Mismatch);
    }
    update.timeout = Some(Duration::from_secs(300));
    Ok(Some(update))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn channels_ignore_drafts_and_sort_by_version() {
        let releases: Vec<Release> = serde_json::from_str(
            r#"[
          {"tag_name":"v0.1.10","prerelease":true,"draft":false},
          {"tag_name":"v0.1.9","prerelease":false,"draft":false},
          {"tag_name":"v0.2.0","prerelease":false,"draft":true}
        ]"#,
        )
        .unwrap();
        assert_eq!(latest(&releases, true).unwrap().tag_name, "v0.1.10");
        assert_eq!(latest(&releases, false).unwrap().tag_name, "v0.1.9");
    }

    #[test]
    fn automatic_checks_respect_opt_out_and_resume_uninstalled_updates_on_restart() {
        let mut prefs = Preferences {
            checked: 100,
            ..Default::default()
        };
        assert!(!prefs.due(86499, true));
        assert!(prefs.due(86500, false));
        prefs.available = true;
        assert!(prefs.due(105, true));
        assert!(!prefs.due(105, false));
        prefs.options.automatic = false;
        assert!(!prefs.due(86500, true));
    }
}

#[test]
fn retries_survive_restart_and_obey_opt_out_even_after_manual_checks() {
    let mut prefs = Preferences {
        checked: 100,
        ..Default::default()
    };
    prefs.retry = Some(retry::Failure::Limited(160).schedule(101, None));
    let mut restored: Preferences =
        serde_json::from_str(&serde_json::to_string(&prefs).unwrap()).unwrap();
    assert!(!restored.due(159, true));
    assert!(restored.due(160, false));
    restored.options.automatic = false;
    assert!(!restored.due(170, false));
}
