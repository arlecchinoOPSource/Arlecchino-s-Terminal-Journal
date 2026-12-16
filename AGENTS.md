# Terminal — AI agent instructions

## Product and current stage

Terminal by Arlecchino is a minimal, offline-first journal for macOS and Windows. Read `docs/PRD-v0.1.md`, `docs/UI-DESIGN-SYSTEM-v0.3.md`, `docs/ARCHITECTURE.md`, and the selected backlog issue before work.

Implementation of T-03 through T-05 was authorized on November 3, 2026. Work on one authorized issue at a time; do not silently implement adjacent issues. Later backlog tasks still require authorization.

Current target: Terminal 2.1.0 — Integrated Software Updates. Read `docs/BACKLOG-v2.1.md` (UPD-01–UPD-10, BEN-01), the updater ADR in `docs/ARCHITECTURE.md`, `docs/PRIVACY.md` and `docs/RELEASE.md`, and the [2.1 addendum](#agentsmd--terminal-21-addendum) below. Terminal 2.0.x (The Sensory Update; `docs/TERMINAL_V2_SPEC.md`, `docs/BACKLOG-v2.0.md`, `docs/DEVELOPMENT-v2.0.md`) is the shipped baseline that 2.1.0 must preserve.

## Local testing and GitHub Actions

- Run the relevant checks and builds locally. Run native macOS tests on a local Mac. Record commands, platform, results and any unverified coverage.
- Skip GitHub-hosted macOS runners. Do not dispatch, retry or trigger them through pushes, pull requests, merges or release jobs without explicit owner approval for that run.
- Check workflow triggers before GitHub writes. If a required check would launch a macOS runner, report the blocker. Never mark skipped checks as passed or bypass branch protection.

## Mandatory boundaries

- Use Tauri 2 + React + TypeScript + Vite + Tiptap + local SQLite. Explain and document any proposed architecture change before adopting it.
- Follow the current v0.3 "Terminal 84" design (`docs/UI-DESIGN-SYSTEM-v0.3.md`): green-black framed panels, one phosphor-green accent (amber and rose only for attention and failure), Orbitron display lettering for the wordmark and panel titles, IBM Plex Mono interface labels. Use the colour tokens in `src/styles/tokens.css`; the v0.2 forest/mint palette was retired by the product owner on November 4, 2026.
- Preserve the left menu order (Search, Archives, Themes, Sounds, New entry; Settings below) and dominant right-hand writing field. Keep the writing page clear of scanlines, grids, glow, and decorative overlays (these may appear only in the surrounding chrome). No fake telemetry, network state, security claims, or reference-derived content.
- Visual changes beyond v0.3 require an explicit request from the product owner and an updated design document.
- The accepted 2.0 specification explicitly extends v0.3 with four themes, optional audio, retro motion, and startup (implemented last). Preserve the existing v1.0.0 Mint appearance and layout; see `docs/UI-DESIGN-SYSTEM-v2.0.md`. This release plan does not authorize unrelated visual redesigns.
- No accounts, servers, cloud sync, telemetry, ads, third-party AI processing, streaks, reminders, or unrelated productivity features.
- No network dependency at app runtime. Bundle approved fonts/assets locally. Development dependency downloads do not justify runtime network features. The one exception, from 2.1.0, is the user-initiated native update check and approved download described in `docs/PRIVACY.md`; startup and writing must keep working offline.
- Never read, upload, log, or commit real journal content, credentials, signing keys, or backups. Use synthetic fixtures.
- Keep dependencies minimal; justify additions, verify licenses, use official documentation, and commit resolved lockfiles. Do not introduce paid Tiptap services or hosted editor features.

## Coding standards for implementation

- Make small, focused changes. Inspect existing files and preserve unrelated user changes; do not use destructive reset or broad rewrites.
- Use strict TypeScript, explicit boundary types, clear names, and accessible semantic controls. Avoid `any` without a documented reason.
- Keep UI, editor, domain logic, and persistence separated. Route storage through a typed repository boundary; parameterize SQL and validate imported data.
- Store structured Tiptap JSON with a schema version. Preserve immutable IDs, non-reused sequential entry numbers, and creation timestamps.
- Protect autosave: serialize writes, retain dirty state on failure, flush before switching, and display honest save status. Never mark saved before a successful commit.
- Use transactions for multi-step changes and restore. Validate backups before mutation; prevent partial replacement; preserve migration compatibility and test upgrades with synthetic old data.
- Use least-privilege Tauri capabilities and file scopes; do not enable arbitrary filesystem, shell, or network access. Sanitize rich-text paste and HTML exports as needed.
- Support macOS/Windows shortcuts, keyboard focus, accessible labels, reduced motion, and text scaling. Verify popovers at small window sizes.
- Avoid polling, unnecessary background work, and premature abstraction. Measure performance rather than assert it.

## Verification and reporting

Follow the issue acceptance criteria and `CONTRIBUTING.md`. Add meaningful regression checks for data loss, storage, backup/restore, and changed behavior. Test native SQLite in a native/integration context; browser UI mocks alone do not prove desktop persistence. Browser interaction tests do not prove installation or native lifecycle behavior.

At the preparation stage, validate documentation links, backlog coverage, ignored files, and repository state; do not invent app build/test scripts. Once T-03 adds real scripts, use the documented lint, typecheck, test, and build commands and report failures candidly.

Before finishing, inspect the diff, run relevant checks, and report what changed, why, what was actually verified, and remaining limitations. Never claim Windows/macOS installation, release signing, performance, or crash recovery without evidence. Do not publish a release, change visibility, or mark implementation issues done without explicit authorization and completed acceptance criteria.

# AGENTS.md — Terminal 2.0 Addendum

## Current Development Target

Terminal 2.0.0 — The Sensory Update.

Read `docs/TERMINAL_V2_SPEC.md` before implementing any v2 feature.

Preserve all existing Terminal 1.0 functionality unless a task explicitly requires modification.

## General Principles

1. Maintain the local-first, offline-first architecture.
2. Do not change the journal database schema unless absolutely necessary.
3. Never sacrifice saving reliability for visual effects.
4. Avoid unnecessary dependencies.
5. Preserve macOS and Windows compatibility.
6. Keep code modular and maintainable.
7. Test all changes before merging.
8. Do not introduce external telemetry, analytics, or network services.
9. Do not implement features outside the assigned issue.
10. Ask for clarification when a proposed change would materially alter product behavior.

## Theme Development Rules

- Use semantic theme tokens.
- Never scatter hardcoded theme colors across components.
- Preserve the existing original Mint appearance.
- Ensure theme changes affect application chrome, not user-authored rich-text content.
- Make theme transitions compatible with reduced-motion preferences.
- Persist theme selection locally.
- Test all themes before marking changes complete.

## Audio Development Rules

- Centralize sound playback and preferences.
- Do not create independent audio managers in unrelated components.
- Do not record or log typed characters.
- Keyboard effects must not interfere with accessibility input methods.
- Audio must be optional and disabled by default for upgrading users.
- Do not add third-party audio without checking its redistribution license.
- Do not initialize large audio assets unnecessarily.
- Audio failures must never interrupt writing.

## Animation Development Rules

- Preserve the retro-futuristic aesthetic.
- Prefer lightweight CSS animation where sufficient.
- Avoid unnecessary perpetual animations.
- Respect reduced-motion settings.
- Never animate journal content during typing.
- Avoid blocking UI interactions until an animation finishes.
- Keep animation timings centralized and consistent.

## Startup Development Rules

- Startup development occurs only after themes, sounds, and animations are stable.
- The TERMINAL logo is the primary visual focal point.
- The startup indicator must be tied to actual application readiness or clearly presented as indeterminate.
- Avoid artificial delays.
- Respect user audio and motion settings.
- The application must recover gracefully from startup asset failures.
- A startup screen must not interfere with normal window launching or journal initialization.

## Compatibility Rules

- Existing Terminal 1.0 journals must remain readable.
- Existing exports and backups must remain compatible.
- Preferences must use safe defaults when new settings are missing.
- Changes must not alter document formatting or editor behavior unintentionally.
- Any storage migration must have an explicit reason and regression tests.

## Version Control Rules

- Work on dedicated feature branches.
- Keep changes small and focused.
- Reference the relevant GitHub Issue.
- Do not modify unrelated components.
- Run relevant tests and builds before requesting review.
- Record significant design or architecture decisions.
- Never commit secrets, signing credentials, or private journal data.


## Definition of Done for v2

The assigned issue's acceptance criteria and the existing contribution definition of done must pass. Run `npm run check`, review manually, document actual platform coverage and performance evidence, and preserve v1 entries, backups, and settings. An effect is not complete while required audio is missing or its redistribution license is unverified. T-21 setup does not complete any sensory feature. Release publication requires a separate explicit instruction and satisfied release gates.

# AGENTS.md — Terminal 2.1 Addendum

## Current development target

Terminal 2.1.0 — Integrated Software Updates. The plan, issue order and dependencies are in `docs/BACKLOG-v2.1.md`. Each issue still needs its own implementation authorization; planning does not authorize credentials, feed changes or publication.

## Release sequence

1. 2.1.0 is a **manual bootstrap**: 2.0.1 has no updater, so every existing user installs 2.1.0 from the release page once, over the top of 2.0.1.
2. 2.1.0 ships the updater and a stable feed that offers 2.1.0 to itself (so it reports "current").
3. 2.2.0 is the first in-app upgrade and is the benchmark (BEN-01, #81): 100% of expected records, formatting, settings and backups retained, with no manual reinstall on verified paths.
4. Prereleases are verified only on an isolated beta feed and key. The stable feed never offers a prerelease.
5. Release assets are published before the feed's `latest.json`. Promotion and publication need the owner's explicit approval each time.

## Permanent data retention standard

This standard applies to every release from 2.1.0 on. Confirmed data loss or corruption blocks release. The full text is in `docs/BACKLOG-v2.1.md#permanent-data-preservation-standard`; in short:

- Defer installation whenever persistence is uncertain. Complete pending writes (including the 400 ms autosave debounce) before handing off to an installer. On failure, release locks, keep the draft visible and editable, and allow retry.
- Keep `com.arlecchino.terminal`, the product name `Terminal`, the webview origin, the app-data path and each installer's scope. A rename changes the data folder or the MSI upgrade code; plan a migration first.
- Preserve entry IDs, numbers and gaps, content, formatting, revisions, timestamps, selection, preferences, local appearance settings, backups and exports.
- Treat a missing or unreadable database as a recovery condition. Never silently create an empty journal in its place, copy live SQLite files one by one, auto-restore a backup or force a downgrade.
- No schema change in 2.1.0. A future migration needs a transaction, a recovery plan and synthetic upgrade evidence.
- Verify with disposable synthetic profiles only. After restart, confirm the installed version and database readiness, then save an entry offline.

## Updater rules

- Network access lives only in native Rust commands (Tauri 2 updater plugin, no JavaScript updater package). The frontend CSP keeps `connect-src` local and the frontend privacy test stays.
- Contact the network only when the user asks: a manual check, then a separately confirmed download, then a separately confirmed install and restart. No polling, launch-time checks, background services, accounts, telemetry, device IDs or journal data in requests.
- Accept only HTTPS from the configured GitHub origin. Reject prereleases, malformed manifests, wrong origins, downgrades, and packages whose signature or version does not verify. Allow one operation at a time.
- Route each install to its own family: universal macOS app, Windows x64 NSIS, or Windows x64 MSI. MSI must never fall through to NSIS. Ambiguous or managed installs get manual download guidance.
- Embed only the updater public key. The private key and its password live in owner-controlled secrets for trusted signing jobs only. Never print, log or commit them. Updater signatures are not Developer ID, notarization or Authenticode.
- Unhollowed 2's updater is the reference pattern. Reuse its design and scripts, not its keys, secrets or feed.
