# Persistent data and installation compatibility (2.1.0)

Inventory and rules for UPD-04 (#74). Everything listed here must still be in place after upgrading from 2.0.1 to 2.1.0, and after every later update. The retention standard is in [AGENTS.md](../AGENTS.md#permanent-data-retention-standard).

"Source" says where a value comes from: **config** is the repository's configuration, **Tauri default** is Tauri 2's documented behaviour that has not been observed on this release, and **observed** has been seen on a real install (see the validation record named).

## What Terminal keeps

| Data | Location | Source |
| --- | --- | --- |
| Journal database `journal.sqlite3`, with `-wal` and `-shm` while open | macOS `~/Library/Application Support/com.arlecchino.terminal/`; Windows `%APPDATA%\com.arlecchino.terminal\` | config (identifier); observed on macOS ([VALIDATION-T06-T08](VALIDATION-T06-T08.md)) and Windows ([VALIDATION-T33](VALIDATION-T33.md)) |
| Pre-restore copies `backups/before-restore-<ms>.json` | `backups/` inside the same folder | code (`commands.rs`) |
| Update record `update-pending.json` (from 2.1.0): `{"version", "from"}` only, written just before installer handoff | Same folder | code (`updates.rs`, UPD-06). It never blocks opening the journal; a damaged file is dropped |
| Entries: `id`, `entry_number`, `title`, `revision`, schema-1 Tiptap JSON `content` (with title formatting attributes), `created_at`, `updated_at` | `entries` table | schema `0001_initial.sql` |
| Next entry number, so deleted numbers are never reused | `entry_sequence.next_number` | schema |
| Last-opened entry (selection) | `settings` key `last_entry` | code (`journal.rs`) |
| Writing preferences (font, size, width, spacing) | `settings` key `preferences` | code (`preferences.rs`) |
| Theme, motion, startup screen, sound | Webview local storage keys `terminal.theme`, `terminal.motion`, `terminal.startup`, `terminal.sound` | code (`localSettings.ts`) |
| Webview origin that owns that local storage | macOS `tauri://localhost`; Windows `http://tauri.localhost` | Tauri default (no `useHttpsScheme`) |
| JSON backups and HTML/text exports | Wherever the person saved them | person's choice |

Database schema version: `PRAGMA user_version = 1`. **2.1.0 makes no schema change.**

## Installation identity

| Item | macOS universal `.dmg` | Windows x64 NSIS `-setup.exe` | Windows x64 `.msi` |
| --- | --- | --- | --- |
| Identity | `CFBundleIdentifier` `com.arlecchino.terminal` | product name `Terminal`, per-user uninstall entry | `UpgradeCode` `5ed25aee-a0ba-5349-98ee-308f73b795ad`, derived from the product name `Terminal` (`npx tauri inspect wix-upgrade-code`) |
| Scope | Wherever the person drags it, normally `/Applications/Terminal.app` | Per-user (`installMode: currentUser`), no administrator prompt | Per-machine (Tauri default) |
| Upgrade | The new bundle replaces the old one in the same place. The data folder is outside the bundle. | A new NSIS installer upgrades the same per-user install. | A new MSI with the same upgrade code replaces the old one. |

`tests/release.test.mjs` fails if the identifier, product name, upgrade code override, NSIS scope, webview scheme or local-storage keys change.

**Before changing the publisher (UPD-02, #72).** The Windows installers also write the publisher name into the uninstall entry and into a `Software\<publisher>\<product>` registry key (observed for MSI in Unhollowed 2's updater audit). Before switching `bundle.publisher` to Candid Wonder Development Labs, install 2.0.1, upgrade with a candidate that uses the new publisher, and confirm a single uninstall entry, the same install folder and the same journal. If that fails, keep `Arlecchino` as the Windows publisher and apply Candid Wonder only to the copyright.

## When the journal cannot be opened

Terminal never creates an empty journal in place of one it expected to find. On launch:

- **No folder or empty folder.** This is a first launch. The folder (owner-only) and a new journal are created.
- **`journal.sqlite3` missing, but `journal.sqlite3-wal`, `journal.sqlite3-shm` or `backups/` still present.** The journal existed and has gone missing. Terminal reports it and creates nothing, because a new file would hide the real journal and SQLite could replay a stray WAL file into it. The message tells the person to put the file back or move the folder aside.
- **File present but unreadable, damaged or from a newer version.** Terminal reports it and changes nothing.

In every case, **Retry** opens the journal again, so once the cause is fixed the journal opens without restarting Terminal. Nothing is restored automatically and no file is deleted. Rust tests cover each case (`storage.rs`, `commands.rs`), plus a synthetic 2.0.1-shaped journal whose every row is unchanged after reopening.

## Rules for future migrations

Only when a release truly needs a schema change:

1. Run the migration in one `IMMEDIATE` transaction, raise `user_version` in that transaction, and reject databases newer than the app (already enforced by `storage::migrate`).
2. Before migrating, write a JSON backup next to the journal the same way restore does (`backups/`), using the existing connection. Never copy the live `.sqlite3`, `-wal` and `-shm` files one by one.
3. Add a synthetic fixture of the previous release's journal and a test that every row survives the migration.
4. Document the change, its recovery path and the backup compatibility in that release's notes before publication.

## Not verified here

The installer upgrade paths above (bundle replacement on macOS, NSIS and MSI over 2.0.1) are verified on real machines in UPD-09 (#79). This document and its tests check configuration and native storage behaviour only.
