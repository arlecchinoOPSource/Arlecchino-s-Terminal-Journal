# UPD-09 (#79) verification plan: updater and journal retention

This plan is for the owner to run on real machines. Use a disposable synthetic profile only. Never use a real journal, real backups or a personal account. **If anything about the data changes and you cannot explain it, stop. That blocks the release.**

## 0. Decisions needed before starting

1. **Candidate version bump.** #80's first step creates an unpublished 2.1.0 candidate: a version and lockfile bump, merged to `main` and tagged `v2.1.0`. Pushing the tag runs **Release builds**, which waits for your approval and attaches Windows packages to a **draft** release that is not public.
2. **Integrated-path rehearsal differs from the issue text.** The issue asks for a `2.1.0-beta.0 → beta.1` integrated upgrade. Shipped builds ignore prereleases by design (`updates.rs`: `release.version.pre.is_empty()`, ADR-004), so beta.1 would only ever report "current". This plan instead installs a local **2.0.99 rehearsal build** of the 2.1.0 code that reads the isolated `updater-dry-run` feed, and updates it to the real 2.1.0 candidate. This exercises the real comparator, key, packages and installers, with no code change. **The owner approved this replacement on 2026-12-17.**
3. **Dry-run publication.** The integrated rehearsal (phase C) needs **Release publish** with `dry_run` on. That creates a public `dry-run-v2.1.0` prerelease and the `updater-dry-run` feed. Stable users never read either, but anyone can download them. It needs your approval in `updater-signing`, twice.
4. **Paths that cannot be verified.** If a path cannot be verified, the issue says to keep it disabled. However, `scripts/updater-feed.mjs` requires all four targets in the manifest. Disabling one path (for example MSI) would need a validator change and a decision from you.

## 1. Isolation

