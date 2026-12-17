# Terminal 2.1.0 — publication record

Published December 17, 2026, from commit `3dfaa2004763ea90cc2c668dc4151285bff7e3ff`, tag `v2.1.0`. The stable updater feed went live the same day.

[Stable release](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/releases/tag/v2.1.0) · [Tagged Windows build](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/actions/runs/49971313537) · [Publish and promote run](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/actions/runs/50080406323)

**Authorization.** The owner explicitly approved publishing 2.1.0 with an Apple silicon-only stable feed. The owner then approved the publish job and the promote job separately in the `updater-signing` environment.

**Scope of the updater feed.** `updater-stable/latest.json` offers 2.1.0 to `darwin-aarch64-app` only. This follows the owner's #79 decision to keep unverified automatic paths disabled. The Windows NSIS and MSI paths and the Intel/Rosetta path were not rehearsed. Those platforms still receive every installer for manual download. From 2.2.0 on, they get download-page guidance in the app instead of an in-app install. Every installed 2.1.0 reports "current" for this feed, because the updater compares versions before it looks up a platform.

**Builds.**
- Windows: built and signed for the updater by the tagged `release.yml` run above.
- macOS: built locally on the owner's Mac from the same commit, as AGENTS.md requires. No GitHub-hosted macOS runner was used.

Both `BUILD-INFO` files name commit `3dfaa20`.

**Checks before publication.**
- The dry run (`dry-run-v2.1.0`, `updater-dry-run`) passed with all four targets.
- The owner completed phases A and C of the [UPD-09 plan](VERIFICATION-PLAN-UPD-09.md) on macOS (#79).
- The publish workflow verified the tag, the versions and the locks, and that the tag is on main. It verified every package signature with the embedded key `82BFCF805DA059A8` and wrote `SHA256SUMS`.

**Checks after publication.**
- `v2.1.0` is the latest non-draft, non-prerelease release.
- The DMG, the setup EXE, `latest.json` and `SHA256SUMS` download anonymously.
- The served `updater-stable/latest.json` is byte-identical to the release's `latest.json`.
- `node scripts/updater-feed.mjs` reported `Feed OK: 2.1.0, 1 targets, 1 packages verified from v2.1.0.` against the live feed.

**Not verified.**
- An installed 2.1.0 reading the live stable feed was not observed.
- Idle network traffic was not monitored.
- The native denied-handoff path was not confirmed.

The app is ad-hoc signed and not notarized, so Gatekeeper warns. The Windows installers are unsigned, so SmartScreen warns. No live personal journal was used.

**Publication fixes.** The first two real publish runs failed in the verify job, before anything was published:
- [50076351966](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/actions/runs/50076351966): the tag's older scripts lacked `--targets`. Fixed in #98.
- [50078831967](https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/actions/runs/50078831967): a shallow fetch broke the on-main check. Fixed in #99.

| Asset | SHA-256 |
| --- | --- |
| Terminal_2.1.0_universal.app.tar.gz | `13dff69593ac001a8c362c0f306cb82df4f8dba5f0756f0139184c4ee479f9e1` |
| Terminal_2.1.0_universal.dmg | `9471868a9ebad62040a3a189346780cfbe5c6d68a1a89f944d590b03316b1306` |
| Terminal_2.1.0_x64-setup.exe | `af1d598cbfe0141abe66b1adb802701cabea5c3c38d0bc79f7b45e6f90d02b14` |
| Terminal_2.1.0_x64_en-US.msi | `18cb8410c1881546cffa40698f99e786da03f63ce85cdf82b3b5da58fa5b0b7f` |
