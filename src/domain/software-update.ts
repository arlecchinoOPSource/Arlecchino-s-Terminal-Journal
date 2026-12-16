import type { DownloadResult, UpdateCheck, UpdateNative } from '../persistence/updates';
import { describeOutcome, installUpdate, type InstallResult, type InstallSteps } from './update-install.ts';

/**
 * Software update state for the Settings SOFTWARE section (UPD-07, #77). It lives above the editor sessions,
 * so switching entries or closing Settings keeps an operation and its progress, and a second request while one
 * runs does nothing. Nothing here runs unless the person asks; reading the installed version is local.
 */
export type UpdatePhase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'current' }
  | { kind: 'available'; version: string; date: string | null; notes: string | null }
  | { kind: 'manual' }
  | { kind: 'downloading'; version: string; downloaded: number; total: number | null }
  | { kind: 'ready'; version: string; notes: string | null }
  | { kind: 'installing'; version: string }
  | { kind: 'failed'; message: string; retry: 'check' | 'download' | 'install' };
export interface UpdateState { installed: string | null; phase: UpdatePhase; result: string | null }

export const RELEASES_PAGE = 'github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/releases';
const BUSY = 'Another update step is already running. Wait for it to finish.';

export function checkMessage(result: Extract<UpdateCheck, { status: 'failed' }>): string {
  switch (result.reason) {
    case 'offline': return 'Terminal could not reach the update server. Check your connection, then try again. Nothing was downloaded.';
    case 'invalidMetadata': return `The update information was not valid, so nothing was offered. Try again later, or download Terminal from ${RELEASES_PAGE}.`;
    default: return 'The update server answered with an error. Try again later. Nothing was downloaded.';
  }
}
export function downloadMessage(result: Extract<DownloadResult, { status: 'failed' }>): string {
  switch (result.reason) {
    case 'offline': return 'The download stopped because the connection was lost. Try again. Nothing was installed.';
    case 'verification': return `The download did not pass the signature check and was discarded. Nothing was installed. Try again, or download Terminal from ${RELEASES_PAGE}.`;
    default: return 'The download failed. Try again. Nothing was installed.';
  }
}
export function installMessage(result: Extract<InstallResult, { status: 'failed' }>): string {
  switch (result.reason) {
    case 'save': return `Your writing could not be saved, so the update was not installed. Your draft is still open. ${result.detail}`;
    case 'settings': return `Your settings could not be saved, so the update was not installed. ${result.detail}`;
    case 'journal': return `The journal is busy or unavailable, so the update was not installed. ${result.detail}`;
    default: return `The installer did not start. Nothing was changed. Try again, or download Terminal from ${RELEASES_PAGE}.`;
  }
}

export class UpdateController {
  private state: UpdateState = { installed: null, phase: { kind: 'idle' }, result: null };
  private listeners = new Set<() => void>();
  private native: UpdateNative;
  /** The update the last check offered. */
  private offered = '';
  private notes: string | null = null;
  constructor(native: UpdateNative) { this.native = native; }
  snapshot = (): UpdateState => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(patch: Partial<UpdateState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(l => l()); }
  private get running() { return ['checking', 'downloading', 'installing'].includes(this.state.phase.kind); }

  async loadVersion() {
    if (this.state.installed) return;
    try { this.publish({ installed: await this.native.version() }); } catch { /* shown as unknown */ }
  }
  /** After an update restart: the one-time result, also kept here for the section. */
  async reportOutcome(): Promise<string | null> {
    try { const text = describeOutcome(await this.native.outcome()); if (text) this.publish({ result: text }); return text; }
    catch { return null; }
  }
  async check() {
    if (this.running) return;
    this.publish({ phase: { kind: 'checking' }, result: null });
    let result: UpdateCheck;
    try { result = await this.native.check(); }
    catch { result = { status: 'failed', reason: 'server', detail: '' }; }
    switch (result.status) {
      case 'available': this.offered = result.version; this.notes = result.notes; this.publish({ installed: result.currentVersion, phase: { kind: 'available', version: result.version, date: result.date, notes: result.notes } }); break;
      case 'current': this.publish({ installed: result.currentVersion, phase: { kind: 'current' } }); break;
      case 'manual': this.publish({ phase: { kind: 'manual' } }); break;
      case 'busy': this.publish({ phase: { kind: 'failed', message: BUSY, retry: 'check' } }); break;
      default: this.publish({ phase: { kind: 'failed', message: checkMessage(result), retry: 'check' } });
    }
  }
  async download() {
    const phase = this.state.phase;
    if (this.running || (phase.kind !== 'available' && !(phase.kind === 'failed' && phase.retry === 'download'))) return;
    const version = this.offered;
    this.publish({ phase: { kind: 'downloading', version, downloaded: 0, total: null } });
    let result: DownloadResult;
    try {
      result = await this.native.download(event => {
        const current = this.state.phase;
        if (event.event === 'progress' && current.kind === 'downloading') this.publish({ phase: { ...current, downloaded: event.downloaded, total: event.total } });
      });
    } catch { result = { status: 'failed', reason: 'download', detail: '' }; }
    switch (result.status) {
      case 'verified': this.publish({ phase: { kind: 'ready', version: result.version, notes: this.notes } }); break;
      case 'busy': this.publish({ phase: { kind: 'failed', message: BUSY, retry: 'download' } }); break;
      case 'nothingToDownload': this.publish({ phase: { kind: 'failed', message: 'Check for updates again before downloading.', retry: 'check' } }); break;
      default: this.publish({ phase: { kind: 'failed', message: downloadMessage(result), retry: 'download' } });
    }
  }
  /** Only after the person confirmed Install and Restart. */
  async install(steps: Omit<InstallSteps, 'install'>) {
    const phase = this.state.phase;
    if (phase.kind !== 'ready' && !(phase.kind === 'failed' && phase.retry === 'install')) return;
    const version = this.offered;
    this.publish({ phase: { kind: 'installing', version } });
    const result = await installUpdate({ ...steps, install: () => this.native.install() });
    switch (result.status) {
      case 'restarting': break;
      case 'busy': this.publish({ phase: { kind: 'failed', message: BUSY, retry: 'install' } }); break;
      case 'nothingToInstall': this.publish({ phase: { kind: 'failed', message: 'The downloaded update is no longer available. Download it again.', retry: 'check' } }); break;
      default: this.publish({ phase: { kind: 'failed', message: installMessage(result), retry: 'install' } });
    }
  }
}