| Platform | Where to test | Why |
| --- | --- | --- |
| macOS Apple Silicon | A **new standard (non-admin) user account** on the Mac, used only for this test | Journal (`~/Library/Application Support/com.arlecchino.terminal/`) and webview storage are per-user. Install the app to **`~/Applications`** in that account, never `/Applications`, which your own account also uses. |
| Windows x64, NSIS | A VM with a snapshot, or a separate local user | NSIS installs per user (`%LOCALAPPDATA%`, data in `%APPDATA%\com.arlecchino.terminal\`). |
| Windows x64, MSI | **A VM only**, with a snapshot | The MSI installs per machine, for every user. |

Before each phase, confirm that the data folder is empty or holds only the synthetic profile. Take a VM snapshot after the profile is created, so each path starts from the same data.

## 2. Inputs (record SHA-256 of every file)

| Input | Source |
| --- | --- |
| 2.0.1 `Terminal_2.0.1_universal.dmg`, `_x64-setup.exe`, `_x64_en-US.msi` | Public `v2.0.1` release |
| 2.1.0 candidate, all four packages plus `.sig` files | Draft `v2.1.0` release: Windows from Release builds, macOS from your local signed build (`docs/RELEASE.md` step 3) |
| 2.0.99 rehearsal builds (phase C only) | Built locally from the `v2.1.0` tag, never committed or uploaded (commands below) |

```sh
shasum -a 256 <file>                      # macOS
Get-FileHash -Algorithm SHA256 <file>     # Windows PowerShell
```

## 3. Synthetic profile (create in 2.0.1)

Install 2.0.1 and build this profile through the app:

1. Six entries:
   - one with Unicode text, for example `Ünïcödé — 日本語 — עברית — 🎭🌙 — é`;
   - one with headings, bold, italic, lists, a table and a link;
   - one long entry of about 20 paragraphs;
   - three short ones.
2. Give at least three entries custom titles, one of them formatted.
3. **Delete entry #4** so the numbering has a gap. The next new entry must be #7, not #4.
4. Change the preferences: font, size, width and spacing. Pick a non-default **theme**, motion setting and startup screen. Turn sound on.
5. Export a JSON backup to `~/Documents/upd09/backup-2.0.1.json`. Then **restore** it once, so that `backups/before-restore-<ms>.json` exists in the data folder.
6. Select entry #3, which records the selection as `last_entry`.
7. **Final pending edit.** Type a unique marker such as `PENDING-<time>` into entry #3, then quit within 1 second.

Write down the theme, motion, startup and sound values by hand. They live in webview storage, which the snapshot below does not cover.

## 4. Snapshot and compare

Take a snapshot with the app **closed**, from a **copy** of the folder, so the live journal and its WAL are never opened by another tool.

```sh
D="$HOME/Library/Application Support/com.arlecchino.terminal"   # Windows: copy %APPDATA%\com.arlecchino.terminal to the Mac first
NAME=before   # or after, offline, ...
S=~/Documents/upd09/snap-$NAME; mkdir -p ~/Documents/upd09; rm -rf "$S"; cp -R "$D" "$S"
sqlite3 -readonly "$S/journal.sqlite3" <<'SQL' > "$S.txt"
PRAGMA integrity_check;
PRAGMA user_version;
SELECT next_number FROM entry_sequence;
SELECT key, value FROM settings ORDER BY key;
SELECT id, entry_number, title, revision, created_at, updated_at, content FROM entries ORDER BY entry_number;
SQL
ls -l "$S/backups" >> "$S.txt"; shasum -a 256 "$S/backups"/* >> "$S.txt"
```

Take the `before` snapshot after the profile is built and reopened once, so that the pending edit is visible. Take the `after` snapshot after the upgrade and first launch. Then run `diff snap-before.txt snap-after.txt`.

**Expected diff: none.** The `update-pending.json` file is left out on purpose, because it is created and removed by the upgrade itself. Then check in the app:
- every entry opens with its formatting;
- entry #3 is selected on launch;
- the theme, motion, startup and sound settings match your notes;
- Restore preview reads `backup-2.0.1.json` and the `before-restore` file, **without restoring**;
- a new entry is #7.

**Offline write.** Turn the network off, create an entry, quit, reopen and confirm the entry is there. Repeat the snapshot and confirm the only differences are the new entry, `next_number` and `last_entry`.

## 5. Phases

### A. Manual upgrade 2.0.1 → 2.1.0 (bootstrap path; needs only the draft)

Do this for each of macOS (`.dmg`), Windows NSIS and Windows MSI:

1. Start from the profile snapshot. Install the 2.1.0 candidate over 2.0.1 by hand.
2. Launch it and run the compare in section 4.
3. Open Settings → SOFTWARE. It must show version 2.1.0, and **Check for updates** must report that this is the current version. That only becomes true once a feed offers 2.1.0, so before promotion record whatever it shows, for example "no feed".

### B. Intel slice (macOS; report separately as Rosetta, not native)

```sh
lipo -archs ~/Applications/Terminal.app/Contents/MacOS/*            # expect: x86_64 arm64
arch -x86_64 ~/Applications/Terminal.app/Contents/MacOS/<binary>    # launch the Intel slice under Rosetta
```

Under Rosetta, check that the journal opens and that **Check for updates** works. In phase C it should pick `darwin-x86_64-app`, which is the same universal package. Native Intel hardware is **not covered** unless you have it.

### C. Integrated upgrade 2.0.99 → 2.1.0 (after the dry-run publish and promote of `v2.1.0`)

Build a rehearsal app from the `v2.1.0` tag on each platform. This build is not signed with the updater key and is not uploaded.

```sh
npx tauri build --config '{"version":"2.0.99","plugins":{"updater":{"endpoints":["https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/releases/download/updater-dry-run/latest.json"]}}}'
# macOS: add --target universal-apple-darwin
# Windows: build once and keep both the NSIS and MSI outputs
```

For each of macOS, NSIS and MSI:

1. Install 2.0.99 over the 2.0.1 profile snapshot, using the same installer type as the path being tested. Launch it, then quit it.
2. Take the `before` snapshot.
3. Launch the app and type a final pending edit, but do not wait for it to save.
4. Settings → SOFTWARE → **Check for updates**. It must offer **2.1.0**.
5. Download the update. The progress bar must finish and the state must become ready.
6. Install it. Check that:
   - the confirm dialog appears;
   - the app saves, closes and the installer runs;
   - for MSI, the installer asks for UAC consent;
   - the app relaunches, or for MSI is relaunched by hand;
   - SOFTWARE reports "Updated to 2.1.0" once.
7. Run the compare in section 4. The pending edit from step 3 must be present.
8. Confirm the installer type did not change: the MSI install still appears as an MSI in Apps & features, and NSIS still appears per user.

## 6. Focused checks

| Check | How | Expected |
| --- | --- | --- |
| Idle traffic | Launch 2.1.0 and do not press Check for 10 minutes. macOS: `nettop -p <pid> -L 1` every few minutes, or `lsof -i -a -p <pid>`. Windows: `Get-NetTCPConnection -OwningProcess <pid>` | No connections at all |
| Offline check | Network off, then Check for updates | A clear error; writing unaffected |
| Interrupted download | Turn off Wi-Fi partway through the download in phase C | A failure message; nothing installed; the journal is unchanged; a retry after reconnecting works |
| Quit during download | Quit the app partway through the download | Nothing installed; no `update-pending.json` left behind; journal unchanged |
| Denied handoff, macOS | Install 2.0.99 in `/Applications` as an admin, then run it from the **standard** test user, who cannot write there | Install fails with a message; the journal is intact; no `update-pending.json` |
| Denied handoff, Windows MSI | Decline UAC at step 6 of phase C | The app stays on 2.0.99 or reports it was not installed; journal intact; a retry works |
| Failed save before install | Automated only: `tests/update-install.test.mjs` and the Rust `install` tests | Record as automated coverage |
| Invalid signature | Automated only: the Rust updater tests and `tests/updater-feed.test.mjs`. The real feed is never given bad packages | Record as automated coverage |

Also run `npm run check` on the tagged commit on the Mac, and record the totals.

## 7. Record (one row per path)

| Path | OS and version, arch | Installer and scope | From → to | Package SHA-256 | Snapshot diff | In-app checks | Focused checks | Gaps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| macOS manual | | `.dmg`, user `~/Applications` | 2.0.1 → 2.1.0 | | | | | |
| macOS integrated | | `.app.tar.gz` | 2.0.99 → 2.1.0 | | | | | |
| macOS Intel (Rosetta) | | | | | | | | native Intel not tested |
| Windows NSIS manual | | per-user | 2.0.1 → 2.1.0 | | | | | |
| Windows NSIS integrated | | per-user | 2.0.99 → 2.1.0 | | | | | |
| Windows MSI manual | | per-machine | 2.0.1 → 2.1.0 | | | | | |
| Windows MSI integrated | | per-machine | 2.0.99 → 2.1.0 | | | | | |

Save the snapshot `.txt` files with the record. They hold only synthetic text. Delete the test user account, VMs and dry-run installs afterwards.
