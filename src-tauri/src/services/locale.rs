use serde_json::Value;
use std::sync::LazyLock;

pub(crate) const DEFAULT_LANGUAGE: &str = "en";

/// Persist only exact locale identifiers. Regional variants are for system detection.
pub(crate) fn supported(language: &str) -> bool {
    matches!(language, DEFAULT_LANGUAGE | "zh-CN" | "zh-TW" | "ja")
}

fn system_language(tag: &str) -> &'static str {
    let normalized = tag.to_ascii_lowercase();
    let mut parts = normalized.split(['-', '_']);
    match (parts.next(), parts.next()) {
        (Some("zh"), Some("hant" | "hk" | "mo" | "tw")) => "zh-TW",
        (Some("zh"), _) => "zh-CN",
        (Some("ja"), _) => "ja",
        _ => DEFAULT_LANGUAGE,
    }
}

/// Only query the OS when no supported language has been saved.
pub(crate) fn detect() -> &'static str {
    system_language(&sys_locale::get_locale().unwrap_or_default())
}

/// Fall back as one unit, so a notification never mixes two languages.
pub(crate) fn lookup<'a, T>(data: &'a Value, read: impl Fn(&'a Value) -> Option<T>) -> Option<T> {
    read(data).or_else(|| read(dictionary(DEFAULT_LANGUAGE)))
}

/// Share the bundled frontend dictionaries across tray and notification calls.
pub(crate) fn dictionary(language: &str) -> &'static Value {
    macro_rules! locale {
        ($lang:literal) => {{
            static DATA: LazyLock<Value> = LazyLock::new(|| {
                serde_json::from_str(include_str!(concat!(
                    "../../../src/i18n/locales/",
                    $lang,
                    ".json"
                )))
                .expect("invalid bundled locale")
            });
            &*DATA
        }};
    }
    match language {
        "zh-CN" => locale!("zh-CN"),
        "zh-TW" => locale!("zh-TW"),
        "ja" => locale!("ja"),
        _ => locale!("en"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_variants_do_not_expand_the_saved_language_whitelist() {
        for (tag, expected) in [
            ("zh_Hant_TW", "zh-TW"),
            ("zh-HK", "zh-TW"),
            ("zh-MO", "zh-TW"),
            ("ZH_tw", "zh-TW"),
            ("zh-Hans-HK", "zh-CN"),
            ("zh", "zh-CN"),
            ("ja_JP", "ja"),
            ("fr-FR", "en"),
            ("", "en"),
        ] {
            assert_eq!(system_language(tag), expected, "{tag}");
            assert!(supported(expected));
            assert!(!supported(tag));
        }
    }

    #[test]
    fn incomplete_messages_fall_back_as_a_whole() {
        let missing = &Value::Null;
        let title = lookup(missing, |data| data["settings"]["title"].as_str());
        assert_eq!(title, Some("Settings"));
        assert!(lookup(missing, |data| data["unknown"].as_str()).is_none());
        assert_eq!(dictionary("unknown"), dictionary("en"));
    }
}
