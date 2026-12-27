use tauri_plugin_updater::Update;

pub(super) fn identity(update: &Update) -> (&str, &str) {
    (&update.version, &update.signature)
}

/// Keep verified bytes across metadata refreshes, but never reuse a replaced artifact.
pub(super) fn retain_verified(
    previous: Option<(&str, &str)>,
    next: Option<(&str, &str)>,
    bytes: Option<Vec<u8>>,
) -> Option<Vec<u8>> {
    bytes.filter(|_| previous.is_some() && previous == next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_checks_retain_only_the_same_signed_download() {
        let current = Some(("0.1.3", "signature-a"));
        let check = |next| retain_verified(current, next, Some(vec![1, 2, 3]));
        assert_eq!(check(current), Some(vec![1, 2, 3]));
        assert_eq!(check(Some(("0.1.3", "signature-b"))), None);
        assert_eq!(check(Some(("0.1.4", "signature-a"))), None);
        assert_eq!(check(None), None);
        assert_eq!(retain_verified(None, current, None), None);
    }
}
