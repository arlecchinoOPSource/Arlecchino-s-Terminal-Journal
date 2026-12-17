//! On-demand software updates (UPD-03, #73), adapted from Unhollowed 2. Nothing here runs at startup,
//! on a timer or in the background: the person checks, then separately downloads. The download is
//! verified against the embedded key and signed version before it is kept, in memory only.
//! Installation (UPD-05) holds the journal still, re-verifies the package and hands it to the platform
//! installer only after the webview has saved everything. See docs/ARCHITECTURE.md ADR-004
//! and docs/PRIVACY.md. Requests carry no journal data; nothing here logs.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::commands::{DataDir, Database};
use crate::standalone::ExitAllowed;

/// Platforms with published packages: the universal macOS app serves both Mac architectures,
/// and Windows x64 has its NSIS and MSI families. Anything else gets manual guidance.
const SUPPORTED_TARGETS: [&str; 3] = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64"];
/// Packages are accepted only from this repository's GitHub releases.
const RELEASE_HOST: &str = "github.com";
const RELEASE_PATH: &str = "/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/releases/download/";
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// Progress reaches the webview at most this often, so rendering and assistive technology are not flooded.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpdateCheck {
    Available {
        current_version: String,
        version: String,
        date: Option<String>,
        notes: Option<String>,
    },
    /// No newer stable release. Same version, older versions and prereleases all land here.
    Current { current_version: String },
    /// No package for this platform or installer family: download it by hand from the release page.
    Manual { target: String },
    /// Another update operation is running; this request did nothing.
    Busy,
    Failed {
        reason: FailureReason,
        detail: String,
    },
}

/// Every failure is recoverable: nothing was downloaded or changed.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FailureReason {
    /// No connection, or no answer in time.
    Offline,
    /// The feed is not a valid stable release, or points somewhere other than this project's releases.
    InvalidMetadata,
    /// The feed answered with an error status.
    Server,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DownloadEvent {
    /// `total` is null when the server gives no size.
    Progress { downloaded: u64, total: Option<u64> },
    /// Every byte arrived; the signature is being checked.
    Finished,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DownloadResult {
    /// Downloaded, and the signature matched the embedded key and the announced version.
    Verified {
        version: String,
    },
    Busy,
    /// No update was found by a check first.
    NothingToDownload,
    Failed {
        reason: DownloadFailure,
        detail: String,
    },
}

/// Nothing was installed or changed in any of these cases.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadFailure {
    Offline,
    Download,
    /// Wrong key, changed bytes, or a signature for another version.
    Verification,
}

/// Keeps one update operation in flight.
#[derive(Default)]
pub struct UpdateLock(AtomicBool);
struct Held<'a>(&'a AtomicBool);
impl UpdateLock {
    fn try_hold(&self) -> Option<Held<'_>> {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Held(&self.0))
    }
}
impl Drop for Held<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// The update the last check found. Only it can be downloaded, so the webview cannot choose an address.
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

/// The verified package and its version, for installation (UPD-05). Never written to disk here.
#[derive(Default)]
pub struct VerifiedPackage(pub Mutex<Option<(String, Vec<u8>)>>);

#[tauri::command]
pub fn app_version<R: Runtime>(app: AppHandle<R>) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn check_for_update<R: Runtime>(
    app: AppHandle<R>,
    lock: State<'_, UpdateLock>,
) -> Result<UpdateCheck, ()> {
    Ok(check(&app, &lock, None).await)
}

