import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { versions } from '../scripts/check_version.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('package, Tauri and Cargo versions agree', () => {
  assert.equal(new Set(Object.values(versions())).size, 1, JSON.stringify(versions()));
});

test('release workflow builds macOS and Windows only after CI, into a draft release', () => {
  const workflow = read('.github/workflows/release.yml');
  assert.match(workflow, /uses: \.\/\.github\/workflows\/ci\.yml/);
  assert.match(workflow, /needs: checks/);
  assert.match(workflow, /releaseDraft: true/);
  assert.match(workflow, /universal-apple-darwin/);
  assert.match(workflow, /windows-/);
  assert.match(workflow, /check_version\.mjs/);
  assert.match(read('.github/workflows/ci.yml'), /workflow_call:/);
});

test('signing material only comes from repository secrets', () => {
  const workflow = read('.github/workflows/release.yml');
  for (const name of ['APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_SIGNING_IDENTITY', 'APPLE_ID', 'APPLE_PASSWORD', 'APPLE_TEAM_ID'])
    assert.match(workflow, new RegExp(`${name}: \\$\\{\\{ secrets\\.${name} \\}\\}`));
  assert.ok(!/-----BEGIN|\.p12\b(?!.*secret)/i.test(workflow.replace(/#.*$/gm, '')));
  const ignored = read('.gitignore');
  for (const pattern of ['*.p12', '*.pfx', '*.key', '*.pem']) assert.ok(ignored.includes(pattern), pattern);
});

test('installers are configured for macOS and Windows with an ad-hoc fallback signature', () => {
  const bundle = JSON.parse(read('src-tauri/tauri.conf.json')).bundle;
  assert.deepEqual(bundle.targets, ['app', 'dmg', 'nsis', 'msi']);
  assert.equal(bundle.macOS.signingIdentity, '-');
  assert.equal(bundle.windows.nsis.installMode, 'currentUser');
  for (const field of ['publisher', 'copyright', 'shortDescription']) assert.ok(bundle[field], field);
});

test('installation identity, origin and installer scope stay compatible with existing journals', () => {
  // A change to any of these moves the data folder, the webview origin (and so local appearance
  // settings), or makes a new MSI install beside the old one. See docs/COMPATIBILITY-2.1.md.
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(conf.identifier, 'com.arlecchino.terminal');
  // The MSI upgrade code 5ed25aee-a0ba-5349-98ee-308f73b795ad is derived from this name.
  assert.equal(conf.productName, 'Terminal');
  assert.equal(conf.bundle.windows.wix?.upgradeCode, undefined);
  assert.equal(conf.bundle.windows.nsis.installMode, 'currentUser');
  for (const window of conf.app.windows) assert.equal(window.useHttpsScheme, undefined, 'changes the Windows webview origin');
  const keys = [...read('src/persistence/localSettings.ts').matchAll(/Setting\('(terminal\.\w+)'/g)].map(m => m[1]).sort();
  assert.deepEqual(keys, ['terminal.motion', 'terminal.sound', 'terminal.startup', 'terminal.theme']);
});

test('GitHub-hosted macOS runners start only in a manual run with macos ticked', () => {
  // AGENTS.md, "Local testing and GitHub Actions": macOS is tested and built on a local Mac.
  for (const name of ['ci.yml', 'release.yml']) {
    const workflow = read(`.github/workflows/${name}`);
    const lines = workflow.split('\n').filter(line => line.includes('macos-15'));
    assert.ok(lines.length > 0, name);
    for (const line of lines) assert.match(line, /fromJSON\(inputs\.macos && /, `${name}: ${line.trim()}`);
    assert.match(workflow, /macos:\n\s+description: [^\n]+\n\s+type: boolean\n\s+default: false/);
  }
  assert.match(read('.github/workflows/release.yml'), /macos: \$\{\{ inputs\.macos == true \}\}/);
});
