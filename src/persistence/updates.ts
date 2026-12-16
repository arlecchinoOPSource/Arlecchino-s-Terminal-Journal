import { Channel, invoke } from '@tauri-apps/api/core';
import type { InstallResult, UpdateOutcome } from '../domain/update-install';

/** Results of the native updater commands (src-tauri/src/updates.rs). */
export type UpdateCheck =
  | { status: 'available'; currentVersion: string; version: string; date: string | null; notes: string | null }
  | { status: 'current'; currentVersion: string }
  | { status: 'manual'; target: string }
  | { status: 'busy' }
  | { status: 'failed'; reason: 'offline' | 'invalidMetadata' | 'server'; detail: string };
export type DownloadEvent = { event: 'progress'; downloaded: number; total: number | null } | { event: 'finished' };
export type DownloadResult =
  | { status: 'verified'; version: string }
  | { status: 'busy' }
  | { status: 'nothingToDownload' }
  | { status: 'failed'; reason: 'offline' | 'download' | 'verification'; detail: string };

export interface UpdateNative {
  version(): Promise<string>;
  check(): Promise<UpdateCheck>;
  download(onEvent: (event: DownloadEvent) => void): Promise<DownloadResult>;
  install(): Promise<InstallResult>;
  outcome(): Promise<UpdateOutcome>;
}

/** Every network request happens natively, and only when the person asks (ADR-004). */
export const updateNative: UpdateNative = {
  version: () => invoke<string>('app_version'),
  check: () => invoke<UpdateCheck>('check_for_update'),
  download: onEvent => { const channel = new Channel<DownloadEvent>(); channel.onmessage = onEvent; return invoke<DownloadResult>('download_update', { onEvent: channel }); },
  install: () => invoke<InstallResult>('install_update'),
  outcome: () => invoke<UpdateOutcome>('update_outcome'),
};
