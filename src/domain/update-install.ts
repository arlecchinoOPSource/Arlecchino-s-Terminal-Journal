/**
 * Coordinates installing a verified update with autosave (UPD-05, #75). The install is handed to the
 * native installer only after the draft and preferences are saved; on any failure editing resumes with
 * the same draft. Local settings (theme, motion, startup, sound) are written synchronously, so none are pending.
 */
export type InstallResult =
  | { status: 'restarting'; version: string }
  | { status: 'busy' }
  | { status: 'nothingToInstall' }
  | { status: 'failed'; reason: 'journal' | 'install' | 'save' | 'settings'; detail: string };

export interface InstallSteps {
  controller: { prepareInstall(): Promise<void>; resume(): void };
  /** Ends any IME composition so its text reaches the draft. */
  finishComposition(): Promise<void>;
  drainPreferences(): Promise<void>;
  /** The native `install_update` command. */
  install(): Promise<InstallResult>;
}

const detail = (error: unknown) => error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown error.';

export async function installUpdate(steps: InstallSteps): Promise<InstallResult> {
  await steps.finishComposition();
  try { await steps.controller.prepareInstall(); }
  catch (error) { return { status: 'failed', reason: 'save', detail: detail(error) }; }
  let result: InstallResult;
  try {
    await steps.drainPreferences();
  } catch (error) {
    steps.controller.resume();
    return { status: 'failed', reason: 'settings', detail: detail(error) };
  }
  try { result = await steps.install(); }
  catch (error) { result = { status: 'failed', reason: 'install', detail: detail(error) }; }
  if (result.status !== 'restarting') steps.controller.resume();
  return result;
}

/**
 * Blurring the focused field ends IME composition. ProseMirror reads the composed text a moment after
 * compositionend (it waits about 20 ms), so give it time before saving.
 */
export async function finishComposition(): Promise<void> {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
  await new Promise(resolve => setTimeout(resolve, 50));
}

/** What the last install attempt led to, from the native `update_outcome` command after a restart (UPD-06). */
export type UpdateOutcome =
  | { status: 'none' }
  | { status: 'installed'; version: string }
  | { status: 'notInstalled'; version: string; currentVersion: string };

/** The notice shown once after a restart, or null when there is nothing to report. */
export function describeOutcome(outcome: UpdateOutcome): string | null {
  switch (outcome.status) {
    case 'installed': return `Terminal ${outcome.version} is installed. Your journal opened normally.`;
    case 'notInstalled': return `The update to Terminal ${outcome.version} did not finish. Terminal ${outcome.currentVersion} is still installed, and your journal and backups are unchanged. Check for updates again in Settings, or download ${outcome.version} by hand from the releases page.`;
    default: return null;
  }
}
