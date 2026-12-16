import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decode, keyId, signedVersion, verifies } from '../scripts/minisign.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url));
const text = path => read(path).toString('utf8').trim();
const updater = JSON.parse(text('src-tauri/tauri.conf.json')).plugins.updater;
const fixture = 'src-tauri/fixtures/updater/';
const pkg = read(`${fixture}package.txt`);
const testKey = text(`${fixture}test-key.pub`);

// Rotating the key is a deliberate, reviewed step: change this ID with it (docs/UPDATER_SIGNING.md).
test('the app embeds the owner updater key and requires signed versions', () => {
  assert.match(decode(updater.pubkey), /^untrusted comment: minisign public key: 82BFCF805DA059A8\n/);
  // keyId reads the raw (little-endian) bytes that signatures must match.
  assert.equal(keyId(decode(updater.pubkey)), 'a859a05d80cfbf82');
  assert.notEqual(updater.pubkey, testKey, 'the test key must never ship');
  assert.equal(updater.requireSignedVersion, true);
  for (const key of Object.keys(updater)) assert.doesNotMatch(key, /^dangerous|^allowDowngrades$/);
});

test('a package signed with the owner key verifies against the embedded key', () => {
  // Signed by the owner with `npx tauri signer sign --app-version 2.1.0`; signatures are public data.
  const signature = text(`${fixture}package.txt.sig`);
  assert.ok(verifies(pkg, signature, updater.pubkey));
  assert.equal(signedVersion(decode(signature)), '2.1.0');
});

test('signatures from an unrelated key, or over changed bytes, are rejected', () => {
  const foreign = text(`${fixture}package.txt.test-key.sig`);
  assert.ok(verifies(pkg, foreign, testKey), 'fixture sanity: the test key signed it');
  assert.ok(!verifies(pkg, foreign, updater.pubkey));
  const tampered = Buffer.concat([pkg, Buffer.from('x')]);
  assert.ok(!verifies(tampered, foreign, testKey));
  assert.ok(!verifies(tampered, text(`${fixture}package.txt.sig`), updater.pubkey));
});

test('no private key is committed beside the fixtures', () => {
  for (const name of ['package.txt.sig', 'package.txt.test-key.sig', 'test-key.pub'])
    assert.doesNotMatch(decode(text(`${fixture}${name}`)), /secret key:|rsign encrypted secret key/i);
});
