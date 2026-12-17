import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

// Synthetic release: every package is the signed fixture file under its release name, signed by the
// throwaway test key for 2.1.0. No real installer, key or network is involved.
const fixture = new URL('../src-tauri/fixtures/updater/', import.meta.url);
const read = name => readFileSync(new URL(name, fixture));
const testKey = read('test-key.pub').toString().trim();
process.env.UPDATER_PUBKEY = testKey;
delete process.env.GITHUB_REPOSITORY;
const { assetNames, checkFeed, compareVersions, TARGETS } = await import('../scripts/updater-feed.mjs');

function release(version = '2.1.0', signature = 'package.txt.test-key.sig') {
  const dir = mkdtempSync(join(tmpdir(), 'terminal-release-synthetic-'));
  const names = assetNames(version);
  for (const name of Object.values(names)) {
    writeFileSync(join(dir, name), read('package.txt'));
    if (name !== names.dmg) writeFileSync(join(dir, `${name}.sig`), read(signature));
  }
  const sums = Object.values(names).map(n => `${createHash('sha256').update(readFileSync(join(dir, n))).digest('hex')}  ${n}`).join('\n');
  writeFileSync(join(dir, 'SHA256SUMS'), `${sums}\n`);
  return dir;
}
const manifest = (dir, version = '2.1.0', env = {}) => execFileSync(process.execPath, ['scripts/updater-manifest.mjs', dir, version], { env: { ...process.env, UPDATER_PUBKEY: testKey, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const manifestError = (dir, version) => { try { manifest(dir, version); return null; } catch (error) { return error.stderr; } };

test('a correctly signed release produces a manifest that passes the feed check', async () => {
  const dir = release();
  try {
    const feed = JSON.parse(manifest(dir));
    assert.deepEqual(Object.keys(feed.platforms).sort(), Object.keys(TARGETS).sort());
    // MSI never falls through to NSIS: each family has its own key and there is no bare Windows key.
    assert.match(feed.platforms['windows-x86_64-msi'].url, /_x64_en-US\.msi$/);
    assert.match(feed.platforms['windows-x86_64-nsis'].url, /_x64-setup\.exe$/);
    assert.equal(feed.platforms['windows-x86_64'], undefined);
    assert.match(feed.platforms['darwin-aarch64-app'].url, /^https:\/\/github\.com\/arlecchinoOPSource\/Arlecchino-s-Terminal-Journal\/releases\/download\/v2\.1\.0\/Terminal_2\.1\.0_universal\.app\.tar\.gz$/);
    assert.match(await checkFeed(feed, { assets: dir, current: { version: '2.0.1' } }), /Feed OK: 2\.1\.0, 4 targets, 3 packages/);
  } finally { rmSync(dir, { recursive: true }); }
});

test('invalid packages cannot be promoted', async () => {
  const dir = release();
  try {
    const good = JSON.parse(manifest(dir));
    const rejects = (changed, pattern, options = {}) => assert.rejects(checkFeed(changed, { assets: dir, ...options }), pattern);
    const clone = () => structuredClone(good);
    let m = clone(); delete m.platforms['windows-x86_64-msi']; await rejects(m, /must list exactly/);
    m = clone(); m.platforms['windows-x86_64'] = m.platforms['windows-x86_64-nsis']; await rejects(m, /must list exactly/);
    m = clone(); m.platforms['windows-x86_64-msi'].url = m.platforms['windows-x86_64-nsis'].url; await rejects(m, /msi must point at/);
    m = clone(); m.platforms['darwin-aarch64-app'].url = m.platforms['darwin-aarch64-app'].url.replace('arlecchinoOPSource/Arlecchino-s-Terminal-Journal', 'someone/else'); await rejects(m, /must point at/);
    m = clone(); m.platforms['darwin-aarch64-app'].url = m.platforms['darwin-aarch64-app'].url.replace('https:', 'http:'); await rejects(m, /must point at/);
    m = clone(); m.platforms['windows-x86_64-nsis'].signature = read('package.txt.test-key-2.0.9.sig').toString().trim(); await rejects(m, /not bound to version 2\.1\.0/);
    m = clone(); m.platforms['windows-x86_64-nsis'].signature = read('package.txt.sig').toString().trim(); await rejects(m, /different key/);
    m = clone(); m.version = '2.2.0-beta.1'; await rejects(m, /prerelease/);
    await rejects(clone(), /not newer than the live feed's 2\.1\.0/, { current: { version: '2.1.0' } });
    await rejects(clone(), /not newer/, { current: { version: '2.2.0' } });
    await rejects(clone(), /does not hold version/, { releaseTag: 'v2.0.9' });
    // Withdrawal may restore an older, fully verified release.
    assert.match(await checkFeed(clone(), { assets: dir, current: { version: '2.2.0' }, allowOlder: true }), /Feed OK/);
    writeFileSync(join(dir, assetNames('2.1.0').msi), 'changed bytes');
    await rejects(clone(), /does not match SHA256SUMS/);
  } finally { rmSync(dir, { recursive: true }); }
});

test('the manifest builder refuses prereleases, missing packages and mismatched signatures', () => {
  const dir = release();
  try {
    assert.match(manifestError(dir, '2.1.0-beta.1'), /prerelease/);
    rmSync(join(dir, `${assetNames('2.1.0').msi}.sig`));
    assert.match(manifestError(dir, '2.1.0'), /Missing updater signature/);
  } finally { rmSync(dir, { recursive: true }); }
  const older = release('2.1.0', 'package.txt.test-key-2.0.9.sig');
  try { assert.match(manifestError(older, '2.1.0'), /not bound to version 2\.1\.0/); } finally { rmSync(older, { recursive: true }); }
  const dry = release();
  try {
    const feed = JSON.parse(manifest(dry, '2.1.0', { UPDATER_RELEASE_TAG: 'dry-run-v2.1.0' }));
    assert.match(feed.platforms['windows-x86_64-msi'].url, /\/download\/dry-run-v2\.1\.0\//);
  } finally { rmSync(dry, { recursive: true }); }
});

test('the shipped key is the default and the feed host is the fixed stable release', () => {
  const env = { ...process.env }; delete env.UPDATER_PUBKEY;
  const conf = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  assert.deepEqual(conf.plugins.updater.endpoints, ['https://github.com/arlecchinoOPSource/Arlecchino-s-Terminal-Journal/releases/download/updater-stable/latest.json']);
  const dir = release();
  try {
    const out = (() => { try { execFileSync(process.execPath, ['scripts/updater-manifest.mjs', dir, '2.1.0'], { env, stdio: ['ignore', 'pipe', 'pipe'] }); return ''; } catch (e) { return e.stderr.toString(); } })();
    assert.match(out, /different key than the embedded one/);
  } finally { rmSync(dir, { recursive: true }); }
  assert.ok(compareVersions('2.1.0', '2.1.0-beta.1') > 0);
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0);
});

test('a feed can offer only the verified targets; the rest stay on manual download', async () => {
  const dir = release();
  try {
    const mac = 'darwin-aarch64-app';
    const feed = JSON.parse(manifest(dir, '2.1.0', { UPDATER_TARGETS: mac }));
    assert.deepEqual(Object.keys(feed.platforms), [mac]);
    assert.match(await checkFeed(feed, { assets: dir, targets: mac, current: { version: '2.0.1' } }), /Feed OK: 2\.1\.0, 1 targets, 1 packages/);
    // The full four-target manifest is not what was approved, and a subset is not a full release.
    await assert.rejects(checkFeed(JSON.parse(manifest(dir)), { assets: dir, targets: mac }), /must list exactly: darwin-aarch64-app\./);
    await assert.rejects(checkFeed(feed, { assets: dir }), /must list exactly/);
    await assert.rejects(checkFeed(feed, { assets: dir, targets: 'windows-x86_64' }), /Unknown updater target: windows-x86_64/);
    await assert.rejects(checkFeed(feed, { assets: dir, targets: ' , ' }), /at least one target/);
    // SHA256SUMS still has to cover every published installer, offered or not.
    writeFileSync(join(dir, 'SHA256SUMS'), readFileSync(join(dir, 'SHA256SUMS'), 'utf8').split('\n').filter(l => !l.endsWith('.msi')).join('\n'));
    await assert.rejects(checkFeed(feed, { assets: dir, targets: mac }), /SHA256SUMS does not list/);
    assert.match(manifestErrorWith(dir, { UPDATER_TARGETS: 'darwin-arm64' }), /Unknown updater target: darwin-arm64/);
  } finally { rmSync(dir, { recursive: true }); }
});
const manifestErrorWith = (dir, env) => { try { manifest(dir, '2.1.0', env); return ''; } catch (error) { return error.stderr; } };
