# Privacy and network policy

What Terminal stores, and when it may use the network. This applies to Terminal 2.0.x and 2.1.0. The 2.1.0 network claims are enforced in code and checked by automated tests (UPD-03, UPD-09, the frontend CSP test); an owner walkthrough confirmed the upgrade path on a Mac with Apple silicon. Monitoring of idle network traffic on a real install has not been independently recorded. Evidence for the 1.0 claims is in [VALIDATION-T18.md](VALIDATION-T18.md#privacy-claims-verified).

## What stays on the device

| Data | Where | Encrypted by Terminal |
| --- | --- | --- |
| Entries, numbering, revisions, writing settings and the last-opened entry | `journal.sqlite3` in the app-data folder: `~/Library/Application Support/com.arlecchino.terminal/` on macOS, `%APPDATA%\com.arlecchino.terminal\` on Windows | No |
| Interface theme, motion, startup and sound settings | Webview local storage: `terminal.theme`, `terminal.motion`, `terminal.startup`, `terminal.sound` | No |
| Backups and exported entries | Wherever the person saves them | No |
| While an update installs: the expected version and the version it replaces, nothing else | `update-pending.json` in the same app-data folder. Removed after the next launch reports the outcome, or at once if the installer fails to start | No |

The operating system's account permissions and disk encryption protect these files. Uninstalling Terminal leaves the journal in place. Terminal writes no log files, and shipped code prints nothing that could contain writing (`tests/privacy.test.mjs`).

## Network use

**Terminal 2.0.x** makes no network requests. On Windows, the WebView2 system component can make its own connections to Microsoft. Terminal does not configure, trigger or receive them. See [RELEASE.md](RELEASE.md#what-gets-built) and [VALIDATION-T33.md](VALIDATION-T33.md#windows-findings).

**From Terminal 2.1.0**, the native app (not the interface webview) may connect to GitHub over HTTPS only in these cases:

1. The person chooses **Check for updates** in Settings. Terminal downloads the stable feed file, `latest.json`, from the project's `updater-stable` GitHub release.
2. The person then chooses **Download**. Terminal downloads the one installer that the feed names for this platform.

Install and restart are a separate, confirmed step and need no extra connection. Terminal never checks at launch, on a timer or in the background. The WebView2 disclosure above still applies on Windows.

### What a request reveals

A request contains no journal content, entry titles, settings, account, device ID or analytics. GitHub and the networks in between can still see normal connection metadata:

- the computer's IP address and the time of the request;
- the requested URL, which identifies Terminal and, for a download, the version and installer type;
- TLS handshake details and the HTTP headers that the updater's HTTP client sends, including its User-Agent.

The updater sends exactly these headers (`tauri-plugin-updater` 2.14.1, recorded in UPD-03):

| Request | URL | Headers |
| --- | --- | --- |
| Check | The fixed feed address, with no version, platform or device placeholders | `User-Agent: tauri-plugin-updater/2.14.1`, `Accept: application/json` |
| Download | The package address named in the feed. GitHub redirects it to its own download servers. | `User-Agent: tauri-plugin-updater/2.14.1`, `Accept: application/octet-stream` |

The plugin's HTTP client uses rustls and adds no cookies or credentials. GitHub's own privacy statement covers what GitHub does with request logs.

### What does not change

- Startup, writing, autosave, search, backup and export work offline. A failed check or download leaves the journal untouched and editing available.
- The interface's content security policy keeps `connect-src` limited to the app itself and the native bridge. The interface cannot reach any remote host. The frontend privacy test keeps forbidding network APIs outside the sound manager's bundled files.
- Downloads are accepted only from the configured GitHub HTTPS origin, and only when their signature verifies against the public key built into Terminal.
