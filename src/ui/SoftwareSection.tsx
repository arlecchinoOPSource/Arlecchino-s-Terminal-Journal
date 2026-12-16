import { useEffect, useRef, useSyncExternalStore } from 'react';
import { RELEASES_PAGE, type UpdateController } from '../domain/software-update';

const percent = (downloaded: number, total: number | null) => total ? Math.min(100, Math.round(downloaded / total * 100)) : null;
const megabytes = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

/**
 * SOFTWARE section of Settings (UPD-07). Checking, downloading and installing are separate steps the person
 * starts; installing restarts Terminal only after confirmation. State lives in `updates`, above this panel.
 */
export function SoftwareSection({ updates, onInstall }: { updates: UpdateController; onInstall: () => void }) {
  const { installed, phase, result } = useSyncExternalStore(updates.subscribe, updates.snapshot);
  const dialog = useRef<HTMLDialogElement>(null);
  const section = useRef<HTMLElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => { void updates.loadVersion(); }, [updates]);
  // The action button changes with each step; keep focus on it rather than losing it to the page.
  useEffect(() => {
    const active = document.activeElement;
    if (active === document.body || (active && section.current?.contains(active) && active !== action.current)) action.current?.focus();
  }, [phase.kind]);
  const running = phase.kind === 'checking' || phase.kind === 'downloading' || phase.kind === 'installing';
  const failed = phase.kind === 'failed';
  let status: string;
  switch (phase.kind) {
    case 'checking': status = 'Checking for updates…'; break;
    case 'current': status = 'Terminal is up to date.'; break;
    case 'available': status = `Terminal ${phase.version} is available.`; break;
    case 'manual': status = `Automatic updates are not available for this installation. Download the latest version from ${RELEASES_PAGE}.`; break;
    case 'downloading': { const p = percent(phase.downloaded, phase.total); status = `Downloading Terminal ${phase.version}… ${p === null ? megabytes(phase.downloaded) : `${p}%`}`; break; }
    case 'ready': status = `Terminal ${phase.version} is downloaded and its signature verified. Installing saves your writing, then restarts Terminal.`; break;
    case 'installing': status = 'Saving your writing and installing… Terminal will restart.'; break;
    case 'failed': status = phase.message; break;
    default: status = result ?? 'Terminal checks for updates only when you ask. Checking sends no journal data.';
  }
  const notes = phase.kind === 'available' || phase.kind === 'ready' ? phase.notes : null;
  const retry = () => { if (phase.kind !== 'failed') return; if (phase.retry === 'check') void updates.check(); else if (phase.retry === 'download') void updates.download(); else dialog.current?.showModal(); };
  return <section ref={section} className="settings-software" aria-label="Software updates">
    <p className="settings-section">SOFTWARE</p>
    <dl className="settings-facts">
      <div><dt>Installed version</dt><dd>{installed ?? 'Unknown'}</dd></div>
      <div><dt>Channel</dt><dd>Stable</dd></div>
    </dl>
    {notes && <p className="settings-notes">{notes}</p>}
    {phase.kind === 'downloading' && <progress aria-label="Download progress" value={phase.total ? phase.downloaded : undefined} max={phase.total ?? undefined} />}
    <div className="settings-data-actions">
      {phase.kind === 'available' ? <button ref={action} type="button" onClick={() => void updates.download()}>Download {phase.version}</button>
        : phase.kind === 'ready' ? <button ref={action} type="button" onClick={() => dialog.current?.showModal()}>Install and Restart…</button>
        : failed ? <button ref={action} type="button" onClick={retry}>Try again</button>
        : <button ref={action} type="button" disabled={running} onClick={() => void updates.check()}>Check for updates</button>}
    </div>
    <p className={failed ? 'settings-status settings-error' : 'settings-status'} role={failed ? 'alert' : 'status'}>{status}</p>
    <dialog ref={dialog} aria-labelledby="install-title" aria-describedby="install-body" onCancel={e => { e.preventDefault(); dialog.current?.close(); }}>
      <h2 id="install-title">Install the update and restart?</h2>
      <p id="install-body">Terminal saves your writing and settings first, then installs the update and restarts. If anything cannot be saved, nothing is installed.</p>
      <div className="dialog-actions">
        <button type="button" autoFocus onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" onClick={() => { dialog.current?.close(); onInstall(); }}>Install and Restart</button>
      </div>
    </dialog>
  </section>;
}
