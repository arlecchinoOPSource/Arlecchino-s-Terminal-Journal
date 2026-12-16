# Terminal v2.1.0 — Integrated Software Updates

Approved implementation plan • Phase 1.3

Ship 2.1.0 as a manual upgrade from 2.0.1. Use 2.2.0 for the first public in-app upgrade. Close the milestone after the bootstrap release, verified journal retention, accessible manual installers and an operational stable feed. The benchmark belongs to the next release.

Work on one authorized issue at a time on a dedicated branch. Follow AGENTS.md and record checks, actual platform coverage and outstanding gaps. Planning does not authorize implementation, credentials, feed changes or publication. P0 blocks release. P1 is required scope.

## Permanent data preservation standard

1. Defer installation whenever persistence is uncertain. Confirmed data loss or corruption blocks release.
2. Separate binaries from user data. Preserve com.arlecchino.terminal, profile, origin and existing installer scope. Plan migrations before any identity or path change.
3. Preserve entry content and metadata, sequence gaps, selection, preferences, appearance, backups and exports. Never upload journal data or log it in diagnostics.
4. Complete pending writes before handoff. On failure release locks, keep the draft visible and allow retry.
5. Treat an unexpectedly missing or unreadable database as a recovery condition. Never silently replace it, copy active SQLite files individually or auto-restore backups.
6. Keep backups user-controlled. Future schema migrations require transactional safeguards, recovery planning and synthetic upgrade evidence. No schema changes in 2.1.0.
7. Verify every release using disposable synthetic data only. Confirm version and database readiness after restart, then test an offline save.

## Scope and sequence

Reuse Unhollowed 2’s Rust updater pattern with independent Terminal trust and distribution. Keep manual downloads. Exclude background services, telemetry, accounts, cloud sync, Linux distribution, delta patching, public beta channels, editor work and redesigns. OS certification remains deferred.

| Phase | Work |
| --- | --- |
| 2.0 | Policy and signing |
| 2.1 | Native updater and storage compatibility |
| 2.2 | Installation and recovery |
| 2.3 | Settings |
| 2.4 | Distribution |
| 2.5 | Focused verification |
| 3.0 | Approved publication |

Prepare an unpublished candidate for verification before final release approval. Use the issue checklists as the live record of completion.

## [UPD-01 — Establish updater architecture and repository policies](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/71)

**Terminal 2.1.0 · Integrated Software Updates** · P1 · documentation · architecture · privacy

**Depends on** None

### Implementation

- [ ] Update AGENTS.md, README, architecture, release and privacy documentation for 2.1.0. Retain WebView2 disclosures.
- [ ] Document Tauri 2 Rust commands, GitHub stable feed, universal macOS and Windows x64 NSIS/MSI routing. Adapt Unhollowed 2 without sharing credentials.
- [ ] Permit only explicit native HTTPS checks and approved downloads. Disclose normal connection metadata. Preserve frontend CSP and privacy tests.
- [ ] Record the permanent retention standard and 2.2.0 benchmark.

### Acceptance criteria

Instructions agree on the release sequence and block data loss. Startup and writing work offline. No polling, accounts, telemetry, device IDs or journal transmission.

## [UPD-02 — Establish Candid Wonder branding and signing infrastructure](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/72)

**Terminal 2.1.0 · Integrated Software Updates** · P0 · security · infrastructure · branding

