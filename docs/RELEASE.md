# Releasing Terminal

Releases are built by GitHub Actions (`.github/workflows/release.yml`) from a tagged commit that passes the full CI suite. Nothing is published automatically: the workflow attaches installers to a **draft** release, and the owner reviews and publishes it by hand.

## What gets built

| Platform | Runner | Artifacts |
| --- | --- | --- |
| macOS 11+ (Apple Silicon and Intel, universal) | A local Mac (default), or `macos-15` only in a manual run with **macos** ticked | `Terminal.app` (zipped as `.app.tar.gz`) and a `.dmg` |
| Windows 10/11 x64 | `windows-2025` | NSIS installer (`-setup.exe`, per-user, no admin) and an `.msi` |

**GitHub-hosted macOS runners never start on their own** (AGENTS.md, "Local testing and GitHub Actions"). Pushes, pull requests and tags run CI and builds on Linux and Windows only. To include macOS in one run, the owner starts **CI** or **Release builds** by hand (Actions → Run workflow) and ticks **macos**; that tick is the approval for that run. Otherwise build and test macOS on a local Mac:

```sh
npm run check
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npx tauri build --target universal-apple-darwin
```

The DMG and `.app` appear under `src-tauri/target/universal-apple-darwin/release/bundle/`. Attach them to the draft release by hand, and record the Mac model, macOS version and command results in the release's validation notes.

The Windows installers include the WebView2 bootstrapper. On the rare machine without WebView2 (preinstalled on Windows 11 and current Windows 10), installing it needs a one-time download. Terminal's own code never uses the network.