/// `target` overrides the platform key, for tests only. Without it the plugin prefers the
/// installer-specific key (`windows-x86_64-msi`, `windows-x86_64-nsis`, `darwin-aarch64-app`), and the
/// stable feed has no bare Windows key, so an MSI install never receives the NSIS package.
async fn check<R: Runtime>(
    app: &AppHandle<R>,
    lock: &UpdateLock,
    target: Option<&str>,
) -> UpdateCheck {
    let Some(_held) = lock.try_hold() else {
        return UpdateCheck::Busy;
    };
    let platform = target
        .map(str::to_owned)
        .or_else(tauri_plugin_updater::target)
        .unwrap_or_else(|| "unknown".into());
    if !SUPPORTED_TARGETS.contains(&platform.as_str()) {
        return UpdateCheck::Manual { target: platform };
    }
    let current = app.package_info().version.to_string();
    // Stable channel: only a strictly newer version without a prerelease tag is offered.
    let mut builder = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .version_comparator(|current, release| {
            release.version > current && release.version.pre.is_empty()
        });
    if let Some(target) = target {
        builder = builder.target(target);
    }
    let result = match builder.build() {
        Ok(updater) => updater.check().await,
        Err(error) => Err(error),
    };
    // Remember only an update that can be offered, and forget any package from an earlier check.
    if let Some(pending) = app.try_state::<PendingUpdate>() {
        *pending.0.lock().unwrap_or_else(|e| e.into_inner()) = match &result {
            Ok(Some(update)) if trusted(&update.download_url) => Some(update.clone()),
            _ => None,
        };
    }
    if let Some(verified) = app.try_state::<VerifiedPackage>() {
        *verified.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
    classify(result, current, platform)
}

fn trusted(url: &tauri::Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some(RELEASE_HOST)
        && url.path().starts_with(RELEASE_PATH)
}

#[tauri::command]
pub async fn download_update(
    lock: State<'_, UpdateLock>,
    pending: State<'_, PendingUpdate>,
    verified: State<'_, VerifiedPackage>,
    on_event: Channel<DownloadEvent>,
) -> Result<DownloadResult, ()> {
    Ok(download(&lock, &pending, &verified, &on_event).await)
}

/// The plugin verifies the signature (key, bytes and signed version) before returning the bytes,
/// so a package that does not verify is never kept. The journal is not touched, so writing goes on.
async fn download(
    lock: &UpdateLock,
    pending: &PendingUpdate,
    verified: &VerifiedPackage,
    events: &Channel<DownloadEvent>,
) -> DownloadResult {
    let Some(_held) = lock.try_hold() else {
        return DownloadResult::Busy;
    };
    let Some(update) = pending.0.lock().unwrap_or_else(|e| e.into_inner()).clone() else {
        return DownloadResult::NothingToDownload;
    };
    let downloaded = AtomicU64::new(0);
    // 0 means unknown: a missing or zero Content-Length gives no usable total.
    let total = AtomicU64::new(0);
    let last = Mutex::new(None::<Instant>);
    let progress = || DownloadEvent::Progress {
        downloaded: downloaded.load(Ordering::Relaxed),
        total: Some(total.load(Ordering::Relaxed)).filter(|bytes| *bytes > 0),
    };
    let result = update
        .download(
            |chunk, length| {
                downloaded.fetch_add(chunk as u64, Ordering::Relaxed);
                total.store(length.unwrap_or(0), Ordering::Relaxed);
                let mut last = last.lock().unwrap_or_else(|e| e.into_inner());
                if last.is_none_or(|at| at.elapsed() >= PROGRESS_INTERVAL) {
                    *last = Some(Instant::now());
                    let _ = events.send(progress());
                }
            },
            || {
                let _ = events.send(progress());
                let _ = events.send(DownloadEvent::Finished);
            },
        )
        .await;
    match result {
        Ok(bytes) => {
            *verified.0.lock().unwrap_or_else(|e| e.into_inner()) =
                Some((update.version.clone(), bytes));
            DownloadResult::Verified {
                version: update.version,
            }
        }
        Err(error) => DownloadResult::Failed {
            reason: download_failure(&error),
            detail: error.to_string(),
        },
    }
}

fn download_failure(error: &Error) -> DownloadFailure {
    match error {
        Error::Minisign(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion
        | Error::Base64(_)
        | Error::SignatureUtf8(_) => DownloadFailure::Verification,
        Error::Reqwest(error) if error.is_connect() || error.is_timeout() => {
            DownloadFailure::Offline
        }
        _ => DownloadFailure::Download,
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum InstallResult {
    /// The new version is in place and Terminal is restarting (macOS). On Windows the installer takes
    /// over and the process exits inside the handoff, so the webview never receives an answer.
    Restarting { version: String },
    /// Another update operation is running; this request did nothing.
    Busy,
    /// No verified package for the update the last check found.
    NothingToInstall,
    /// Nothing was installed. The journal stays open and writing can resume.
    Failed {
        reason: InstallFailure,
        detail: String,
    },
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallFailure {
    /// The journal is not open, a write is unfinished, or another program holds it.
    Journal,
    /// Verification failed again, the installer was refused, or the app could not be replaced.
    Install,
}

/// The webview calls this only after it has saved the draft and preferences and suspended editing.
#[tauri::command]
pub async fn install_update<R: Runtime>(
    app: AppHandle<R>,
    lock: State<'_, UpdateLock>,
    pending: State<'_, PendingUpdate>,
    verified: State<'_, VerifiedPackage>,
    database: State<'_, Database>,
    data_dir: State<'_, DataDir>,
    exit: State<'_, ExitAllowed>,
) -> Result<InstallResult, ()> {
    let Ok(dir) = &data_dir.0 else {
        return Ok(InstallResult::Failed {
            reason: InstallFailure::Journal,
            detail: "The journal folder is unavailable. Nothing was installed.".into(),
        });
    };
    let marker = Marker {
        path: marker_path(dir),
        from: app.package_info().version.to_string(),
    };
    let result = install(
        &lock,
        &pending,
        &verified,
        &database.0,
        &exit.0,
        &marker,
        |update, bytes| update.install(bytes),
    );
    if matches!(result, InstallResult::Restarting { .. }) {
        app.request_restart();
    }
    Ok(result)
}

/// `handoff` is `Update::install`, which verifies the bytes again before installing. Tests pass a stand-in,
/// so a test never replaces its own executable.
fn install<F>(
    lock: &UpdateLock,
    pending: &PendingUpdate,
    verified: &VerifiedPackage,
    database: &Mutex<Result<Connection, String>>,
    exit: &AtomicBool,
    marker: &Marker,
    handoff: F,
) -> InstallResult
where
    F: FnOnce(&Update, &[u8]) -> Result<(), Error>,
{
    let Some(_held) = lock.try_hold() else {
        return InstallResult::Busy;
    };
    let update = pending.0.lock().unwrap_or_else(|e| e.into_inner()).clone();
    // Kept until handoff succeeds, so a failed attempt can be retried without downloading again.
    let package = verified.0.lock().unwrap_or_else(|e| e.into_inner());
    let (Some(update), Some((version, bytes))) = (update, package.as_ref()) else {
        return InstallResult::NothingToInstall;
    };
    if update.version != *version {
        return InstallResult::NothingToInstall;
    }
    // Journal commands wait on this lock until the handoff ends, so nothing writes while the app is
    // replaced. The handoff never takes another lock, so the wait cannot deadlock.
    let mut journal = database.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(detail) = settle(&mut journal) {
        return InstallResult::Failed {
            reason: InstallFailure::Journal,
            detail,
        };
    }
    // Only the expected version is recorded, so the next launch can tell whether it really changed.
    if let Err(error) = marker.write(version) {
        return InstallResult::Failed {
            reason: InstallFailure::Journal,
            detail: format!("The update could not be recorded ({error}). Nothing was installed."),
        };
    }
    match handoff(&update, bytes) {
        Ok(()) => {
            // The journal is saved, so the restart may pass the close guard.
            exit.store(true, Ordering::SeqCst);
            InstallResult::Restarting {
                version: version.clone(),
            }
        }
        Err(error) => {
            // Failed before exit: nothing changed, so there is nothing to confirm on the next launch.
            let _ = std::fs::remove_file(&marker.path);
            InstallResult::Failed {
                reason: InstallFailure::Install,
                detail: error.to_string(),
            }
        }
    }
}

/// The expected version, written beside the journal just before handoff. Nothing else is stored.
pub struct Marker {
    path: PathBuf,
    from: String,
}
impl Marker {
    fn write(&self, version: &str) -> std::io::Result<()> {
        let body = serde_json::json!({ "version": version, "from": self.from }).to_string();
        std::fs::write(&self.path, body)
    }
}
fn marker_path(dir: &Path) -> PathBuf {
    dir.join("update-pending.json")
}

/// What the last install attempt led to, reported once.
#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpdateOutcome {
    /// No attempt to report, or the journal is not open yet (the attempt is reported once it is).
    None,
    /// The running version is the one installed, and the journal opened.
    Installed { version: String },
    /// The installer was cancelled or refused, the exit was interrupted, or another version is running.
    NotInstalled {
        version: String,
        current_version: String,
    },
}

#[tauri::command]
pub fn update_outcome<R: Runtime>(
    app: AppHandle<R>,
    data_dir: State<'_, DataDir>,
    database: State<'_, Database>,
) -> UpdateOutcome {
    let Ok(dir) = &data_dir.0 else {
        return UpdateOutcome::None;
    };
    let ready = database.0.lock().unwrap_or_else(|e| e.into_inner()).is_ok();
    outcome(
        &marker_path(dir),
        &app.package_info().version.to_string(),
        ready,
    )
}

/// Downloading or exiting alone never counts: success needs the expected version running and an open
/// journal. The marker is removed whenever an outcome is reported, so it is announced only once.
fn outcome(marker: &Path, current: &str, journal_ready: bool) -> UpdateOutcome {
    let Ok(body) = std::fs::read_to_string(marker) else {
        return UpdateOutcome::None;
    };
    let expected = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| value["version"].as_str().map(str::to_owned));
    let Some(version) = expected else {
        let _ = std::fs::remove_file(marker);
        return UpdateOutcome::None;
    };
    if !journal_ready {
        return UpdateOutcome::None;
    }
    let _ = std::fs::remove_file(marker);
    if version == current {
        UpdateOutcome::Installed { version }
    } else {
        UpdateOutcome::NotInstalled {
            version,
            current_version: current.into(),
        }
    }
}

/// Commits are already durable (WAL, synchronous FULL). Refuse while a transaction is open, then move
/// everything into the main file so the journal does not depend on its WAL across the replacement.
/// The connection stays open: on failure the same connection carries on.
fn settle(journal: &mut Result<Connection, String>) -> Result<(), String> {
    let db = journal
        .as_mut()
        .map_err(|error| format!("The journal is not open ({error}). Nothing was installed."))?;
    if !db.is_autocommit() {
        return Err("A journal write has not finished. Nothing was installed.".into());
    }
    let busy: i64 = db
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
        .map_err(|error| {
            format!("The journal could not be prepared ({error}). Nothing was installed.")
        })?;
    if busy != 0 {
        return Err("Another program is using the journal. Close it, then try again. Nothing was installed.".into());
    }
    Ok(())
}

fn classify(result: Result<Option<Update>, Error>, current: String, target: String) -> UpdateCheck {
    match result {
        Ok(None) => UpdateCheck::Current {
            current_version: current,
        },
        Ok(Some(update)) if !trusted(&update.download_url) => failed(
            FailureReason::InvalidMetadata,
            format!(
                "the package address {} is not one of this project's releases",
                update.download_url
            ),
        ),
        Ok(Some(update)) => UpdateCheck::Available {
            current_version: current,
            date: update.raw_json["pub_date"].as_str().map(str::to_owned),
            version: update.version,
            notes: update.body,
        },
        Err(
            Error::UnsupportedOs
            | Error::UnsupportedArch
            | Error::TargetNotFound(_)
            | Error::TargetsNotFound(_),
        ) => UpdateCheck::Manual { target },
        Err(Error::Reqwest(error)) if error.is_connect() || error.is_timeout() => {
            failed(FailureReason::Offline, error.to_string())
        }
        Err(Error::Reqwest(error)) if error.is_decode() => {
            failed(FailureReason::InvalidMetadata, error.to_string())
        }
        Err(error @ (Error::Serialization(_) | Error::Semver(_) | Error::UrlParse(_))) => {
            failed(FailureReason::InvalidMetadata, error.to_string())
        }
        Err(error) => failed(FailureReason::Server, error.to_string()),
    }
}

fn failed(reason: FailureReason, detail: String) -> UpdateCheck {
    UpdateCheck::Failed { reason, detail }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    use tauri::ipc::InvokeResponseBody;
    use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};

    // The mock app reports version 0.1.0. Fixtures were signed by a throwaway test key whose private
    // half was never committed (docs/UPDATER_SIGNING.md).
    const TARGET: &str = "darwin-aarch64";
    const RELEASE: &str = "https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/releases/download/v2.1.0/Terminal.app.tar.gz";
    const PACKAGE: &[u8] = include_bytes!("../fixtures/updater/package.txt");
    const TEST_KEY: &str = include_str!("../fixtures/updater/test-key.pub");
    const GOOD: &str = include_str!("../fixtures/updater/package.txt.test-key.sig");
    const OTHER_VERSION: &str = include_str!("../fixtures/updater/package.txt.test-key-2.0.9.sig");
    const OWNER: &str = include_str!("../fixtures/updater/package.txt.sig");

    /// Answers one feed request on a local port.
    fn serve(status: &'static str, body: String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.read(&mut [0; 4096]);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        format!("http://{address}/updater-stable/latest.json")
    }

    fn manifest(version: &str, url: &str) -> String {
        json!({ "version": version, "notes": "Fixes", "pub_date": "2026-12-20T10:00:00Z",
            "platforms": { TARGET: { "url": url, "signature": "c2lnbmF0dXJl" } } })
        .to_string()
    }

    // A local test feed: plain HTTP is allowed here and nowhere else.
    fn app(endpoint: &str, pubkey: &str) -> tauri::App<MockRuntime> {
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({ "pubkey": pubkey, "endpoints": [endpoint], "requireSignedVersion": true, "dangerousInsecureTransportProtocol": true }),
        );
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }

    fn run(endpoint: &str) -> UpdateCheck {
        let app = app(endpoint, TEST_KEY.trim());
        tauri::async_runtime::block_on(check(app.handle(), &UpdateLock::default(), Some(TARGET)))
    }

    fn reason(result: UpdateCheck) -> FailureReason {
        match result {
            UpdateCheck::Failed { reason, .. } => reason,
            other => panic!("expected a failure, got {other:?}"),
        }
    }

    #[test]
    fn a_newer_stable_release_is_offered_with_its_metadata() {
        assert_eq!(
            run(&serve("200 OK", manifest("2.1.0", RELEASE))),
            UpdateCheck::Available {
                current_version: "0.1.0".into(),
                version: "2.1.0".into(),
                date: Some("2026-12-20T10:00:00Z".into()),
                notes: Some("Fixes".into()),
            }
        );
    }

    #[test]
    fn the_same_an_older_or_a_prerelease_version_reports_current() {
        for version in ["0.1.0", "0.0.9", "2.2.0-beta.1", "0.1.1-rc.1"] {
            assert_eq!(
                run(&serve("200 OK", manifest(version, RELEASE))),
                UpdateCheck::Current {
                    current_version: "0.1.0".into()
                },
                "{version}"
            );
        }
    }

    #[test]
    fn malformed_metadata_and_untrusted_addresses_are_rejected() {
        for body in [
            "{not json".to_string(),
            json!({ "version": "2.1.0" }).to_string(),
            manifest("next", RELEASE),
            manifest(
                "2.1.0",
                "http://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/releases/download/v2.1.0/a.tar.gz",
            ),
            manifest(
                "2.1.0",
                "https://example.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/releases/download/v2.1.0/a.tar.gz",
            ),
            manifest(
                "2.1.0",
                "https://github.com/someone-else/Terminal/releases/download/v2.1.0/a.tar.gz",
            ),
        ] {
            assert_eq!(
                reason(run(&serve("200 OK", body.clone()))),
                FailureReason::InvalidMetadata,
                "{body}"
            );
        }
    }

    #[test]
    fn a_rejected_offer_cannot_be_downloaded() {
        let app = app(
            &serve("200 OK", manifest("2.1.0", "https://example.com/a.tar.gz")),
            TEST_KEY.trim(),
        );
        app.manage(PendingUpdate::default());
        tauri::async_runtime::block_on(check(app.handle(), &UpdateLock::default(), Some(TARGET)));
        assert!(app.state::<PendingUpdate>().0.lock().unwrap().is_none());
    }

    #[test]
    fn a_missing_installer_family_or_platform_needs_manual_download() {
        // Only an NSIS package: a Mac (or an MSI install) must not take it.
        let body = json!({ "version": "2.1.0", "platforms": { "windows-x86_64-nsis": { "url": RELEASE, "signature": "c2ln" } } });
        assert_eq!(
            run(&serve("200 OK", body.to_string())),
            UpdateCheck::Manual {
                target: TARGET.into()
            }
        );
        // An unpublished platform never contacts the feed: nothing listens on port 9.
        let app = app("http://127.0.0.1:9/latest.json", TEST_KEY.trim());
        let result = tauri::async_runtime::block_on(check(
            app.handle(),
            &UpdateLock::default(),
            Some("linux-x86_64"),
        ));
        assert_eq!(
            result,
            UpdateCheck::Manual {
                target: "linux-x86_64".into()
            }
        );
    }

    #[test]
    fn offline_and_server_errors_are_recoverable_failures() {
        let address = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        assert_eq!(
            reason(run(&format!("http://{address}/latest.json"))),
            FailureReason::Offline
        );
        assert_eq!(
            reason(run(&serve("404 Not Found", "Not Found".into()))),
            FailureReason::Server
        );
    }

    #[test]
    fn a_second_operation_while_one_runs_is_busy_and_the_lock_is_released() {
        let app = app("http://127.0.0.1:9/latest.json", TEST_KEY.trim());
        let lock = UpdateLock::default();
        let held = lock.try_hold().unwrap();
        assert_eq!(
            tauri::async_runtime::block_on(check(app.handle(), &lock, Some(TARGET))),
            UpdateCheck::Busy
        );
        drop(held);
        assert!(lock.try_hold().is_some());
    }

    #[test]
    fn results_serialize_with_a_status_tag_for_the_webview() {
        assert_eq!(
            serde_json::to_value(failed(FailureReason::InvalidMetadata, "x".into())).unwrap(),
            json!({ "status": "failed", "reason": "invalidMetadata", "detail": "x" })
        );
        assert_eq!(
            serde_json::to_value(UpdateCheck::Manual {
                target: "linux-x86_64".into()
            })
            .unwrap(),
            json!({ "status": "manual", "target": "linux-x86_64" })
        );
    }

    /// Serves a 2.1.0 manifest at `/latest.json` and `package` (or a 404) at `/package`.
    fn serve_release(signature: &str, package: Option<&'static [u8]>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let manifest = json!({ "version": "2.1.0", "platforms": { TARGET: { "url": format!("{base}/package"), "signature": signature } } }).to_string();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(2).flatten() {
                let mut line = String::new();
                let _ = BufReader::new(&stream).read_line(&mut line);
                let (status, body) = match (line.contains("/latest.json"), package) {
                    (true, _) => ("200 OK", manifest.as_bytes().to_vec()),
                    (false, Some(bytes)) => ("200 OK", bytes.to_vec()),
                    (false, None) => ("404 Not Found", b"Not Found".to_vec()),
                };
                let mut stream = stream;
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(&body);
            }
        });
        format!("{base}/latest.json")
    }

    /// The plugin's own check against a local feed (bypassing the origin rule, which local feeds fail).
    fn update(signature: &str, package: Option<&'static [u8]>, pubkey: &str) -> Update {
        let app = app(&serve_release(signature.trim(), package), pubkey);
        let updater = app.updater_builder().target(TARGET).build().unwrap();
        tauri::async_runtime::block_on(updater.check())
            .unwrap()
            .expect("the fixture feed announces 2.1.0")
    }

    /// The download result, the events the webview received, and the package kept for installation.
    type Fetched = (
        DownloadResult,
        Vec<serde_json::Value>,
        Option<(String, Vec<u8>)>,
    );

    fn fetch(update: Option<Update>) -> Fetched {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                sink.lock()
                    .unwrap()
                    .push(serde_json::from_str(&json).unwrap());
            }
            Ok(())
        });
        let verified = VerifiedPackage::default();
        let result = tauri::async_runtime::block_on(download(
            &UpdateLock::default(),
            &PendingUpdate(Mutex::new(update)),
            &verified,
            &channel,
        ));
        let package = verified.0.lock().unwrap().take();
        let seen = seen.lock().unwrap().clone();
        (result, seen, package)
    }

    fn verification_failed(result: &DownloadResult) -> bool {
        matches!(
            result,
            DownloadResult::Failed {
                reason: DownloadFailure::Verification,
                ..
            }
        )
    }

    #[test]
    fn a_verified_download_reports_real_bytes_and_keeps_the_package() {
        let (result, seen, package) = fetch(Some(update(GOOD, Some(PACKAGE), TEST_KEY.trim())));
        assert_eq!(
            result,
            DownloadResult::Verified {
                version: "2.1.0".into()
            }
        );
        let length = PACKAGE.len() as u64;
        assert_eq!(seen.last().unwrap(), &json!({ "event": "finished" }));
        assert_eq!(
            seen[seen.len() - 2],
            json!({ "event": "progress", "downloaded": length, "total": length })
        );
        assert_eq!(package, Some(("2.1.0".into(), PACKAGE.to_vec())));
    }

    #[test]
    fn the_owner_signed_package_verifies_with_the_shipped_key() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let shipped = conf["plugins"]["updater"]["pubkey"].as_str().unwrap();
        assert!(matches!(
            fetch(Some(update(OWNER, Some(PACKAGE), shipped))).0,
            DownloadResult::Verified { .. }
        ));
        // The test key's signature is refused by the shipped key, and the owner's by the test key.
        assert!(verification_failed(
            &fetch(Some(update(GOOD, Some(PACKAGE), shipped))).0
        ));
        assert!(verification_failed(
            &fetch(Some(update(OWNER, Some(PACKAGE), TEST_KEY.trim()))).0
        ));
    }

    #[test]
    fn changed_bytes_a_wrong_version_or_a_bad_signature_are_rejected_and_not_kept() {
        for (signature, package) in [
            (GOOD, &b"a different package"[..]),
            (OTHER_VERSION, PACKAGE),
            ("not a signature", PACKAGE),
        ] {
            let leaked: &'static [u8] = Box::leak(package.to_vec().into_boxed_slice());
            let (result, _, kept) = fetch(Some(update(signature, Some(leaked), TEST_KEY.trim())));
            assert!(verification_failed(&result), "{result:?}");
            assert_eq!(kept, None);
        }
    }

    #[test]
    fn a_missing_package_or_no_checked_update_downloads_nothing() {
        let (result, seen, kept) = fetch(Some(update(GOOD, None, TEST_KEY.trim())));
        assert!(matches!(
            result,
            DownloadResult::Failed {
                reason: DownloadFailure::Download,
                ..
            }
        ));
        assert!(seen.is_empty());
        assert_eq!(kept, None);
        assert_eq!(fetch(None).0, DownloadResult::NothingToDownload);
    }

    /// A marker file in its own temporary folder, so parallel tests never share one.
    fn marker() -> Marker {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "terminal-marker-synthetic-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Marker {
            path: marker_path(&dir),
            from: "2.0.1".into(),
        }
    }

    /// A synthetic journal in its own folder, opened the way the app opens it.
    fn journal(label: &str) -> (std::path::PathBuf, Mutex<Result<Connection, String>>) {
        let dir = std::env::temp_dir().join(format!(
            "terminal-install-{label}-synthetic-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = crate::storage::open(&dir.join("journal.sqlite3")).unwrap();
        db.execute(
            "INSERT INTO settings VALUES ('synthetic', '\"before\"')",
            [],
        )
        .unwrap();
        (dir, Mutex::new(Ok(db)))
    }

    fn ready() -> (PendingUpdate, VerifiedPackage) {
        (
            PendingUpdate(Mutex::new(Some(update(
                GOOD,
                Some(PACKAGE),
                TEST_KEY.trim(),
            )))),
            VerifiedPackage(Mutex::new(Some(("2.1.0".into(), PACKAGE.to_vec())))),
        )
    }

    fn failure(result: &InstallResult) -> Option<&InstallFailure> {
        match result {
            InstallResult::Failed { reason, .. } => Some(reason),
            _ => None,
        }
    }

    // UPD-09: only the OS installer is stubbed at the native handoff boundary.
    #[test]
    fn update_retains_the_journal_and_accepts_the_next_offline_entry() {
        use crate::journal as entries;
        use crate::journal::Save;
        use crate::{backup, preferences, storage};
        use std::fs;

        fn draft(number: u32) -> Save {
            Save {
                id: format!("00000000-0000-4000-8000-{number:012}"),
                title: format!("Tala — {number}"),
                schema_version: 1,
                revision: 0,
                content: json!({"type":"doc","content":[{"type":"paragraph","content":[
                    {"type":"text","text":"Bukas 🌙","marks":[{"type":"bold"}]}
                ]}]}),
            }
        }

        let (dir, database) = journal("retention");
        let path = dir.join("journal.sqlite3");
        let marker = Marker {
            path: marker_path(&dir),
            from: "2.0.99".into(),
        };
        let file = dir.join("backups/before-restore-100.json");
        let chosen = draft(1).id;
        let before = {
            let mut guard = database.lock().unwrap();
            let db = guard.as_mut().unwrap();
            for n in 1..=3 {
                let entry = entries::save(db, draft(n)).unwrap().unwrap();
                assert_eq!(entry.entry_number, i64::from(n));
            }
            entries::delete(db, &draft(2).id, 1).unwrap();
            let mut edit = draft(3);
            edit.revision = 1;
            edit.title.push_str(" — 最後");
            let saved = entries::save(db, edit).unwrap().unwrap();
            assert_eq!(saved.revision, 2);
            entries::select(db, Some(&chosen)).unwrap();
            let prefs = preferences::Preferences {
                font: "literata".into(),
                font_size: 19,
                writing_width: 640,
                line_spacing: 180,
            };
            preferences::set(db, &prefs).unwrap();
            assert_eq!(preferences::get(db).unwrap(), prefs);
            // A fixed export time makes every field comparable across opens.
            let snapshot = backup::export(db, 100).unwrap();
            fs::create_dir(dir.join("backups")).unwrap();
            fs::write(&file, &snapshot).unwrap();
            snapshot
        };
        let (pending, verified) = ready();
        let exit = AtomicBool::new(false);
        let result = install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &database,
            &exit,
            &marker,
            |_, _| Ok(()),
        );
        assert!(matches!(result, InstallResult::Restarting { .. }));
        assert!(exit.load(Ordering::SeqCst));
        drop(database);

        let mut db = storage::open(&path).unwrap();
        assert!(matches!(
            outcome(&marker.path, "2.1.0", true),
            UpdateOutcome::Installed { .. }
        ));
        assert_eq!(backup::export(&db, 100).unwrap(), before);
        assert_eq!(entries::last(&db).unwrap().unwrap().id, chosen);
        let bytes = fs::read(&file).unwrap();
        assert_eq!(bytes, before.as_bytes());
        let parsed = backup::parse(&bytes).unwrap();
        assert_eq!(parsed.entries.len(), 2);
        assert_eq!(parsed.entries[0].entry_number, 1);
        assert_eq!(parsed.entries[1].entry_number, 3);
        assert_eq!(parsed.next_entry_number, 4);
        let offline = entries::save(&mut db, draft(4)).unwrap().unwrap();
        assert_eq!(offline.entry_number, 4);
        drop(db);

        let db = storage::open(&path).unwrap();
        assert_eq!(entries::last(&db).unwrap().unwrap().id, offline.id);
        let after = backup::export(&db, 100).unwrap();
        let mut expected = parsed;
        expected.entries.push(offline);
        expected.next_entry_number = 5;
        assert_eq!(after, serde_json::to_string_pretty(&expected).unwrap());
        let check: String = db
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .unwrap();
        assert_eq!(check, "ok");
        drop(db);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn install_settles_the_journal_before_handoff_then_allows_the_restart() {
        let (dir, database) = journal("settle");
        let (pending, verified) = ready();
        let exit = AtomicBool::new(false);
        let wal = dir.join("journal.sqlite3-wal");
        assert!(std::fs::metadata(&wal).unwrap().len() > 0);
        let result = install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &database,
            &exit,
            &marker(),
            |update, bytes| {
                // At handoff the main file holds every commit and the WAL is empty.
                assert_eq!(update.version, "2.1.0");
                assert_eq!(bytes, PACKAGE);
                assert_eq!(std::fs::metadata(&wal).unwrap().len(), 0);
                let copy = Connection::open(dir.join("journal.sqlite3")).unwrap();
                let value: String = copy
                    .query_row(
                        "SELECT value FROM settings WHERE key = 'synthetic'",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert_eq!(value, "\"before\"");
                Ok(())
            },
        );
        assert_eq!(
            result,
            InstallResult::Restarting {
                version: "2.1.0".into()
            }
        );
        assert!(exit.load(Ordering::SeqCst));
        drop(database);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failed_handoff_keeps_the_same_journal_open_and_the_package_for_retry() {
        let (dir, database) = journal("handoff-fails");
        let (pending, verified) = ready();
        let exit = AtomicBool::new(false);
        let lock = UpdateLock::default();
        let result = install(
            &lock,
            &pending,
            &verified,
            &database,
            &exit,
            &marker(),
            |_, _| {
                Err(Error::Io(std::io::Error::other(
                    "synthetic installer refusal",
                )))
            },
        );
        assert_eq!(failure(&result), Some(&InstallFailure::Install));
        assert!(!exit.load(Ordering::SeqCst));
        assert!(verified.0.lock().unwrap().is_some());
        assert!(lock.try_hold().is_some());
        // Writing carries on through the same connection.
        let guard = database.lock().unwrap();
        let db = guard.as_ref().unwrap();
        db.execute(
            "UPDATE settings SET value = '\"after\"' WHERE key = 'synthetic'",
            [],
        )
        .unwrap();
        drop(guard);
        drop(database);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_installer_rechecks_the_signature_so_changed_bytes_never_install() {
        let (dir, database) = journal("reverify");
        let (pending, _) = ready();
        let changed = VerifiedPackage(Mutex::new(Some(("2.1.0".into(), b"changed".to_vec()))));
        let exit = AtomicBool::new(false);
        // The real handoff: verification fails before anything is extracted or replaced.
        let result = install(
            &UpdateLock::default(),
            &pending,
            &changed,
            &database,
            &exit,
            &marker(),
            |update, bytes| update.install(bytes),
        );
        assert_eq!(failure(&result), Some(&InstallFailure::Install));
        assert!(!exit.load(Ordering::SeqCst));
        drop(database);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_unfinished_write_or_another_reader_blocks_handoff() {
        let (dir, database) = journal("contention");
        let (pending, verified) = ready();
        let exit = AtomicBool::new(false);
        let never = |_: &Update, _: &[u8]| -> Result<(), Error> {
            panic!("handed off while the journal was busy")
        };

        database
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute_batch("BEGIN")
            .unwrap();
        let open = install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &database,
            &exit,
            &marker(),
            never,
        );
        assert_eq!(failure(&open), Some(&InstallFailure::Journal));
        database
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute_batch("COMMIT")
            .unwrap();

        // Another program reading an older snapshot keeps the WAL from being emptied.
        database
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .busy_timeout(Duration::from_millis(50))
            .unwrap();
        let reader = Connection::open(dir.join("journal.sqlite3")).unwrap();
        reader
            .execute_batch("BEGIN; SELECT count(*) FROM settings;")
            .unwrap();
        database
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute(
                "UPDATE settings SET value = '\"newer\"' WHERE key = 'synthetic'",
                [],
            )
            .unwrap();
        let busy = install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &database,
            &exit,
            &marker(),
            never,
        );
        assert_eq!(failure(&busy), Some(&InstallFailure::Journal));
        reader.execute_batch("COMMIT").unwrap();
        drop(reader);
        assert!(!exit.load(Ordering::SeqCst));

        // Once the cause is gone, retry succeeds.
        let retried = install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &database,
            &exit,
            &marker(),
            |_, _| Ok(()),
        );
        assert!(matches!(retried, InstallResult::Restarting { .. }));
        drop(database);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn install_needs_an_open_journal_a_free_lock_and_the_package_the_check_found() {
        let never = |_: &Update, _: &[u8]| -> Result<(), Error> {
            panic!("handed off without its preconditions")
        };
        let exit = AtomicBool::new(false);
        let (pending, verified) = ready();
        let closed = Mutex::new(Err("synthetic open failure".to_string()));
        let result = install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &closed,
            &exit,
            &marker(),
            never,
        );
        assert_eq!(failure(&result), Some(&InstallFailure::Journal));

        let lock = UpdateLock::default();
        let held = lock.try_hold().unwrap();
        assert_eq!(
            install(&lock, &pending, &verified, &closed, &exit, &marker(), never),
            InstallResult::Busy
        );
        drop(held);

        let other = VerifiedPackage(Mutex::new(Some(("2.0.9".into(), PACKAGE.to_vec()))));
        assert_eq!(
            install(&lock, &pending, &other, &closed, &exit, &marker(), never),
            InstallResult::NothingToInstall
        );
        let empty = VerifiedPackage::default();
        assert_eq!(
            install(&lock, &pending, &empty, &closed, &exit, &marker(), never),
            InstallResult::NothingToInstall
        );
        assert_eq!(
            serde_json::to_value(InstallResult::Failed {
                reason: InstallFailure::Journal,
                detail: "x".into()
            })
            .unwrap(),
            json!({ "status": "failed", "reason": "journal", "detail": "x" })
        );
    }

    #[test]
    fn only_the_expected_version_is_recorded_and_only_while_a_handoff_can_still_finish() {
        let (dir, database) = journal("marker");
        let (pending, verified) = ready();
        let exit = AtomicBool::new(false);
        let recorded_here = marker();
        let refused = install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &database,
            &exit,
            &recorded_here,
            |_, _| {
                Err(Error::Io(std::io::Error::other(
                    "synthetic installer refusal",
                )))
            },
        );
        assert_eq!(failure(&refused), Some(&InstallFailure::Install));
        assert!(
            !recorded_here.path.exists(),
            "an immediate failure leaves nothing to confirm"
        );

        let handed = install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &database,
            &exit,
            &recorded_here,
            |_, _| {
                assert!(
                    recorded_here.path.exists(),
                    "recorded before the installer runs"
                );
                Ok(())
            },
        );
        assert!(matches!(handed, InstallResult::Restarting { .. }));
        let recorded: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&recorded_here.path).unwrap()).unwrap();
        assert_eq!(recorded, json!({ "version": "2.1.0", "from": "2.0.1" }));

        let closed = Mutex::new(Err("synthetic open failure".to_string()));
        let other = marker();
        install(
            &UpdateLock::default(),
            &pending,
            &verified,
            &closed,
            &exit,
            &other,
            |_, _| Ok(()),
        );
        assert!(!other.path.exists(), "a refused journal records nothing");
        drop(database);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_next_launch_reports_success_only_for_the_expected_version_and_only_once() {
        let marker = marker();
        assert_eq!(outcome(&marker.path, "2.1.0", true), UpdateOutcome::None);
        marker.write("2.1.0").unwrap();
        assert_eq!(
            outcome(&marker.path, "2.1.0", true),
            UpdateOutcome::Installed {
                version: "2.1.0".into()
            }
        );
        assert_eq!(outcome(&marker.path, "2.1.0", true), UpdateOutcome::None);
    }

    #[test]
    fn a_cancelled_installer_or_interrupted_exit_is_reported_once_as_not_installed() {
        // The old version is still running (installer cancelled, refused, or the exit never finished),
        // or a different version came back: either way the update did not happen.
        for current in ["2.0.1", "2.0.9"] {
            let marker = marker();
            marker.write("2.1.0").unwrap();
            assert_eq!(
                outcome(&marker.path, current, true),
                UpdateOutcome::NotInstalled {
                    version: "2.1.0".into(),
                    current_version: current.into()
                }
            );
            assert_eq!(outcome(&marker.path, current, true), UpdateOutcome::None);
        }
    }

    #[test]
    fn an_unopened_journal_postpones_the_report_and_a_damaged_record_is_dropped() {
        let marker = marker();
        marker.write("2.1.0").unwrap();
        // Success is not announced while the journal cannot open; the journal's own error shows instead.
        assert_eq!(outcome(&marker.path, "2.1.0", false), UpdateOutcome::None);
        assert!(marker.path.exists());
        assert_eq!(
            outcome(&marker.path, "2.1.0", true),
            UpdateOutcome::Installed {
                version: "2.1.0".into()
            }
        );
        std::fs::write(&marker.path, "not json").unwrap();
        assert_eq!(outcome(&marker.path, "2.1.0", true), UpdateOutcome::None);
        assert!(!marker.path.exists());
        assert_eq!(
            serde_json::to_value(UpdateOutcome::NotInstalled {
                version: "2.1.0".into(),
                current_version: "2.0.1".into()
            })
            .unwrap(),
            json!({ "status": "notInstalled", "version": "2.1.0", "currentVersion": "2.0.1" })
        );
    }
}
