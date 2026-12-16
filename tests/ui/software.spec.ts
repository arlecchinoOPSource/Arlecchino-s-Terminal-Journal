import { expect, test, type Page } from '@playwright/test';
import { installNativeMock, mockState, setMock } from './native-mock';

const openSettings = async (page: Page) => { await page.getByRole('button', { name: 'Settings' }).click(); return page.getByRole('dialog', { name: 'Settings' }); };
const section = (page: Page) => page.getByRole('region', { name: 'Software updates' });
const updateCalls = async (page: Page) => (await mockState(page)).calls.filter(c => ['check_for_update', 'download_update', 'install_update'].includes(c));

test('SOFTWARE sits between Interface and Keyboard, shows the version, and nothing runs until asked', async ({ page }) => {
  await installNativeMock(page, { entries: [{ title: 'Synthetic entry' }], openEntry: 1 });
  await page.goto('/');
  await expect(page.locator('.journal-body')).toBeVisible();
  await expect(page.locator('.journal-notice')).toHaveCount(0);
  const settings = await openSettings(page);
  const headings = await settings.locator('.settings-section').allTextContents();
  expect(headings.indexOf('SOFTWARE')).toBe(headings.indexOf('INTERFACE') + 1);
  expect(headings.indexOf('SOFTWARE')).toBeLessThan(headings.indexOf('KEYBOARD'));
  await expect(section(page)).toContainText('Installed version2.0.1');
  await expect(section(page)).toContainText('ChannelStable');
  expect(await updateCalls(page)).toEqual([]);
  await section(page).getByRole('button', { name: 'Check for updates' }).click();
  await expect(section(page).getByRole('status')).toHaveText('Terminal 2.1.0 is available.');
  // Notes are plain text: markup is shown, not rendered.
  await expect(section(page).locator('.settings-notes')).toContainText('<b>Shown as text.</b>');
});

test('a download keeps its progress across closing Settings and switching entries, without a second download', async ({ page }) => {
  await installNativeMock(page, { entries: [{ title: 'First' }, { title: 'Second' }], openEntry: 1 });
  await page.goto('/');
  await setMock(page, { update: { check: 'available', download: 'verified', install: 'restarting', holdDownload: true } });
  await openSettings(page);
  await section(page).getByRole('button', { name: 'Check for updates' }).click();
  await section(page).getByRole('button', { name: 'Download 2.1.0' }).click();
  await expect(section(page).getByRole('status')).toHaveText('Downloading Terminal 2.1.0… 50%');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Archives' }).click();
  await page.locator('#archive-panel .archive-row', { hasText: 'Second' }).click();
  await expect(page.locator('.entry-title')).toHaveValue('Second');
  await openSettings(page);
  await expect(section(page).getByRole('status')).toHaveText('Downloading Terminal 2.1.0… 50%');
  await expect(section(page).getByRole('progressbar', { name: 'Download progress' })).toBeVisible();
  await expect(section(page).getByRole('button', { name: 'Check for updates' })).toBeDisabled();
  await setMock(page, { update: { check: 'available', download: 'verified', install: 'restarting', holdDownload: false } });
  await expect(section(page).getByRole('status')).toContainText('downloaded and its signature verified');
  expect(await updateCalls(page)).toEqual(['check_for_update', 'download_update']);
});

test('installing needs consent, saves the latest typing first, and a refused installer can be retried', async ({ page }) => {
  await installNativeMock(page, { entries: [{ title: 'Draft' }], openEntry: 1 });
  await page.goto('/');
  await setMock(page, { update: { check: 'available', download: 'verified', install: 'install', holdDownload: false } });
  await page.locator('.entry-title').fill('Typed right before installing');
  await openSettings(page);
  await section(page).getByRole('button', { name: 'Check for updates' }).click();
  await section(page).getByRole('button', { name: 'Download 2.1.0' }).click();
  await section(page).getByRole('button', { name: 'Install and Restart…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Install the update and restart?' });
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(await updateCalls(page)).not.toContain('install_update');

  await section(page).getByRole('button', { name: 'Install and Restart…' }).click();
  await confirm.getByRole('button', { name: 'Install and Restart' }).click();
  await expect(section(page).getByRole('alert')).toContainText('installer did not start');
  const state = await mockState(page);
  expect(Object.values(state.entries)[0].title).toBe('Typed right before installing');
  expect(state.calls.lastIndexOf('journal_save')).toBeLessThan(state.calls.lastIndexOf('install_update'));
  // Editing resumes, and focus stays on the section's action.
  await expect(section(page).getByRole('button', { name: 'Try again' })).toBeFocused();
  await page.keyboard.press('Escape');
  await page.locator('.entry-title').fill('Still editable');
  await expect(page.locator('.entry-title')).toHaveValue('Still editable');
});

test('network and signature failures are announced with a retry', async ({ page }) => {
  await installNativeMock(page);
  await page.goto('/');
  await setMock(page, { update: { check: 'offline', download: 'verification', install: 'restarting', holdDownload: false } });
  await openSettings(page);
  await section(page).getByRole('button', { name: 'Check for updates' }).click();
  await expect(section(page).getByRole('alert')).toContainText('could not reach the update server');
  await setMock(page, { update: { check: 'available', download: 'verification', install: 'restarting', holdDownload: false } });
  await section(page).getByRole('button', { name: 'Try again' }).click();
  await section(page).getByRole('button', { name: 'Download 2.1.0' }).click();
  await expect(section(page).getByRole('alert')).toContainText('did not pass the signature check');
  expect(await updateCalls(page)).not.toContain('install_update');
});
