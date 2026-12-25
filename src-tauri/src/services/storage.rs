use super::timer_state::{TimerConfig, MAX_SESSIONS};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::Manager;
use thiserror::Error;

mod statistics;
pub use statistics::{SessionData, TimerStatistic};

const MAX_SAVED_SECONDS: u32 = 7200;
pub(crate) const THEMES: &[&str] = &["cloudlight", "dawn-dusk", "nightfall"];
const LANGUAGES: &[&str] = &["en", "zh-CN", "zh-TW", "ja"];

#[derive(Error, Debug)]
pub enum StorageError {
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
    #[error("App data directory not available")]
    NoAppDataDir,
    #[error("Invalid preference: {0}")]
    InvalidPreference(&'static str),
    #[error("Invalid statistics record for {0}")]
    InvalidStatistic(String),
    #[error("Statistics lock poisoned")]
    StatisticsLock,
    #[error("Statistics changed before saving {0}")]
    StatisticsConflict(String),
    #[error("Duplicate statistics date: {0}")]
    DuplicateStatistic(String),
    #[error("Cannot read statistics for {day}: {source}")]
    ReadStatistic {
        day: String,
        source: serde_json::Error,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserPreferences {
    pub theme: String,
    pub language: String,
    #[serde(alias = "workDuration")]
    pub work_duration: u32,
    #[serde(alias = "shortBreakDuration")]
    pub short_break_duration: u32,
    #[serde(alias = "longBreakDuration")]
    pub long_break_duration: u32,
    #[serde(alias = "sessionsUntilLongBreak")]
    pub sessions_until_long_break: u32,
    #[serde(alias = "autoStartBreaks")]
    pub auto_start_breaks: bool,
    #[serde(alias = "autoStartPomodoros")]
    pub auto_start_pomodoros: bool,
    #[serde(alias = "soundEnabled")]
    pub sound_enabled: bool,
    #[serde(alias = "notificationsEnabled")]
    pub notifications_enabled: bool,
    #[serde(alias = "volume")]
    pub volume: f64,
}

impl Default for UserPreferences {
    fn default() -> Self {
        Self {
            theme: "cloudlight".to_string(),
            language: "en".to_string(),
            work_duration: 1500,
            short_break_duration: 300,
            long_break_duration: 900,
            sessions_until_long_break: 4,
            auto_start_breaks: false,
            auto_start_pomodoros: false,
            sound_enabled: true,
            notifications_enabled: true,
            volume: 0.7,
        }
    }
}

// Publish only after the whole file has been serialized and flushed.
fn write_json(path: &Path, value: &impl Serialize) -> Result<(), StorageError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer_pretty(&mut file, value)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub struct PreparedPreferences {
    file: tempfile::NamedTempFile,
    path: PathBuf,
    value: UserPreferences,
}
impl PreparedPreferences {
    pub(super) fn commit(self) -> Result<UserPreferences, StorageError> {
        self.file.persist(self.path).map_err(|e| e.error)?;
        Ok(self.value)
    }
}

pub struct StorageService {
    app_data_dir: PathBuf,
    statistics_lock: std::sync::Mutex<()>,
}

impl StorageService {
    #[cfg(test)]
    pub(super) fn for_test(dir: &std::path::Path) -> Self {
        Self::open(dir).unwrap()
    }
    pub fn new(app_handle: &tauri::AppHandle) -> Result<Self, StorageError> {
        let app_data_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|_| StorageError::NoAppDataDir)?;

        Self::open(&app_data_dir)
    }

    /// Open an isolated storage directory with the same initialization as desktop startup.
    pub fn open(dir: &Path) -> Result<Self, StorageError> {
        let app_data_dir = dir.to_path_buf();
        fs::create_dir_all(&app_data_dir)?;

        Ok(Self {
            app_data_dir,
            statistics_lock: Default::default(),
        })
    }

    #[cfg(test)]
    fn save_preferences(&self, preferences: &UserPreferences) -> Result<(), StorageError> {
        self.prepare(preferences)?.commit().map(drop)
    }
    /// Sync temporary bytes outside the clock. Only the final rename is ordered.
    pub fn prepare(
        &self,
        preferences: &UserPreferences,
    ) -> Result<PreparedPreferences, StorageError> {
        // Reject invalid writes before staging any part of a restore.
        if !THEMES.contains(&preferences.theme.as_str()) {
            return Err(StorageError::InvalidPreference("theme"));
        }
        if !LANGUAGES.contains(&preferences.language.as_str()) {
            return Err(StorageError::InvalidPreference("language"));
        }
        TimerConfig::from(preferences)
            .validate(MAX_SAVED_SECONDS)
            .map_err(StorageError::InvalidPreference)?;
        if !(0.0..=1.0).contains(&preferences.volume) {
            return Err(StorageError::InvalidPreference("volume"));
        }
        let path = self.app_data_dir.join("preferences.json");
        let mut file = tempfile::NamedTempFile::new_in(&self.app_data_dir)?;
        file.write_all(&serde_json::to_vec_pretty(preferences)?)?;
        file.as_file().sync_all()?;
        Ok(PreparedPreferences {
            file,
            path,
            value: preferences.clone(),
        })
    }

    /// Preserve missing fields for locale detection and legacy migration in the editor.
    pub fn preference_fields(
        &self,
    ) -> Result<serde_json::Map<String, serde_json::Value>, StorageError> {
        match fs::read(self.app_data_dir.join("preferences.json")) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(err) => Err(err.into()),
        }
    }

    pub fn load_preferences(&self) -> Result<UserPreferences, StorageError> {
        let fields = self.preference_fields()?;
        let mut prefs = UserPreferences::normalize(&fields);
        if !fields
            .get("language")
            .and_then(|v| v.as_str())
            .is_some_and(|v| LANGUAGES.contains(&v))
        {
            let locale = sys_locale::get_locale()
                .unwrap_or_default()
                .to_lowercase()
                .replace('_', "-");
            prefs.language = match locale.split('-').next() {
                Some("zh")
                    if matches!(locale.split('-').nth(1), Some("hant" | "hk" | "mo" | "tw")) =>
                {
                    "zh-TW"
                }
                Some("zh") => "zh-CN",
                Some("ja") => "ja",
                _ => "en",
            }
            .into();
        }
        Ok(prefs)
    }
    pub fn startup_preferences(&self) -> UserPreferences {
        self.load_preferences().unwrap_or_else(|err| {
            eprintln!("Settings unreadable, muting reminders: {err}");
            UserPreferences {
                sound_enabled: false,
                notifications_enabled: false,
                ..Default::default()
            }
        })
    }

    pub fn get_storage_size(&self) -> Result<u64, StorageError> {
        Self::get_dir_size(&self.app_data_dir)
    }

    fn get_dir_size(dir: &Path) -> Result<u64, StorageError> {
        let mut size = 0;
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let metadata = entry.metadata()?;
            if metadata.is_file() {
                size += metadata.len();
            } else if metadata.is_dir() {
                size += Self::get_dir_size(&entry.path())?;
            }
        }
        Ok(size)
    }

