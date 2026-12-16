//! Commands the standalone app and any host that embeds the journal share (docs/HOST-CONTRACT-U35.md in
//! the Unhollowed repository). They are ordinary Tauri commands; a host registers them in its own plugin.
//! Nothing here exits the app or reads the app's own identifier: the data folder arrives as `DataDir`.
use crate::{backup, journal, preferences, storage};
use std::sync::Mutex;
use tauri_plugin_dialog::DialogExt;

pub struct Database(pub Mutex<Result<rusqlite::Connection, String>>);
/// A validated backup waiting for the person to confirm replacement.
#[derive(Default)]
pub struct PendingRestore(Mutex<Option<(u64, backup::Backup)>>);

/// The journal's data folder, or why it could not be located. The standalone app manages it from its own
/// identifier; a host that embeds the journal manages the journal's existing folder instead, so backups
/// and the pre-restore copy land beside the journal that is being protected.
pub struct DataDir(pub Result<std::path::PathBuf, String>);

/// Creates the journal folder if needed and opens the database inside it. Errors say what to do next;
/// none of them changes or replaces an existing journal.
pub fn open_in(directory: &std::path::Path) -> Result<rusqlite::Connection, String> {
    std::fs::create_dir_all(directory)
        .and_then(|_| storage::restrict_to_owner(directory))
        .map_err(|_| "Terminal could not create its journal folder. Check that your user folder can be written to, then choose Retry.".to_string())?;
    let path = directory.join("journal.sqlite3");
    if storage::missing_with_leftovers(&path) {
        return Err("Your journal file, journal.sqlite3, is missing, but its folder still holds journal data. Terminal has not created a new journal. Put the file back, or move the whole folder elsewhere to start a new journal, then choose Retry.".into());
    }
    storage::open(&path).map_err(|_| {
        "Terminal could not open your journal. Nothing was changed or replaced. Check that the journal folder is readable and that no other copy of Terminal is using it, then choose Retry. If it still fails, restore a backup into a new journal.".to_string()
    })
}

/// The open connection. After a failed start it tries to open the journal again, so Retry can
/// recover once the cause is fixed without restarting Terminal.
fn connection<'a>(
    database: &'a mut Result<rusqlite::Connection, String>,
    data_dir: &DataDir,
) -> Result<&'a mut rusqlite::Connection, String> {
    if database.is_err()
        && let Ok(directory) = &data_dir.0
    {
        *database = open_in(directory);
    }
    database.as_mut().map_err(|e| e.clone())
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}
/// Keeps a suggested file name to plain characters; the dialog decides the folder.
pub fn safe_file_name(name: &str, extension: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
        .take(80)
        .collect();
    let stem = cleaned
        .trim()
        .trim_end_matches(&format!(".{extension}"))
        .trim_matches('.');
    format!(
        "{}.{extension}",
        if stem.is_empty() { "Terminal" } else { stem }
    )
}
/// Writes next to the destination first, then renames, so an interrupted write never leaves half a file.
/// `private` files (copies kept in the app-data folder) are readable by their owner only.
pub fn write_atomically(path: &std::path::Path, bytes: &[u8], private: bool) -> Result<(), String> {
    let failed =
        |_| "The file could not be written. Choose another folder and try again.".to_string();
    let file_name = path
        .file_name()
        .ok_or("Choose a file name.")?
        .to_string_lossy();
    let temporary = path.with_file_name(format!(".{file_name}.partial"));
    std::fs::write(&temporary, bytes).map_err(failed)?;
    if private {
        storage::restrict_to_owner(&temporary).map_err(failed)?;
    }
    std::fs::rename(&temporary, path).map_err(|e| {
        let _ = std::fs::remove_file(&temporary);
        failed(e)
    })
}
pub fn display_name(path: &std::path::Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn journal_list(
    db: tauri::State<'_, Database>,
    data_dir: tauri::State<'_, DataDir>,
) -> Result<Vec<journal::Summary>, String> {
    #[cfg(feature = "startup-metrics")]
    crate::metrics::journal_ready();
    let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
    journal::list(connection(&mut guard, &data_dir)?)
}
#[tauri::command]
pub async fn journal_last(
    db: tauri::State<'_, Database>,
    data_dir: tauri::State<'_, DataDir>,
) -> Result<Option<journal::Entry>, String> {
    let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
    journal::last(connection(&mut guard, &data_dir)?)
}
#[tauri::command]
pub async fn journal_select(
    db: tauri::State<'_, Database>,
    id: Option<String>,
) -> Result<Option<journal::Entry>, String> {
    let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
    journal::select(guard.as_mut().map_err(|e| e.clone())?, id.as_deref())
}
#[tauri::command]
pub async fn journal_save(
    db: tauri::State<'_, Database>,
    draft: journal::Save,
) -> Result<Option<journal::Entry>, String> {
    let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
    journal::save(guard.as_mut().map_err(|e| e.clone())?, draft)
}
#[tauri::command]
pub async fn journal_delete(
    db: tauri::State<'_, Database>,
    id: String,
    revision: i64,
) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
    journal::delete(guard.as_mut().map_err(|e| e.clone())?, &id, revision)
}