**WebView2 on Windows.** On Windows, the interface runs inside Microsoft Edge WebView2, a system component that Microsoft updates and controls. In the 2.0.0 candidate test, WebView2's browser process opened HTTPS connections to Microsoft servers within a few seconds of most launches. Terminal's own process opened none. Terminal does not configure, trigger or receive these connections, and what they carry was not inspected. See [VALIDATION-T33.md](VALIDATION-T33.md#windows-findings). Following the owner's decision of November 4, 2026, this is documented rather than changed through WebView2 settings. macOS uses the system WebKit, and no sockets were seen there.

## Steps

1. Make sure `main` contains everything for the release and CI is green.
2. Update the version in all three places: `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml` (then `npm install` and `cargo check` so both lockfiles update). `node scripts/check_version.mjs` must print the new version.
3. Move the `Unreleased` notes in `CHANGELOG.md` under the new version and date.
4. Commit, then tag and push the tag:
   ```sh
   git tag v0.2.0
   git push origin v0.2.0
   ```
5. The workflow runs the check suite (without hosted macOS), verifies that the tag matches the version, builds Windows and attaches the installers to a draft pre-release named after the tag. Build the macOS app on a local Mac and attach it (see above).
6. Download each installer and run the [clean-machine checklist](#clean-machine-checklist) on real macOS and Windows machines.
7. Paste the changelog section into the draft, untick "pre-release" if appropriate, and publish.

Running the workflow manually (Actions → Release builds → Run workflow) builds the same installers as downloadable workflow artifacts without creating a release, which is useful for testing.

## Updater releases (from 2.1.0)

UPD-08 (#78) automates this. The design is in [ARCHITECTURE.md ADR-004](ARCHITECTURE.md#adr-004-integrated-software-updates-210), keys and custody are in [UPDATER_SIGNING.md](UPDATER_SIGNING.md), and the network policy is in [PRIVACY.md](PRIVACY.md). Every step that publishes waits for the owner's approval in the `updater-signing` environment. **Nothing in this section is run without separate owner authorization for that release (#80).**

| Release asset | Feed keys |
| --- | --- |
| `Terminal_<v>_universal.app.tar.gz` + `.sig` | `darwin-aarch64-app`, `darwin-x86_64-app` |
| `Terminal_<v>_x64-setup.exe` + `.sig` (NSIS) | `windows-x86_64-nsis` |
| `Terminal_<v>_x64_en-US.msi` + `.sig` | `windows-x86_64-msi` |
| `Terminal_<v>_universal.dmg` | none (manual installs) |
| `SHA256SUMS`, `latest.json`, `BUILD-INFO-windows.txt`, `BUILD-INFO-macos.txt` | none |

There is no bare `windows-x86_64` key, so an MSI install never receives the NSIS setup.

**Offered targets.** Release publish has a `targets` input, which defaults to `darwin-aarch64-app`. The feed lists only those keys. Every installer is still published for manual download and listed in `SHA256SUMS`. A platform left out of the feed reports "current" when it is already on the offered version. For a newer version, it shows download-page guidance instead of installing. Add a target only after its in-app path has been verified (UPD-09). 2.1.0 offers `darwin-aarch64-app` only: the Windows NSIS and MSI paths and Intel Macs were not verified (#79).

**Release notes** are read from `docs/release-notes/vX.Y.Z.md` at the commit the workflow runs from (normally `main`), not from the tag. Notes can then be finished after the packages are built and tested, without rebuilding them. A real release fails without them. They appear on the release page and as the update description in Settings.

1. **Tag** an approved commit on `main` as `vX.Y.Z`. Use stable versions only: the stable feed rejects prereleases.
2. **Windows.** Pushing the tag runs **Release builds**. After CI passes and the owner approves, it builds with the updater key (`createUpdaterArtifacts`). `scripts/stage-release.mjs` then checks every signature against the embedded key and version and renames the files. They go onto a **draft** release for the tag.
3. **macOS, on a local Mac.** Hosted macOS runners do not start on their own. On a clean checkout of the tag, with the owner's key file:

   ```sh
   export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/terminal-updater.key)"
   read -rs TAURI_SIGNING_PRIVATE_KEY_PASSWORD && export TAURI_SIGNING_PRIVATE_KEY_PASSWORD   # typed, never echoed or saved
   npx tauri build --target universal-apple-darwin --config '{"bundle":{"createUpdaterArtifacts":true}}'
   node scripts/stage-release.mjs macos src-tauri/target/universal-apple-darwin/release/bundle staged-macos
   gh release upload vX.Y.Z staged-macos/*
   ```

   `stage-release.mjs` refuses uncommitted changes to tracked files and records the commit in `BUILD-INFO-macos.txt`.
4. **Release publish**, run by hand with `dry_run` on first.
   - **verify** checks four things: the tag names the commit on `main`; `package.json`, `tauri.conf.json`, `Cargo.toml`, `package-lock.json` and `Cargo.lock` agree with it (`scripts/verify-release-tag.sh`); both `BUILD-INFO` files name that commit; and every package is signed by the embedded key for this version. It then writes `latest.json` (`scripts/updater-manifest.mjs`) and `SHA256SUMS`, and validates the result (`scripts/updater-feed.mjs`).
   - **publish** (approval) publishes the release, or a separate `dry-run-vX.Y.Z` prerelease in a dry run. It then downloads every package without an account, over HTTPS, following redirects only to GitHub hosts. It checks each against `SHA256SUMS` and its signature.
   - **promote** (second approval) checks again, and requires the version to be strictly newer than the live feed. It keeps the old manifest as `latest-<old version>.json` and only then replaces `latest.json` on the non-latest `updater-stable` release, or `updater-dry-run` in a dry run. Earlier releases and installers are never deleted.
5. Run the clean-machine checks (UPD-09, #79) against the dry-run feed before a real promotion.

The validator rejects these:
- prereleases;
- another repository or a non-HTTPS URL;
- a missing, extra or crossed target;
- a signature from another key or for another version;
- bytes that do not match `SHA256SUMS`;
- a version that is not higher than the one already promoted.

2.1.0 itself is installed by hand over 2.0.1. Its feed offers 2.1.0, and an installed 2.1.0 offers only strictly newer stable versions, so it reports that it is current.

### Withdrawing an offer and fixing forward

**Updater feed withdraw** is run by hand and needs approval.
- **With `restore_tag`:** the feed offers that earlier release again. That release must still verify in full; only its version may be older.
- **Empty:** it removes `latest.json`, so checks report a server error and nothing is offered.

Either way, new installs stop, but updates that are already installed are not reversed. Copies already on the newer version are not downgraded, because the app only offers newer versions. To fix a bad release, publish a higher version with the fix and promote it the normal way.

## Signing and notarization

This section covers operating-system signing. Updater package signing is separate: see [UPDATER_SIGNING.md](UPDATER_SIGNING.md).

Without signing secrets the builds still work, with these limits:

- **macOS** apps are ad-hoc signed and not notarized. Gatekeeper blocks them on first open; the person must right-click → Open, or allow them in System Settings → Privacy & Security.
- **Windows** installers are unsigned. SmartScreen shows "Windows protected your PC"; the person must choose More info → Run anyway.

### macOS (Developer ID + notarization)

Requires a paid Apple Developer account. Add these repository secrets (Settings → Secrets and variables → Actions):

| Secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64 of the exported "Developer ID Application" certificate (`.p12`) |
| `APPLE_CERTIFICATE_PASSWORD` | Password used when exporting the `.p12` |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID` | Apple ID email used for notarization |
| `APPLE_PASSWORD` | An app-specific password for that Apple ID |
| `APPLE_TEAM_ID` | The 10-character team ID |

When `APPLE_CERTIFICATE` and `APPLE_SIGNING_IDENTITY` are present, the workflow passes all six to Tauri, which signs with the hardened runtime and notarizes. Never commit certificates, `.p12` files or passwords (they are git-ignored).

### Windows

Code signing needs a certificate from a trusted provider; Azure Trusted Signing is the lowest-cost option for individuals. Tauri supports it through `bundle.windows.signCommand`. It is not configured yet. Once a provider is chosen, add the command and its secrets, and update this section.

## Clean-machine checklist

Use a machine (or fresh user account / VM) that has never run Terminal. Record the OS version, the installer used, and the results in the release's validation notes.

**macOS**

- [ ] Open the `.dmg`, drag Terminal to Applications, and launch it (note any Gatekeeper prompt).
- [ ] An empty draft opens; write a titled entry and see "Saved".
- [ ] Quit with ⌘Q and relaunch: the entry reopens with its formatting.
- [ ] Archives, Search, Settings, backup export/restore and entry export all work.
- [ ] Move the app to the Trash. The journal stays in `~/Library/Application Support/com.arlecchino.terminal/` until removed manually.

**Terminal 2.0 additions** (both platforms)

- [ ] Upgrade: install 2.0 over 1.0 with a synthetic 1.0 journal. Entries, numbers, formatting and writing settings are unchanged; the theme is Mint; sound is off.
- [ ] Themes: all four apply at once and are still chosen after relaunch, with no flash of another theme.
- [ ] Sounds: switch Sound on and hear each preview, typing in both packs, a click in each area, and the error sound (for example, export to a read-only folder).
- [ ] Startup: the screen shows and gives way; the startup sound plays at launch if the system allows it.
- [ ] Close: quit with Sound on. The window hides at once, the close sound finishes, and the app exits; relaunch during the sound.
- [ ] Motion: Reduced and Off, and the system's reduce-motion setting, stop the animations.

**Windows**

- [ ] Run `-setup.exe` (note any SmartScreen prompt); confirm it installs without administrator rights.
- [ ] Repeat the writing, relaunch and feature checks above, using Ctrl instead of ⌘.
- [ ] Uninstall from Settings → Apps. The journal stays in `%APPDATA%\com.arlecchino.terminal\` unless removed.
- [ ] Install the `.msi` on a second machine or account and repeat the launch check.
