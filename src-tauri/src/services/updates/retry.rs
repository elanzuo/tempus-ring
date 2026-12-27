use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use tauri_plugin_updater::Error as UpdaterError;

fn limited_until(status: u16, headers: &HeaderMap, now: u64) -> Option<u64> {
    let number = |key: &str| headers.get(key)?.to_str().ok()?.parse::<u64>().ok();
    let exhausted = number("x-ratelimit-remaining") == Some(0);
    if status != 429 && !(status == 403 && (exhausted || headers.contains_key("retry-after"))) {
        return None;
    }
    let reset = number("x-ratelimit-reset").filter(|&t| (exhausted || status == 429) && t > now);
    let wait = number("retry-after")
        .filter(|&n| n > 0)
        .map(|n| now.saturating_add(n));
    Some(reset.max(wait).unwrap_or_else(|| now.saturating_add(60)))
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(super) struct Retry {
    pub at: u64,
    pub limited: bool,
    attempts: u8,
}

#[derive(Debug, thiserror::Error)]
pub(super) enum Failure {
    #[error("GitHub rate limit until {0}")]
    Limited(u64),
    #[error("Update request failed: {0}")]
    Network(#[from] reqwest::Error),
    #[error("Update server returned HTTP {0}")]
    Server(u16),
    #[error("Invalid release metadata: {0}")]
    Invalid(#[from] serde_json::Error),
    #[error("Invalid update manifest: {0}")]
    Manifest(#[from] UpdaterError),
    #[error("Inconsistent release metadata")]
    Mismatch,
}

impl Failure {
    pub fn phase(&self) -> &'static str {
        match self {
            Self::Limited(_) => "limited",
            Self::Network(_) => "network",
            Self::Server(_) => "server",
            _ => "metadata",
        }
    }

    pub fn schedule(&self, now: u64, previous: Option<Retry>) -> Retry {
        let attempts = previous.map_or(0, |r| r.attempts.saturating_add(1));
        let backoff = [60, 300, 900, 3600][usize::from(attempts.min(3))];
        let at = match self {
            Self::Limited(until) => *until,
            Self::Network(_) | Self::Server(500..=599) => now.saturating_add(backoff),
            _ => now.saturating_add(86400),
        };
        Retry {
            at,
            limited: matches!(self, Self::Limited(_)),
            attempts,
        }
    }
}

/// Read headers before consuming the response, including for the per-release manifest.
pub(super) async fn fetch<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
) -> Result<T, Failure> {
    let response = client.get(url).send().await?;
    let status = response.status();
    if let Some(at) = limited_until(status.as_u16(), response.headers(), super::now()) {
        return Err(Failure::Limited(at));
    }
    // GitHub can signal a secondary limit in the response without a Retry-After header.
    if status.as_u16() == 403 {
        let body = response.bytes().await?;
        #[derive(Deserialize)]
        struct GitHubError {
            message: String,
        }
        if serde_json::from_slice::<GitHubError>(&body)
            .is_ok_and(|error| error.message.to_ascii_lowercase().contains("rate limit"))
        {
            return Err(Failure::Limited(super::now() + 60));
        }
        return Err(Failure::Server(403));
    }
    if !status.is_success() {
        return Err(Failure::Server(status.as_u16()));
    }
    Ok(serde_json::from_slice(&response.bytes().await?)?)
}

pub(super) fn download_phase(error: &UpdaterError) -> &'static str {
    match error {
        UpdaterError::Minisign(_)
        | UpdaterError::Base64(_)
        | UpdaterError::SignatureUtf8(_)
        | UpdaterError::SignedVersionMismatch { .. }
        | UpdaterError::MissingSignedVersion => "signature",
        UpdaterError::Reqwest(_) => "downloadNetwork",
        _ => "downloadFailed",
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transient_failures_back_off_and_signature_errors_block_installation() {
        let mut previous = None;
        for delay in [60, 300, 900, 3600, 3600] {
            let next = Failure::Server(503).schedule(100, previous);
            assert_eq!(next.at, 100 + delay);
            previous = Some(next);
        }
        assert_eq!(
            download_phase(&UpdaterError::MissingSignedVersion),
            "signature"
        );
        assert_eq!(
            download_phase(&UpdaterError::Network("HTTP 404".into())),
            "downloadFailed"
        );
    }

    #[test]
    fn respects_rate_limit_headers_without_treating_all_forbidden_responses_as_limits() {
        let mut headers = HeaderMap::new();
        assert_eq!(limited_until(403, &headers, 100), None);
        headers.insert("x-ratelimit-reset", "180".parse().unwrap());
        assert_eq!(limited_until(429, &headers, 100), Some(180));
        assert_eq!(limited_until(403, &headers, 100), None);
        headers.insert("x-ratelimit-remaining", "0".parse().unwrap());
        assert_eq!(limited_until(403, &headers, 100), Some(180));
        headers.insert("retry-after", "120".parse().unwrap());
        assert_eq!(limited_until(429, &headers, 100), Some(220));
        assert_eq!(limited_until(200, &headers, 100), None);
        assert_eq!(limited_until(429, &HeaderMap::new(), 100), Some(160));
    }
}
