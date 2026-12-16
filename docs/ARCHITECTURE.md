# Terminal — technical architecture v0.1

Status: accepted stack and product boundaries; implementation details below are guidance for T-03 onward. T-03 initializes the desktop shell; T-06–T-08 add native SQLite persistence (ADR-002).

## ADR-001: Offline desktop architecture

**Decision:** Tauri 2 hosts a React/TypeScript interface built by Vite, with Tiptap for structured rich text and SQLite in the OS application-data directory. Target macOS and Windows. No server, account, cloud database, analytics, or mandatory internet.

**Reason:** This serves private local ownership, a compact writing interface, portable backups, and a modest maintenance burden. Tauri uses system webviews; actual startup, memory use, and packaging behavior must still be measured.

**Consequences:** Rust and native prerequisites are needed. Platform builds require their respective toolchains. SQLite is not encryption; local account and disk protection remain the v1 security boundary. Signing/notarization and trusted Windows distribution require separate release preparation.

## Visual specification

For the 2.0 target, also read [TERMINAL_V2_SPEC.md](TERMINAL_V2_SPEC.md) and [UI-DESIGN-SYSTEM-v2.0.md](UI-DESIGN-SYSTEM-v2.0.md). The existing v1 storage/privacy contract remains the baseline. The sensory extension is planning guidance until its assigned issues are implemented.

[UI design system v0.3](UI-DESIGN-SYSTEM-v0.3.md) is the current presentation specification. Its terminal-console treatment does not change the stack, offline/privacy boundaries, storage contract, or feature scope. The November 3 aesthetic revision is documentation only; implementing it requires separate authorization.

## Planned boundaries

React views (rail, toolbar, editor, overlays, settings) → application/domain operations → typed journal repository → Tauri/native SQLite integration. Tiptap owns editing behavior; its JSON document is persisted, not DOM or editor instances.

The official Tauri SQL plugin with SQLite is the initial integration choice. During T-03/T-06 verify its capabilities and transaction support; if native Rust commands are required for atomic restore or serialized writes, document that boundary in a follow-up ADR. Do not expose unrestricted SQL or arbitrary paths throughout UI components.

## Storage contract

Entry fields: `id`, `entry_number`, `title`, structured `content`, `created_at`, `updated_at`, `schema_version`. Settings persist separately. Use unique constraints for IDs/numbers and an independent monotonic allocation strategy so deleting the highest entry never reuses its number. Decide exact SQL and timestamp representation in T-06; do not present an unimplemented schema as installed.

Search titles case-insensitively; define Unicode behavior in implementation tests. Archives order by modification date descending, with a stable tie-breaker. Do not persist untouched blank drafts. Preserve IDs, numbering, timestamps, and formatting across save/reopen and full backup restoration.

## Reliability and import/export

Debounce autosave briefly; serialize commits and prevent stale writes from overwriting newer content. Flush or safely retain pending edits before switching entries and handling close. A forced process termination can interrupt an uncommitted edit; measure and document the actual recovery window. Retain unsaved content and show failures clearly.

Use versioned migrations. Validate complete versioned JSON backups before mutation, confirm replacement, and restore atomically. Reject unsupported/corrupt input without altering the existing journal. Specify the backup schema and compatibility rules in T-15. HTML/plain-text export must be readable independently of Terminal; sanitize unsafe markup.

## Proposed directory structure after T-03

- `src/`: interface, editor integration, domain operations, persistence boundary.
- `src-tauri/`: desktop configuration, capability scopes, native integration, migrations.
- `tests/`: synthetic fixtures and integration/interaction tests.
- `docs/`: product, design, architecture, development and release evidence.

These boundaries are established by T-03. Feature implementations are added only with their authorized issues.

## Quality and release plan

Node's built-in test runner for domain logic, Rust tests for SQLite, migrations, backup and recovery, and Playwright (Chromium and WebKit) for UI behaviour; see [TESTING.md](TESTING.md). Native lifecycle/installation and assistive technology need platform-specific checks; browser tests cannot establish those claims. T-17 introduces the suite; T-19 introduces macOS/Windows release builds. Publish versioned installers through GitHub Releases only after T-20 acceptance. User-initiated updates arrive in 2.1.0 (ADR-004); automatic background updates remain out of scope.

## References