#[tauri::command]
pub async fn preferences_get(
    db: tauri::State<'_, Database>,
) -> Result<preferences::Preferences, String> {
    let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
    preferences::get(guard.as_mut().map_err(|e| e.clone())?)
}
#[tauri::command]
pub async fn preferences_set(
    db: tauri::State<'_, Database>,
    preferences: preferences::Preferences,
) -> Result<(), String> {
    let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
    preferences::set(guard.as_mut().map_err(|e| e.clone())?, &preferences)
}

#[tauri::command]
pub async fn backup_export(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    suggested_name: String,
) -> Result<Option<String>, String> {
    let json = {
        let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
        backup::export(guard.as_mut().map_err(|e| e.clone())?, now_ms())?
    };
    let Some(path) = app
        .dialog()
        .file()
        .set_title("Export journal backup")
        .add_filter("Terminal backup", &["json"])
        .set_file_name(safe_file_name(&suggested_name, "json"))
        .blocking_save_file()
        .and_then(|p| p.into_path().ok())
    else {
        return Ok(None);
    };
    write_atomically(&path, json.as_bytes(), false)?;
    Ok(Some(display_name(&path)))
}
#[tauri::command]
pub async fn backup_choose(
    app: tauri::AppHandle,
    db: tauri::State<'_, Database>,
    pending: tauri::State<'_, PendingRestore>,
) -> Result<Option<backup::Preview>, String> {
    let Some(path) = app
        .dialog()
        .file()
        .set_title("Choose a journal backup to restore")
        .add_filter("Terminal backup", &["json"])
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok())
    else {
        return Ok(None);
    };
    let unreadable =
        |_| "The file could not be read. Your journal has not been changed.".to_string();
    if std::fs::metadata(&path).map_err(unreadable)?.len() > backup::MAX_BYTES {
        return Err(
            "This file is too large to be a Terminal backup. Your journal has not been changed."
                .into(),
        );
    }
    let parsed = backup::parse(&std::fs::read(&path).map_err(unreadable)?)?;
    let current_entries = {
        let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
        backup::count_entries(guard.as_mut().map_err(|e| e.clone())?)?
    };
    let token = now_ms() as u64;
    let preview = backup::Preview {
        token,
        backup_entries: parsed.entries.len(),
        exported_at: parsed.exported_at,
        current_entries,
    };
    *pending.0.lock().map_err(|_| "Restore is unavailable")? = Some((token, parsed));
    Ok(Some(preview))
}
#[tauri::command]
pub async fn backup_restore(
    db: tauri::State<'_, Database>,
    pending: tauri::State<'_, PendingRestore>,
    data_dir: tauri::State<'_, DataDir>,
    token: u64,
) -> Result<String, String> {
    let Some((_, chosen)) = pending
        .0
        .lock()
        .map_err(|_| "Restore is unavailable")?
        .take_if(|(t, _)| *t == token)
    else {
        return Err(
            "Choose the backup again before restoring. Your journal has not been changed.".into(),
        );
    };
    let mut guard = db.0.lock().map_err(|_| "Storage is unavailable")?;
    let connection = guard.as_mut().map_err(|e| e.clone())?;
    // Keep a copy of the journal being replaced; refuse to continue if it cannot be written.
    let folder = data_dir
        .0
        .as_ref()
        .map_err(|_| "Could not locate the journal folder. Your journal has not been changed.")?
        .join("backups");
    std::fs::create_dir_all(&folder)
        .and_then(|_| storage::restrict_to_owner(&folder))
        .map_err(
            |_| "Could not save a copy of the current journal. Your journal has not been changed.",
        )?;
    let copy = folder.join(format!("before-restore-{}.json", now_ms()));
    write_atomically(
        &copy,
        backup::export(connection, now_ms())?.as_bytes(),
        true,
    )
    .map_err(
        |_| "Could not save a copy of the current journal. Your journal has not been changed.",
    )?;
    backup::restore(connection, &chosen)?;
    Ok(copy.display().to_string())
}
/// Saves one entry as a readable file. The person chooses HTML or plain text by the file name's extension.
#[tauri::command]
pub async fn entry_export(
    app: tauri::AppHandle,
    suggested_name: String,
    html: String,
    text: String,
) -> Result<Option<String>, String> {
    if html.len() > 64 * 1024 * 1024 || text.len() > 64 * 1024 * 1024 {
        return Err("This entry is too large to export.".into());
    }
    let Some(mut path) = app
        .dialog()
        .file()
        .set_title("Export entry")
        .add_filter("Web page (HTML)", &["html", "htm"])
        .add_filter("Plain text", &["txt"])
        .set_file_name(safe_file_name(&suggested_name, "html"))
        .blocking_save_file()
        .and_then(|p| p.into_path().ok())
    else {
        return Ok(None);
    };
    let extension = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let plain = extension == "txt" || extension == "text";
    if !plain && extension != "html" && extension != "htm" {
        path.set_extension(if extension.is_empty() {
            "html".to_string()
        } else {
            format!("{extension}.html")
        });
    }
    write_atomically(
        &path,
        if plain {
            text.as_bytes()
        } else {
            html.as_bytes()
        },
        false,
    )?;
    Ok(Some(display_name(&path)))
}
#[tauri::command]
pub fn backup_cancel(pending: tauri::State<'_, PendingRestore>) {
    if let Ok(mut slot) = pending.0.lock() {
        *slot = None;
    }
}

