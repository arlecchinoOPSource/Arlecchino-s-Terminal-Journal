use rusqlite::{Connection, TransactionBehavior};
use std::path::Path;

/// Journal files are readable by their owner only (Unix). Windows profile folders
/// are already private to the user, so this is a no-op there.
pub fn restrict_to_owner(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if path.is_dir() { 0o700 } else { 0o600 };
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// True when the journal file is missing but its folder still holds traces of an existing journal:
/// SQLite's WAL or shared-memory file, or pre-restore copies. Creating a fresh database there would
/// hide the real journal (and SQLite could replay a stray WAL into it), so this is a recovery condition.
pub fn missing_with_leftovers(path: &Path) -> bool {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let sibling = |suffix: &str| path.with_file_name(format!("{name}{suffix}")).exists();
    !path.exists()
        && (sibling("-wal")
            || sibling("-shm")
            || path.parent().is_some_and(|d| d.join("backups").exists()))
}

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    if missing_with_leftovers(path) {
        return Err(rusqlite::Error::InvalidPath(path.to_path_buf()));
    }
    // Create the file owner-only before SQLite opens it; SQLite gives its WAL and
    // shared-memory files the same permissions as the database.
    if !path.exists() {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(path)
            .map_err(|_| rusqlite::Error::InvalidPath(path.to_path_buf()))?;
    }
    restrict_to_owner(path).map_err(|_| rusqlite::Error::InvalidPath(path.to_path_buf()))?;
    let mut db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    migrate(&mut db)?;
    db.pragma_update(None, "journal_mode", "WAL")?;
    db.pragma_update(None, "synchronous", "FULL")?;
    Ok(db)
}

pub fn migrate(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version > 1 {
        return Err(rusqlite::Error::InvalidQuery);
    }
    if version == 0 {
        tx.execute_batch(include_str!("../migrations/0001_initial.sql"))?;
        tx.pragma_update(None, "user_version", 1)?;
    }
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[test]
    fn journal_files_are_readable_by_their_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir =
            std::env::temp_dir().join(format!("terminal-perms-synthetic-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        restrict_to_owner(&dir).unwrap();
        let path = dir.join("journal.sqlite3");
        let db = open(&path).unwrap();
        db.execute("INSERT INTO settings VALUES ('synthetic', 'true')", [])
            .unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&path), 0o600);
        let wal = dir.join("journal.sqlite3-wal");
        assert!(wal.exists());
        assert_eq!(mode(&wal), 0o600);
        drop(db);
        // An existing, looser file is tightened when opened.
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        drop(open(&path).unwrap());
        assert_eq!(mode(&path), 0o600);
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn a_damaged_database_file_is_reported_without_changing_it() {
        let dir =
            std::env::temp_dir().join(format!("terminal-corrupt-synthetic-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("journal.sqlite3");
        let garbage = b"not a database, synthetic bytes".repeat(200);
        std::fs::write(&path, &garbage).unwrap();
        assert!(open(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), garbage);
        std::fs::remove_dir_all(&dir).unwrap();
    }
    fn synthetic_dir(label: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("terminal-{label}-synthetic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
    #[test]
    fn a_missing_journal_with_leftovers_is_not_replaced_by_an_empty_one() {
        for leftover in ["journal.sqlite3-wal", "journal.sqlite3-shm", "backups"] {
            let dir = synthetic_dir("leftover");
            let path = dir.join("journal.sqlite3");
            if leftover == "backups" {
                std::fs::create_dir(dir.join(leftover)).unwrap();
            } else {
                std::fs::write(dir.join(leftover), b"synthetic").unwrap();
            }
            assert!(open(&path).is_err(), "{leftover}");
            assert!(!path.exists(), "{leftover}: an empty journal was created");
            if leftover != "backups" {
                assert_eq!(std::fs::read(dir.join(leftover)).unwrap(), b"synthetic");
            }
            std::fs::remove_dir_all(&dir).unwrap();
        }
        // A genuinely first launch still creates the journal.
        let dir = synthetic_dir("first-launch");
        drop(open(&dir.join("journal.sqlite3")).unwrap());
        assert!(dir.join("journal.sqlite3").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
    /// Every row of a 2.0.1-shaped journal, in a stable order, as text.
    fn dump(db: &Connection) -> Vec<String> {
        let mut rows = Vec::new();
        for sql in [
            "SELECT id||'|'||entry_number||'|'||title||'|'||revision||'|'||content||'|'||schema_version||'|'||created_at||'|'||updated_at FROM entries ORDER BY id",
            "SELECT 'next|'||next_number FROM entry_sequence",
            "SELECT key||'|'||value FROM settings ORDER BY key",
            "SELECT 'user_version|'||user_version FROM pragma_user_version",
        ] {
            let mut statement = db.prepare(sql).unwrap();
            rows.extend(
                statement
                    .query_map([], |r| r.get::<_, String>(0))
                    .unwrap()
                    .map(Result::unwrap),
            );
        }
        rows
    }
    #[test]
    fn reopening_a_2_0_1_journal_changes_nothing() {
        let dir = synthetic_dir("upgrade");
        let path = dir.join("journal.sqlite3");
        let db = open(&path).unwrap();
        // Synthetic 2.0.1 data: Unicode, formatting and title attributes, a deleted-number gap,
        // a later next number, a selection and writing preferences.
        db.execute_batch(r#"
            INSERT INTO entries VALUES ('00000000-0000-4000-8000-000000000001', 1, 'Première — 日記 ✎', 3,
              '{"type":"doc","attrs":{"titleBold":true,"titleAlign":"center"},"content":[{"type":"heading","attrs":{"level":2},"content":[{"type":"text","marks":[{"type":"bold"}],"text":"Synthetic"}]}]}',
              1, 1700000000000, 1700000500000);
            INSERT INTO entries VALUES ('00000000-0000-4000-8000-000000000003', 3, 'Third', 1,
              '{"type":"doc","content":[{"type":"paragraph"}]}', 1, 1700000600000, 1700000600000);
            UPDATE entry_sequence SET next_number = 5;
            INSERT INTO settings VALUES ('last_entry', '"00000000-0000-4000-8000-000000000003"');
            INSERT INTO settings VALUES ('preferences', '{"font":"literata","font_size":18,"writing_width":720,"line_spacing":160}');
        "#).unwrap();
        let before = dump(&db);
        drop(db);
        let after = dump(&open(&path).unwrap());
        assert_eq!(before, after);
        assert!(after.contains(&"next|5".to_string()));
        std::fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn migration_is_repeatable_and_preserves_data() {
        let mut db = Connection::open_in_memory().unwrap();
        migrate(&mut db).unwrap();
        db.execute("INSERT INTO settings VALUES ('synthetic', 'true')", [])
            .unwrap();
        migrate(&mut db).unwrap();
        assert_eq!(
            db.query_row("SELECT value FROM settings", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "true"
        );
    }
    #[test]
    fn future_schema_is_rejected_without_mutation() {
        let mut db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "user_version", 99).unwrap();
        assert!(migrate(&mut db).is_err());
        assert_eq!(
            db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            99
        );
    }
    #[test]
    fn failed_migration_rolls_back_all_changes() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute("CREATE TABLE settings (existing TEXT)", [])
            .unwrap();
        assert!(migrate(&mut db).is_err());
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM sqlite_master WHERE name='entries'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }
}