- [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
- [Tauri SQL plugin](https://v2.tauri.app/plugin/sql/)
- [Vite guide](https://vite.dev/guide/)
- [Tiptap React installation](https://tiptap.dev/docs/editor/getting-started/install/react)

## ADR-002: Native journal repository (T-06–T-08)

Use rusqlite with bundled SQLite behind typed Tauri commands instead of exposing the SQL plugin bridge. This refines ADR-001's explicitly deferred transaction boundary: allocation, creation, last-opened settings, updates and deletion must commit atomically on one owned connection. A mutex serializes native access; frontend writes are additionally serialized. No UI-supplied SQL or filesystem paths are accepted. The unused SQL bridge is removed. rusqlite is MIT licensed; SQLite is public domain. Serde/serde_json (MIT OR Apache-2.0) encode the typed command boundary.

Database: OS application-data directory / journal.sqlite3. Timestamps are UTC Unix milliseconds. Entry IDs originate as UUIDs in the client and are immutable; allocation uses an independent monotonic counter in a transaction. A revision integer detects stale writes. Versioned migrations use PRAGMA user_version in an immediate transaction, reject newer databases, and never reset existing data. SQLite uses WAL and synchronous FULL. Startup errors are returned safely to the UI without logging private writing.

Ordinary edits debounce for 400 ms. A pending draft is not durable until commit succeeds; forced termination before that commit can lose the pending edit. A failed save retains dirty content, blocks entry switching/closing, and offers retry; after a refused close the user may explicitly choose Close without saving. Native window close and application Quit are intercepted so the frontend can flush before exit. No promise of recovery for an uncommitted edit is made.

## ADR-003: 2.0 sensory boundaries (planned)

Keep the Tauri/React/Tiptap/rusqlite architecture and existing journal schema. Add semantic theme definitions, one optional local audio manager, shared motion policy, and a startup readiness presentation as separate concerns. Effects must never own journal writes, block commits, record input text, or bypass initialization errors. New preferences need validated, backward-compatible defaults; upgrading users stay silent. Database-schema changes are not part of 2.0 scope and require a documented necessity and regression evidence.

The interface theme (T-23) is kept in the webview's local storage behind `src/persistence/theme.ts`, not in the SQLite settings table: it must be read synchronously before the first render to avoid a wrong-theme flash, it is not journal data, and keeping it out of `Preferences` leaves the backup format and the v1 settings record unchanged. Losing it only resets the theme to Mint.

Sound (T-25–T-27) is one Web Audio manager, `src/audio/soundManager.ts`, used through the `sounds` instance in `src/audio/sounds.ts`. Its settings are stored like the theme (`terminal.sound`, parsed field by field with safe defaults; missing means off). The audio context is created on the first sound, not at launch, and files are decoded only for what the settings can play. Every call returns at once and failures are silent. To decode bundled files, the content security policy now allows `connect-src 'self'` (the app's own origin only); the privacy test permits `fetch` only in the sound manager and checks that every sound comes from `src/assets/sounds`. The close sound needed one native change: `journal_finish_exit` takes an optional `lingerMs` and, when given, hides the window and exits after at most 6.5 s. The journal is always saved before it is called.

The startup screen (T-31, T-32) is a React overlay in `App`. `WritingWorkspace` reports readiness from the journal controller: ready, or an initialization error. The pure rules in `src/domain/startup.ts` decide when the screen leaves, and the screen never blocks or delays initialization. Its on/off setting is stored locally (`terminal.startup`). The startup sound is requested once in `main.tsx`. The main window's `backgroundColor` prevents a white first frame.

Prefer existing browser/CSS capabilities before adding dependencies; no audio or animation package is selected during setup. Check actual native webview audio behaviour during the assigned issues. A missing effect can degrade to silence/static display; a failed journal initialization must remain a visible recoverable error. Startup is the last feature because it composes the completed theme, audio, and motion systems.

## Issue #60: title formatting

The entry title remains plain searchable text. Whole-title presentation is stored as allowlisted `titleFontFamily`, `titleFontSize`, `titleBold`, `titleItalic`, `titleUnderline`, `titleStrike`, and `titleAlign` attributes on the existing rich-text document root. Body updates preserve these attributes. While the title has focus, the toolbar and its emphasis/alignment shortcuts target the title instead of the body. No SQL migration is needed. Old entries without them retain defaults; new styled backups need this updated reader because older strict validators do not recognize these attributes. Native validation accepts only bundled fonts, supported sizes, boolean emphasis and left/center/right alignment. HTML export escapes text and renders safe title styles; plain-text export stays plain text.

## Issue #62: audio recovery and fullscreen exit

Recover the singleton sound manager on the next interaction from suspended/interrupted audio, closed contexts and transient initialization/decoding failures. Failed buffers are not permanently cached. Playback against stale/non-running contexts is skipped instead of queued; ended cues disconnect their source and per-cue gain. No polling or private-text diagnostics are added. See the documented [Web Audio interrupted state](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/state).

After successful journal flushing, native fullscreen close first leaves fullscreen so the empty Space does not stay onscreen, waits for the transition, then hides the window and keeps the same capped close-sound tail as a windowed close. Windowed close hides immediately. Failed saves still prevent this exit path. Native device interruption and macOS Space behavior need the manual checks in MANUAL-TEST-62.md.

## ADR-004: Integrated software updates (2.1.0, planned)

Status: accepted design for UPD-01–UPD-10 (#71–#80). Implementation follows the issue order in [BACKLOG-v2.1.md](BACKLOG-v2.1.md). Unhollowed 2's updater is the reference pattern; Terminal uses its own key pair, secrets and feed.

**Decision.** Add the official Tauri 2 updater plugin on the Rust side only, behind narrowly scoped commands for the main window (check, download, install). The commands return typed progress and errors. No JavaScript updater package is added, and the webview gets no updater or HTTP permission, so the CSP and `tests/privacy.test.mjs` keep the interface offline. Network policy is in [PRIVACY.md](PRIVACY.md).

**Commands (UPD-03).** `src-tauri/src/updates.rs`, standalone build only: `app_version`, `check_for_update` and `download_update`. They return status-tagged results (`available`, `current`, `manual`, `busy`, `failed`) and stream download progress over a channel. A verified package is kept in memory for installation (UPD-05). Hosts that embed the journal build without the `standalone` feature and do not link the updater.

**Install coordination (UPD-05).** `installUpdate` (`src/domain/update-install.ts`) runs after the person confirms. It blurs the focused field so IME composition ends, then `JournalController.prepareInstall` suspends edits, navigation, restore, export and closing and saves every pending edit, including one inside the 400 ms debounce. Next it drains preference saves, then calls `install_update`. The native command holds the update lock and the journal's connection mutex, so journal commands wait. It refuses while a transaction is open, checkpoints the WAL with `TRUNCATE` (refusing if another reader blocks it) and calls `Update::install`, which verifies the signature again. Only then does it allow exit: Windows exits as the installer starts, and macOS restarts into the replaced app. Any failure leaves the same connection open and the verified package in memory, and the webview resumes editing the same draft. **Restart recovery (UPD-06).** Just before handoff, `install_update` writes `update-pending.json` (expected version and the version it replaces) beside the journal. If the installer fails to start, it removes the file at once. On the next launch, once the journal has opened, the webview calls `update_outcome`. If the running version is the expected one, it reports `installed`. Otherwise it reports `notInstalled`: the installer was cancelled or refused, the exit was interrupted, or another version is running. Either way it removes the file, so the notice appears once. A download or an exit alone never counts as success. While the journal cannot open, nothing is reported and the file is kept, so the journal's own error shows instead. Nothing is restored, downgraded or replaced automatically.

**Settings (UPD-07).** Settings has a SOFTWARE section between Interface and Keyboard, shown only in the desktop app. It shows the installed version and the Stable channel. Check for updates, Download and Install and Restart are separate buttons. Install and Restart asks for confirmation first, with Cancel focused. Release notes are shown as plain text. The state lives in `UpdateController` (`src/domain/software-update.ts`), held by `WritingWorkspace` above the keyed editor sessions and the Settings popover. That way, closing Settings or switching entries keeps a download and its progress, and a second request while one is running does nothing. Network, signature, save and installer failures each have their own message, announced as an alert, with the matching retry. Nothing appears or runs at startup except reading the version and the one-time result after an update (UPD-06).

**Feed.** One stable feed: `latest.json` attached to a dedicated, non-latest GitHub release tagged `updater-stable`, fetched over HTTPS from a fixed URL. The URL carries no device or user data. The client accepts a newer stable semantic version only. It rejects prereleases, malformed manifests, other origins and downgrades, and reports the same version as current. Prereleases are verified on a separate beta feed and key that stable builds never read.

**Routing.** Each installed family updates only from its own package type:

| Installed from | Feed platform keys | Package |
| --- | --- | --- |
| macOS universal `.dmg` | `darwin-aarch64-app`, `darwin-x86_64-app` | the same universal `.app.tar.gz` and signature |
| Windows x64 NSIS `-setup.exe` (per-user) | `windows-x86_64-nsis` | NSIS installer and signature |
| Windows x64 `.msi` | `windows-x86_64-msi` | MSI and signature |

The feed has no bare `windows-x86_64` key, so an MSI install can never fall through to NSIS. If Terminal cannot tell which family is installed, or the install looks managed, it shows manual download guidance instead.

**Verification and handoff.** One operation runs at a time. Downloaded bytes and the signed version are verified against the embedded public key before handoff. Editing stays available during check and download. Install is confirmed separately. Terminal then finishes IME composition, flushes autosave and preferences, finishes database work on the existing rusqlite connection, and only then lets the installer run or the macOS bundle be replaced (UPD-05). If any step fails, the gates are released, the draft stays visible and editable, and retry works. After restart, success is announced once, and only after the actual version and the database are confirmed (UPD-06).

**Identity and data.** Keep identifier `com.arlecchino.terminal`, product name `Terminal` (the MSI upgrade code is derived from it), the webview origin, the app-data path and each installer's scope. No schema change in 2.1.0. A missing or unreadable journal is a recovery condition. It is never replaced, never auto-restored and never downgraded. The permanent retention standard is in [AGENTS.md](../AGENTS.md#permanent-data-retention-standard). The full inventory of what must survive, and the open-failure behaviour, is in [COMPATIBILITY-2.1.md](COMPATIBILITY-2.1.md).

**Consequences.** 2.0.1 has no updater, so 2.1.0 is a one-time manual install for everyone. 2.2.0 is the first in-app upgrade and the benchmark (BEN-01, #81). Updater signatures prove that a package came from this project ([UPDATER_SIGNING.md](UPDATER_SIGNING.md)). They are not Apple Developer ID, notarization or Authenticode, so Gatekeeper and SmartScreen prompts still apply to manual downloads.
