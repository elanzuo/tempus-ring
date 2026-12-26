use super::{write_json, StorageError, StorageService};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use time::{
    format_description::well_known::Rfc3339, macros::format_description, Date, OffsetDateTime,
};

// Keep existing native files and backups readable in both directions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionData {
    #[serde(alias = "startTime")]
    pub start_time: String,
    #[serde(alias = "endTime")]
    pub end_time: String,
    #[serde(alias = "type")]
    pub session_type: String,
    pub completed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimerStatistic {
    pub id: String,
    pub date: String,
    #[serde(alias = "completedPomodoros")]
    pub completed_pomodoros: u32,
    #[serde(alias = "totalWorkTime")]
    pub total_work_time: u32,
    #[serde(alias = "totalBreakTime")]
    pub total_break_time: u32,
    pub sessions: Vec<SessionData>,
}

fn valid_date(value: &str) -> bool {
    value.len() == 10 && Date::parse(value, format_description!("[year]-[month]-[day]")).is_ok()
}

// Reads and cleanup must agree on which entries belong to the statistics store.
fn statistic_day(entry: &fs::DirEntry) -> Result<Option<String>, StorageError> {
    let name = entry.file_name();
    let Some(day) = name.to_str().and_then(|s| s.strip_suffix(".json")) else {
        return Ok(None);
    };
    if !valid_date(day) || !entry.file_type()?.is_file() {
        return Ok(None);
    }
    Ok(Some(day.to_owned()))
}

impl TimerStatistic {
    // Serde accepts positional arrays for structs, but the Web contract requires named fields.
    pub(super) fn from_backup(value: serde_json::Value) -> Result<Vec<Self>, StorageError> {
        let rows: Vec<serde_json::Map<String, serde_json::Value>> = serde_json::from_value(value)?;
        let mut records = Vec::with_capacity(rows.len());
        for mut row in rows {
            if let Some(sessions) = row.get("sessions").and_then(|v| v.as_array()) {
                if sessions.iter().any(|session| !session.is_object()) {
                    return Err(StorageError::InvalidStatistic(
                        "expected session object".into(),
                    ));
                }
            }
            super::normalize_backup_numbers(&mut row);
            records.push(serde_json::from_value(serde_json::Value::Object(row))?);
        }
        Ok(records)
    }

    pub(super) fn validate(&self) -> Result<(), StorageError> {
        if !valid_date(&self.date) {
            return Err(StorageError::InvalidStatistic(self.date.clone()));
        }
        for session in &self.sessions {
            let parse = |value: &str| {
                // The native parser also accepts arbitrary separators and leap seconds.
                // Keep stored timestamps readable by the browser's Date parser.
                if !matches!(value.as_bytes().get(10), Some(b'T' | b't'))
                    || value.get(17..19) == Some("60")
                {
                    return Err(StorageError::InvalidStatistic(self.date.clone()));
                }
                OffsetDateTime::parse(value, &Rfc3339)
                    .map_err(|_| StorageError::InvalidStatistic(self.date.clone()))
            };
            if !matches!(
                session.session_type.as_str(),
                "work" | "short_break" | "long_break"
            ) || parse(&session.end_time)? < parse(&session.start_time)?
            {
                return Err(StorageError::InvalidStatistic(self.date.clone()));
            }
        }
        Ok(())
    }
}

impl StorageService {
    fn lock_statistics(&self) -> Result<std::sync::MutexGuard<'_, ()>, StorageError> {
        self.statistics_lock
            .lock()
            .map_err(|_| StorageError::StatisticsLock)
    }

    /// A restore replaces a batch. An append must still match the day read by the webview.
    pub fn commit_statistics(
        &self,
        records: &[TimerStatistic],
        expected: Option<&[TimerStatistic]>,
    ) -> Result<(), StorageError> {
        let mut days = HashSet::new();
        for stat in records {
            stat.validate()?;
            if !days.insert(&stat.date) {
                return Err(StorageError::DuplicateStatistic(stat.date.clone()));
            }
        }
        if records.is_empty() {
            return Ok(());
        }
        let _guard = self.lock_statistics()?;
        if let Some(previous) = expected {
            let day = &records[0].date;
            if records.len() != 1 || self.read_statistics(Some(day), Some(day))? != previous {
                return Err(StorageError::StatisticsConflict(day.clone()));
            }
        }
        let dir = self.app_data_dir.join("statistics");
        fs::create_dir_all(&dir)?;
        for stat in records {
            write_json(&dir.join(format!("{}.json", stat.date)), stat)?;
        }
        Ok(())
    }

    /// Read inclusive day ranges without treating a damaged record as an empty day.
    pub fn load_statistics(
        &self,
        from_date: Option<&str>,
        to_date: Option<&str>,
    ) -> Result<Vec<TimerStatistic>, StorageError> {
        let _guard = self.lock_statistics()?;
        self.read_statistics(from_date, to_date)
    }

    fn read_statistics(
        &self,
        from_date: Option<&str>,
        to_date: Option<&str>,
    ) -> Result<Vec<TimerStatistic>, StorageError> {
        let dir = self.app_data_dir.join("statistics");
        if !dir.try_exists()? {
            return Ok(Vec::new());
        }
        let mut records = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let Some(day) = statistic_day(&entry)? else {
                continue;
            };
            if from_date.is_some_and(|from| day.as_str() < from)
                || to_date.is_some_and(|to| day.as_str() > to)
            {
                continue;
            }
            let record: TimerStatistic =
                serde_json::from_slice(&fs::read(entry.path())?).map_err(|source| {
                    StorageError::ReadStatistic {
                        day: day.clone(),
                        source,
                    }
                })?;
            record.validate()?;
            if record.date != day {
                return Err(StorageError::InvalidStatistic(day));
            }
            records.push(record);
        }
        records.sort_by(|a, b| a.date.cmp(&b.date));
        Ok(records)
    }

    /// Keep unrelated files and in-progress temporary writes intact.
    pub fn clear_statistics(&self) -> Result<(), StorageError> {
        let _guard = self.lock_statistics()?;
        let dir = self.app_data_dir.join("statistics");
        if dir.try_exists()? {
            for entry in fs::read_dir(dir)? {
                let entry = entry?;
                if statistic_day(&entry)?.is_some() {
                    fs::remove_file(entry.path())?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
