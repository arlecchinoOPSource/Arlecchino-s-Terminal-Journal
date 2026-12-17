import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { versions } from '../scripts/check_version.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('package, Tauri and Cargo versions agree', () => {
  assert.equal(new Set(Object.values(versions())).size, 1, JSON.stringify(versions()));
});

test('release workflow builds signed packages only after CI, behind owner approval, into a draft release', () => {
  const workflow = read('.github/workflows/release.yml');
  assert.match(workflow, /uses: \.\/\.github\/workflows\/ci\.yml/);
  assert.match(workflow, /needs: checks/);
  assert.match(workflow, /gh release create "\$TAG" [^\n]*--draft --latest=false/);
  assert.match(workflow, /environment: updater-signing/);
  assert.match(workflow, /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/);
  assert.match(workflow, /createUpdaterArtifacts":true/);
  assert.match(workflow, /stage-release\.mjs/);
  assert.ok(!/--clobber/.test(workflow.replace(/#.*$/gm, '')), 'release assets are never replaced');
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

test('publishing and the stable feed move only by hand, behind approval, assets before the feed', () => {
  const publish = read('.github/workflows/release-publish.yml');
  const withdraw = read('.github/workflows/updater-feed-withdraw.yml');
  for (const workflow of [publish, withdraw]) {
    assert.match(workflow, /^on:\n  workflow_dispatch:/m);
    assert.ok(!/^\s+(push|pull_request|schedule|release):/m.test(workflow));
    assert.match(workflow, /default: true\n/, 'dry run is the default');
  }
  const job = name => { const rest = publish.slice(publish.indexOf(`\n  ${name}:\n`) + 1); const next = rest.slice(1).search(/\n  \w+:\n/); return next < 0 ? rest : rest.slice(0, next + 1); };
  assert.ok(!/environment:/.test(job('verify')), 'verify needs no approval and changes nothing');
  assert.match(job('publish'), /environment: updater-signing/);
  assert.match(job('promote'), /environment: updater-signing/);
  assert.match(job('promote'), /needs: \[verify, publish\]/);
  assert.match(publish, /'updater-stable'/);
  assert.match(publish, /--latest=false/);
  assert.match(publish, /latest-\$\(node -p/, 'the previous manifest is kept');
  assert.match(withdraw, /environment: updater-signing/);
  assert.match(withdraw, /--allow-older/);
  // Nothing deletes a release or an installer.
  for (const workflow of [publish, withdraw, read('.github/workflows/release.yml')])
    assert.ok(!/gh release delete(?!-asset "\$FEED_TAG" latest\.json)/.test(workflow));
});

test('generated permission files keep LF on Windows, so release staging sees a clean tree', () => {
  assert.match(read('.gitattributes'), /^src-tauri\/permissions\/autogenerated\/\*\* text eol=lf$/m);
});

test('the stable feed offers only the verified targets unless the owner names more', () => {
  const publish = read('.github/workflows/release-publish.yml');
  assert.match(publish, /targets:\n\s+description: .+\n\s+required: true\n\s+default: darwin-aarch64-app\n/);
  const checks = publish.match(/node scripts\/updater-feed\.mjs .+/g);
  assert.equal(checks.length, 3);
  for (const line of checks) assert.match(line, /--targets "\$UPDATER_TARGETS"/);
  assert.match(publish, /UPDATER_TARGETS: \$\{\{ inputs\.targets \}\}/);
  // Notes for a real release are required and come from the workflow's own commit, not the older tag.
  assert.match(publish, /git show "\$GITHUB_SHA:docs\/release-notes\/\$TAG\.md"/);
  assert.match(read('.github/workflows/updater-feed-withdraw.yml'), /--allow-older --targets "\$targets"/);
  // Jobs check out the older tag, so the checks that know --targets must come from the workflow commit.
  assert.equal(publish.match(/git checkout FETCH_HEAD -- scripts\/updater-feed\.mjs scripts\/updater-manifest\.mjs scripts\/minisign\.mjs/g)?.length, 3);
  // A shallow fetch would turn verify's full clone shallow and fail its on-main ancestry check.
  assert.doesNotMatch(publish, /git fetch [^\n]*--depth[^\n]*\$GITHUB_SHA/);
});
