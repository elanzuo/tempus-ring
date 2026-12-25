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
    /// Only a validated UTC day may become a filename.
    pub fn save_statistic(&self, statistic: &TimerStatistic) -> Result<(), StorageError> {
        self.commit_statistics(std::slice::from_ref(statistic), None)
    }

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
mod tests {
    use super::*;
    use crate::services::UserPreferences;
    use serde_json::{json, Value};

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../../../tests/statistics-record.json")).unwrap()
    }

    #[test]
    fn web_payload_and_native_files_round_trip_through_backup() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let record: TimerStatistic = serde_json::from_value(fixture()["web"].clone()).unwrap();
        store.save_statistic(&record).unwrap();
        let file = dir.path().join("statistics/2024-02-29.json");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&file).unwrap()).unwrap(),
            fixture()["native"]
        );
        assert!(store
            .load_statistics(Some("2024-03-01"), None)
            .unwrap()
            .is_empty());
        assert!(store
            .load_statistics(None, Some("2024-02-28"))
            .unwrap()
            .is_empty());
        let backup = dir.path().join("backup.json");
        store.backup_data(&backup).unwrap();
        store.clear_statistics().unwrap();
        assert!(!file.exists());
        let write = store.restore_data(&backup).unwrap().unwrap();
        assert!(!dir.path().join("preferences.json").exists());
        write.commit().unwrap();
        let rows = store
            .load_statistics(Some("2024-02-29"), Some("2024-02-29"))
            .unwrap();
        assert_eq!(json!(rows), json!([fixture()["native"]]));
    }

    #[test]
    fn invalid_batch_cannot_replace_an_earlier_day() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let backup = dir.path().join("incoming.json");
        for date in ["2025-02-29", "../preferences", "2024-2-2"] {
            let mut invalid = fixture()["web"].clone();
            invalid["date"] = json!(date);
            let input = json!({"statistics": [fixture()["web"], invalid]});
            fs::write(&backup, input.to_string()).unwrap();
            assert!(store.restore_data(&backup).is_err());
            assert!(store.load_statistics(None, None).unwrap().is_empty());
        }
    }

    #[test]
    fn failed_export_preserves_the_previous_backup() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let backup = dir.path().join("backup.json");
        fs::write(&backup, "original").unwrap();
        let stats = dir.path().join("statistics");
        fs::create_dir(&stats).unwrap();
        fs::write(stats.join("2024-02-29.json"), "{").unwrap();
        assert!(store.backup_data(&backup).is_err());
        store.clear_statistics().unwrap();
        fs::write(dir.path().join("preferences.json"), "{").unwrap();
        assert!(store.backup_data(&backup).is_err());
        assert_eq!(fs::read_to_string(backup).unwrap(), "original");
    }

    #[test]
    fn only_calendar_day_files_belong_to_statistics() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let record: TimerStatistic = serde_json::from_value(fixture()["web"].clone()).unwrap();
        store.save_statistic(&record).unwrap();
        let stats = dir.path().join("statistics");
        let unrelated = ["notes.json", "2025-02-29.json", "2024-02-29.json.tmp"];
        for name in unrelated {
            fs::write(stats.join(name), "{").unwrap();
        }
        fs::create_dir(stats.join("2024-03-01.json")).unwrap();
        assert_eq!(
            store.export_all_data().unwrap()["statistics"],
            json!([record])
        );
        fs::write(stats.join("2024-02-29.json"), "{").unwrap();
        assert!(store.export_all_data().is_err());
        store.clear_statistics().unwrap();
        assert_eq!(store.export_all_data().unwrap()["statistics"], json!([]));
        for name in unrelated {
            assert_eq!(fs::read_to_string(stats.join(name)).unwrap(), "{");
        }
        assert!(stats.join("2024-03-01.json").is_dir());
    }

    #[test]
    fn validate_backup_preferences_before_replacing_any_records() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let backup = dir.path().join("incoming.json");
        let cases: Value =
            serde_json::from_str(include_str!("../../../../tests/backup-preferences.json"))
                .unwrap();
        store.save_preferences(&UserPreferences::default()).unwrap();
        let record: TimerStatistic = serde_json::from_value(fixture()["web"].clone()).unwrap();
        store.save_statistic(&record).unwrap();
        let before = store.export_all_data().unwrap();
        fs::write(
            &backup,
            json!({"preferences": cases["positional"]}).to_string(),
        )
        .unwrap();
        assert!(
            store.restore_data(&backup).is_err(),
            "accepted positional array"
        );
        for patch in cases["invalidOverrides"].as_array().unwrap() {
            let mut preferences = cases["preferences"].clone();
            preferences
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            let mut replacement = fixture()["web"].clone();
            replacement["completedPomodoros"] = json!(5);
            let input = json!({"preferences": preferences, "statistics": [replacement]});
            fs::write(&backup, input.to_string()).unwrap();
            assert!(store.restore_data(&backup).is_err(), "accepted {patch}");
            assert_eq!(store.export_all_data().unwrap(), before);
        }
        fs::write(
            &backup,
            json!({"preferences": cases["preferences"]}).to_string(),
        )
        .unwrap();
        let saved = store
            .restore_data(&backup)
            .unwrap()
            .unwrap()
            .commit()
            .unwrap();
        assert_eq!(saved.theme, "dawn-dusk");
        assert_eq!(saved.language, "zh-TW");
        assert_eq!(saved.work_duration, 65);
        assert_eq!(saved.short_break_duration, 9);
    }

    #[test]
    fn duplicate_days_do_not_replace_preferences_or_statistics() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let backup = dir.path().join("incoming.json");
        let record: TimerStatistic = serde_json::from_value(fixture()["web"].clone()).unwrap();
        store.save_statistic(&record).unwrap();
        let before = store.export_all_data().unwrap();
        let mut other = fixture()["native"].clone();
        other["id"] = json!("other");
        let input = json!({
            "preferences": UserPreferences::default(),
            "statistics": [record, other]
        });
        fs::write(&backup, input.to_string()).unwrap();
        assert!(matches!(
            store.restore_data(&backup),
            Err(StorageError::DuplicateStatistic(day)) if day == "2024-02-29"
        ));
        assert_eq!(store.export_all_data().unwrap(), before);
        assert!(!dir.path().join("preferences.json").exists());
    }

    #[test]
    fn compare_session_instants_before_restoring_any_day() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let backup = dir.path().join("incoming.json");
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../../tests/statistics-intervals.json"))
                .unwrap();
        for case in cases {
            let mut item = fixture()["web"].clone();
            item["sessions"][0]["startTime"] = case["startTime"].clone();
            item["sessions"][0]["endTime"] = case["endTime"].clone();
            item["sessions"][0]["completed"] = json!(false);
            let mut earlier = fixture()["web"].clone();
            earlier["date"] = json!("2024-02-28");
            fs::write(&backup, json!({"statistics": [earlier, item]}).to_string()).unwrap();
            let valid = case["valid"].as_bool().unwrap();
            assert_eq!(store.restore_data(&backup).is_ok(), valid, "{case}");
            assert_eq!(
                store.load_statistics(None, None).unwrap().len(),
                if valid { 2 } else { 0 }
            );
            store.clear_statistics().unwrap();
        }
    }

    #[test]
    fn statistics_backup_contract_matches_web() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../../tests/statistics-backups.json"))
                .unwrap();
        let mut mismatches = Vec::new();
        for case in cases {
            let dir = tempfile::tempdir().unwrap();
            let store = StorageService::for_test(dir.path());
            let backup = dir.path().join("incoming.json");
            let mut item = fixture()["web"].clone();
            if let Some(fields) = case["record"].as_object() {
                item.as_object_mut().unwrap().extend(fields.clone());
            }
            if let Some(fields) = case["session"].as_object() {
                item["sessions"][0]
                    .as_object_mut()
                    .unwrap()
                    .extend(fields.clone());
            }
            if let Some(array) = case.get("sessionArray") {
                item["sessions"][0] = array.clone();
            }
            let row = case.get("dayArray").unwrap_or(&item);
            let mut first = fixture()["web"].clone();
            first["date"] = json!("2024-02-28");
            fs::write(&backup, json!({"statistics":[first,row]}).to_string()).unwrap();
            let result = store.restore_data(&backup);
            if result.is_ok() != case["valid"].as_bool().unwrap() {
                mismatches.push(case["name"].clone());
            } else if result.is_err() {
                assert!(store.load_statistics(None, None).unwrap().is_empty());
            } else {
                assert_eq!(store.load_statistics(None, None).unwrap().len(), 2);
            }
        }
        assert!(mismatches.is_empty(), "{mismatches:?}");
    }

    #[test]
    fn stale_webview_cannot_overwrite_a_restore_or_undo_a_clear() {
        let dir = tempfile::tempdir().unwrap();
        let store = StorageService::for_test(dir.path());
        let record: TimerStatistic = serde_json::from_value(fixture()["web"].clone()).unwrap();
        let rows = [record];
        store.commit_statistics(&rows, Some(&[])).unwrap();
        let mut changed = rows.clone();
        changed[0].id = "restored".into();
        store.commit_statistics(&changed, None).unwrap();
        assert!(matches!(
            store.commit_statistics(&rows, Some(&rows)),
            Err(StorageError::StatisticsConflict(_))
        ));
        assert_eq!(store.load_statistics(None, None).unwrap(), changed);
        store.clear_statistics().unwrap();
        assert!(matches!(
            store.commit_statistics(&rows, Some(&changed)),
            Err(StorageError::StatisticsConflict(_))
        ));
        assert!(store.load_statistics(None, None).unwrap().is_empty());
    }
}