**Depends on** [#71](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/71)

### Implementation

- [ ] Apply © 2026 Candid Wonder Development Labs and publisher metadata where compatible. Keep Terminal and com.arlecchino.terminal.
- [ ] Adapt Unhollowed 2 signing procedures with a new Terminal keypair. Embed only the public key, restrict private credentials to trusted signing jobs and arrange encrypted owner recovery.
- [ ] Check app paths, MSI upgrade identity and NSIS scope before changing manufacturer. Defer incompatible changes.
- [ ] Document recovery and distinguish updater signatures from deferred Developer ID, notarization and Authenticode.

### Acceptance criteria

Terminal verifies its own signed artifact and rejects an unrelated key. No secrets in logs or history. Existing upgrades retain installations and journal access.

## [UPD-03 — Implement native update discovery and package verification](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/73)

**Terminal 2.1.0 · Integrated Software Updates** · P1 · backend · updater · security

**Depends on** [#72](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/72)

### Implementation

- [ ] Register Tauri 2 updater in Rust with narrowly scoped main-window commands and typed progress/errors. Avoid a JS updater dependency.
- [ ] Check stable metadata on demand. Compare semantic versions and reject prereleases, malformed manifests, wrong origins and downgrades.
- [ ] Resolve universal Mac or matching Windows x64 installer family. Use manual guidance for ambiguous or managed installs.
- [ ] Prevent concurrent requests. Verify downloaded bytes and signed version before handoff.

### Acceptance criteria

Same version reports current. Only newer stable versions are offered. Offline and bad signatures are recoverable. Editing stays available throughout downloads. No user content leaves Terminal.

## [UPD-04 — Protect persistent data and existing installation compatibility](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/74)

**Terminal 2.1.0 · Integrated Software Updates** · P0 · data-integrity · database · compatibility

**Depends on** [#71](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/71)

### Implementation

- [ ] Inventory journal.sqlite3, app data path, webview origin, settings/preferences, terminal.theme, terminal.motion, terminal.startup and terminal.sound.
- [ ] Preserve IDs, titles, schema-1 Tiptap JSON, formatting, revisions, timestamps, numbering gaps, next sequence and selection.
- [ ] Preserve backups and exports. Never clear profiles, copy live SQLite files separately or silently initialize an empty journal when the expected database is inaccessible.
- [ ] Check Mac bundle replacement and Windows scope/installer family. Document future transactional migrations and recovery. No schema change in 2.1.0.

### Acceptance criteria

Compare synthetic records before and after upgrade. Confirm edits, next number, persisted appearance, readable backups and unchanged paths. Inaccessible data produces actionable recovery without mutation.

## [UPD-05 — Coordinate installation with autosave and database access](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/75)

**Terminal 2.1.0 · Integrated Software Updates** · P0 · data-integrity · backend · database

**Depends on** [#73](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/73), [#74](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/74)

### Implementation

- [ ] After explicit install confirmation finish IME composition, capture the last edit and reversibly suspend edits, navigation, restore, export and competing shutdown.
- [ ] Await JournalController.flush across generations and expose a preference drain in usePreferences.ts that propagates caught errors. Check pending local settings.
- [ ] Serialize native operations through the existing rusqlite mutex. Finish transactions and block competing writers or defer. Avoid callback deadlocks.
- [ ] Coordinate ExitAllowed with handoff. Do not call journal_finish_exit prematurely. Finish saves before Windows installer invocation or Mac replacement.
- [ ] Release gates and restore the same connection if preparation or handoff fails.

### Acceptance criteria

A keystroke inside the 400 ms debounce survives. Failed writes or database contention prevent handoff. Draft remains visible and editable on failure. Retry works without a stuck busy state.

## [UPD-06 — Implement restart recovery and failure handling](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/76)

**Terminal 2.1.0 · Integrated Software Updates** · P0 · data-integrity · recovery · updater

**Depends on** [#75](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/75)

### Implementation

- [ ] Persist only the expected version locally before handoff. Clear on immediate failure and restore editing.
- [ ] On next launch check actual version and existing database readiness before announcing success once. Handle interrupted exits, mismatch and inaccessible data without loops.
- [ ] Handle offline, interrupted, invalid signature, denied installer and failed post-exit cases with retry or compatible manual repair guidance.
- [ ] Preserve backups. Never auto-restore data, force downgrade or replace an inaccessible journal.

### Acceptance criteria

Download or exit alone cannot imply success. Healthy journals open offline. Recovery preserves files and provides clear next steps without repeating notifications.

## [UPD-07 — Integrate software updates into Settings](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/77)

**Terminal 2.1.0 · Integrated Software Updates** · P1 · frontend · design · updater

**Depends on** [#73](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/73), [#76](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/76)

### Implementation

- [ ] Add SOFTWARE after Interface and before Keyboard in SettingsPanel.tsx. Reuse theme tokens, settings styles, motion and accessibility conventions.
- [ ] Show installed version, stable channel, manual check, current/available status and plain-text notes. Separate Download from Install and Restart.
- [ ] Keep operation state above keyed editor sessions. Show download progress, verification, saving, installation and one-time result even after reopening Settings.
- [ ] Announce status and distinct network, signature, save and installer errors with retry or repair. Restore focus.

### Acceptance criteria

No startup prompts or layout changes to writing. Switching entries or closing Settings during download preserves progress without duplicate operations. Restart requires consent.

## [UPD-08 — Automate signed release packaging and distribution](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/78)

**Terminal 2.1.0 · Integrated Software Updates** · P0 · CI/CD · infrastructure · security

**Depends on** [#72](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/72), [#73](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/73)

### Implementation

- [ ] Adapt release.yml and Unhollowed manifest/signature scripts. Produce universal DMG and signed app.tar.gz, signed x64 NSIS and MSI, signatures and SHA-256 checksums.
- [ ] Check approved revision, tag, locks, binary and signed version consistency. Validate targets, HTTPS origins, redirects and anonymous asset access.
- [ ] Isolate beta feed and keys. Reject prereleases, wrong repository, missing targets and non-increasing production promotions.
- [ ] Publish assets before latest.json on a dedicated non-latest updater-stable release. Require owner approval. Retain prior manifest and installers.
- [ ] Document offer withdrawal and forward fixes. Restoring a feed cannot reverse installed updates.

### Acceptance criteria

Invalid packages cannot be promoted. Current bootstrap sees itself as current. MSI never falls through to NSIS. Public downloads require no account.

## [UPD-09 — Verify updater functionality and journal retention](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/79)

**Terminal 2.1.0 · Integrated Software Updates** · P0 · testing · data-integrity · release

**Depends on** [#74](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/74), [#75](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/75), [#76](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/76), [#77](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/77), [#78](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/78)

### Implementation

- [ ] Use one disposable synthetic profile with Unicode, formatted entries, custom titles, deleted-number gap, selection, modified preferences, theme, backup and final pending edit.
- [ ] Rehearse 2.0.1 → 2.1.0 manual upgrade and isolated 2.1.0-beta.0 → beta.1 integrated upgrade. Check macOS Apple Silicon, Windows x64 NSIS and MSI. Verify Intel slice and routing, report native coverage separately.
- [ ] Compare IDs, contents, revisions, timestamps, next sequence, settings and backup readability. Create and reopen an offline entry.
- [ ] Run project checks plus focused failed-save, invalid signature, interruption, offline, idle traffic and denied handoff checks. Record OS, scope, versions, hashes and gaps.

### Acceptance criteria

Zero unexplained data changes or lost edits. Block release on corruption or loss. Keep unverified automatic paths disabled pending evidence. No real journals or broad regression campaign.

## [UPD-10 — Prepare and publish Terminal 2.1.0](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/80)

**Terminal 2.1.0 · Integrated Software Updates** · P1 · release · documentation

**Depends on** [#71](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/71), [#72](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/72), [#73](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/73), [#74](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/74), [#75](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/75), [#76](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/76), [#77](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/77), [#78](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/78), [#79](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/79)

### Implementation

- [ ] Prepare 2.1.0 version metadata and locks. Supply an unpublished candidate for UPD-09 before final signoff.
- [ ] Finalize README, privacy, changelog, release instructions and notes covering manual bootstrap, Candid Wonder attribution and supported paths.
- [ ] Review retention evidence, production signatures and installers. Obtain separate owner approval before publication and feed promotion.
- [ ] Publish approved assets and same-version stable manifest last. Verify anonymous access, installed current status and manual recovery downloads.

### Acceptance criteria

Close only after 2.1.0 is public, existing users can safely upgrade and the stable feed works. No publication authorized by this issue.

## [BEN-01 — Validate the first production update from 2.1.0 to 2.2.0](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/81)

**Terminal 2.2.0 benchmark** · P1 · benchmark · updater · data-integrity

**Depends on** [#80](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/issues/80)

### Implementation

- [ ] After approved 2.2.0 publication use an installed production 2.1.0 with synthetic data. Verify discovery, installer routing, authentication, confirmations and restart.
- [ ] Compare all expected records, formatting, persisted preferences and backups. Verify offline writing and new features. Review any schema migration separately before release.
- [ ] Record outcomes and defects per supported path.

### Acceptance criteria

100% expected records, supported formatting, persisted settings and backups retained. No manual reinstall on verified paths. Only user confirmations and OS permissions required. Outside the 2.1.0 milestone.