    pub fn export_all_data(&self) -> Result<HashMap<String, serde_json::Value>, StorageError> {
        let mut data = HashMap::new();
        data.insert(
            "preferences".into(),
            serde_json::to_value(self.load_preferences()?)?,
        );
        data.insert(
            "statistics".into(),
            serde_json::to_value(self.load_statistics(None, None)?)?,
        );
        Ok(data)
    }

    pub fn backup_data(&self, backup_path: &Path) -> Result<(), StorageError> {
        write_json(backup_path, &self.export_all_data()?)
    }

    /// Restore statistics independently. Preference replacement must go through the clock.
    pub fn restore_data(
        &self,
        backup_path: &std::path::Path,
    ) -> Result<Option<PreparedPreferences>, StorageError> {
        let mut data: HashMap<String, serde_json::Value> =
            serde_json::from_slice(&fs::read(backup_path)?)?;
        let prepared = data
            .remove("preferences")
            .map(|value| self.prepare(&UserPreferences::from_backup(value)?))
            .transpose()?;
        if let Some(value) = data.remove("statistics") {
            let records = TimerStatistic::from_backup(value)?;
            self.commit_statistics(&records, None)?;
        }
        Ok(prepared)
    }
}

// JSON numbers like 65.0 are whole seconds or counts in Web imports too.
fn normalize_backup_numbers(fields: &mut serde_json::Map<String, serde_json::Value>) {
    for number in fields.values_mut() {
        if let Some(n) = number.as_f64() {
            if n.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&n) {
                *number = (n as u32).into();
            }
        }
    }
}

impl UserPreferences {
    // Backups require named fields. Unlike startup, never fill gaps with defaults.
    fn from_backup(mut value: serde_json::Value) -> Result<Self, StorageError> {
        let fields = value
            .as_object_mut()
            .ok_or(StorageError::InvalidPreference("expected an object"))?;
        normalize_backup_numbers(fields);
        Ok(serde_json::from_value(value)?)
    }

