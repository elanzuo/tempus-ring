use serde_json::Value;
use std::sync::LazyLock;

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