#[cfg(test)]
mod tests {
    use super::{DataDir, connection, open_in, safe_file_name};
    #[test]
    fn retry_reopens_the_journal_once_the_cause_is_fixed() {
        let dir =
            std::env::temp_dir().join(format!("terminal-retry-synthetic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("journal.sqlite3-wal"), b"synthetic").unwrap();
        let data_dir = DataDir(Ok(dir.clone()));
        let mut database = open_in(&dir);
        assert!(
            connection(&mut database, &data_dir)
                .unwrap_err()
                .contains("has not created a new journal")
        );
        assert!(!dir.join("journal.sqlite3").exists());
        std::fs::remove_file(dir.join("journal.sqlite3-wal")).unwrap();
        assert!(connection(&mut database, &data_dir).is_ok());
        // Windows cannot delete a database that is still open.
        drop(database);
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn suggested_file_names_stay_plain() {
        assert_eq!(
            safe_file_name("Terminal backup 2026-11-04", "json"),
            "Terminal backup 2026-11-04.json"
        );
        assert_eq!(safe_file_name("../../etc/passwd", "html"), "etcpasswd.html");
        assert_eq!(safe_file_name("Notes.html", "html"), "Notes.html");
        assert_eq!(safe_file_name("Café 日本語", "html"), "Café 日本語.html");
        assert_eq!(safe_file_name("///", "json"), "Terminal.json");
    }
}