    // The clock starts before the webview. Repair fields independently here too.
    fn normalize(fields: &serde_json::Map<String, serde_json::Value>) -> Self {
        let mut prefs = Self::default();
        let get = |camel: &str, snake: &str| fields.get(camel).or_else(|| fields.get(snake));
        let integer = |camel: &str, snake: &str, max: u32, fallback: u32| {
            get(camel, snake)
                .and_then(|v| v.as_f64())
                .filter(|n| n.fract() == 0.0 && (1.0..=f64::from(max)).contains(n))
                .map_or(fallback, |n| n as u32)
        };
        let boolean = |camel: &str, snake: &str, fallback| {
            get(camel, snake)
                .and_then(|v| v.as_bool())
                .unwrap_or(fallback)
        };
        if let Some(theme) = fields
            .get("theme")
            .and_then(|v| v.as_str())
            .filter(|v| THEMES.contains(v))
        {
            prefs.theme = theme.to_owned();
        }
        if let Some(language) = fields
            .get("language")
            .and_then(|v| v.as_str())
            .filter(|v| LANGUAGES.contains(v))
        {
            prefs.language = language.to_owned();
        }
        prefs.work_duration = integer(
            "workDuration",
            "work_duration",
            MAX_SAVED_SECONDS,
            prefs.work_duration,
        );
        prefs.short_break_duration = integer(
            "shortBreakDuration",
            "short_break_duration",
            MAX_SAVED_SECONDS,
            prefs.short_break_duration,
        );
        prefs.long_break_duration = integer(
            "longBreakDuration",
            "long_break_duration",
            MAX_SAVED_SECONDS,
            prefs.long_break_duration,
        );
        prefs.sessions_until_long_break = integer(
            "sessionsUntilLongBreak",
            "sessions_until_long_break",
            MAX_SESSIONS,
            prefs.sessions_until_long_break,
        );
        prefs.auto_start_breaks = boolean(
            "autoStartBreaks",
            "auto_start_breaks",
            prefs.auto_start_breaks,
        );
        prefs.auto_start_pomodoros = boolean(
            "autoStartPomodoros",
            "auto_start_pomodoros",
            prefs.auto_start_pomodoros,
        );
        prefs.sound_enabled = boolean("soundEnabled", "sound_enabled", prefs.sound_enabled);
        prefs.notifications_enabled = boolean(
            "notificationsEnabled",
            "notifications_enabled",
            prefs.notifications_enabled,
        );
        if let Some(volume) = fields
            .get("volume")
            .and_then(|v| v.as_f64())
            .filter(|n| (0.0..=1.0).contains(n))
        {
            prefs.volume = volume;
        }
        prefs
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn shared_settings_scenarios() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../tests/settings-scenarios.json")).unwrap();
        for case in cases {
            let mut expected = serde_json::to_value(UserPreferences::default()).unwrap();
            expected
                .as_object_mut()
                .unwrap()
                .extend(case["expected"].as_object().unwrap().clone());
            let actual = UserPreferences::normalize(case["input"].as_object().unwrap());
            assert_eq!(serde_json::to_value(actual).unwrap(), expected);
        }
    }

    #[test]
    fn only_explicit_saves_replace_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let path = dir.path().join("preferences.json");
        assert!(store.preference_fields().unwrap().is_empty());
        assert!(!path.exists());
        fs::write(&path, "{").unwrap();
        assert!(store.load_preferences().is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{");
        store.save_preferences(&UserPreferences::default()).unwrap();
        store
            .save_preferences(&UserPreferences {
                work_duration: 9,
                ..Default::default()
            })
            .unwrap();
        for (work_duration, sessions_until_long_break) in [(7201, 4), (7200, 11), (0, 1)] {
            assert!(store
                .prepare(&UserPreferences {
                    work_duration,
                    sessions_until_long_break,
                    ..Default::default()
                })
                .is_err());
        }
        assert_eq!(store.load_preferences().unwrap().work_duration, 9);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    #[test]
    fn damaged_settings_stay_quiet_and_invalid_backup_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        assert!(store.startup_preferences().sound_enabled);
        fs::write(dir.path().join("preferences.json"), "{").unwrap();
        let prefs = store.startup_preferences();
        assert!(!prefs.sound_enabled && !prefs.notifications_enabled);
        let path = dir.path().join("backup.json");
        fs::write(&path, r#"{"preferences":{}}"#).unwrap();
        assert!(store.restore_data(&path).is_err());
        fs::write(&path, r#"{"statistics":[]}"#).unwrap();
        assert!(store.restore_data(&path).unwrap().is_none());
    }
}
